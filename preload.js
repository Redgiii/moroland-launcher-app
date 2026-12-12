const { contextBridge, ipcRenderer } = require('electron');

const on = (ch) => (cb) => ipcRenderer.on(ch, (_e, d) => cb(d));
const call = (ch) => (...a) => ipcRenderer.invoke(ch, ...a);

contextBridge.exposeInMainWorld('api', {
  init: call('init'), login: call('login'), logout: call('logout'), play: call('play'),
  settings: call('settings'), openFolder: call('open-folder'), serverStatus: call('server-status'), news: call('news'),
  repair: call('repair'), installLauncherUpdate: call('launcher-update-install'), modsInfo: call('mods-info'), skinProfile: call('skin-profile'), skinUpload: call('skin-upload'), skinCape: call('skin-cape'),
  skinFavs: call('skin-favs'), skinFavAdd: call('skin-fav-add'), skinFavRemove: call('skin-fav-remove'),
  openUrl: call('open-url'), checkUpdate: call('launcher-update-check'), openCrash: call('open-crash'), copyCrash: call('copy-crash'),
  onLog: on('log'), onProgress: on('progress'), onManifest: on('manifest'), onState: on('state'),
  onSynced: on('synced'), onUpdatePending: on('update-pending'), onLauncherUpdate: on('launcher-update'), onOffline: on('offline'),
  ready: () => ipcRenderer.send('ui-ready'),
  onPlaytime: on('playtime'), onClosed: on('closed'), onCrash: on('crash')
});
