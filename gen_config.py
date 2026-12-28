#!/usr/bin/env python3
"""Generate Mihomo config: VLESS-WS inbound -> VPN Gate residential OpenVPN pool.
Screening: non-public-vpn, JP/KR, TCP OpenVPN, ipquery risk clean
(not datacenter/proxy/vpn, risk_score 0), top by VPN Gate score.
UUID/ws_path come from CONFIG_JSON env (existing entry config), never hardcoded.
"""
import base64, json, os, re, sys, urllib.request

MIRRORS = [
    "https://cdn.jsdelivr.net/gh/GeorgeXie2333/vpngate-list-mirror@latest/data/servers.json",
    "https://fastly.jsdelivr.net/gh/GeorgeXie2333/vpngate-list-mirror@latest/data/servers.json",
    "https://raw.githubusercontent.com/GeorgeXie2333/vpngate-list-mirror/main/data/servers.json",
]
MAX_NODES = 6

def fetch_json(url, timeout=30):
    req = urllib.request.Request(url, headers={"User-Agent": "notes-sync/2.0"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.load(r)

def block(cfg, tag):
    m = re.search(rf"<{tag}>\s*(.*?)\s*</{tag}>", cfg, re.S)
    return m.group(1) if m else ""

def main():
    cfg_env = json.loads(os.environ["CONFIG_JSON"])
    uuid, ws_path = cfg_env["uuid"], cfg_env.get("ws_path", "/sync")
    port = int(os.environ.get("PORT", "7860"))
    data = None
    for url in MIRRORS:
        try:
            data = fetch_json(url)
            break
        except Exception as e:
            print(f"mirror failed {url}: {e}", file=sys.stderr)
    if data is None:
        print("all mirrors failed", file=sys.stderr)
        sys.exit(1)
    cand = []
    for s in data["servers"]:
        if s["hostname"].startswith("public-vpn"):
            continue
        if s["country_code"] not in ("JP", "KR"):
            continue
        ovpn = base64.b64decode(s["openvpn_config_base64"]).decode(errors="ignore")
        proto = re.search(r"^proto\s+(\S+)", ovpn, re.M)
        remote = re.search(r"^remote\s+\S+\s+(\d+)", ovpn, re.M)
        if not proto or proto.group(1) != "tcp" or not remote:
            continue
        cand.append((-(s.get("score") or 0), s, ovpn, int(remote.group(1))))
    cand.sort(key=lambda x: x[0])
    chosen = []
    for _, s, ovpn, rport in cand[:24]:
        if len(chosen) >= MAX_NODES:
            break
        try:
            r = fetch_json(f"https://api.ipquery.io/{s['ip']}", timeout=15)
        except Exception:
            continue
        risk = r.get("risk", {})
        if risk.get("is_datacenter") or risk.get("is_proxy") or risk.get("is_vpn"):
            continue
        if (risk.get("risk_score") or 0) > 0:
            continue
        chosen.append((s, ovpn, rport, r.get("isp", {}).get("isp", "")))
    if not chosen:
        print("no clean candidates", file=sys.stderr)
        sys.exit(1)
    out = [
        f"mixed-port: 17890",
        "allow-lan: false",
        "mode: rule",
        "log-level: info",
        "ipv6: false",
        "listeners:",
        "  - name: vless-in",
        "    type: vless",
        f"    port: {port}",
        "    listen: 0.0.0.0",
        "    users:",
        f"      - username: home",
        f"        uuid: {uuid}",
        f"    ws-path: \"{ws_path}\"",
        "proxies:",
    ]
    names = []
    for s, ovpn, rport, isp in chosen:
        name = f"vg-{s['country_code']}-{s['ip']}"
        names.append(name)
        out += [
            f"  - name: {name}",
            "    type: openvpn",
            f"    server: {s['ip']}",
            f"    port: {rport}",
            "    proto: tcp",
            "    cipher: AES-128-CBC",
            "    data-ciphers: [AES-128-CBC]",
            "    auth: SHA1",
            "    username: vpn",
            "    password: vpn",
        ]
        for tag in ("ca", "cert", "key"):
            out.append(f"    {tag}: |")
            for line in block(ovpn, tag).splitlines():
                out.append("      " + line)
        print(f"chosen {name} {isp}", file=sys.stderr)
    out += [
        "proxy-groups:",
        "  - name: HOME",
        "    type: fallback",
        "    proxies:",
    ]
    out += [f"      - {n}" for n in names]
    out += [
        "    url: https://www.gstatic.com/generate_204",
        "    interval: 120",
        "    lazy: false",
        "rules:",
        "  - MATCH,HOME",
    ]
    with open("/app/config.yaml", "w") as f:
        f.write("\n".join(out) + "\n")
    print(f"config written: {len(names)} nodes, port {port}", file=sys.stderr)

if __name__ == "__main__":
    main()
