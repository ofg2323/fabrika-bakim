#!/usr/bin/env node
'use strict';

/**
 * Canli tunel yardimcisi (canli-baslat.bat tarafindan cagrilir).
 *
 * Amac: uygulamayi internetten erisilebilir hale getirmek. Kurumsal aglarda
 * Cloudflare Tunnel'in kullandigi 7844 portu kapali olabildigi icin sirasiyla
 * birden fazla saglayici denenir ve bulunan adres kendiliginden dogrulanir:
 *
 *   1) Cloudflare quick tunnel (giden 7844 aciksa)
 *   2) Tunnelmole  (npx, 443 uzerinden calisir)
 *   3) Localtunnel (npx, 443 uzerinden calisir)
 *
 * Bulunan adres /api/health uzerinden dogrulanmadan "hazir" denmez; boylece
 * ekranda gorunen ama acilmayan link sorunu yasanmaz.
 *
 * Ortam degiskenleri:
 *   PORT=3001                      uygulama portu
 *   TUNNEL_PROVIDER=cloudflare|tunnelmole|localtunnel   yalnizca bu saglayiciyi dene
 *   TUNNEL_DEBUG=1                 saglayici ciktisini oldugu gibi goster
 */

const net = require('node:net');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');
const { spawn, spawnSync } = require('node:child_process');

const PORT = Number(process.env.PORT || 3001);
const IS_WIN = process.platform === 'win32';
const BACKEND_DIR = path.join(__dirname, '..');
const CLOUDFLARED = path.join(BACKEND_DIR, 'tools', IS_WIN ? 'cloudflared.exe' : 'cloudflared');
const FORCED_PROVIDER = (process.env.TUNNEL_PROVIDER || '').trim().toLowerCase();

function log(msg) {
  console.log(msg);
}

// Sanal/VPN adaptorleri (WARP, Hyper-V, VMware, Tailscale ...) yerel ag adresi sayilmaz.
const VIRTUAL_ADAPTER = /warp|vpn|virtual|vethernet|vmware|virtualbox|hyper-v|loopback|tailscale|zerotier|docker|tun|tap/i;

function lanAddress() {
  const nets = os.networkInterfaces();
  const candidates = [];

  for (const name of Object.keys(nets)) {
    for (const info of nets[name] || []) {
      if (info.family !== 'IPv4' || info.internal) continue;
      if (info.address.startsWith('169.254.')) continue;
      candidates.push({ name, address: info.address, virtual: VIRTUAL_ADAPTER.test(name) });
    }
  }

  if (candidates.length === 0) return null;

  const score = (c) => {
    if (!c.virtual) return 0;
    return 1;
  };

  candidates.sort((a, b) => score(a) - score(b));
  return candidates[0].address;
}

function banner(url) {
  const lan = lanAddress();
  const line = '='.repeat(72);
  log('');
  log(line);
  log('  CANLI YAYIN HAZIR - UYGULAMA INTERNETTEN ACILABILIR');
  log(line);
  log('  Genel adres (telefon / dis ag) : ' + url);
  if (lan) log('  Yerel adres (ayni Wi-Fi)       : http://' + lan + ':' + PORT);
  log(line);
  log('  Bu pencereyi kapatmayin; kapatirsaniz adres erisilemez olur.');
  log('  Durdurmak icin: Ctrl + C');
  log(line);
  log('');
}

function copyToClipboard(text) {
  try {
    if (IS_WIN) spawnSync('clip', { input: text, shell: true, windowsHide: true });
    else if (process.platform === 'darwin') spawnSync('pbcopy', { input: text });
    else spawnSync('xclip', ['-selection', 'clipboard'], { input: text });
    log('  (Adres panoya kopyalandi.)');
  } catch {
    /* pano yoksa sessiz gec */
  }
}

function canConnect(host, port, timeoutMs) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      socket.removeAllListeners();
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

function verifyHttp(url, timeoutMs = 20000) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (ok, note) => {
      if (settled) return;
      settled = true;
      resolve({ ok, note });
    };

    let req;
    try {
      req = https.get(url.replace(/\/$/, '') + '/api/health', { timeout: timeoutMs }, (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          if (body.length < 500) body += chunk;
        });
        res.on('end', () => {
          const ok = res.statusCode === 200 && body.includes('"ok"');
          done(ok, ok ? 'HTTP 200' : 'HTTP ' + res.statusCode);
        });
      });
    } catch (err) {
      done(false, err.message);
      return;
    }

    req.on('timeout', () => {
      req.destroy();
      done(false, 'zaman asimi');
    });
    req.on('error', (err) => done(false, err.code || err.message));
  });
}

function killChild(child) {
  if (!child || child.exitCode !== null) return;
  if (IS_WIN) {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
  } else {
    child.kill('SIGTERM');
  }
}

function waitForUrl(child, pattern, timeoutMs) {
  return new Promise((resolve) => {
    let output = '';
    let settled = false;
    let timer = null;
    let progress = null;

    const finish = (url) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (progress) clearInterval(progress);
      resolve(url);
    };

    timer = setTimeout(() => finish(null), timeoutMs);
    progress = setInterval(() => process.stdout.write('.'), 5000);

    const onChunk = (buf) => {
      const text = buf.toString();
      output += text;
      if (process.env.TUNNEL_DEBUG) process.stdout.write(text);
      const match = output.match(pattern);
      if (match) finish(match[0]);
    };

    child.stdout.on('data', onChunk);
    child.stderr.on('data', onChunk);
    child.once('exit', () => finish(null));
    child.once('error', () => finish(null));
  });
}

function runBinary(bin, args) {
  return spawn(bin, args, { cwd: BACKEND_DIR, windowsHide: true });
}

function runShell(command) {
  return spawn(command, { cwd: BACKEND_DIR, shell: true, windowsHide: true });
}

const PROVIDERS = [
  {
    id: 'cloudflare',
    label: 'Cloudflare Tunnel',
    pattern: /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i,
    timeoutMs: 20000,
    async precheck() {
      if (!fs.existsSync(CLOUDFLARED)) {
        const found = spawnSync(IS_WIN ? 'where' : 'which', ['cloudflared'], { encoding: 'utf8' });
        if (found.status !== 0) return { ok: false, reason: 'cloudflared araci bulunamadi' };
      }
      const open = await canConnect('region1.v2.argotunnel.com', 7844, 4000);
      if (!open) return { ok: false, reason: 'bu agda giden 7844 portu kapali' };
      return { ok: true };
    },
    start() {
      const bin = fs.existsSync(CLOUDFLARED) ? CLOUDFLARED : 'cloudflared';
      return runBinary(bin, ['tunnel', '--no-autoupdate', '--protocol', 'http2', '--url', 'http://localhost:' + PORT]);
    },
  },
  {
    id: 'tunnelmole',
    label: 'Tunnelmole',
    pattern: /https:\/\/[a-z0-9-]+\.tunnelmole\.net/i,
    timeoutMs: 120000,
    async precheck() {
      const open = await canConnect('api.tunnelmole.com', 443, 5000);
      if (!open) return { ok: false, reason: 'api.tunnelmole.com:443 adresine ulasilamiyor' };
      return { ok: true };
    },
    start() {
      return runShell('npx --yes tunnelmole ' + PORT);
    },
  },
  {
    id: 'localtunnel',
    label: 'Localtunnel',
    pattern: /https:\/\/[a-z0-9-]+\.loca\.lt/i,
    timeoutMs: 120000,
    async precheck() {
      const open = await canConnect('localtunnel.me', 443, 5000);
      if (!open) return { ok: false, reason: 'localtunnel.me:443 adresine ulasilamiyor' };
      return { ok: true };
    },
    start() {
      return runShell('npx --yes localtunnel --port ' + PORT);
    },
  },
];

async function runProvider(provider) {
  log('[..] ' + provider.label + ' deneniyor');

  const pre = await provider.precheck();
  if (!pre.ok) {
    log('[ATLANDI] ' + provider.label + ': ' + pre.reason);
    return false;
  }

  const child = provider.start();
  const url = await waitForUrl(child, provider.pattern, provider.timeoutMs);

  if (!url) {
    killChild(child);
    log('');
    log('[BASARISIZ] ' + provider.label + ' adres uretemedi.');
    return false;
  }

  log('');
  log('[..] Adres bulundu: ' + url);
  log('[..] Erisim dogrulaniyor...');
  const check = await verifyHttp(url);
  if (!check.ok) {
    log('[BASARISIZ] Adres dogrulanamadi (' + check.note + '). Siradaki yontem denenecek.');
    killChild(child);
    return false;
  }

  log('[OK] Adres dogrulandi (' + check.note + ').');
  banner(url);
  copyToClipboard(url);

  return new Promise((resolve) => {
    child.once('exit', () => {
      log('');
      log('[BILGI] ' + provider.label + ' tuneli kapandi.');
      resolve(true);
    });
  });
}

async function main() {
  const order = FORCED_PROVIDER ? PROVIDERS.filter((p) => p.id === FORCED_PROVIDER) : PROVIDERS;

  if (order.length === 0) {
    log('[HATA] Gecersiz TUNNEL_PROVIDER. Gecerli degerler: cloudflare, tunnelmole, localtunnel');
    process.exitCode = 1;
    return;
  }

  process.on('SIGINT', () => {
    log('');
    log('[BILGI] Tunel kapatiliyor...');
    process.exit(0);
  });

  log('Canli tunel kuruluyor. Uygulama portu: ' + PORT);
  log('');

  for (const provider of order) {
    const done = await runProvider(provider);
    if (done) return;
  }

  log('');
  log('='.repeat(72));
  log('[HATA] Hicbir tunel saglayicisi calismadi.');
  log('='.repeat(72));
  log('Kontrol listesi:');
  log(' - Internet baglantisi var mi?');
  log(' - Guvenlik duvari 443 portundan cikisa izin veriyor mu?');
  log(' - Uygulama http://localhost:' + PORT + ' adresinde calisiyor mu?');
  log('');
  const lan = lanAddress();
  log('Ayni agdaki cihazlar icin: ' + (lan ? 'http://' + lan + ':' + PORT : 'http://localhost:' + PORT));
  log('');
  process.exitCode = 1;
}

main().catch((err) => {
  log('[HATA] Beklenmeyen sorun: ' + (err && err.message ? err.message : err));
  process.exitCode = 1;
});
