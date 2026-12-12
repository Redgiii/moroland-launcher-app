// Prépare l'image d'ambiance du launcher : node tools/make-hero.js <image-source>
const path = require('path');
const sharp = require('sharp');
const src = process.argv[2];
if (!src) { console.error('Usage : node tools/make-hero.js <image>'); process.exit(1); }
sharp(src).resize({ width: 1800, withoutEnlargement: true }).jpeg({ quality: 82, mozjpeg: true })
  .toFile(path.join(__dirname, '..', 'renderer', 'assets', 'hero.jpg'))
  .then((i) => console.log('OK : renderer/assets/hero.jpg', i.width + 'x' + i.height, Math.round(i.size / 1024) + ' Ko'));
