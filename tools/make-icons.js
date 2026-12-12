// Génère les icônes de l'application à partir de build/logo.webp (ou .png).
//   node tools/make-icons.js
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
const _ico = require('png-to-ico');
const pngToIco = _ico.default || _ico;

const root = path.join(__dirname, '..');
const src = ['logo.png', 'logo.webp'].map((f) => path.join(root, 'build', f)).find(fs.existsSync);
if (!src) { console.error('Mets ton logo dans build/logo.png ou build/logo.webp'); process.exit(1); }

(async () => {
  const resize = (n) => sharp(src).resize(n, n, { fit: 'cover' }).png().toBuffer();
  fs.writeFileSync(path.join(root, 'build', 'icon.png'), await resize(512));
  fs.writeFileSync(path.join(root, 'renderer', 'logo.png'), await resize(128));
  const sizes = [16, 24, 32, 48, 64, 128, 256];
  fs.writeFileSync(path.join(root, 'build', 'icon.ico'), await pngToIco(await Promise.all(sizes.map(resize))));
  console.log('OK : build/icon.png, build/icon.ico, renderer/logo.png');
})();
