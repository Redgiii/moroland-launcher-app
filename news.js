// Fil d'actualité : lu dans news.json (à côté du manifeste du pack), modifiable sans republier le launcher.
// Les images sont téléchargées ici et passées en data: à l'interface, qui n'a ainsi aucun accès direct à Internet.
const MAX_ITEMS = 12, MAX_JSON = 200 * 1024, MAX_IMAGE = 3 * 1024 * 1024;

const imageType = (b) => (b.length < 12 ? null
  : b.readUInt32BE(0) === 0x89504e47 ? 'image/png'
  : b.readUInt16BE(0) === 0xffd8 ? 'image/jpeg'
  : b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP' ? 'image/webp'
  : null);

const text = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

function httpsUrl(v, base) {
  if (typeof v !== 'string' || !v.trim()) return '';
  try { const u = new URL(v.trim(), base); return u.protocol === 'https:' ? u.href : ''; } catch { return ''; }
}

// Accepte un tableau, ou { "actus": [...] } ; les entrées sans titre sont ignorées, les plus récentes passent devant.
function parseNews(data, base) {
  const list = Array.isArray(data) ? data : (data && Array.isArray(data.actus) ? data.actus : []);
  return list.map((n) => {
    n = n || {};
    const resume = text(n.resume, 300), texte = text(n.texte, 4000);
    return {
      titre: text(n.titre, 90), categorie: text(n.categorie, 24) || 'Annonce',
      date: /^\d{4}-\d{2}-\d{2}$/.test(n.date) ? n.date : '',
      resume: resume || texte.slice(0, 160), texte: texte || resume,
      image: httpsUrl(n.image, base), lien: httpsUrl(n.lien, base)
    };
  }).filter((n) => n.titre).sort((a, b) => b.date.localeCompare(a.date)).slice(0, MAX_ITEMS);
}

module.exports = function createNews(httpGet, url) {
  const images = new Map(); // adresse -> data:
  let items = [];

  async function body(address, max) {
    const res = await httpGet(address);
    if (res.statusCode !== 200) { res.resume(); throw new Error('HTTP ' + res.statusCode); }
    const chunks = [];
    let size = 0;
    for await (const c of res) {
      size += c.length;
      if (size > max) { res.destroy(); throw new Error('Fichier trop gros'); }
      chunks.push(c);
    }
    return Buffer.concat(chunks);
  }

  async function image(address) {
    if (!address) return '';
    if (images.has(address)) return images.get(address);
    try {
      const b = await body(address, MAX_IMAGE), type = imageType(b);
      const data = type ? `data:${type};base64,${b.toString('base64')}` : '';
      images.set(address, data);
      return data;
    } catch { return ''; } // réessayée au prochain passage
  }

  return {
    // Renvoie la liste à afficher, ou null si news.json n'existe pas ou est illisible (l'ancienne liste est gardée).
    async load() {
      try {
        const bust = url + (url.includes('?') ? '&' : '?') + 't=' + Date.now(); // évite le cache CDN
        const raw = JSON.parse((await body(bust, MAX_JSON)).toString('utf8').replace(/^﻿/, ''));
        const parsed = parseNews(raw, url);
        items = await Promise.all(parsed.map(async (n) => ({ ...n, image: await image(n.image) })));
        return items;
      } catch { return null; }
    },
    links: () => items.map((n) => n.lien).filter(Boolean)
  };
};
module.exports.parseNews = parseNews;
