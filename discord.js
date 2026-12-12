// Statut Discord « Joue à Moroland » : parle à l'application Discord ouverte sur le PC (tube local), sans bibliothèque.
// Fermer la connexion retire le statut. Si Discord n'est pas ouvert, on réessaie tant que le jeu tourne.
const net = require('net');
const crypto = require('crypto');

const frame = (op, data) => {
  const body = Buffer.from(JSON.stringify(data));
  const head = Buffer.alloc(8);
  head.writeInt32LE(op, 0);
  head.writeInt32LE(body.length, 4);
  return Buffer.concat([head, body]);
};

module.exports = function createPresence(clientId, activity, { pipe = (i) => '\\\\?\\pipe\\discord-ipc-' + i, retryMs = 30000 } = {}) {
  let sock = null, timer = null, since = 0, active = false;

  function connect(i) {
    if (!active) return;
    if (i > 9) { timer = setTimeout(() => connect(0), retryMs); return; } // Discord fermé
    const s = net.createConnection(pipe(i));
    let opened = false, buf = Buffer.alloc(0);
    sock = s;
    s.on('connect', () => { opened = true; s.write(frame(0, { v: 1, client_id: clientId })); });
    s.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      while (buf.length >= 8) {
        const op = buf.readInt32LE(0), len = buf.readInt32LE(4);
        if (len < 0 || len > 65536) return s.destroy();
        if (buf.length < 8 + len) break;
        let msg = null;
        try { msg = JSON.parse(buf.subarray(8, 8 + len)); } catch {}
        buf = buf.subarray(8 + len);
        if (op === 2) return s.destroy(); // Discord refuse ou ferme
        if (op === 3) s.write(frame(4, msg)); // ping
        else if (op === 1 && msg && msg.evt === 'READY') {
          s.write(frame(1, { cmd: 'SET_ACTIVITY', nonce: crypto.randomUUID(),
            args: { pid: process.pid, activity: { ...activity, timestamps: { start: since } } } }));
        }
      }
    });
    s.on('error', () => {});
    s.on('close', () => {
      if (sock !== s) return;
      sock = null;
      if (!active) return;
      if (!opened) connect(i + 1); // ce numéro de tube n'existe pas : essayer le suivant
      else timer = setTimeout(() => connect(0), retryMs);
    });
  }

  return {
    start() { if (active) return; active = true; since = Date.now(); connect(0); },
    stop() { active = false; clearTimeout(timer); if (sock) { sock.destroy(); sock = null; } }
  };
};
