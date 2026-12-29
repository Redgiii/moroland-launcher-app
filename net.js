/*
 * Téléchargements : une connexion muette est abandonnée, un fichier incomplet est refusé,
 * et chaque fichier est retenté avant d'échouer.
 */
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const http = require('http');
const https = require('https');
const { pipeline } = require('stream/promises');

const settings = { idleMs: 30000, tries: 3, waitMs: 1500 };
// connexions réutilisées : évite une nouvelle négociation TLS pour chacun des centaines de petits fichiers
const agents = { 'https:': new https.Agent({ keepAlive: true, maxSockets: 16 }), 'http:': new http.Agent({ keepAlive: true }) };

function httpGet(url, { headers = {}, redirects = 5 } = {}) {
  return new Promise((resolve, reject) => {
    const { protocol } = new URL(url);
    let res = null;
    const req = (protocol === 'http:' ? http : https).get(url, { agent: agents[protocol], headers: { 'User-Agent': 'MonLauncher', ...headers } }, (r) => {
      res = r;
      if (r.statusCode >= 300 && r.statusCode < 400 && r.headers.location && redirects > 0) {
        r.resume();
        return resolve(httpGet(new URL(r.headers.location, url).href, { headers, redirects: redirects - 1 }));
      }
      resolve(r);
    });
    req.on('error', reject);
    req.setTimeout(settings.idleMs, () => {
      const e = Object.assign(new Error('Aucune réponse : ' + url), { code: 'ETIMEDOUT' });
      if (res) res.destroy(e);
      req.destroy(e);
    });
  });
}

async function attempt(url, tmp, onProgress) {
  const res = await httpGet(url);
  if (res.statusCode !== 200) { res.resume(); throw Object.assign(new Error('HTTP ' + res.statusCode + ' : ' + url), { status: res.statusCode }); }
  const total = Number(res.headers['content-length'] || 0);
  let got = 0;
  res.on('data', (c) => { got += c.length; onProgress && onProgress(got, total); });
  await pipeline(res, fs.createWriteStream(tmp));
  if (total && got < total) throw Object.assign(new Error('Téléchargement incomplet : ' + url), { code: 'ECONNRESET' });
}

async function download(url, dest, onProgress) {
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  const tmp = dest + '.part';
  for (let i = 1; ; i++) {
    try { await attempt(url, tmp, onProgress); break; }
    catch (e) {
      // inutile de réessayer : disque plein, fichier bloqué, ou adresse qui n'existe pas
      if (i >= settings.tries || ['ENOSPC', 'EPERM', 'EACCES'].includes(e.code) || e.status === 404) throw e;
      await new Promise((r) => setTimeout(r, settings.waitMs * i));
    }
  }
  await rename(tmp, dest);
}

// L'antivirus retient parfois un fichier tout juste écrit : on insiste quelques secondes.
async function rename(from, to) {
  await fsp.chmod(to, 0o666).catch(() => {}); // cible en lecture seule
  for (let i = 1; ; i++) {
    try { return await fsp.rename(from, to); }
    catch (e) {
      if (i >= 10 || !['EPERM', 'EACCES', 'EBUSY'].includes(e.code)) throw e;
      await new Promise((r) => setTimeout(r, 500));
    }
  }
}

// Message clair pour le joueur.
function friendlyError(e) {
  const code = (e && e.code) || '';
  if (code === 'ENOSPC') return 'Espace disque insuffisant : libère de la place puis réessaie.';
  if (['EPERM', 'EACCES', 'EBUSY'].includes(code)) return 'Un fichier du jeu est bloqué (jeu encore ouvert ou antivirus). Ferme-le puis réessaie.';
  if (/^(ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENETUNREACH|ERR_STREAM_PREMATURE_CLOSE)$/.test(code)) return 'Téléchargement interrompu : vérifie ta connexion internet puis réessaie.';
  return (e && e.message) || String(e);
}

module.exports = { httpGet, download, rename, friendlyError, settings };
