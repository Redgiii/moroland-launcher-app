const $ = (id) => document.getElementById(id);
let user = null, state = 'idle', manifest = null, site = '';

/* ---------- utilitaires ---------- */
const MAX_LOG_LINES = 80;
const logLines = [];
const log = (m) => {
  logLines.push(m); if (logLines.length > MAX_LOG_LINES) logLines.shift();
  const l = $('log'); l.textContent = logLines.join('\n'); l.scrollTop = l.scrollHeight;
};
const badge = (text, cls) => { const b = $('syncbadge'); b.textContent = text; b.className = 'badge ' + (cls || ''); };
function formatEta(s) {
  if (s < 45) return 'moins d\'une minute restante';
  const min = Math.round(s / 60);
  if (min < 60) return 'environ ' + min + ' min restantes';
  return 'environ ' + Math.floor(min / 60) + ' h ' + String(min % 60).padStart(2, '0') + ' min restantes';
}
const fmtMB = (b) => (b >= 1048576 ? (b / 1048576).toFixed(1).replace('.', ',') + ' Mo' : Math.max(1, Math.round(b / 1024)) + ' Ko');

/* ---------- écrans & navigation ---------- */
function showScreen(name) { $('login').classList.toggle('hidden', name !== 'login'); $('app').classList.toggle('hidden', name !== 'app'); }
function showPage(p) {
  document.querySelectorAll('.page').forEach((s) => s.classList.toggle('hidden', s.id !== 'page-' + p));
  document.querySelectorAll('.nav').forEach((b) => b.classList.toggle('active', b.dataset.page === p));
  $('accountmenu').classList.add('hidden');
  if (typeof sk !== 'undefined' && sk.viewer) sk.viewer.renderPaused = p !== 'skins'; // pas de rendu 3D en arrière-plan
  if (p === 'skins') onSkinsOpen();
  if (p === 'mods') loadModInfo();
}
document.querySelectorAll('.nav').forEach((b) => { b.onclick = () => showPage(b.dataset.page); });

// Avatar = visage du skin (case 8,8 de la texture) + calque de chapeau (40,8), agrandis sans lissage.
function drawHead(skinDataUrl) {
  if (!skinDataUrl) return;
  const img = new Image();
  img.onload = () => {
    const c = $('avatarhead'), g = c.getContext('2d');
    g.imageSmoothingEnabled = false; g.clearRect(0, 0, 8, 8);
    g.drawImage(img, 8, 8, 8, 8, 0, 0, 8, 8);
    g.drawImage(img, 40, 8, 8, 8, 0, 0, 8, 8);
    c.classList.remove('hidden'); $('avatarletter').classList.add('hidden');
    try { localStorage.setItem('head:' + (user && user.name), skinDataUrl); } catch {}
  };
  img.src = skinDataUrl;
}
async function refreshAvatar() {
  const gen = sk.gen;
  const r = await window.api.skinProfile();
  if (gen === sk.gen && r.ok && r.data.skin && r.data.skin.image) drawHead(r.data.skin.image);
}

function setUser(u) {
  user = u;
  if (!u) { showScreen('login'); $('avatarhead').classList.add('hidden'); $('avatarletter').classList.remove('hidden'); return; }
  $('greetname').textContent = u.name; $('avatarletter').textContent = u.name.charAt(0).toUpperCase(); $('accountname').textContent = u.name;
  showScreen('app'); renderButton();
  let cached = null; try { cached = localStorage.getItem('head:' + u.name); } catch {}
  if (cached) drawHead(cached);   // affichage immédiat avec le dernier skin connu…
  refreshAvatar();                // …puis mise à jour avec le skin actuel du compte
}

/* ---------- connexion ---------- */
$('btn-login').onclick = async () => {
  const b = $('btn-login'); b.disabled = true; $('loginerr').classList.add('hidden');
  const r = await window.api.login();
  b.disabled = false;
  if (!r.ok) { $('loginerr').textContent = 'Connexion impossible : ' + r.error; $('loginerr').classList.remove('hidden'); return; }
  setUser(r.data);
};
$('btn-site').onclick = () => site && window.api.openUrl(site);
$('avatar').onclick = (e) => {
  e.stopPropagation();
  // même visage que le bouton du compte (ou l'initiale si le skin n'est pas chargé)
  const head = $('avatarhead'), face = $('accface'), g = face.getContext('2d');
  const hasHead = !head.classList.contains('hidden');
  face.classList.toggle('hidden', !hasHead); $('accletter').classList.toggle('hidden', hasHead);
  g.clearRect(0, 0, 8, 8); if (hasHead) g.drawImage(head, 0, 0);
  $('accletter').textContent = $('avatarletter').textContent;
  $('accountmenu').classList.toggle('hidden');
};
document.addEventListener('click', (e) => { if (!$('accountmenu').contains(e.target)) $('accountmenu').classList.add('hidden'); });
$('logout').onclick = async () => { await window.api.logout(); $('accountmenu').classList.add('hidden'); resetSkins(); showPage('home'); setUser(null); };

/* ---------- accueil ---------- */
// Quand une nouvelle version du launcher est prête, le gros bouton devient « METTRE À JOUR LE LAUNCHER » (à la place de JOUER).
let launcherUpdate = null; // { state: 'available' | 'downloading' | 'ready', version, pct }
function renderButton() {
  const b = $('play');
  const upd = launcherUpdate && state === 'idle';
  const busy = upd && launcherUpdate.state !== 'available'; // téléchargement / installation en cours
  b.dataset.state = state === 'preparing' || state === 'running' ? state : busy ? 'preparing' : upd ? 'update' : 'idle';
  if (state === 'preparing') { b.textContent = 'PRÉPARATION…'; b.disabled = true; }
  else if (state === 'running') { b.textContent = 'JEU EN COURS'; b.disabled = true; }
  else if (busy) { b.textContent = launcherUpdate.state === 'ready' ? 'INSTALLATION…' : 'MISE À JOUR… ' + (launcherUpdate.pct || 0) + ' %'; b.disabled = true; }
  else if (upd) { b.textContent = 'METTRE À JOUR LE LAUNCHER'; b.title = 'Nouvelle version ' + launcherUpdate.version + ' : le launcher va redémarrer'; b.disabled = false; }
  else { b.textContent = 'JOUER'; b.title = ''; b.disabled = !user || !manifest; }
}
$('play').onclick = async () => {
  if (launcherUpdate && state === 'idle') {
    if (launcherUpdate.state !== 'available') return;
    const r = await window.api.installLauncherUpdate();
    if (!r.ok) window.alert(r.error);
    return;
  }
  $('banner').classList.add('hidden');
  const r = await window.api.play();
  if (!r.ok) {
    log('Erreur : ' + r.error);
    const banner = $('banner'); banner.textContent = 'Lancement impossible. ' + r.error; banner.classList.remove('hidden');
  }
};

function renderManifest(m) {
  if (!m) return;
  manifest = m;
  $('pmc').textContent = m.minecraft; $('pforge').textContent = m.forge; $('pcount').textContent = (m.mods || []).length;
  packBadge();
  renderMods(); renderButton(); renderAbout();
}

// La barre n'apparaît que pendant une installation / préparation, puis disparaît.
let hideTimer = null;
function showProgress() { clearTimeout(hideTimer); $('progress').classList.remove('hidden'); }
function hideProgress(delay = 0) {
  clearTimeout(hideTimer);
  hideTimer = setTimeout(() => { if (state !== 'preparing') $('progress').classList.add('hidden'); }, delay);
}

window.api.onLog(log);
window.api.onManifest(renderManifest);
window.api.onState((s) => {
  state = s; renderButton();
  if (s === 'preparing') showProgress(); else hideProgress(s === 'running' ? 1500 : 0);
});
window.api.onSynced((v) => { installed = v; modInfoLoaded = false; packBadge(); renderAbout(); hideProgress(1500); });
window.api.onOffline(() => badge('Hors ligne', 'off'));
window.api.onUpdatePending((v) => {
  const b = $('banner'); b.textContent = 'Nouvelle version ' + v + ' disponible : relance le jeu pour l\'appliquer.';
  b.classList.remove('hidden'); badge('Mise à jour en attente', 'warn');
});
window.api.onClosed((c) => log('Jeu fermé (code ' + c + ')'));
// Mise à jour du launcher lui-même : téléchargée en arrière-plan, installée seulement quand le joueur clique.
window.api.onLauncherUpdate((u) => { launcherUpdate = u || null; renderButton(); renderAbout(); });
window.api.onProgress(({ label, pct, eta }) => {
  if (label) showProgress(); else if (state !== 'preparing') hideProgress();
  $('barfill').parentElement.classList.toggle('indeterminate', pct == null && !!label);
  $('barfill').style.width = pct == null ? '' : Math.round(pct * 100) + '%';
  const parts = [];
  if (label) parts.push(label);
  if (pct != null && label) parts.push(Math.round(pct * 100) + ' %');
  if (eta != null && pct != null && pct < 1) parts.push(formatEta(eta));
  $('barlabel').textContent = parts.join(' · ') || ' ';
});

/* ---------- serveur ---------- */
async function refreshServer() {
  const r = await window.api.serverStatus();
  const s = r.ok ? r.data : { online: false };
  $('srvdot').className = 'dot ' + (s.online ? 'on' : 'off');
  const ping = s.online && s.ping >= 0 ? s.ping : null;
  $('tbplayers').textContent = s.online ? s.players + ' en ligne' + (ping == null ? '' : ' · ' + ping + ' ms') : 'Serveur hors ligne';
}
setInterval(refreshServer, 30000);

/* ---------- actualités ---------- */
let newsItems = [], newsAll = false, newsOpen = null;
const fmtDate = (d) => (d ? new Date(d + 'T12:00:00').toLocaleDateString('fr-FR', { day: '2-digit', month: 'long', year: 'numeric' }) : '');
const newsKind = (c) => (/jour|patch|version/i.test(c) ? 'maj' : /v[ée]nement|event/i.test(c) ? 'event' : 'annonce');
function el(tag, cls, content) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (content) e.textContent = content;
  return e;
}
function newsCard(n) {
  const card = el('article', 'news-card');
  const art = el('div', 'news-art ' + newsKind(n.categorie));
  if (n.image) { const img = el('img'); img.src = n.image; img.alt = ''; art.appendChild(img); }
  art.appendChild(el('span', 'news-tag', n.categorie));
  const body = el('div', 'news-body');
  if (n.date) body.appendChild(el('span', 'news-date', fmtDate(n.date)));
  body.append(el('h4', '', n.titre), el('p', '', n.resume));
  const more = el('button', 'btn-small news-read', 'Lire la suite →');
  more.onclick = () => openNews(n);
  body.appendChild(more);
  card.append(art, body);
  return card;
}
function renderNews() {
  const box = $('newslist'); box.textContent = '';
  if (!newsItems.length) box.appendChild(el('p', 'card news-empty muted', 'Aucune actualité pour le moment.'));
  for (const n of newsAll ? newsItems : newsItems.slice(0, 3)) box.appendChild(newsCard(n));
  $('news-more').classList.toggle('hidden', newsItems.length <= 3);
  $('news-more').textContent = newsAll ? 'Voir moins' : 'Voir plus ›';
}
function openNews(n) {
  newsOpen = n;
  $('nm-img').classList.toggle('hidden', !n.image); if (n.image) $('nm-img').src = n.image;
  $('nm-tag').textContent = n.categorie; $('nm-date').textContent = fmtDate(n.date);
  $('nm-title').textContent = n.titre; $('nm-text').textContent = n.texte;
  $('nm-link').classList.toggle('hidden', !n.lien);
  $('modal-news').classList.remove('hidden'); document.querySelector('.newsmodal').scrollTop = 0;
}
const closeNews = () => $('modal-news').classList.add('hidden');
$('nm-close').onclick = closeNews;
$('nm-link').onclick = () => newsOpen && newsOpen.lien && window.api.openUrl(newsOpen.lien);
$('modal-news').onclick = (e) => { if (e.target === $('modal-news')) closeNews(); };
document.addEventListener('keydown', (e) => { if (e.key !== 'Escape') return;
  closeNews(); closeSkinModal(); $('modal-crash').classList.add('hidden');
});
$('news-more').onclick = () => { newsAll = !newsAll; renderNews(); };
let newsSeen = '';
async function refreshNews() {
  const r = await window.api.news();
  if (!r.ok) return;
  const seen = JSON.stringify(r.data);
  if (seen === newsSeen && $('newslist').childElementCount) return; // rien de neuf : on ne redessine pas
  newsSeen = seen; newsItems = r.data; renderNews();
}
setInterval(refreshNews, 5 * 60 * 1000);

// petit secret : le Warden parle quand on clique dessus, la bulle repart toute seule
let bubbleTimer = null;
$('mascot').onclick = () => {
  clearTimeout(bubbleTimer);
  const hidden = $('bubble').classList.toggle('hidden');
  if (!hidden) bubbleTimer = setTimeout(() => $('bubble').classList.add('hidden'), 4000);
};
/* ---------- mods ---------- */
function splitModName(file) {
  const base = file.replace(/\.jar$/i, '');
  const m = base.match(/^(.*?)[-_+ ]+((?:v?\d|mc\d|forge|neoforge|fabric|1\.20).*)$/i);
  const name = (m ? m[1] : base).replace(/[_]+/g, ' ').trim();
  return { name: name || base, version: m ? m[2] : '' };
}
// Infos lues dans les .jar installés (vrai nom, description, logo) : { fichier -> infos }
const modInfo = {};
let modInfoLoading = false, modInfoLoaded = false;

function renderMods() {
  if (!manifest) return;
  const q = $('modsearch').value.trim().toLowerCase();
  const all = manifest.mods.map((m) => {
    const fallback = splitModName(m.file), info = modInfo[m.file] || {};
    return { ...m, name: info.name || fallback.name, version: info.version || fallback.version, desc: info.desc || '', authors: info.authors || '', icon: info.icon || null };
  }).sort((a, b) => a.name.localeCompare(b.name));
  const list = q ? all.filter((m) => (m.name + ' ' + m.file + ' ' + m.desc + ' ' + m.authors).toLowerCase().includes(q)) : all;
  $('modcount').textContent = all.length;
  const box = $('modlist'); box.textContent = '';
  if (!list.length) { const d = document.createElement('div'); d.className = 'empty'; d.textContent = 'Aucun mod trouvé.'; box.appendChild(d); return; }
  const frag = document.createDocumentFragment();
  for (const m of list) {
    const row = document.createElement('div'); row.className = 'mod'; row.title = m.desc || m.file;
    const ico = document.createElement('div'); ico.className = 'mod-ico';
    if (m.icon) { const im = document.createElement('img'); im.src = m.icon; im.alt = ''; ico.classList.add('has-img'); ico.appendChild(im); }
    else ico.textContent = m.name.charAt(0).toUpperCase();
    const nm = document.createElement('div'); nm.className = 'mod-name';
    const b = document.createElement('b'); b.textContent = m.name;
    const v = document.createElement('span'); v.textContent = m.desc || m.authors || m.file;
    nm.append(b, v);
    const meta = document.createElement('div'); meta.className = 'mod-size';
    meta.textContent = (m.version ? 'v' + String(m.version).replace(/^v/i, '') + ' · ' : '') + fmtMB(m.size);
    row.append(ico, nm, meta); frag.appendChild(row);
  }
  box.appendChild(frag);
}
$('modsearch').oninput = renderMods;

async function loadModInfo() {
  if (modInfoLoading || modInfoLoaded) return;
  modInfoLoading = true; $('modhint').textContent = 'Chargement des logos…';
  const r = await window.api.modsInfo();
  modInfoLoading = false;
  if (r.ok && r.data.length) { for (const i of r.data) modInfo[i.file] = i; modInfoLoaded = true; renderMods(); }
  $('modhint').textContent = '';
}

/* ---------- RAM ---------- */
const ram = { totalGB: 0, minGB: 2, maxGB: 2, recGB: 2, auto: true, gb: 2 };
const fmtGB = (g) => (Number.isInteger(g) ? g : g.toFixed(1).replace('.', ',')) + ' Go';
const clampGB = (g) => Math.min(ram.maxGB, Math.max(ram.minGB, Math.round(g * 2) / 2));
function renderRam() {
  const gb = ram.auto ? ram.recGB : ram.gb;
  $('ramauto').checked = ram.auto;
  for (const id of ['ramslider', 'ramnum']) $(id).disabled = ram.auto;
  $('ramslider').value = gb; $('ramnum').value = gb;
  $('ramval').textContent = fmtGB(gb) + (ram.auto ? ' (auto)' : '');
  let hint = 'Ton PC a ' + fmtGB(ram.totalGB) + ' de RAM. Recommandé : ' + fmtGB(ram.recGB) + '.';
  if (!ram.auto && gb < 4) hint = 'Attention : sous 4 Go, ce modpack risque de lagger ou de planter.';
  else if (!ram.auto && gb < ram.recGB) hint = 'En dessous du recommandé (' + fmtGB(ram.recGB) + ') : des ralentissements sont possibles.';
  else if (!ram.auto && gb >= ram.maxGB && ram.maxGB > ram.recGB) hint = 'Maximum pour ton PC : il reste ~2 Go pour Windows.';
  else if (!ram.auto && gb > ram.recGB + 4) hint = 'Plus que nécessaire : ça n\'améliore pas les performances, et peut même les réduire.';
  $('ramhint').textContent = hint;
}
function buildTicks() {
  const t = $('ticks'); t.textContent = '';
  const span = ram.maxGB - ram.minGB || 1, step = ram.maxGB > 16 ? 4 : 2;
  for (let g = ram.minGB; g <= ram.maxGB; g += step) {
    const s = document.createElement('span'); s.textContent = g; s.style.left = ((g - ram.minGB) / span * 100) + '%'; t.appendChild(s);
  }
}
const saveRam = () => window.api.settings({ ramAuto: ram.auto, ramMB: Math.round(ram.gb * 1024) });
$('ramauto').onchange = (e) => { ram.auto = e.target.checked; if (!ram.auto) ram.gb = clampGB(ram.recGB); renderRam(); saveRam(); };
$('ramslider').oninput = (e) => { ram.gb = clampGB(Number(e.target.value)); renderRam(); };
$('ramslider').onchange = saveRam;
$('ramnum').onchange = (e) => { const v = Number(e.target.value); ram.gb = clampGB(isFinite(v) ? v : ram.recGB); renderRam(); saveRam(); };

/* ---------- autres réglages ---------- */
function renderRes() { for (const id of ['resw', 'resh', 'resfull']) $(id).disabled = !$('resenabled').checked; $('resw').disabled ||= $('resfull').checked; $('resh').disabled ||= $('resfull').checked; }
const saveRes = () => window.api.settings({ resEnabled: $('resenabled').checked, resW: Number($('resw').value) || 1280, resH: Number($('resh').value) || 720, resFullscreen: $('resfull').checked });
for (const id of ['resenabled', 'resfull']) $(id).onchange = () => { renderRes(); saveRes(); };
for (const id of ['resw', 'resh']) $(id).onchange = saveRes;
const saveJvm = () => window.api.settings({ jvmEnabled: $('jvmenabled').checked, jvmArgs: $('jvmargs').value.trim() });
$('jvmenabled').onchange = () => { $('jvmargs').disabled = !$('jvmenabled').checked; saveJvm(); };
$('jvmargs').onchange = saveJvm;
$('autojoin').onchange = (e) => window.api.settings({ autoJoin: e.target.checked });
$('discord').onchange = (e) => window.api.settings({ discord: e.target.checked });
$('folder').onclick = () => window.api.openFolder();
$('repair').onclick = async () => {
  const b = $('repair'); b.disabled = true; b.textContent = 'Vérification…';
  const r = await window.api.repair();
  b.disabled = false;
  const msg = r.ok ? (r.data.fixed ? r.data.fixed + ' fichier(s) réparé(s) ✓' : 'Tout est en ordre ✓') : r.error;
  b.textContent = r.ok ? msg : 'Échec';
  if (!r.ok) { window.alert(msg); } else badge(msg, 'ok');
  setTimeout(() => { b.textContent = 'Réparer'; }, 4000);
};

/* ---------- fenêtre de crash ---------- */
window.api.onCrash((c) => {
  $('crash-desc').textContent = c.description
    ? c.description
    : 'Le jeu s\'est fermé de façon inattendue (code ' + c.code + ').';
  const box = $('crash-mods'); box.textContent = '';
  for (const s of c.suspects || []) { const d = document.createElement('div'); d.textContent = s; box.appendChild(d); }
  $('crash-cause').classList.toggle('hidden', !(c.suspects && c.suspects.length));
  $('crash-copy').textContent = c.hasReport ? 'Copier le rapport' : 'Copier le journal';
  $('crash-open').textContent = c.hasReport ? 'Ouvrir le rapport' : 'Ouvrir le journal';
  $('modal-crash').classList.remove('hidden');
});
$('crash-close').onclick = () => $('modal-crash').classList.add('hidden');
$('crash-relaunch').onclick = () => { $('modal-crash').classList.add('hidden'); showPage('home'); $('play').click(); };
$('crash-open').onclick = () => window.api.openCrash();
$('crash-copy').onclick = async () => {
  const r = await window.api.copyCrash();
  $('crash-copy').textContent = r.ok ? 'Copié ✓' : 'Copie impossible';
  const label = $('crash-open').textContent.endsWith('journal') ? 'Copier le journal' : 'Copier le rapport';
  setTimeout(() => { $('crash-copy').textContent = label; }, 1800);
};

/* ---------- Skins ---------- */
const sk = { viewer: null, viewerFailed: false, profile: null, favs: [], loaded: false, walking: false, pending: null, currentImg: null, pendingSkin: null, pendingCape: undefined };
const loadImg = (src) => new Promise((ok, ko) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => ko(new Error('Image illisible')); i.src = src; });
function skinMsg(text, cls) {
  const m = $('skinmsg'); m.textContent = text || ''; m.className = 'small ' + (cls || 'muted');
  if (text && cls === 'ok') setTimeout(() => { if (m.textContent === text) m.textContent = ''; }, 3500);
}

// Rendu 2D de face d'un skin (miniatures des favoris et aperçu de la fenêtre).
function drawSkinFront(canvas, img, slim, s) {
  const legacy = img.height === 32, aw = slim ? 3 : 4;
  canvas.width = 16 * s; canvas.height = 32 * s;
  const c = canvas.getContext('2d'); c.imageSmoothingEnabled = false;
  const part = (sx, sy, sw, sh, dx, dy, flip) => {
    c.save();
    if (flip) { c.translate((dx + sw) * s, dy * s); c.scale(-1, 1); c.drawImage(img, sx, sy, sw, sh, 0, 0, sw * s, sh * s); }
    else c.drawImage(img, sx, sy, sw, sh, dx * s, dy * s, sw * s, sh * s);
    c.restore();
  };
  part(8, 8, 8, 8, 4, 0); part(20, 20, 8, 12, 4, 8);
  part(44, 20, aw, 12, 4 - aw, 8);
  legacy ? part(44, 20, aw, 12, 12, 8, true) : part(36, 52, aw, 12, 12, 8);
  part(4, 20, 4, 12, 4, 20);
  legacy ? part(4, 20, 4, 12, 8, 20, true) : part(20, 52, 4, 12, 8, 20);
  part(40, 8, 8, 8, 4, 0); // couche du chapeau
  if (!legacy) { part(20, 36, 8, 12, 4, 8); part(44, 36, aw, 12, 4 - aw, 8); part(52, 52, aw, 12, 12, 8); part(4, 36, 4, 12, 4, 20); part(4, 52, 4, 12, 8, 20); }
}

function ensureViewer() {
  if (sk.viewer || sk.viewerFailed) return;
  try {
    const v = new skinview3d.SkinViewer({ canvas: $('skincanvas'), width: 300, height: 420 });
    v.controls.enableZoom = false; v.zoom = 0.85; v.fov = 40;
    v.autoRotate = true; v.autoRotateSpeed = 0.45;
    v.animation = new skinview3d.IdleAnimation();
    sk.viewer = v;
  } catch (e) { sk.viewerFailed = true; log('Aperçu 3D indisponible : ' + e.message); }
}
async function showInViewer(image, variant, cape) {
  ensureViewer();
  if (sk.viewer) {
    await sk.viewer.loadSkin(image, { model: variant === 'slim' ? 'slim' : 'default' });
    await sk.viewer.loadCape(cape || null);
  } else { // secours si le 3D (WebGL) n'est pas disponible : rendu à plat
    try { drawSkinFront($('skincanvas'), await loadImg(image), variant === 'slim', 12); } catch {}
  }
}

async function onSkinsOpen() {
  ensureViewer();
  if (sk.viewer) sk.viewer.renderPaused = false;
  if (sk.loaded) return;
  skinMsg('');
  $('page-skins').classList.add('loading');
  const gen = sk.gen;
  try {
    const [p, f] = await Promise.all([window.api.skinProfile(), window.api.skinFavs()]);
    if (gen !== sk.gen) return;
    if (!p.ok) { skinMsg(p.error, 'bad'); return; }
    sk.profile = p.data; sk.favs = f.ok ? f.data : []; sk.loaded = true;
    await renderSkinProfile(); renderCapes(); renderFavs();
    await new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok))); // le personnage 3D est dessiné avant qu'on montre la page
  } finally { $('page-skins').classList.remove('loading'); }
}
async function renderSkinProfile() {
  const s = sk.profile.skin, cape = sk.profile.capes.find((c) => c.active);
  if (s && s.image) { sk.currentImg = s.image; drawHead(s.image); await showInViewer(s.image, s.variant, cape ? cape.image : null); }
}

// Rien n'est envoyé à Mojang tant que le joueur n'a pas cliqué sur « Enregistrer » : on garde des changements "en attente".
const activeCapeId = () => { const c = ((sk.profile && sk.profile.capes) || []).find((x) => x.active); return c ? c.id : null; };
const selectedCapeId = () => (sk.pendingCape !== undefined ? sk.pendingCape : activeCapeId());
const hasPending = () => !!sk.pendingSkin || sk.pendingCape !== undefined;
function updateSaveBar() { $('savebar').classList.toggle('hidden', !hasPending()); }
// Déconnexion : rien du compte précédent ne doit pouvoir être enregistré sur le suivant.
function resetSkins() {
  sk.gen = (sk.gen || 0) + 1; // les réponses encore attendues pour l'ancien compte seront ignorées
  closeSkinModal();
  for (const id of ['capelist', 'favlist']) $(id).replaceChildren();
  skinMsg('');
  $('sv-save').disabled = false; $('sv-cancel').disabled = false;
  sk.loaded = false; sk.profile = sk.currentImg = sk.pending = sk.pendingSkin = null; sk.pendingCape = undefined; sk.favs = [];
  updateSaveBar();
}
async function previewPending() {
  if (!sk.profile) return skinMsg('Profil Minecraft indisponible pour le moment, réessaie dans quelques minutes.', 'bad');
  const s = sk.pendingSkin || sk.profile.skin;
  const cape = sk.profile.capes.find((c) => c.id === selectedCapeId());
  if (s && s.image) await showInViewer(s.image, s.variant, cape ? cape.image : null);
}

async function renderCapes() {
  const box = $('capelist'); box.textContent = '';
  const mk = (id, label) => {
    const b = document.createElement('button'); b.className = 'capetile' + (selectedCapeId() === id ? ' active' : ''); b.title = label;
    b.onclick = () => { sk.pendingCape = id === activeCapeId() ? undefined : id; renderCapes(); previewPending(); updateSaveBar(); };
    box.appendChild(b); return b;
  };
  const none = mk(null, 'Aucune cape'); none.textContent = 'Aucune';
  for (const c of sk.profile.capes) {
    const b = mk(c.id, c.alias || 'Cape');
    if (!c.image) { b.textContent = c.alias || '?'; continue; }
    try {
      const img = await loadImg(c.image), k = img.width / 64;
      const cv = document.createElement('canvas'); cv.width = 40; cv.height = 64;
      const ctx = cv.getContext('2d'); ctx.imageSmoothingEnabled = false;
      ctx.drawImage(img, 1 * k, 1 * k, 10 * k, 16 * k, 0, 0, 40, 64);
      b.appendChild(cv);
    } catch { b.textContent = c.alias || '?'; }
  }
}

async function renderFavs() {
  const box = $('favlist'); box.textContent = '';
  if (!sk.favs.length) {
    const d = document.createElement('div'); d.className = 'favempty';
    d.textContent = 'Aucun favori pour le moment. Importe un skin, puis « Ajouter aux favoris ».'; box.appendChild(d); return;
  }
  for (const f of sk.favs) {
    const b = document.createElement('button'); b.className = 'favcard'; b.title = f.name;
    const star = document.createElement('span'); star.className = 'star'; star.textContent = '★';
    const nm = document.createElement('span'); nm.className = 'favname'; nm.textContent = f.name;
    const cv = document.createElement('canvas');
    b.append(cv, star, nm); box.appendChild(b);
    b.onclick = () => openSkinModal({ image: f.image, name: f.name, variant: f.variant, favId: f.id });
    loadImg(f.image).then((img) => drawSkinFront(cv, img, f.variant === 'slim', 5)).catch(() => {});
  }
}

/* import : glisser-déposer ou parcourir */
async function handleSkinFile(file) {
  if (!file) return;
  if (file.type !== 'image/png') return skinMsg('Le fichier doit être une image PNG.', 'bad');
  if (file.size > 1024 * 1024) return skinMsg('Fichier trop lourd.', 'bad');
  const dataUrl = await new Promise((ok, ko) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = ko; r.readAsDataURL(file); });
  let img; try { img = await loadImg(dataUrl); } catch { return skinMsg('Image illisible.', 'bad'); }
  if (img.width !== 64 || (img.height !== 64 && img.height !== 32)) return skinMsg('Taille ' + img.width + '×' + img.height + ' invalide : un skin doit faire 64×64 pixels.', 'bad');
  openSkinModal({ image: dataUrl, name: file.name.replace(/\.png$/i, '').slice(0, 32), variant: (sk.profile && sk.profile.skin && sk.profile.skin.variant) || 'classic' });
}
const dz = $('dropzone');
dz.onclick = () => $('skinfile').click();
dz.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') $('skinfile').click(); };
dz.ondragover = (e) => { e.preventDefault(); dz.classList.add('over'); };
dz.ondragleave = () => dz.classList.remove('over');
dz.ondrop = (e) => { e.preventDefault(); dz.classList.remove('over'); handleSkinFile(e.dataTransfer.files[0]); };
$('skinfile').onchange = (e) => { handleSkinFile(e.target.files[0]); e.target.value = ''; };
// éviter que le navigateur n'ouvre un fichier déposé ailleurs dans la fenêtre
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', (e) => e.preventDefault());

/* fenêtre : aperçu, nom, modèle, actions */
const selVariant = () => document.querySelector('input[name="skin-model"]:checked').value;
async function redrawPrev() { try { drawSkinFront($('skinprev'), await loadImg(sk.pending.image), selVariant() === 'slim', 10); } catch {} }
function openSkinModal(p) {
  sk.pending = p;
  $('skin-name').value = p.name; $('skin-name').readOnly = !!p.favId;
  document.querySelector('input[name="skin-model"][value="' + (p.variant === 'slim' ? 'slim' : 'classic') + '"]').checked = true;
  for (const r of document.querySelectorAll('input[name="skin-model"]')) r.disabled = !!p.favId;
  $('skin-save').classList.toggle('hidden', !!p.favId); $('skin-remove').classList.toggle('hidden', !p.favId);
  for (const id of ['skin-apply', 'skin-hint']) $(id).classList.toggle('hidden', !!p.fromCurrent); // le skin actuel est déjà sur le compte
  $('skin-err').classList.add('hidden'); setSkinBusy(false);
  redrawPrev(); $('modal-skin').classList.remove('hidden');
}
const closeSkinModal = () => $('modal-skin').classList.add('hidden');
function setSkinBusy(b) { for (const id of ['skin-apply', 'skin-save', 'skin-remove']) $(id).disabled = b; $('skin-apply').textContent = 'Utiliser ce skin'; }
function skinErr(t) { const e = $('skin-err'); e.textContent = t; e.classList.remove('hidden'); }
for (const r of document.querySelectorAll('input[name="skin-model"]')) r.onchange = redrawPrev;
$('skin-close').onclick = closeSkinModal;
// « Utiliser ce skin » = simple aperçu ; l'envoi à Mojang ne se fait que via le bouton « Enregistrer » de la page.
$('skin-apply').onclick = async () => {
  sk.pendingSkin = { image: sk.pending.image, variant: selVariant() };
  closeSkinModal(); await previewPending(); updateSaveBar();
  skinMsg('Aperçu seulement : clique sur « Enregistrer » pour l\'appliquer.', '');
};
$('sv-cancel').onclick = async () => {
  sk.pendingSkin = null; sk.pendingCape = undefined; updateSaveBar(); renderCapes(); await renderSkinProfile(); skinMsg('');
};
$('sv-save').onclick = async () => {
  const save = $('sv-save'), cancel = $('sv-cancel');
  save.disabled = cancel.disabled = true; save.textContent = 'Enregistrement…';
  let err = null;
  const gen = sk.gen;
  if (sk.pendingSkin) {
    const r = await window.api.skinUpload(sk.pendingSkin);
    if (gen !== sk.gen) { save.textContent = 'Enregistrer'; return; }
    if (r.ok) { sk.profile = r.data; sk.pendingSkin = null; } else err = r.error;
  }
  if (!err && sk.pendingCape !== undefined) {
    const r = await window.api.skinCape(sk.pendingCape);
    if (gen !== sk.gen) { save.textContent = 'Enregistrer'; return; }
    if (r.ok) { sk.profile = r.data; sk.pendingCape = undefined; } else err = r.error;
  }
  save.disabled = cancel.disabled = false; save.textContent = 'Enregistrer';
  renderCapes(); updateSaveBar();
  await (hasPending() ? previewPending() : renderSkinProfile());
  if (err) skinMsg(err, 'bad'); else skinMsg('Enregistré sur ton compte ✓', 'ok');
};
$('skin-save').onclick = async () => {
  setSkinBusy(true);
  const r = await window.api.skinFavAdd({ image: sk.pending.image, name: $('skin-name').value.trim() || 'Skin', variant: selVariant() });
  setSkinBusy(false);
  if (!r.ok) return skinErr(r.error);
  sk.favs = r.data; closeSkinModal(); renderFavs(); skinMsg('Ajouté aux favoris ✓', 'ok');
};
$('skin-remove').onclick = async () => {
  setSkinBusy(true);
  const r = await window.api.skinFavRemove(sk.pending.favId);
  setSkinBusy(false);
  if (!r.ok) return skinErr(r.error);
  sk.favs = r.data; closeSkinModal(); renderFavs(); skinMsg('Retiré des favoris', 'ok');
};
$('sk-fav').onclick = () => {
  const s = sk.profile && sk.profile.skin;
  if (!s || !s.image) return skinMsg('Skin actuel introuvable.', 'bad');
  openSkinModal({ image: s.image, name: 'Mon skin', variant: s.variant, fromCurrent: true });
};
$('sk-anim').onclick = () => {
  if (!sk.viewer) return;
  sk.walking = !sk.walking;
  sk.viewer.animation = sk.walking ? new skinview3d.WalkingAnimation() : new skinview3d.IdleAnimation();
};
$('sk-download').onclick = () => {
  if (!sk.currentImg) return;
  const a = document.createElement('a'); a.href = sk.currentImg; a.download = 'skin.png'; a.click();
};

/* ---------- à propos ---------- */
let about = null, installed = null, played = { playMs: 0, lastPlayed: null };
function formatPlayTime(ms) {
  const min = Math.floor(ms / 60000), h = Math.floor(min / 60);
  if (!min) return ms ? 'moins d\'une minute' : 'aucune partie';
  return h ? h + ' h ' + String(min % 60).padStart(2, '0') : min + ' min';
}
function renderPlayTime(p) {
  played = p;
  $('playtime').textContent = $('ab-playtime').textContent = formatPlayTime(p.playMs);
  $('ab-lastplayed').textContent = p.lastPlayed ? new Date(p.lastPlayed).toLocaleDateString('fr-FR') : '—';
}
window.api.onPlaytime(renderPlayTime);
const packState = () => !installed ? 'Pas encore installé' : installed === manifest.version ? 'À jour' : 'Mise à jour disponible';
function packBadge() {
  const s = packState();
  badge(s === 'À jour' ? 'Pack à jour' : s === 'Pas encore installé' ? 'Pack à installer' : s, s === 'À jour' ? 'ok' : 'warn');
}
function renderAbout() {
  if (!about) return;
  const set = (id, v) => { $(id).textContent = v || '—'; };
  set('ab-version', about.version);
  set('ab-update', launcherUpdate ? 'Nouvelle version ' + launcherUpdate.version + ' : bouton sur la page d\'accueil.' : 'Version installée sur ce PC.');
  if (manifest) {
    set('ab-pack', manifest.version); set('ab-packstate', packState()); set('ab-files', String(manifest.fileCount));
    set('ab-mc', manifest.minecraft); set('ab-forge', manifest.forge);
    const s = manifest.server;
    set('ab-server', s && s.host + (s.port && s.port !== 25565 ? ':' + s.port : ''));
  }
  set('ab-java', '21'); set('ab-os', about.os);
  set('ab-ramtotal', ram.totalGB + ' Go');
  const go = (v) => v.toLocaleString('fr-FR', { maximumFractionDigits: 1 }) + ' Go';
  set('ab-ram', ram.auto ? go(ram.recGB) + ' (auto)' : go(ram.gb));
}
document.querySelector('.nav[data-page="about"]').addEventListener('click', renderAbout);
$('ab-site').onclick = () => site && window.api.openUrl(site);
$('ab-source').onclick = () => about && window.api.openUrl(about.source);
$('ab-copy').onclick = async () => {
  const lines = [...document.querySelectorAll('.about-list > div')].map((r) => r.firstElementChild.textContent + ' : ' + r.lastElementChild.textContent);
  await navigator.clipboard.writeText(['Moroland Launcher ' + about.version, ...lines].join('\n'));
  $('ab-copy').textContent = 'Copié !';
  setTimeout(() => { $('ab-copy').textContent = 'Copier les informations'; }, 1500);
};
$('ab-check').onclick = async () => {
  $('ab-check').disabled = true; $('ab-update').textContent = 'Recherche…';
  const r = await window.api.checkUpdate();
  $('ab-check').disabled = false;
  const s = r.ok ? r.data : { status: 'error' };
  $('ab-update').textContent = s.status === 'available' ? 'Nouvelle version ' + s.version + ' : bouton sur la page d\'accueil.'
    : s.status === 'latest' ? 'Tu as la dernière version.'
    : s.status === 'store' ? 'Les mises à jour arrivent par le Microsoft Store.'
    : s.status === 'dev' ? 'Recherche disponible seulement dans le launcher installé.'
    : 'Recherche impossible (pas de connexion ?).';
};

/* ---------- démarrage ---------- */
(async () => {
  const r = await window.api.init();
  if (!r.ok) { showScreen('login'); $('loginerr').textContent = 'Erreur de démarrage : ' + r.error; $('loginerr').classList.remove('hidden'); window.api.ready(); return; }
  const d = r.data;
  site = d.site; about = d.about; about.version = d.version; installed = d.installed; launcherUpdate = d.launcherUpdate || null; // mise à jour déjà détectée avant l'ouverture de l'interface
  document.title = d.name; $('tbname').textContent = d.name; $('loginname').textContent = d.name;
  if (!site) $('btn-site').classList.add('hidden');
  Object.assign(ram, {
    totalGB: Math.round(d.ram.totalMB / 1024 * 2) / 2, maxGB: d.ram.maxMB / 1024, recGB: d.ram.recommendedMB / 1024,
    auto: d.ram.auto, gb: d.ram.mb / 1024
  });
  $('ramslider').min = $('ramnum').min = ram.minGB; $('ramslider').max = $('ramnum').max = ram.maxGB;
  buildTicks(); renderRam();
  $('autojoin').checked = d.autoJoin;
  $('discord').checked = d.discord;
  $('resenabled').checked = d.res.enabled; $('resw').value = d.res.w; $('resh').value = d.res.h; $('resfull').checked = d.res.fullscreen; renderRes();
  $('jvmenabled').checked = d.jvm.enabled; $('jvmargs').value = d.jvm.args; $('jvmargs').disabled = !d.jvm.enabled;
  renderManifest(d.manifest);
  renderPlayTime(d.playtime);
  if (!d.manifest) badge('Manifeste injoignable', 'off');
  setUser(d.user);
  if (!d.user && d.loginError) { $('loginerr').textContent = d.loginError; $('loginerr').classList.remove('hidden'); }
  refreshServer();
  refreshNews();
  window.api.ready();
})();
