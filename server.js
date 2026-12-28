// notes-sync v2: VLESS-WS entry -> VPN Gate residential OpenVPN pool (Mihomo).
// Node front: GET / health, WS upgrade on ws_path proxied to local Mihomo VLESS listener.
// UUID/ws_path from CONFIG_JSON env. Pool screened at startup: JP/KR, non-public,
// TCP OpenVPN, ipquery clean (not datacenter/proxy/vpn, risk 0), top by score.
const http = require('http');
const https = require('https');
const net = require('net');
const fs = require('fs');
const { spawn, execFileSync } = require('child_process');

const PORT = process.env.PORT || 7860;
const MIHOMO_PORT = 19090;
const MIHOMO_BIN = '/tmp/mihomo';
const MIHOMO_URL = 'https://github.com/MetaCubeX/mihomo/releases/download/v1.19.36/mihomo-linux-amd64-v1.19.36.gz';
const MIRRORS = [
  'https://cdn.jsdelivr.net/gh/GeorgeXie2333/vpngate-list-mirror@latest/data/servers.json',
  'https://fastly.jsdelivr.net/gh/GeorgeXie2333/vpngate-list-mirror@latest/data/servers.json',
  'https://raw.githubusercontent.com/GeorgeXie2333/vpngate-list-mirror/main/data/servers.json',
];
const cfg = JSON.parse(process.env.CONFIG_JSON || '{}');
const UUID = cfg.uuid;
const WS_PATH = cfg.ws_path || '/sync';
if (!UUID) { console.error('CONFIG_JSON uuid missing'); process.exit(1); }
let SUB_YAML = '';

function getJSON(url, timeout = 30000) {
  return new Promise((resolve, reject) => {
    https.get(url, { timeout, headers: { 'User-Agent': 'notes-sync/2.0' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume(); return getJSON(res.headers.location, timeout).then(resolve, reject);
      }
      let d = '';
      res.on('data', c => d += c);
      res.on('end', () => { try { resolve(JSON.parse(d)); } catch (e) { reject(e); } });
    }).on('error', reject).on('timeout', function () { this.destroy(new Error('timeout')); });
  });
}

function block(text, tag) {
  const m = text.match(new RegExp(`<${tag}>\\s*([\\s\\S]*?)\\s*</${tag}>`));
  return m ? m[1] : '';
}

async function buildConfig() {
  let data = null;
  for (const url of MIRRORS) {
    try { data = await getJSON(url); break; }
    catch (e) { console.error('mirror failed', url, e.message); }
  }
  if (!data) throw new Error('all mirrors failed');
  const cand = [];
  for (const s of data.servers) {
    if (s.hostname.startsWith('public-vpn')) continue;
    if (!['JP', 'KR'].includes(s.country_code)) continue;
    const ovpn = Buffer.from(s.openvpn_config_base64, 'base64').toString();
    const proto = ovpn.match(/^proto\s+(\S+)/m);
    const remote = ovpn.match(/^remote\s+\S+\s+(\d+)/m);
    if (!proto || !['tcp','udp'].includes(proto[1]) || !remote) continue;
    cand.push({ s, ovpn, port: remote[1], proto: proto[1], score: s.speed_bps || 0 });
  }
  cand.sort((a, b) => b.score - a.score);
  const chosen = [];
  for (const c of cand.slice(0, 60)) {
    if (chosen.length >= 12) break;
    if (chosen.filter(x=>x.proto===c.proto).length >= 6) continue;
    try {
      const r = await getJSON(`https://api.ipquery.io/${c.s.ip}`, 15000);
      const risk = r.risk || {};
      if (risk.is_datacenter || risk.is_proxy || risk.is_vpn || (risk.risk_score || 0) > 0) continue;
      chosen.push({ ...c, isp: (r.isp || {}).isp || '' });
    } catch { /* skip */ }
  }
  if (!chosen.length) throw new Error('no clean candidates');
  const out = [
    'mixed-port: 17890', 'allow-lan: false', 'mode: rule', 'log-level: info', 'ipv6: false',
    'listeners:', '  - name: vless-in', '    type: vless',
    `    port: ${MIHOMO_PORT}`, '    listen: 127.0.0.1',
    '    users:', '      - username: home', `        uuid: ${UUID}`,
    `    ws-path: "${WS_PATH}"`, '    allow-insecure: true', 'proxies:',
  ];
  const names = [];
  for (const c of chosen) {
    const name = `vg-${c.s.country_code}-${c.s.ip}`;
    names.push(name);
    console.log('chosen', name, c.isp);
    out.push(
      `  - name: ${name}`, '    type: openvpn', `    server: ${c.s.ip}`,
      `    port: ${c.port}`, `    proto: ${c.proto}`, '    cipher: AES-128-CBC',
      '    data-ciphers: [AES-128-CBC]', '    auth: SHA1',
      '    username: vpn', '    password: vpn',
    );
    for (const tag of ['ca', 'cert', 'key']) {
      out.push(`    ${tag}: |`);
      for (const line of block(c.ovpn, tag).split('\n')) out.push('      ' + line);
    }
  }
  out.push('proxy-groups:', '  - name: HOME', '    type: url-test', '    tolerance: 20', '    proxies:');
  for (const n of names) out.push(`      - ${n}`);
  out.push('    url: https://www.gstatic.com/generate_204', '    interval: 60',
    '    lazy: false', 'rules:', '  - MATCH,HOME');
  fs.writeFileSync('/tmp/config.yaml', out.join('\n') + '\n');
  console.log(`config written: ${names.length} nodes`);
  const sub = ['mixed-port: 7890','allow-lan: false','mode: rule','log-level: info','ipv6: false','proxies:'];
  for (const c of chosen) {
    const name = `vg-${c.s.country_code}-${c.s.ip}`;
    sub.push(`  - name: ${name}`,'    type: openvpn',`    server: ${c.s.ip}`,`    port: ${c.port}`,`    proto: ${c.proto}`,'    cipher: AES-128-CBC','    data-ciphers: [AES-128-CBC]','    auth: SHA1','    username: vpn','    password: vpn');
    for (const tag of ['ca','cert','key']) { sub.push(`    ${tag}: |`); for (const line of block(c.ovpn, tag).split('\n')) sub.push('      '+line); }
  }
  sub.push('  - name: render-entry-fallback','    type: vless','    server: notes-sync-3rr7.onrender.com','    port: 443',`    uuid: ${UUID}`,'    network: ws','    tls: true','    servername: notes-sync-3rr7.onrender.com','    ws-opts:',`      path: ${WS_PATH}`,'      headers:','        Host: notes-sync-3rr7.onrender.com');
  sub.push('proxy-groups:','  - name: HOME-DIRECT','    type: url-test','    tolerance: 50','    proxies:');
  for (const n of names) sub.push(`      - ${n}`);
  sub.push('    url: https://www.gstatic.com/generate_204','    interval: 120','    lazy: false',
    '  - name: ALL-HOME','    type: select','    proxies: [HOME-DIRECT, render-entry-fallback, DIRECT]',
    'rules:','  - MATCH,ALL-HOME','dns:','  enable: true','  ipv6: false','  enhanced-mode: fake-ip',
    '  fake-ip-range: 198.18.0.1/16','  default-nameserver: [223.5.5.5, 119.29.29.29]',
    '  nameserver: [https://dns.alidns.com/dns-query, https://doh.pub/dns-query]',
    '  proxy-server-nameserver: [https://dns.alidns.com/dns-query]');
  SUB_YAML = sub.join('\n') + '\n';
}

function ensureMihomo() {
  if (fs.existsSync(MIHOMO_BIN)) return;
  console.log('downloading mihomo');
  execFileSync('sh', ['-c',
    `curl -sSL -o /tmp/mihomo.gz ${MIHOMO_URL} && gzip -dc /tmp/mihomo.gz > ${MIHOMO_BIN} && chmod +x ${MIHOMO_BIN}`],
    { stdio: 'inherit', timeout: 180000 });
}

async function main() {
  ensureMihomo();
  await buildConfig();
  const child = spawn(MIHOMO_BIN, ['-f', '/tmp/config.yaml'], { stdio: 'inherit' });
  child.on('exit', (code) => { console.error('mihomo exited', code); process.exit(1); });
  const server = http.createServer((req, res) => {
    if ((req.url === `/sub/${UUID}` || req.url === `/sub/${UUID}.yaml`) && SUB_YAML) {
      res.writeHead(200, { 'Content-Type': 'text/yaml', 'Subscription-Userinfo': 'upload=0; download=0; total=0; expire=0' });
      res.end(SUB_YAML);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('ok\n');
  });
  server.on('upgrade', (req, socket, head) => {
    if (!req.url.startsWith(WS_PATH)) { socket.destroy(); return; }
    const upstream = net.connect(MIHOMO_PORT, '127.0.0.1', () => {
      let raw = `${req.method} ${req.url} HTTP/${req.httpVersion}\r\n`;
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        raw += `${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}\r\n`;
      }
      raw += '\r\n';
      upstream.write(raw);
      if (head && head.length) upstream.write(head);
      socket.pipe(upstream);
      upstream.pipe(socket);
    });
    upstream.on('error', () => socket.destroy());
    socket.on('error', () => upstream.destroy());
  });
  server.listen(PORT, () => console.log('listening', PORT));
}

main().catch((e) => { console.error(e); process.exit(1); });
