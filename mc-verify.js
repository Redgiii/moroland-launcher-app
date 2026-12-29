/*
 * Minecraft et ses bibliothèques : supprime les fichiers abîmés (téléchargement interrompu par
 * exemple) pour qu'ils soient retéléchargés. minecraft-launcher-core ne les revérifie pas.
 */
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');

const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };

async function removeDamaged(gameDir, mcVersion, sha1) {
  let removed = 0;
  const check = async (file, expected) => {
    if (!expected || !fs.existsSync(file) || (await sha1(file)) === expected) return;
    await fsp.rm(file, { force: true });
    removed++;
  };
  const vanilla = path.join(gameDir, 'versions', mcVersion, mcVersion + '.json');
  const forge = path.join(gameDir, 'forge', mcVersion, 'version.json');
  for (const file of [vanilla, forge]) {
    const json = readJson(file);
    // un fichier de description illisible est lui-même à retélécharger
    if (!json) {
      if (!fs.existsSync(file)) continue;
      await fsp.rm(file, { force: true }); removed++;
      // la description de Minecraft n'est réécrite que si le jeu lui-même est retéléchargé
      if (file === vanilla) await fsp.rm(path.join(gameDir, 'versions', mcVersion, mcVersion + '.jar'), { force: true });
      continue;
    }
    if (json.downloads && json.downloads.client) await check(path.join(gameDir, 'versions', mcVersion, mcVersion + '.jar'), json.downloads.client.sha1);
    if (json.assetIndex) { // minecraft-launcher-core le range sous le numéro de version
      for (const name of [mcVersion, json.assetIndex.id]) await check(path.join(gameDir, 'assets', 'indexes', name + '.json'), json.assetIndex.sha1);
    }
    for (const lib of [...(json.libraries || []), ...(json.mavenFiles || [])]) {
      // l'entrée Forge est renommée par minecraft-launcher-core : son empreinte ne correspond plus
      if (/^net\.minecraftforge:forge:/.test(lib.name || '')) continue;
      const d = lib.downloads || {};
      for (const a of [d.artifact, ...Object.values(d.classifiers || {})]) {
        // sans adresse, le fichier est fabriqué par Forge : on n'y touche pas
        if (a && a.url && a.path) await check(path.join(gameDir, 'libraries', a.path), a.sha1);
      }
    }
  }
  return removed;
}

module.exports = { removeDamaged };
