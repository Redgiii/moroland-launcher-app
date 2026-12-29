#!/usr/bin/env node
/**
 * Prépare la publication d'un modpack à partir d'une instance CurseForge (ou d'un dossier équivalent).
 *
 *   node tools/build-manifest.js <instance> --pages-url <url> --release-url <url> --stage <dossier> [options]
 *
 *   <instance>     dossier de l'instance (contient mods/, config/ ...)
 *   --pages-url    URL publique du dossier "pack" sur GitHub Pages
 *                  ex. https://PSEUDO.github.io/REPO/pack
 *   --release-url  URL de base des assets d'une Release GitHub
 *                  ex. https://github.com/PSEUDO/REPO/releases/download/mods
 *   --stage        dossier de sortie (copie à pousser sur GitHub) :
 *                    <stage>/manifest.json
 *                    <stage>/pack/...            -> à pousser dans le dépôt (Pages)
 *                    <stage>/release-assets/*.jar -> à envoyer dans la Release (gros fichiers)
 *   --version, --forge (47.4.28), --host (play.moroland.fr), --port, --news
 *
 * Les .jar des mods vont dans la Release (limite Pages : 100 Mo/fichier, 1 Go total).
 * Le reste (config, resourcepacks, shaderpacks...) va sur Pages.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const args = process.argv.slice(2);
const dir = args[0];
const opt = (k, d) => { const i = args.indexOf('--' + k); return i >= 0 ? args[i + 1] : d; };
const pagesUrl = opt('pages-url'), releaseUrl = opt('release-url'), stage = opt('stage');
if (!dir || !pagesUrl || !releaseUrl || !stage) {
  console.error('Usage : node tools/build-manifest.js <instance> --pages-url <url> --release-url <url> --stage <dossier>');
  process.exit(1);
}

const INCLUDE = ['mods', 'config', 'defaultconfigs', 'resourcepacks', 'shaderpacks', 'kubejs'];
const walk = (d) => fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]) : [];
// GitHub renomme les caractères spéciaux des assets : on les assainit nous-mêmes pour que l'URL soit prévisible.
const assetName = (n) => n.replace(/[^A-Za-z0-9._-]+/g, '.');
const sha1 = (f) => crypto.createHash('sha1').update(fs.readFileSync(f)).digest('hex');

// Données propres à l'auteur ou aux joueurs : jamais publiées.
const EXCLUDE = [
  /^config\/votifier\//i,                       // clé privée et jeton de vote du serveur
  /^config\/resourceful-config-web\.json$/i,     // champ de mot de passe
  /^config\/forgematica(\.json$|\/)/i,
  /^config\/voicechat\/(username-cache\.json|player-volumes\.properties)$/i,
  /^config\/jei\/world\//i,
  /\.bak(\.\d+)?$/i
];
// Réglages personnels de l'auteur : publiés avec une valeur neutre.
const NEUTRAL = {
  'config/oculus.properties': { enableShaders: 'false' },
  'config/voicechat/voicechat-client.properties': { microphone: '', speaker: '', microphone_activation_type: 'PTT', onboarding_finished: 'false' }
};
const neutralize = (rel, file) => Object.entries(NEUTRAL[rel] || {}).reduce(
  (text, [key, value]) => text.replace(new RegExp('^' + key + '=.*$', 'm'), key + '=' + value), fs.readFileSync(file, 'utf8'));

const stageDir = path.resolve(stage);
const packDir = path.join(stageDir, 'pack');
const assetsDir = path.join(stageDir, 'release-assets');
fs.rmSync(packDir, { recursive: true, force: true });
fs.rmSync(assetsDir, { recursive: true, force: true });
fs.mkdirSync(packDir, { recursive: true });
fs.mkdirSync(assetsDir, { recursive: true });

const manifestPath = path.join(stageDir, 'manifest.json');
let prev = {};
try { prev = JSON.parse(fs.readFileSync(manifestPath, 'utf8')); } catch {}

const files = [];
const seen = new Set();
for (const top of INCLUDE) {
  for (const f of walk(path.join(dir, top))) {
    if (f.endsWith('.disabled')) continue; // mods désactivés : inutiles pour les joueurs
    const rel = path.relative(dir, f).split(path.sep).join('/');
    const isJar = rel.startsWith('mods/') && rel.endsWith('.jar') && rel.split('/').length === 2;
    if (EXCLUDE.some((re) => re.test(rel))) continue;
    let url, published = f;
    if (isJar) {
      const name = assetName(path.basename(f));
      if (seen.has(name)) { console.error('Doublon de nom : ' + name); process.exit(1); }
      seen.add(name);
      fs.copyFileSync(f, path.join(assetsDir, name));
      url = releaseUrl.replace(/\/$/, '') + '/' + name;
    } else {
      const dest = path.join(packDir, rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      if (NEUTRAL[rel]) fs.writeFileSync(dest, neutralize(rel, f)); else fs.copyFileSync(f, dest);
      published = dest;
      url = pagesUrl.replace(/\/$/, '') + '/' + rel.split('/').map(encodeURIComponent).join('/');
    }
    files.push({ path: rel, sha1: sha1(published), size: fs.statSync(published).size, url });
  }
}
files.sort((a, b) => a.path.localeCompare(b.path));

const manifest = {
  version: opt('version', new Date().toISOString().replace(/[-:T]/g, '').slice(0, 12)),
  minecraft: '1.20.1',
  forge: opt('forge', prev.forge || '47.4.28'),
  news: opt('news', prev.news || ''),
  server: { host: opt('host', prev.server?.host || 'play.moroland.fr'), port: Number(opt('port', prev.server?.port || 25565)) },
  files
};
fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
const jars = files.filter((f) => f.url.startsWith(releaseUrl)).length;
console.log(`OK : ${files.length} fichiers (${jars} mods pour la Release, ${files.length - jars} pour Pages)`);
console.log(`Manifeste : ${manifestPath}`);
