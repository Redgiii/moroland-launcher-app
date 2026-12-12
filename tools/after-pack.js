// Après l'empaquetage : met le logo Moroland et les infos de version dans Moroland.exe.
// (electron-builder ne le fait pas ici : l'option signAndEditExecutable est désactivée car elle exige des droits de lien symbolique.)
const path = require('path');
const { rcedit } = require('rcedit');

exports.default = async function afterPack(context) {
  const pkg = require('../package.json');
  const exe = path.join(context.appOutDir, context.packager.appInfo.productFilename + '.exe');
  await rcedit(exe, {
    icon: path.join(__dirname, '..', 'build', 'icon.ico'),
    'version-string': {
      ProductName: 'Moroland',
      FileDescription: 'Launcher Moroland',
      CompanyName: 'Moroland',
      LegalCopyright: 'Moroland',
      OriginalFilename: 'Moroland.exe',
      InternalName: 'Moroland'
    },
    'file-version': pkg.version,
    'product-version': pkg.version
  });
  console.log('  • icône et informations de version intégrées à ' + path.basename(exe));
};
