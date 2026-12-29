/*
 * Compare le dossier de jeu au manifeste du pack : supprime l'obsolète et dit quoi télécharger.
 *
 * Deux familles de fichiers :
 *  - kubejs : identique au serveur, tout ce qui n'est pas dans le pack est supprimé ;
 *  - mods : le joueur peut ajouter les siens (mods côté client). Le launcher ne retire que les mods
 *    qu'il avait lui-même installés, et met de côté un mod perso qui double un mod du pack ;
 *  - config, packs de ressources, shaders : le joueur peut les modifier. Sa version est gardée
 *    tant que le pack ne change pas ce fichier, et ses fichiers ajoutés ne sont jamais supprimés.
 *
 * `cache` retient, par fichier, la version du pack installée ({ sha1 }) et, quand le fichier
 * est intact, sa taille et sa date pour ne pas le relire à chaque lancement.
 */
const fsp = require('fs').promises;
const path = require('path');

const STRICT = ['kubejs'];
const EDITABLE = ['config', 'resourcepacks', 'shaderpacks', 'defaultconfigs'];

// Réglages purement personnels : installés une fois, jamais remplacés ensuite.
const PLAYER_PREFS = [
  /^config\/oculus\.properties$/i,       // shaders activés ou non, shader choisi
  /^config\/embeddium-options\.json$/i,  // réglages graphiques
  /^config\/xaero[^/]*\.txt$/i,          // minicarte et carte
  /^config\/xaero\//i,
  /^config\/(jei|jade|voicechat)\//i,    // JEI, infobulles, chat vocal
  /^config\/forgematica(\.json$|\/)/i,
  /^config\/(entityculling|emotecraft|emotecraft_emote_map|ambientsounds-client)\.json$/i,
  /^config\/sound_physics_remastered\/soundphysics\.properties$/i,
  /^config\/boss_checklist\/boss_checklist-client\.json$/i,
  /^config\/(extremesoundmuffler|borderlesswindow|betteranimationscollection|betteradvancements|appleskin|itemzoom|inventorysorter|treechop|tombstone)-client\.toml$/i,
  /^shaderpacks\/[^/]+\.txt$/i           // réglages d'un shader
];

const slash = (p) => p.replace(/\\/g, '/');
const isPlayerPref = (p) => PLAYER_PREFS.some((re) => re.test(slash(p)));
const intact = (st, c) => !!c && c.size === st.size && c.mtime === st.mtimeMs;
const stat = async (file) => { try { return await fsp.stat(file); } catch { return null; } };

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

// Supprime les fichiers obsolètes ; renvoie leur nombre.
async function removeObsolete(gameDir, files, cache) {
  const wanted = new Set(files.map((f) => path.normalize(f.path).toLowerCase()));
  const inPack = (rel) => wanted.has(path.normalize(rel).toLowerCase());
  let removed = 0;

  for (const d of STRICT) {
    const link = await fsp.lstat(path.join(gameDir, d)).catch(() => null);
    if (link && link.isSymbolicLink()) continue; // dossier redirigé ailleurs : on n'y supprime rien
    for (const file of await walk(path.join(gameDir, d))) {
      if (inPack(path.relative(gameDir, file)) || /\.part$/.test(file)) continue;
      await fsp.rm(file, { force: true });
      removed++;
    }
  }

  // Fichiers modifiables : on ne retire que ce que le launcher a lui-même installé et que
  // le joueur n'a pas touché.
  for (const key of Object.keys(cache)) {
    if (inPack(key)) continue;
    const rel = path.normalize(key);
    if (rel.split(path.sep)[0] === 'mods') { // mod retiré du pack, même renommé ou remplacé
      const full = path.join(gameDir, rel);
      if (full.startsWith(gameDir + path.sep) && await stat(full)) { await fsp.rm(full, { force: true }); removed++; }
    }
    if (EDITABLE.includes(rel.split(path.sep)[0])) {
      const full = path.join(gameDir, rel);
      const st = full.startsWith(gameDir + path.sep) && await stat(full);
      if (st && intact(st, cache[key])) { await fsp.rm(full, { force: true }); removed++; }
    }
    delete cache[key];
  }
  return removed;
}

/*
 * Vrai s'il faut télécharger ce fichier. `restore` (bouton Réparer) remet les fichiers du pack
 * modifiés par le joueur, sauf ses réglages personnels.
 */
async function needsDownload(full, f, cache, sha1, restore) {
  const st = await stat(full);
  if (!st) return true;
  const rel = slash(f.path);
  const editable = EDITABLE.includes(rel.split('/')[0]);
  if (editable && (f.preserve || isPlayerPref(rel))) return false;
  if (f.preserve) return false;

  if (!cache[f.path]) {
    const same = Object.keys(cache).find((k) => k.toLowerCase() === f.path.toLowerCase());
    if (same) { cache[f.path] = cache[same]; delete cache[same]; }
  }
  const c = cache[f.path];
  if (!restore && intact(st, c) && c.sha1 === f.sha1) return false;
  if ((await sha1(full)) === f.sha1) { cache[f.path] = { size: st.size, mtime: st.mtimeMs, sha1: f.sha1 }; return false; }
  if (!editable || restore) return true;

  // Fichier différent du pack : on remplace seulement si le pack a changé depuis l'installation.
  if (c && c.sha1 !== f.sha1) return true;
  cache[f.path] = { sha1: f.sha1 };
  return false;
}

/*
 * Deux fois le même mod empêche Forge de démarrer : un mod ajouté par le joueur qui existe déjà
 * dans le pack est déplacé dans « mods-doublons ». readIds(jar) renvoie les identifiants du jar.
 */
async function setAsideDuplicates(gameDir, files, readIds) {
  const packJars = files.map((f) => slash(f.path)).filter((p) => /^mods\/[^/]+\.jar$/i.test(p));
  const inPack = new Set(packJars.map((p) => p.slice(5).toLowerCase()));
  let names = [];
  try { names = await fsp.readdir(path.join(gameDir, 'mods')); } catch { return []; }
  const extra = names.filter((n) => /\.jar$/i.test(n) && !inPack.has(n.toLowerCase()));
  if (!extra.length) return [];

  const taken = new Set();
  for (const p of packJars) for (const id of await readIds(path.join(gameDir, p))) taken.add(id);
  const moved = [];
  for (const n of extra) {
    const file = path.join(gameDir, 'mods', n);
    if (!(await readIds(file)).some((id) => taken.has(id))) continue;
    const aside = path.join(gameDir, 'mods-doublons');
    await fsp.mkdir(aside, { recursive: true });
    await fsp.rm(path.join(aside, n), { force: true });
    await fsp.rename(file, path.join(aside, n));
    moved.push(n);
  }
  return moved;
}

module.exports = { removeObsolete, needsDownload, isPlayerPref, setAsideDuplicates };
