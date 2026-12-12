const { app, BrowserWindow, ipcMain, shell, nativeImage, safeStorage } = require('electron');
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const crypto = require('crypto');
const https = require('https');
const { Client } = require('minecraft-launcher-core');
const { Auth } = require('msmc');

const config = JSON.parse(fs.readFileSync(path.join(__dirname, 'launcher.config.json'), 'utf8'));

let win;
let gameRunning = false;
let inGame = false; // Minecraft est réellement lancé (statut Discord)
let syncing = false;
let manifest = null;
let manifestEtag = null;
let mcAuth = null; // objet auth MCLC
let pollTimer = null;

// Version Microsoft Store : Windows y redirige les écritures dans AppData vers un dossier effacé à la désinstallation,
// les données sont donc rangées directement dans le dossier de l'utilisateur.
const root = () => path.join(process.windowsStore ? require('os').homedir() : app.getPath('appData'), '.' + slug(config.name));
// Premier lancement de la version Store : reprend le temps de jeu et les réglages de la version .exe (pas la connexion).
function importExeSettings() {
  if (!process.windowsStore || fs.existsSync(stateFile())) return;
  try {
    const old = JSON.parse(fs.readFileSync(path.join(app.getPath('appData'), '.' + slug(config.name), 'state.json'), 'utf8'));
    delete old.refresh; delete old.refreshEnc; delete old.name; delete old.installedVersion;
    fs.mkdirSync(root(), { recursive: true });
    fs.writeFileSync(stateFile(), JSON.stringify(old));
  } catch {} // pas de version .exe sur ce PC
}
const gameDir = () => path.join(root(), 'game');
const runtimeDir = () => path.join(root(), 'runtime');
const stateFile = () => path.join(root(), 'state.json');
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

const send = (ch, data) => win && !win.isDestroyed() && win.webContents.send(ch, data);
const log = (m) => { console.log(m); send('log', m); };

/* ---------- état persistant (token de connexion, réglages) ---------- */
// Le jeton de connexion est chiffré avec la protection Windows (safeStorage) : il n'est jamais écrit en clair.
function readStateFile() {
  try { return JSON.parse(fs.readFileSync(stateFile(), 'utf8')); } catch { return {}; }
}
function loadState() {
  const s = readStateFile();
  // un champ « refresh » en clair vient d'une ancienne version, plus récente que la copie chiffrée : il a priorité
  if (s.refreshEnc && s.refresh === undefined) {
    try { s.refresh = safeStorage.decryptString(Buffer.from(s.refreshEnc, 'base64')); } catch {}
  }
  return s;
}
function saveState(patch) {
  const s = { ...readStateFile(), ...patch };
  if ('refresh' in patch) delete s.refreshEnc;
  if (s.refresh && safeStorage.isEncryptionAvailable()) { // couvre aussi un ancien jeton en clair
    s.refreshEnc = safeStorage.encryptString(s.refresh).toString('base64');
    delete s.refresh;
  }
  fs.mkdirSync(root(), { recursive: true });
  fs.writeFileSync(stateFile(), JSON.stringify(s, null, 2));
}

/* ---------- HTTP ---------- */
// connexions réutilisées : évite une nouvelle négociation TLS pour chacun des centaines de petits fichiers
const httpsAgent = new https.Agent({ keepAlive: true, maxSockets: 16 });
function httpGet(url, { headers = {}, redirects = 5 } = {}) {
  return new Promise((resolve, reject) => {
    https.get(url, { agent: httpsAgent, headers: { 'User-Agent': 'MonLauncher', ...headers } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects > 0) {
        res.resume();
        return resolve(httpGet(new URL(res.headers.location, url).href, { headers, redirects: redirects - 1 }));
      }
      resolve(res);
    }).on('error', reject);
  });
}

async function fetchJson(url, etag) {
  const bust = url + (url.includes('?') ? '&' : '?') + 't=' + Date.now(); // évite le cache CDN
  const res = await httpGet(bust, { headers: etag ? { 'If-None-Match': etag } : {} });
  if (res.statusCode === 304) { res.resume(); return { notModified: true }; }
  if (res.statusCode !== 200) { res.resume(); throw new Error('HTTP ' + res.statusCode + ' sur ' + url); }
  const chunks = [];
  for await (const c of res) chunks.push(c);
  return { data: JSON.parse(Buffer.concat(chunks).toString('utf8')), etag: res.headers.etag };
}

async function download(url, dest, onProgress) {
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  const tmp = dest + '.part';
  const res = await httpGet(url);
  if (res.statusCode !== 200) { res.resume(); throw new Error('HTTP ' + res.statusCode + ' : ' + url); }
  const total = Number(res.headers['content-length'] || 0);
  let got = 0;
  const out = fs.createWriteStream(tmp);
  res.on('data', (c) => { got += c.length; onProgress && onProgress(got, total); });
  await new Promise((ok, ko) => { res.pipe(out); out.on('finish', ok); out.on('error', ko); res.on('error', ko); });
  await fsp.rename(tmp, dest);
}

function hashFile(file, algo) {
  return new Promise((ok, ko) => {
    const h = crypto.createHash(algo);
    fs.createReadStream(file).on('data', (d) => h.update(d)).on('end', () => ok(h.digest('hex'))).on('error', ko);
  });
}
const sha1 = (file) => hashFile(file, 'sha1');

async function fetchText(url) {
  const res = await httpGet(url);
  if (res.statusCode !== 200) { res.resume(); throw new Error('HTTP ' + res.statusCode + ' sur ' + url); }
  const chunks = [];
  for await (const c of res) chunks.push(c);
  return Buffer.concat(chunks).toString('utf8');
}

// Télécharge puis compare à l'empreinte publiée par la source officielle ; un fichier différent est supprimé.
async function downloadVerified(url, dest, algo, expected, onProgress) {
  await download(url, dest, onProgress);
  if ((await hashFile(dest, algo)) !== String(expected).trim().toLowerCase()) {
    await fsp.rm(dest, { force: true });
    throw new Error('Fichier corrompu ou modifié (empreinte incorrecte) : ' + path.basename(dest));
  }
}

// Extraction d'un zip : fichiers et dossiers seulement (pas de liens symboliques), rien hors du dossier cible.
function extractZip(file, dir) {
  const yauzl = require('yauzl');
  return new Promise((ok, ko) => {
    yauzl.open(file, { lazyEntries: true }, (err, zip) => {
      if (err) return ko(err);
      zip.on('error', ko).on('end', ok);
      zip.on('entry', async (entry) => {
        try {
          const full = path.join(dir, entry.fileName);
          if (!full.startsWith(dir + path.sep)) throw new Error('Chemin invalide dans l’archive : ' + entry.fileName);
          if (entry.fileName.endsWith('/')) await fsp.mkdir(full, { recursive: true });
          else if (((entry.externalFileAttributes >>> 16) & 0o170000) !== 0o120000) {
            await fsp.mkdir(path.dirname(full), { recursive: true });
            const input = await new Promise((res, rej) => zip.openReadStream(entry, (e, s) => (e ? rej(e) : res(s))));
            await require('stream/promises').pipeline(input, fs.createWriteStream(full));
          }
          zip.readEntry();
        } catch (e) { zip.close(); ko(e); }
      });
      zip.readEntry();
    });
  });
}

/* ---------- Java 21 automatique (Windows) ---------- */
const javaBin = () => path.join(runtimeDir(), 'java21', 'bin', process.platform === 'win32' ? 'javaw.exe' : 'java');
const javaMissing = () => process.platform === 'win32' && !fs.existsSync(javaBin());

async function ensureJava() {
  const bin = javaBin();
  if (fs.existsSync(bin)) return bin;
  if (process.platform !== 'win32') return 'java'; // Mac/Linux : Java 21 système requis
  const zip = path.join(runtimeDir(), 'java21.zip');
  const { data } = await fetchJson('https://api.adoptium.net/v3/assets/latest/21/hotspot?architecture=x64&image_type=jre&os=windows&vendor=eclipse');
  const pkg = data[0].binary.package;
  await downloadVerified(pkg.link, zip, 'sha256', pkg.checksum,
    (g, t) => tracker.set('java', g, 'Téléchargement de Java', t));
  tracker.setLabel('Installation de Java…');
  const tmpDir = path.join(runtimeDir(), 'java21-tmp');
  await fsp.rm(tmpDir, { recursive: true, force: true });
  await extractZip(zip, tmpDir);
  const inner = (await fsp.readdir(tmpDir))[0];
  await fsp.rm(path.join(runtimeDir(), 'java21'), { recursive: true, force: true });
  await fsp.rename(path.join(tmpDir, inner), path.join(runtimeDir(), 'java21'));
  await fsp.rm(tmpDir, { recursive: true, force: true });
  await fsp.rm(zip, { force: true });
  return bin;
}

/* ---------- Manifeste & synchronisation ---------- */
async function checkManifest() {
  try {
    const r = await fetchJson(config.manifestUrl, manifestEtag);
    if (r.notModified) return false;
    const changed = !manifest || r.data.version !== manifest.version;
    manifest = r.data;
    manifestEtag = r.etag || null;
    send('manifest', publicManifest());
    if (changed) log('Pack ' + manifest.version + ' disponible');
    return changed;
  } catch (e) {
    send('offline', e.message);
    return false;
  }
}
const publicManifest = () => manifest && ({
  version: manifest.version, minecraft: manifest.minecraft, forge: manifest.forge,
  news: manifest.news || '', server: manifest.server || null, fileCount: (manifest.files || []).length,
  mods: (manifest.files || []).filter((f) => /^mods\/[^/]+\.jar$/i.test(f.path)).map((f) => ({ file: path.basename(f.path), size: f.size || 0 }))
});

// Dossiers gérés : les fichiers qui n'y figurent pas dans le manifeste sont supprimés.
const MANAGED = ['mods', 'config', 'resourcepacks', 'shaderpacks', 'kubejs', 'defaultconfigs'];

async function walk(dir) {
  const out = [];
  let entries = [];
  try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...await walk(p)); else out.push(p);
  }
  return out;
}

/* Exécute fn sur chaque élément avec au plus `limit` tâches en parallèle ; s'arrête à la première erreur. */
async function pool(items, limit, fn, onEach) {
  let next = 0, failed = null;
  const worker = async () => {
    while (!failed && next < items.length) {
      const item = items[next++];
      try { await fn(item); onEach && onEach(); } catch (e) { failed = failed || e; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  if (failed) throw failed;
}

const hashCacheFile = () => path.join(root(), 'hashcache.json');
function loadHashCache() { try { return JSON.parse(fs.readFileSync(hashCacheFile(), 'utf8')); } catch { return {}; } }
function saveHashCache(c) { fs.mkdirSync(root(), { recursive: true }); fs.writeFileSync(hashCacheFile(), JSON.stringify(c)); }

/* ---------- Progression globale (une seule barre pour toute l'installation) ---------- */
const tracker = {
  phases: {}, best: 0, samples: [], eta: null, last: 0, label: '',
  init(totals) {
    this.phases = {};
    for (const [k, t] of Object.entries(totals)) if (t > 0) this.phases[k] = { total: t, done: 0 };
    this.best = 0; this.samples = []; this.eta = null; this.last = 0; this.label = '';
  },
  setLabel(label) { this.label = label; this.emit(true); },
  // done / total en octets (ou équivalent). `total` réel remplace l'estimation quand on le connaît.
  set(key, done, label, total) {
    const p = this.phases[key];
    if (!p) return;
    if (total > 0) p.total = total;
    p.done = Math.min(done, p.total);
    if (label) this.label = label;
    this.emit();
  },
  finish(key) { const p = this.phases[key]; if (p) { p.done = p.total; this.emit(true); } },
  emit(force) {
    const now = Date.now();
    if (!force && now - this.last < 150) return; // limite le flux de messages vers l'interface
    this.last = now;
    let tot = 0, done = 0;
    for (const p of Object.values(this.phases)) { tot += p.total; done += p.done; }
    if (!tot) return send('progress', { label: this.label, pct: null, eta: null });
    this.best = Math.max(this.best, done / tot); // la barre ne recule jamais
    // temps restant : vitesse moyenne réelle sur les 20 dernières secondes, lissée
    this.samples.push({ t: now, d: done });
    while (this.samples.length > 1 && now - this.samples[0].t > 20000) this.samples.shift();
    const a = this.samples[0], b = this.samples[this.samples.length - 1];
    if (b.t - a.t >= 4000 && b.d > a.d) {
      const raw = (tot - done) / ((b.d - a.d) / (b.t - a.t)) / 1000;
      this.eta = this.eta == null ? raw : this.eta * 0.8 + raw * 0.2;
    }
    send('progress', { label: this.label, pct: this.best, eta: this.eta == null ? null : Math.round(this.eta) });
  }
};

const kindLabel = (p) => p.startsWith('mods/') ? 'des mods'
  : p.startsWith('resourcepacks/') ? 'des packs de ressources'
  : p.startsWith('shaderpacks/') ? 'des shaders' : 'des configurations';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Mise à jour du pack seule (arrière-plan) : vérification, puis téléchargement.
async function syncFiles() {
  if (syncing) return;
  const plan = await planSync();
  tracker.init({ pack: plan.bytes });
  await applySync(plan);
}

// 1re étape : supprime les fichiers obsolètes et détermine ce qu'il faut télécharger.
async function planSync() {
  syncing = true;
  try {
    send('progress', { label: 'Vérification des fichiers…', pct: null, eta: null });
    const files = manifest.files || [];
    const wanted = new Map(files.map((f) => [path.normalize(f.path), f]));
    const safe = (rel) => {
      const full = path.join(gameDir(), rel);
      if (!full.startsWith(gameDir() + path.sep)) throw new Error('Chemin invalide : ' + rel);
      return full;
    };

    // 1. suppression des fichiers obsolètes dans les dossiers gérés
    let removed = 0;
    for (const d of MANAGED) {
      for (const file of await walk(path.join(gameDir(), d))) {
        const rel = path.normalize(path.relative(gameDir(), file));
        const entry = wanted.get(rel);
        if (!entry && !/\.(part)$/.test(file)) {
          await fsp.rm(file, { force: true });
          removed++;
        }
      }
    }
    if (removed) log(removed + ' fichier(s) obsolète(s) supprimé(s)');

    // 2. téléchargement des fichiers manquants / modifiés
    // 2a. vérification rapide : un fichier dont la taille et la date n'ont pas bougé depuis la dernière
    //     vérification n'est pas relu (évite de hacher ~1 Go à chaque lancement). Le hachage se fait en parallèle.
    const cache = loadHashCache();
    const todo = [];
    await pool(files, 8, async (f) => {
      const full = safe(f.path);
      let st = null;
      try { st = await fsp.stat(full); } catch {}
      if (st && f.preserve) return;
      if (st) {
        const c = cache[f.path];
        if (c && c.size === st.size && c.mtime === st.mtimeMs && c.sha1 === f.sha1) return;
        if ((await sha1(full)) === f.sha1) { cache[f.path] = { size: st.size, mtime: st.mtimeMs, sha1: f.sha1 }; return; }
      }
      todo.push(f);
    });
    saveHashCache(cache);
    todo.sort((a, b) => a.path.localeCompare(b.path));
    return { todo, cache, bytes: todo.reduce((n, f) => n + (f.size || 0), 0) };
  } catch (e) { syncing = false; throw e; }
}

// 2e étape : téléchargement parallèle (progression globale en octets, voir `tracker`).
async function applySync({ todo, cache }) {
  try {
    const safe = (rel) => {
      const full = path.join(gameDir(), rel);
      if (!full.startsWith(gameDir() + path.sep)) throw new Error('Chemin invalide : ' + rel);
      return full;
    };
    const got = new Map();
    const inflight = new Set(); // indices des fichiers en cours : le libellé suit le plus ancien (stable)
    const sizeSoFar = () => { let n = 0; for (const v of got.values()) n += v; return n; };
    if (todo.length) log(`${todo.length} fichier(s) à télécharger`);
    await pool(todo.map((f, i) => ({ f, i })), 8, async ({ f, i }) => {
      const full = safe(f.path);
      inflight.add(i);
      try {
        await download(f.url, full, (g) => {
          got.set(f.path, g);
          tracker.set('pack', sizeSoFar(), 'Téléchargement ' + kindLabel(todo[Math.min(...inflight)].path));
        });
        if (f.sha1 && (await sha1(full)) !== f.sha1) { await fsp.rm(full, { force: true }); throw new Error('Fichier corrompu : ' + f.path); }
        const st = await fsp.stat(full);
        cache[f.path] = { size: st.size, mtime: st.mtimeMs, sha1: f.sha1 };
        got.set(f.path, f.size || st.size);
      } finally { inflight.delete(i); }
    });
    saveHashCache(cache);
    saveState({ installedVersion: manifest.version });
    tracker.finish('pack');
    send('synced', manifest.version);
  } finally { syncing = false; }
}

/* Ajoute le serveur du manifeste à la liste multijoueur (sans toucher aux autres serveurs du joueur). */
async function ensureServerEntry() {
  if (!manifest.server) return;
  const nbt = require('prismarine-nbt');
  const ip = manifest.server.port && manifest.server.port !== 25565 ? `${manifest.server.host}:${manifest.server.port}` : manifest.server.host;
  const name = manifest.server.name || config.name;
  const file = path.join(gameDir(), 'servers.dat');
  const entry = { name: { type: 'string', value: name }, ip: { type: 'string', value: ip } };
  let parsed;
  try { parsed = (await nbt.parse(await fsp.readFile(file))).parsed; } catch { parsed = null; }
  const list = parsed && parsed.value && parsed.value.servers;
  if (list && list.value && Array.isArray(list.value.value)) {
    if (list.value.value.some((s) => s.ip && s.ip.value === ip)) return; // déjà présent
    list.value.value.unshift(entry);
  } else {
    parsed = nbt.comp({ servers: nbt.list(nbt.comp([{ name: nbt.string(name), ip: nbt.string(ip) }])) });
  }
  await fsp.mkdir(gameDir(), { recursive: true });
  await fsp.writeFile(file, nbt.writeUncompressed(parsed, 'big'));
  log('Serveur ajouté à la liste : ' + name);
}

const forgeFile = () => path.join(root(), 'forge', `forge-${manifest.minecraft}-${manifest.forge}-installer.jar`);

async function ensureForgeInstaller() {
  const file = forgeFile();
  if (!fs.existsSync(file)) {
    const url = `https://maven.minecraftforge.net/net/minecraftforge/forge/${manifest.minecraft}-${manifest.forge}/forge-${manifest.minecraft}-${manifest.forge}-installer.jar`;
    const expected = await fetchText(url + '.sha1');
    await downloadVerified(url, file, 'sha1', expected, (g, t) => tracker.set('forge', g, 'Téléchargement de Forge', t));
  }
  return file;
}

/* ---------- Mises à jour en temps réel ---------- */
function startPolling() {
  clearInterval(pollTimer);
  pollTimer = setInterval(async () => {
    const changed = await checkManifest();
    // mise à jour automatique en arrière-plan tant que le jeu n'est pas lancé
    if (changed && !gameRunning && loadState().installedVersion) {
      try { await syncFiles(); } catch (e) { log('Erreur de synchro : ' + e.message); }
    } else if (changed && gameRunning) {
      send('update-pending', manifest.version); // appliquée au prochain lancement
    }
  }, (config.pollSeconds || 60) * 1000);
}

/* ---------- Mémoire (RAM) ---------- */
// Le launcher détecte la RAM du PC, recommande la valeur du modpack (plafonnée) et laisse toujours ~2 Go à Windows.
const totalRamMB = () => Math.floor(require('os').totalmem() / 1048576);
const maxAllowedRamMB = () => Math.max(2048, Math.floor((totalRamMB() - 2048) / 512) * 512);
const recommendedRamMB = () => Math.min(config.ramMaxMB, maxAllowedRamMB());
function effectiveRamMB(st = loadState()) {
  if (st.ramAuto !== false || !st.ramMB) return recommendedRamMB();
  return Math.min(maxAllowedRamMB(), Math.max(2048, Math.round(st.ramMB)));
}

/* ---------- Connexion Microsoft ---------- */
// Application Microsoft du serveur (config.azure) si elle est renseignée, sinon l'application générique de msmc.
function makeAuth() {
  const a = config.azure;
  if (a && a.clientId) return new Auth({ client_id: a.clientId, redirect: a.redirect || 'https://login.live.com/oauth20_desktop.srf', prompt: 'select_account' });
  return new Auth('select_account');
}
// Fenêtre de connexion Microsoft (remplace celle de msmc, qui ignorait les erreurs renvoyées par Microsoft
// et laissait le joueur devant une page vide). Résultat : le « code » d'autorisation, ou une erreur explicite.
async function microsoftCode(auth) {
  // Session vierge à chaque connexion : des cookies périmés ou trop gros sont une cause classique de « Bad Request » chez Microsoft.
  // (avec un délai maximum : ce nettoyage ne doit jamais pouvoir bloquer la connexion)
  try {
    const ses = require('electron').session.fromPartition('persist:msauth');
    await Promise.race([Promise.all([ses.clearStorageData(), ses.clearCache()]), new Promise((r) => setTimeout(r, 2000))]);
  } catch {}
  return new Promise((resolve, reject) => {
    const w = new BrowserWindow({
      width: 500, height: 680, resizable: false, title: 'Connexion Microsoft', autoHideMenuBar: true, parent: win || undefined, modal: !!win,
      icon: path.join(__dirname, 'build', 'icon.png'), backgroundColor: '#ffffff',
      webPreferences: { partition: 'persist:msauth', nodeIntegration: false, contextIsolation: true, sandbox: true }
    });
    w.setMenu(null);
    const wc = w.webContents;
    // Microsoft refuse parfois les navigateurs intégrés qui se présentent comme « Electron » : on envoie un user-agent Chrome normal.
    wc.setUserAgent(wc.getUserAgent().replace(/\sElectron\/\S+/i, '').replace(/\s(Moroland|moroland-launcher)\/\S+/i, ''));
    let done = false;
    const trace = []; // étapes de la connexion : serveur + chemin + code HTTP uniquement (jamais de paramètres ni de jeton)
    const note = (url, status) => { try { const u = new URL(url); trace.push(u.host + u.pathname + (status ? ' [' + status + ']' : '')); } catch {} if (trace.length > 12) trace.shift(); };
    const finish = (fn, v) => { if (done) return; done = true; if (v && typeof v === 'object') v.trace = trace.join(' > '); fn(v); try { if (!w.isDestroyed()) w.close(); } catch {} };
    const check = (url) => {
      if (!url.startsWith(auth.token.redirect)) return false;
      const q = new URL(url).searchParams, code = q.get('code');
      if (code) finish(resolve, code);
      else finish(reject, { ts: 'error.gui.oauth', oauth: q.get('error'), desc: q.get('error_description') });
      return true;
    };
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('will-redirect', (e, url) => { if (check(url)) e.preventDefault(); else note(url); });
    wc.on('will-navigate', (e, url) => { if (check(url)) e.preventDefault(); });
    wc.on('did-navigate', (_e, url, status) => {
      if (check(url)) return;
      note(url, status);
      if (status >= 400) finish(reject, { ts: 'error.gui.http', status, host: new URL(url).host }); // ex. page « Bad Request » de Microsoft
    });
    wc.on('did-fail-load', (_e, code, desc, url, isMain) => { if (isMain && code !== -3 && !url.startsWith(auth.token.redirect)) finish(reject, { ts: 'error.net', desc }); });
    w.on('closed', () => finish(reject, { ts: 'error.gui.closed' }));
    w.loadURL(auth.createLink());
  });
}

// Traduit les erreurs de msmc / Microsoft / Xbox / Mojang en phrases claires, et garde le détail technique
// (sans aucun jeton) dans le journal et dans login-errors.log pour pouvoir diagnostiquer.
async function explainAuthError(e) {
  const code = typeof e === 'string' ? e : (e && (e.ts || e.name)) || '';
  const status = e && e.response && e.response.status;
  let body = '';
  try { if (e && e.response) body = String(await e.response.text()).replace(/\s+/g, ' ').slice(0, 200); } catch {}
  const tech = [code || (e && e.message) || String(e), (status || (e && e.status)) && 'HTTP ' + (status || e.status), e && e.oauth, e && e.desc, body, e && e.trace && 'étapes : ' + e.trace, 'launcher ' + app.getVersion()].filter(Boolean).join(' | ');
  log('Connexion : détail technique : ' + tech);
  try { fs.mkdirSync(root(), { recursive: true }); fs.appendFileSync(path.join(root(), 'login-errors.log'), new Date().toISOString() + ' ' + tech + '\n'); } catch {}
  const net = (e && (e.type === 'system' || /^(ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN)$/.test(e.code || ''))) || code === 'error.net';
  const is = (p) => code === p || code.startsWith(p + '.');
  let msg;
  if (is('error.gui.closed')) msg = 'Tu as fermé la fenêtre avant la fin de la connexion.';
  else if (net) msg = 'Impossible de joindre Microsoft : vérifie ta connexion internet (ou un pare-feu / antivirus qui bloque le launcher).';
  else if (is('error.gui.http')) msg = 'Microsoft a répondu par une erreur (HTTP ' + e.status + ') pendant la connexion. Ferme le launcher, rouvre-le et réessaie. Si ça recommence, envoie le fichier login-errors.log à l\'administrateur.';
  else if (is('error.gui.oauth')) msg = 'Microsoft a refusé la connexion' + (e.desc ? ' : ' + e.desc : e.oauth ? ' (' + e.oauth + ')' : '') + '.';
  else if (is('error.auth.xsts.userNotFound')) msg = 'Ce compte Microsoft n\'a pas de profil Xbox. Connecte-toi une fois sur xbox.com pour le créer (c\'est gratuit), puis réessaie.';
  else if (is('error.auth.xsts.bannedCountry')) msg = 'Xbox Live n\'est pas disponible dans le pays associé à ce compte Microsoft.';
  else if (is('error.auth.xsts.child')) msg = 'Ce compte est un compte enfant : un adulte doit l\'ajouter à un groupe Famille Microsoft (account.microsoft.com/family) et autoriser Xbox / Minecraft.';
  else if (is('error.auth.xsts')) msg = 'Xbox n\'a pas pu valider ce compte.';
  else if (is('error.auth.minecraft.profile') || is('error.auth.minecraft.entitlements')) msg = 'Ce compte Microsoft ne possède pas Minecraft : Java Edition, ou son profil de joueur n\'a jamais été créé. Lance une fois le launcher officiel de Minecraft pour créer ton pseudo, ou vérifie l\'achat sur minecraft.net.';
  else if (is('error.auth.minecraft.login')) msg = status === 429 ? 'Trop de tentatives de connexion : attends quelques minutes puis réessaie.' : 'Mojang a refusé la connexion de ce compte' + (status ? ' (HTTP ' + status + ')' : '') + '.';
  else if (is('error.auth.microsoft')) msg = status === 429 ? 'Trop de tentatives de connexion : attends quelques minutes puis réessaie.' : 'Microsoft a refusé l\'échange de connexion' + (status ? ' (HTTP ' + status + ')' : '') + '. Réessaie dans un instant.';
  else if (is('error.auth.xboxLive')) msg = 'Xbox Live a refusé la connexion' + (status ? ' (HTTP ' + status + ')' : '') + '. Réessaie dans un instant.';
  else msg = 'Erreur inattendue pendant la connexion.';
  return msg + '  [' + (code || 'inconnu') + (status ? ' ' + status : '') + ']';
}

async function login() {
  try {
    const authManager = makeAuth();
    const xbox = await authManager.login(await microsoftCode(authManager));
    const mc = await xbox.getMinecraft();
    mcAuth = mc.mclc();
    saveState({ refresh: xbox.save(), name: mc.profile.name });
    return { name: mc.profile.name, uuid: mc.profile.id };
  } catch (e) { throw new Error(await explainAuthError(e)); }
}

async function autoLogin() {
  const { refresh } = loadState();
  if (!refresh) return null;
  try {
    const authManager = makeAuth();
    const xbox = await authManager.refresh(refresh);
    const mc = await xbox.getMinecraft();
    mcAuth = mc.mclc();
    saveState({ refresh: xbox.save(), name: mc.profile.name });
    return { name: mc.profile.name, uuid: mc.profile.id };
  } catch (e) {
    const offline = e && !e.response && (e.type === 'system' || /^(ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN)$/.test(e.code || ''));
    await explainAuthError(e);
    if (!offline) saveState({ refresh: null }); // pas de connexion internet ≠ session invalide : on garde la session
    return null;
  }
}

/* ---------- Statut Discord ---------- */
let presence = null;
function updateDiscord() {
  if (!config.discordClientId) return;
  if (inGame && loadState().discord !== false) {
    presence = presence || require('./discord')(config.discordClientId, { details: 'Modpack Moroland S2', state: 'play.moroland.fr' });
    presence.start();
  } else if (presence) presence.stop();
}

/* ---------- Temps de jeu ---------- */
// Rangé par compte Minecraft (uuid). Compté seulement pendant que le jeu tourne, et enregistré chaque minute.
let playTick = null, playTimer = null, playUuid = null;
function playTime(uuid) {
  const t = uuid && (loadState().playtime || {})[uuid];
  return { playMs: (t && t.ms) || 0, lastPlayed: (t && t.last) || null };
}
function addPlayTime() {
  if (playTick === null) return;
  const now = Date.now();
  const playMs = playTime(playUuid).playMs + Math.min(now - playTick, 90000); // le plafond ignore une mise en veille du PC
  playTick = now;
  saveState({ playtime: { ...loadState().playtime, [playUuid]: { ms: playMs, last: now } } });
  if (mcAuth && mcAuth.uuid === playUuid) send('playtime', { playMs, lastPlayed: now });
}
function startPlayTime(uuid) { stopPlayTime(); playUuid = uuid; playTick = Date.now(); playTimer = setInterval(addPlayTime, 60000); }
function stopPlayTime() { clearInterval(playTimer); addPlayTime(); playTick = null; }
app.on('before-quit', stopPlayTime);

/* ---------- Lancement ---------- */
async function play() {
  if (gameRunning) return;
  if (!mcAuth) throw new Error('Non connecté');
  if (!manifest) await checkManifest();
  if (!manifest) throw new Error('Impossible de joindre le manifeste');
  gameRunning = true;
  send('state', 'preparing');
  try {
    while (syncing) await sleep(300); // une mise à jour en arrière-plan est déjà en cours
    // On vérifie d'abord ce qui manque, pour afficher une seule barre globale (Java + pack + Forge + Minecraft).
    const plan = await planSync();
    const firstInstall = !fs.existsSync(path.join(gameDir(), 'assets', 'indexes'));
    tracker.init({
      java: javaMissing() ? 55e6 : 0,
      pack: plan.bytes,
      forge: fs.existsSync(forgeFile()) ? 0 : 5e6,
      mc: firstInstall ? 380e6 : 0 // estimation : ressources + bibliothèques de Minecraft
    });
    const java = await ensureJava();
    await applySync(plan);
    modsInfo().catch(() => {}); // prépare les logos en arrière-plan pendant que le jeu démarre
    try { await ensureServerEntry(); } catch (e) { log('Liste de serveurs non mise à jour : ' + e.message); }
    const forge = await ensureForgeInstaller();
    const st = loadState();
    const launcher = new Client();
    const opts = {
      authorization: mcAuth,
      root: gameDir(),
      javaPath: java,
      forge,
      version: { number: manifest.minecraft, type: 'release' },
      memory: { min: Math.min(config.ramMinMB, effectiveRamMB(st)) + 'M', max: effectiveRamMB(st) + 'M' },
      overrides: { detached: false }
    };
    // Réglages avancés (page Paramètres)
    if (st.resEnabled) opts.window = st.resFullscreen ? { fullscreen: true } : { width: Math.max(640, st.resW || 1280), height: Math.max(480, st.resH || 720) };
    if (st.jvmEnabled && st.jvmArgs) opts.customArgs = String(st.jvmArgs).split(/\s+/).filter((a) => a.startsWith('-'));
    const startedAt = Date.now();
    if (manifest.server && st.autoJoin !== false) opts.quickPlay = { type: 'multiplayer', identifier: `${manifest.server.host}:${manifest.server.port || 25565}` };
    // Minecraft (ressources, bibliothèques) : MCLC annonce "n fichiers sur total" par type de ressource.
    const mcParts = {};
    launcher.on('progress', (e) => {
      mcParts[e.type] = { task: e.task, total: e.total };
      let t = 0, n = 0;
      for (const p of Object.values(mcParts)) { t += p.total; n += p.task; }
      const ph = tracker.phases.mc;
      if (ph && t) tracker.set('mc', ph.total * (n / t), 'Téléchargement de Minecraft');
    });
    launcher.on('debug', (e) => {
      console.log(e);
      if (/forge/i.test(String(e))) tracker.setLabel('Installation de Forge (peut prendre une minute)…');
      else if (/Launching with arguments/i.test(String(e))) tracker.setLabel('Démarrage du jeu…');
    });
    // Rien du texte écrit par le jeu n'est envoyé à l'interface (des milliers de lignes la figeaient).
    launcher.on('data', () => {});
    let watchdog = null;
    const onEnd = (code) => {
      clearInterval(watchdog);
      if (!gameRunning) return;
      gameRunning = false; send('state', 'idle'); send('closed', code);
      inGame = false; updateDiscord(); stopPlayTime();
      try { const crash = detectCrash(code, startedAt); if (crash) send('crash', crash); } catch (e) { console.log('crash check', e); }
    };
    launcher.on('close', onEnd);
    const proc = await launcher.launch(opts);
    if (!proc) throw new Error('Le jeu n\'a pas pu démarrer (voir les logs)');
    tracker.finish('mc'); tracker.setLabel('Jeu lancé');
    send('state', 'running');
    inGame = true; updateDiscord(); startPlayTime(opts.authorization.uuid);
    // 'exit' part dès que Java se termine, même si un processus enfant (ex. lecteur vidéo d'un mod)
    // garde les flux ouverts, ce qui empêcherait 'close' d'arriver. La surveillance est un filet de sécurité.
    proc.on('exit', onEnd);
    watchdog = setInterval(() => { if (proc.exitCode !== null || proc.signalCode) onEnd(proc.exitCode); }, 2000);
  } catch (e) {
    gameRunning = false;
    syncing = false;
    send('state', 'idle');
    send('progress', { label: '', pct: 0, eta: null });
    throw e;
  }
}

/* ---------- Détection de crash ---------- */
let lastCrash = null;
function detectCrash(code, startedAt) {
  const dir = path.join(gameDir(), 'crash-reports');
  let report = null;
  try {
    const f = fs.readdirSync(dir).map((n) => path.join(dir, n)).filter((p) => p.endsWith('.txt'))
      .map((p) => ({ p, t: fs.statSync(p).mtimeMs })).sort((a, b) => b.t - a.t)[0];
    if (f && f.t >= startedAt - 5000) report = f.p;
  } catch {}
  if (!report && (code === 0 || code === null || code === undefined)) return null; // fermeture normale
  const logFile = path.join(gameDir(), 'logs', 'latest.log');
  let description = '', suspects = [];
  if (report) {
    const txt = fs.readFileSync(report, 'utf8');
    description = (txt.match(/^Description:\s*(.+)$/m) || [])[1] || '';
    const i = txt.indexOf('Suspected Mod');
    if (i >= 0) {
      // Format Forge : "<Nom> (<modid>), Version: x" suivi de lignes "Issue tracker URL: ..." etc.
      for (const l of txt.slice(i).split(/\r?\n/).slice(1, 12)) {
        if (!l.trim() || /^\s*None/i.test(l)) break;
        const m = l.trim().match(/^(.+?)\s*\(([^)]+)\)(?:,\s*Version:\s*(.+))?$/);
        if (m) suspects.push(m[1] + (m[3] ? ' ' + m[3] : ''));
      }
    }
  }
  lastCrash = { file: report || (fs.existsSync(logFile) ? logFile : null), isReport: !!report, logFile };
  return { code, description, suspects: suspects.slice(0, 3), hasReport: !!report };
}

/* ---------- Actualités (news.json publié à côté du manifeste) ---------- */
let newsFeed = null;
async function readNews() {
  newsFeed = newsFeed || require('./news')(httpGet, config.newsUrl || new URL('news.json', config.manifestUrl).href);
  const items = await newsFeed.load();
  if (items) return items;
  // pas de news.json : on reprend le petit texte du manifeste, s'il y en a un
  const old = manifest && String(manifest.news || '').trim();
  return old ? [{ titre: 'Moroland', categorie: 'Annonce', date: '', resume: old.slice(0, 300), texte: old, image: '', lien: '' }] : [];
}

/* ---------- Statut du serveur (liste de serveurs Minecraft) ---------- */
async function serverStatus() {
  if (!manifest || !manifest.server) return { online: false };
  const util = require('minecraft-server-util');
  try {
    const r = await util.status(manifest.server.host, manifest.server.port || 25565, { timeout: 4000 });
    // seuls de vrais pseudos sont gardés : certains serveurs mettent du texte libre dans cette liste
    const names = (r.players.sample || []).map((p) => p.name).filter((n) => /^\w{2,16}$/.test(n)).slice(0, 12);
    return { online: true, players: r.players.online, max: r.players.max, ping: Math.round(r.roundTripLatency), names, host: manifest.server.host };
  } catch { return { online: false, host: manifest.server.host }; }
}

/* ---------- Infos des mods : nom, description, logo (lus dans chaque .jar installé) ---------- */
// Lit seulement les entrées demandées d'une archive (sans la charger entière : certains mods font 200 Mo).
function zipRead(file, pick, maxBytes = 3e6) {
  return new Promise((resolve) => {
    const yauzl = require('yauzl');
    const out = {};
    yauzl.open(file, { lazyEntries: true, autoClose: true }, (err, zip) => {
      if (err) return resolve(out);
      zip.on('error', () => resolve(out));
      zip.on('end', () => resolve(out));
      zip.on('close', () => resolve(out));
      zip.on('entry', (e) => {
        if (!pick(e.fileName) || e.uncompressedSize > maxBytes) return zip.readEntry();
        zip.openReadStream(e, (err2, rs) => {
          if (err2) return zip.readEntry();
          const ch = [];
          rs.on('data', (c) => ch.push(c));
          rs.on('end', () => { out[e.fileName] = Buffer.concat(ch); zip.readEntry(); });
          rs.on('error', () => zip.readEntry());
        });
      });
      zip.readEntry();
    });
  });
}

const tomlGrab = (txt, key) => {
  const m = new RegExp(key + "\\s*=\\s*(?:'''([\\s\\S]*?)'''|\"([^\"]*)\"|'([^']*)')").exec(txt || '');
  return m ? (m[1] ?? m[2] ?? m[3]) : null;
};

async function readModMeta(jar) {
  const files = await zipRead(jar, (n) => n === 'META-INF/mods.toml' || n === 'META-INF/neoforge.mods.toml' || n === 'fabric.mod.json');
  let name = null, version = null, desc = null, authors = null, logo = null;
  const toml = files['META-INF/mods.toml'] || files['META-INF/neoforge.mods.toml'];
  if (toml) {
    const t = toml.toString('utf8');
    const i = t.indexOf('[[mods]]');
    const next = i >= 0 ? t.indexOf('[[', i + 8) : -1;
    const blk = i >= 0 ? t.slice(i, next > 0 ? next : undefined) : t;
    name = tomlGrab(blk, 'displayName'); version = tomlGrab(blk, 'version'); desc = tomlGrab(blk, 'description');
    authors = tomlGrab(blk, 'authors') || tomlGrab(t, 'authors'); logo = tomlGrab(blk, 'logoFile') || tomlGrab(t, 'logoFile');
  } else if (files['fabric.mod.json']) {
    try {
      const j = JSON.parse(files['fabric.mod.json'].toString('utf8'));
      name = j.name; version = j.version; desc = j.description;
      authors = (j.authors || []).map((a) => (typeof a === 'string' ? a : a.name)).join(', ');
      logo = typeof j.icon === 'string' ? j.icon : j.icon && Object.values(j.icon).pop();
    } catch {}
  }
  let icon = null;
  if (logo) {
    const want = String(logo).replace(/^\/+/, '');
    const got = await zipRead(jar, (n) => n === want);
    const buf = got[want];
    if (buf) {
      try {
        let img = nativeImage.createFromBuffer(buf);
        if (!img.isEmpty()) {
          const { width, height } = img.getSize(), k = 96 / Math.max(width, height);
          if (k < 1) img = img.resize({ width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)), quality: 'good' });
          icon = img.toPNG();
        }
      } catch {}
    }
  }
  const clean = (s) => (s == null ? null : String(s).trim() || null);
  return { name: clean(name), version: clean(version) && !String(version).includes('${') ? clean(version) : null,
           desc: clean(desc) && clean(desc).replace(/\s+/g, ' ').slice(0, 160), authors: clean(authors), icon };
}

// Résultats gardés en cache (par fichier + taille) : seuls les nouveaux ou modifiés sont relus.
async function modsInfo() {
  if (!manifest) return [];
  const dir = path.join(root(), 'modinfo'), metaFile = path.join(dir, 'meta.json');
  fs.mkdirSync(dir, { recursive: true });
  let cache = {}; try { cache = JSON.parse(fs.readFileSync(metaFile, 'utf8')); } catch {}
  const mods = manifest.mods || (manifest.files || []).filter((f) => /^mods\/[^/]+\.jar$/i.test(f.path)).map((f) => ({ file: path.basename(f.path), size: f.size }));
  let dirty = false;
  await pool(mods, 4, async (m) => {
    const jar = path.join(gameDir(), 'mods', m.file);
    let st; try { st = await fsp.stat(jar); } catch { return; } // pas encore installé
    const key = m.file + '|' + st.size;
    if (cache[key]) return;
    const meta = await readModMeta(jar);
    const iconFile = meta.icon ? crypto.createHash('sha1').update(key).digest('hex') + '.png' : null;
    if (iconFile) fs.writeFileSync(path.join(dir, iconFile), meta.icon);
    cache[key] = { name: meta.name, version: meta.version, desc: meta.desc, authors: meta.authors, icon: iconFile };
    dirty = true;
  });
  if (dirty) fs.writeFileSync(metaFile, JSON.stringify(cache));
  const result = [];
  for (const m of mods) {
    const e = Object.entries(cache).find(([k]) => k.startsWith(m.file + '|'));
    if (!e) continue;
    const v = e[1]; let icon = null;
    if (v.icon) { try { icon = 'data:image/png;base64,' + fs.readFileSync(path.join(dir, v.icon)).toString('base64'); } catch {} }
    result.push({ file: m.file, name: v.name, version: v.version, desc: v.desc, authors: v.authors, icon });
  }
  return result;
}

/* ---------- Skins (API officielle Mojang, avec le jeton Minecraft du joueur) ---------- */
const MC_API = 'https://api.minecraftservices.com';

function mcRequest(method, urlPath, { json, multipart } = {}) {
  return new Promise((resolve, reject) => {
    let body = null;
    const headers = { 'User-Agent': 'MonLauncher', Authorization: 'Bearer ' + mcAuth.access_token };
    if (json !== undefined) { body = Buffer.from(JSON.stringify(json)); headers['Content-Type'] = 'application/json'; }
    if (multipart) { body = multipart.body; headers['Content-Type'] = 'multipart/form-data; boundary=' + multipart.boundary; }
    if (body) headers['Content-Length'] = body.length;
    const req = https.request(MC_API + urlPath, { method, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let data = null; try { data = text ? JSON.parse(text) : null; } catch {}
        resolve({ status: res.statusCode, data, text });
      });
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}
// Si le jeton a expiré (401), on se reconnecte silencieusement une fois puis on réessaie.
async function mcCall(method, p, opts) {
  if (!mcAuth) throw new Error('Non connecté');
  let r = await mcRequest(method, p, opts);
  if (r.status === 401 && (await autoLogin())) r = await mcRequest(method, p, opts);
  return r;
}
const mcError = (r) => r.status === 429 ? 'Trop de demandes : réessaie dans une minute.'
  : (r.data && (r.data.errorMessage || r.data.error)) || 'Erreur Mojang (' + r.status + ')';

// Les textures ne sont lues que depuis textures.minecraft.net, et renvoyées à l'interface en "data URL".
async function textureDataUrl(url) {
  if (!url) return null;
  url = url.replace(/^http:/, 'https:');
  if (!/^https:\/\/textures\.minecraft\.net\//.test(url)) return null;
  const res = await httpGet(url);
  if (res.statusCode !== 200) { res.resume(); return null; }
  const chunks = []; for await (const c of res) chunks.push(c);
  return 'data:image/png;base64,' + Buffer.concat(chunks).toString('base64');
}

function parseSkinPng(dataUrl) {
  const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl || '');
  if (!m) throw new Error('Le fichier doit être une image PNG.');
  const buf = Buffer.from(m[1], 'base64');
  if (buf.length < 33 || buf.readUInt32BE(0) !== 0x89504e47) throw new Error('Image PNG invalide.');
  const w = buf.readUInt32BE(16), h = buf.readUInt32BE(20);
  if (w !== 64 || (h !== 64 && h !== 32)) throw new Error(`Taille ${w}×${h} invalide : un skin doit faire 64×64 pixels.`);
  if (buf.length > 1024 * 1024) throw new Error('Fichier trop lourd.');
  return buf;
}

function skinMultipart(variant, png) {
  const boundary = '----moroland' + crypto.randomBytes(8).toString('hex');
  const head = `--${boundary}\r\nContent-Disposition: form-data; name="variant"\r\n\r\n${variant}\r\n`
    + `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="skin.png"\r\nContent-Type: image/png\r\n\r\n`;
  return { boundary, body: Buffer.concat([Buffer.from(head), png, Buffer.from(`\r\n--${boundary}--\r\n`)]) };
}

async function skinProfile() {
  const r = await mcCall('GET', '/minecraft/profile');
  if (r.status !== 200) throw new Error(mcError(r));
  const p = r.data;
  const skin = (p.skins || []).find((s) => s.state === 'ACTIVE');
  const capes = await Promise.all((p.capes || []).map(async (c) => ({
    id: c.id, alias: c.alias, active: c.state === 'ACTIVE', image: await textureDataUrl(c.url)
  })));
  return {
    name: p.name,
    skin: skin ? { variant: String(skin.variant || '').toLowerCase() === 'slim' ? 'slim' : 'classic', image: await textureDataUrl(skin.url) } : null,
    capes
  };
}

async function skinUpload(dataUrl, variant) {
  const png = parseSkinPng(dataUrl);
  const r = await mcCall('POST', '/minecraft/profile/skins', { multipart: skinMultipart(variant === 'slim' ? 'slim' : 'classic', png) });
  if (r.status !== 200) throw new Error(mcError(r));
  return skinProfile();
}

async function setCape(capeId) {
  const r = capeId ? await mcCall('PUT', '/minecraft/profile/capes/active', { json: { capeId } })
                    : await mcCall('DELETE', '/minecraft/profile/capes/active');
  if (r.status !== 200) throw new Error(mcError(r));
  return skinProfile();
}

// Favoris : fichiers PNG gardés sur le PC du joueur (jamais envoyés ailleurs que sur son compte, sur demande).
const skinsDir = () => path.join(root(), 'skins');
const skinsIndex = () => path.join(skinsDir(), 'index.json');
const readFavs = () => { try { return JSON.parse(fs.readFileSync(skinsIndex(), 'utf8')); } catch { return []; } };
const writeFavs = (l) => { fs.mkdirSync(skinsDir(), { recursive: true }); fs.writeFileSync(skinsIndex(), JSON.stringify(l, null, 2)); };
const favsWithImages = () => readFavs().map((f) => {
  let image = null;
  try { image = 'data:image/png;base64,' + fs.readFileSync(path.join(skinsDir(), f.id + '.png')).toString('base64'); } catch {}
  return { id: f.id, name: f.name, variant: f.variant, image };
}).filter((f) => f.image);

/* ---------- Fenêtre / IPC ---------- */
// Écran de démarrage : affiché tout de suite, remplacé par la fenêtre principale quand l'interface est prête.
let splash = null, splashShownAt = 0;
function createSplash() {
  splash = new BrowserWindow({
    width: 340, height: 400, frame: false, resizable: false, maximizable: false, fullscreenable: false, show: false,
    backgroundColor: '#09090d', title: config.name, icon: path.join(__dirname, 'build', 'icon.png')
  });
  splash.once('ready-to-show', () => { if (splash) { splash.show(); splashShownAt = Date.now(); } });
  splash.on('closed', () => { splash = null; if (win && !win.isDestroyed() && !win.isVisible()) app.quit(); });
  splash.loadFile(path.join(__dirname, 'renderer', 'splash.html'));
}
function reveal() {
  if (!win || win.isDestroyed() || win.isVisible()) return;
  win.show();
  if (splash) splash.destroy();
  splash = null;
}
// au moins 1,5 s d'écran de démarrage, pour éviter un simple clignotement
ipcMain.on('ui-ready', () => setTimeout(reveal, Math.max(0, 1500 - (Date.now() - (splashShownAt || Date.now())))));

function createWindow() {
  win = new BrowserWindow({
    show: false, width: 1120, height: 700, minWidth: 980, minHeight: 620, backgroundColor: '#09090d',
    title: config.name, icon: path.join(__dirname, 'build', 'icon.png'),
    // barre de titre personnalisée : seuls les boutons Windows (réduire, agrandir, fermer) restent, aux couleurs du launcher
    titleBarStyle: 'hidden', titleBarOverlay: { color: '#09090d', symbolColor: '#cfc4ee', height: 38 },
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false }
  });
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  setTimeout(reveal, 20000); // filet de sécurité (connexion très lente)
}

const wrap = (fn) => async (...a) => { try { return { ok: true, data: await fn(...a) }; } catch (e) { return { ok: false, error: e.message }; } };

ipcMain.handle('init', wrap(async () => {
  const st = loadState();
  await checkManifest();
  startPolling();
  setTimeout(() => modsInfo().catch(() => {}), 4000); // met en cache les logos des mods déjà installés
  const user = await autoLogin();
  return { name: config.name, version: app.getVersion(), launcherUpdate: updateInfo, user, manifest: publicManifest(), installed: st.installedVersion || null,
           ram: { totalMB: totalRamMB(), maxMB: maxAllowedRamMB(), recommendedMB: recommendedRamMB(), auto: st.ramAuto !== false, mb: effectiveRamMB(st) },
           playtime: playTime(user && mcAuth && mcAuth.uuid),
           autoJoin: st.autoJoin !== false, discord: st.discord !== false,
           res: { enabled: !!st.resEnabled, w: st.resW || 1280, h: st.resH || 720, fullscreen: !!st.resFullscreen },
           jvm: { enabled: !!st.jvmEnabled, args: st.jvmArgs || '' },
           links: config.links || {}, site: config.site || '',
           about: { os: `${require('os').version()} (${require('os').release()})`, source: config.source || '' } };
}));
ipcMain.handle('server-status', wrap(serverStatus));
ipcMain.handle('news', wrap(readNews));
ipcMain.handle('mods-info', wrap(modsInfo));
ipcMain.handle('skin-profile', wrap(skinProfile));
ipcMain.handle('skin-upload', wrap((_e, a) => skinUpload(a.image, a.variant)));
ipcMain.handle('skin-cape', wrap((_e, id) => setCape(id)));
ipcMain.handle('skin-favs', wrap(async () => favsWithImages()));
ipcMain.handle('skin-fav-add', wrap(async (_e, a) => {
  const png = parseSkinPng(a.image);
  const id = crypto.randomBytes(6).toString('hex');
  fs.mkdirSync(skinsDir(), { recursive: true });
  fs.writeFileSync(path.join(skinsDir(), id + '.png'), png);
  const list = readFavs();
  list.unshift({ id, name: String(a.name || 'Skin').slice(0, 32), variant: a.variant === 'slim' ? 'slim' : 'classic' });
  writeFavs(list);
  return favsWithImages();
}));
ipcMain.handle('skin-fav-remove', wrap(async (_e, id) => {
  if (!/^[0-9a-f]{12}$/.test(String(id))) throw new Error('Identifiant invalide');
  fs.rmSync(path.join(skinsDir(), id + '.png'), { force: true });
  writeFavs(readFavs().filter((f) => f.id !== id));
  return favsWithImages();
}));
ipcMain.handle('open-url', wrap(async (_e, url) => {
  // seuls les liens https vers le site/Discord déclarés dans launcher.config.json sont autorisés
  const allowed = [config.site, config.source, ...Object.values(config.links || {}), ...(newsFeed ? newsFeed.links() : [])].filter(Boolean);
  if (!allowed.includes(url)) throw new Error('Lien non autorisé');
  await shell.openExternal(url);
}));
ipcMain.handle('open-crash', wrap(async () => { if (lastCrash && lastCrash.file) shell.showItemInFolder(lastCrash.file); }));
ipcMain.handle('copy-crash', wrap(async () => {
  if (!lastCrash || !lastCrash.file) throw new Error('Aucun rapport');
  let txt = fs.readFileSync(lastCrash.file, 'utf8');
  if (!lastCrash.isReport) txt = txt.split(/\r?\n/).slice(-300).join('\n'); // fin du journal si pas de rapport
  require('electron').clipboard.writeText(txt);
}));
ipcMain.handle('login', wrap(async () => {
  const user = await login();
  send('playtime', playTime(mcAuth && mcAuth.uuid)); // temps de jeu du compte qui vient de se connecter
  return user;
}));
ipcMain.handle('logout', wrap(async () => { mcAuth = null; saveState({ refresh: null, name: null }); }));
ipcMain.handle('play', wrap(play));
ipcMain.handle('settings', wrap(async (_e, s) => { saveState(s); if (s && 'discord' in s) updateDiscord(); }));
// « Réparer » : revérifie CHAQUE fichier du pack (sans se fier au cache) et retélécharge ce qui manque ou est abîmé.
ipcMain.handle('repair', wrap(async () => {
  if (gameRunning) throw new Error('Ferme le jeu avant de réparer.');
  if (syncing) throw new Error('Une mise à jour est déjà en cours, réessaie dans un instant.');
  if (!manifest) await checkManifest();
  if (!manifest) throw new Error('Impossible de joindre le manifeste (pas de connexion ?).');
  log('Réparation : vérification complète des fichiers…');
  fs.rmSync(hashCacheFile(), { force: true });
  const plan = await planSync();
  tracker.init({ pack: plan.bytes });
  await applySync(plan);
  log(plan.todo.length ? `Réparation terminée : ${plan.todo.length} fichier(s) restauré(s).` : 'Réparation terminée : tous les fichiers étaient intacts.');
  return { fixed: plan.todo.length };
}));
ipcMain.handle('open-folder', wrap(async () => { fs.mkdirSync(gameDir(), { recursive: true }); shell.openPath(gameDir()); }));

/* ---------- Mise à jour du launcher lui-même (electron-updater, fichiers servis par une Release GitHub) ---------- */
// Le bouton « METTRE À JOUR LE LAUNCHER » apparaît dès qu'une nouvelle version est détectée (au démarrage, sans attendre) ;
// le téléchargement ne commence qu'au clic du joueur, puis le launcher redémarre tout seul. Jamais pendant une partie.
let updateInfo = null; // { state: 'available' | 'downloading' | 'ready', version, pct } — gardé ici pour l'interface qui s'ouvre après
let checkForUpdate = null; // défini seulement dans l'application installée
ipcMain.handle('launcher-update-check', wrap(async () => {
  if (process.windowsStore) return { status: 'store' };
  if (!checkForUpdate) return { status: 'dev' };
  if (!updateInfo) await checkForUpdate();
  return updateInfo ? { status: 'available', version: updateInfo.version } : { status: 'latest' };
}));
const pushUpdate = (u) => { updateInfo = u; send('launcher-update', u); };
function setupAutoUpdate() {
  if (!app.isPackaged || !config.updateUrl || process.windowsStore) return; // le Store met lui-même à jour // seulement dans l'application installée
  let autoUpdater;
  try { ({ autoUpdater } = require('electron-updater')); } catch (e) { return log('Mise à jour du launcher indisponible : ' + e.message); }
  autoUpdater.setFeedURL({ provider: 'generic', url: config.updateUrl });
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.logger = null;
  autoUpdater.on('update-available', (i) => { if (!updateInfo) { pushUpdate({ state: 'available', version: i.version }); log('Nouvelle version du launcher disponible : ' + i.version); } });
  autoUpdater.on('download-progress', (p) => pushUpdate({ state: 'downloading', version: updateInfo && updateInfo.version, pct: Math.round(p.percent) }));
  autoUpdater.on('update-downloaded', (i) => { pushUpdate({ state: 'ready', version: i.version }); setImmediate(() => autoUpdater.quitAndInstall(false, true)); });
  autoUpdater.on('error', () => { if (updateInfo && updateInfo.state === 'downloading') pushUpdate({ state: 'available', version: updateInfo.version }); }); // échec : le joueur peut réessayer
  checkForUpdate = () => autoUpdater.checkForUpdates();
  const check = () => { if (!updateInfo || updateInfo.state === 'available') autoUpdater.checkForUpdates().catch(() => {}); };
  setTimeout(check, 1500);
  setInterval(check, 30 * 60 * 1000);
  ipcMain.handle('launcher-update-install', wrap(async () => {
    if (gameRunning) throw new Error('Ferme d\'abord le jeu.');
    if (!updateInfo) throw new Error('Aucune mise à jour disponible.');
    if (updateInfo.state !== 'available') return; // déjà en cours
    pushUpdate({ state: 'downloading', version: updateInfo.version, pct: 0 });
    autoUpdater.downloadUpdate().catch((e) => { log('Téléchargement de la mise à jour impossible : ' + e.message); pushUpdate({ state: 'available', version: updateInfo.version }); });
  }));
}

// Une seule fenêtre du launcher à la fois.
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { const w = splash || win; if (w) { if (w.isMinimized()) w.restore(); w.focus(); } });
  app.whenReady().then(() => { importExeSettings(); createSplash(); createWindow(); setupAutoUpdate(); });
}
app.on('window-all-closed', () => app.quit());
