// notes-sync: VLESS-over-WebSocket entry, dials upstream HTTPS CONNECT proxy.
// Config: CONFIG_URL (remote JSON, hot-reloaded) or CONFIG_JSON env or ./config.json
const http = require('http');
const https = require('https');
const net = require('net');
const tls = require('tls');
const fs = require('fs');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 7860;
let cfg = null;

function loadLocal() {
  if (process.env.CONFIG_JSON) return JSON.parse(process.env.CONFIG_JSON);
  try { return JSON.parse(fs.readFileSync(__dirname + '/config.json', 'utf8')); } catch { return null; }
}
function fetchConfig(url) {
  return new Promise((resolve) => {
    https.get(url, { timeout: 15000 }, (res) => {
      let d = ''; res.on('data', c => d += c);
      res.on('end', () => { try { resolve(JSON.parse(d)); } catch { resolve(null); } });
    }).on('error', () => resolve(null));
  });
}
async function refresh() {
  if (process.env.CONFIG_URL) {
    const c = await fetchConfig(process.env.CONFIG_URL);
    if (c && c.uuid) { cfg = c; return; }
  }
  if (!cfg) cfg = loadLocal();
}
refresh(); setInterval(refresh, 60000);

const server = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/plain' });
  res.end('ok\n');
});
const wss = new WebSocketServer({ noServer: true });
server.on('upgrade', (req, socket, head) => {
  const path = (cfg && cfg.ws_path) || '/sync';
  if (!req.url.startsWith(path)) { socket.destroy(); return; }
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
});

function uuidBytes(u) { return Buffer.from(u.replace(/-/g, ''), 'hex'); }

// Dial target through upstream HTTPS CONNECT proxy; returns socket or throws.
function dialUpstream(host, port) {
  return new Promise((resolve, reject) => {
    const up = cfg.upstream;
    const tlsSock = tls.connect({ host: up.host, port: up.port, servername: up.sni || up.host, timeout: 20000 }, () => {
      tlsSock.write(`CONNECT ${host}:${port} HTTP/1.1\r\nHost: ${host}:${port}\r\nProxy-Connection: Keep-Alive\r\n\r\n`);
    });
    let buf = Buffer.alloc(0);
    const onData = (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      const idx = buf.indexOf('\r\n\r\n');
      if (idx === -1) return;
      tlsSock.removeListener('data', onData);
      const head = buf.slice(0, idx).toString();
      if (!/^HTTP\/1\.[01] 200/.test(head)) { tlsSock.destroy(); return reject(new Error('upstream CONNECT: ' + head.split('\r\n')[0])); }
      const rest = buf.slice(idx + 4);
      if (rest.length) tlsSock.unshift(rest);
      resolve(tlsSock);
    };
    tlsSock.on('data', onData);
    tlsSock.on('error', reject);
    tlsSock.on('timeout', () => { tlsSock.destroy(); reject(new Error('upstream timeout')); });
  });
}

wss.on('connection', (ws) => {
  if (!cfg || !cfg.uuid) { ws.close(); return; }
  let remote = null, headerDone = false, pending = [];
  ws.on('message', async (data) => {
    if (headerDone) { if (remote) remote.write(data); else pending.push(data); return; }
    headerDone = true;
    try {
      const b = Buffer.from(data);
      if (b.length < 22 || b[0] !== 0) throw new Error('bad vless');
      if (!b.slice(1, 17).equals(uuidBytes(cfg.uuid))) throw new Error('bad uuid');
      let off = 17; const addonLen = b[off]; off += 1 + addonLen;
      const cmd = b[off]; off += 1;
      if (cmd !== 1) throw new Error('only tcp');
      const port = b.readUInt16BE(off); off += 2;
      const atyp = b[off]; off += 1;
      let host;
      if (atyp === 1) { host = [...b.slice(off, off + 4)].join('.'); off += 4; }
      else if (atyp === 2) { const len = b[off]; off += 1; host = b.slice(off, off + len).toString(); off += len; }
      else if (atyp === 3) {
        const parts = []; for (let i = 0; i < 8; i++) parts.push(b.readUInt16BE(off + i * 2).toString(16));
        host = parts.join(':'); off += 16;
      } else throw new Error('bad atyp');
      const payload = b.slice(off);
      remote = cfg.upstream ? await dialUpstream(host, port)
        : await new Promise((res, rej) => { const s = net.connect(port, host, () => res(s)); s.on('error', rej); });
      ws.send(Buffer.from([0, 0]));
      if (payload.length) remote.write(payload);
      for (const p of pending) remote.write(p); pending = [];
      remote.on('data', (chunk) => { if (ws.readyState === 1) ws.send(chunk); });
      remote.on('close', () => ws.close());
      remote.on('error', () => ws.close());
    } catch (e) { ws.close(); }
  });
  ws.on('close', () => { if (remote) remote.destroy(); });
  ws.on('error', () => { if (remote) remote.destroy(); });
});
server.listen(PORT, () => console.log('listening', PORT));
