/* Live Studio — Stream Deck plug-in (Dec 2026).
   Each key runs one Live Studio action (picked in the key's settings) and shows its state: red = on air,
   green = in Preview (cued), grey = off. Live Studio answers on this computer only (127.0.0.1:51327).
   No packages: the Stream Deck connection is a small WebSocket client of its own, so it runs on any Node.js
   the Stream Deck app brings. */
'use strict';
const net = require('net');
const crypto = require('crypto');
const http = require('http');

const LS_PORT = 51327;
const arg = name => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; };
const SD = { port: +arg('-port'), uuid: arg('-pluginUUID'), reg: arg('-registerEvent') };

/* ---------- a minimal WebSocket client (text frames, masked as a client must) ---------- */
function wsConnect(port, onOpen, onMessage, onClose) {
  const sock = net.connect(port, '127.0.0.1');
  const key = crypto.randomBytes(16).toString('base64');
  let buf = Buffer.alloc(0), open = false, frag = [];
  sock.on('connect', () => sock.write(`GET / HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`));
  const frame = (op, data) => {
    const p = Buffer.isBuffer(data) ? data : Buffer.from(data || '', 'utf8'), n = p.length, mask = crypto.randomBytes(4);
    const head = n < 126 ? Buffer.from([0x80 | op, 0x80 | n]) : n < 65536 ? Buffer.from([0x80 | op, 0x80 | 126, n >> 8, n & 255]) : (() => { const h = Buffer.alloc(10); h[0] = 0x80 | op; h[1] = 0x80 | 127; h.writeBigUInt64BE(BigInt(n), 2); return h; })();
    const out = Buffer.alloc(n); for (let i = 0; i < n; i++) out[i] = p[i] ^ mask[i & 3];
    sock.write(Buffer.concat([head, mask, out]));
  };
  sock.on('data', d => {
    buf = Buffer.concat([buf, d]);
    if (!open) {
      const i = buf.indexOf('\r\n\r\n');
      if (i < 0) return;
      if (!/^HTTP\/1\.1 101/.test(buf.slice(0, i).toString())) { sock.destroy(); return; }
      buf = buf.slice(i + 4); open = true; onOpen(text => frame(1, text));
    }
    for (;;) {
      if (buf.length < 2) return;
      const fin = buf[0] & 0x80, op = buf[0] & 15, masked = buf[1] & 0x80;
      let n = buf[1] & 127, o = 2;
      if (n === 126) { if (buf.length < 4) return; n = buf.readUInt16BE(2); o = 4; } else if (n === 127) { if (buf.length < 10) return; n = Number(buf.readBigUInt64BE(2)); o = 10; }
      const mk = masked ? buf.slice(o, o + 4) : null; if (masked) o += 4;
      if (buf.length < o + n) return;
      let p = buf.slice(o, o + n); buf = buf.slice(o + n);
      if (mk) { p = Buffer.from(p); for (let i = 0; i < p.length; i++) p[i] ^= mk[i & 3]; }
      if (op === 8) { sock.end(); return; }
      if (op === 9) { frame(10, p); continue; }
      if (op === 1 || op === 0) { frag.push(p); if (fin) { const t = Buffer.concat(frag).toString('utf8'); frag = []; try { onMessage(JSON.parse(t)); } catch (e) { /* */ } } }
    }
  });
  sock.on('close', onClose); sock.on('error', () => {});
}

/* ---------- Live Studio ---------- */
const LS = { ok: false, st: null, fails: 0 };
function lsGet() {
  const req = http.get({ host: '127.0.0.1', port: LS_PORT, path: '/state', headers: { 'X-Live-Studio-Deck': '1' }, timeout: 1500 }, res => {
    let t = ''; res.setEncoding('utf8'); res.on('data', c => { t += c; });
    res.on('end', () => { try { LS.st = JSON.parse(t); LS.ok = true; LS.fails = 0; } catch (e) { lsFail(); } paintAll(); });
  });
  req.on('timeout', () => req.destroy()); req.on('error', () => { lsFail(); paintAll(); });
}
function lsFail() { if (++LS.fails >= 2) { LS.ok = false; LS.st = null; } }
function lsRun(id) {
  return new Promise(res => {
    const body = JSON.stringify({ id });
    const req = http.request({ host: '127.0.0.1', port: LS_PORT, path: '/run', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), 'X-Live-Studio-Deck': '1' }, timeout: 1500 }, r => { r.resume(); res(r.statusCode === 200); });
    req.on('timeout', () => req.destroy()); req.on('error', () => res(false)); req.end(body);
  });
}
setInterval(lsGet, 300);

/* ---------- the keys ---------- */
const keys = new Map(); // context → { settings, img }
let send = null;
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function lines(text, max) {
  const words = String(text || '').trim().split(/\s+/).filter(Boolean), out = [];
  let cur = '';
  for (const w0 of words) {
    let w = w0;
    while (w.length > max) { if (cur) { out.push(cur); cur = ''; } out.push(w.slice(0, max)); w = w.slice(max); }
    if (!cur) cur = w; else if ((cur + ' ' + w).length <= max) cur += ' ' + w; else { out.push(cur); cur = w; }
  }
  if (cur) out.push(cur);
  return out;
}
function keySvg(label, state, ru, gone) {
  const bg = state === 'on' ? '#dc2626' : state === 'cue' ? '#16a34a' : '#1f2430', fg = state ? '#ffffff' : gone ? '#6b7280' : '#e5e7eb';
  const tag = state === 'on' ? (ru ? 'ЭФИР' : 'ON AIR') : state === 'cue' ? (ru ? 'ПРЕДПРОСМОТР' : 'PREVIEW') : '';
  let L = lines(label, 9), fs = 26;
  if (L.length > 3) { L = lines(label, 12); fs = 20; }
  if (L.length > 4) { L = L.slice(0, 4); L[3] = L[3].replace(/.?$/, '…'); }
  const top = tag ? 52 : 40, step = fs * 1.12, y0 = top + (144 - top - 10 - step * L.length) / 2 + fs * 0.85;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 144 144" width="144" height="144"><rect width="144" height="144" fill="${bg}"/>`
    + (state === 'on' ? '<rect x="3" y="3" width="138" height="138" fill="none" stroke="#fecaca" stroke-width="6"/>' : '')
    + (tag ? `<text x="72" y="30" font-family="Segoe UI,Arial,sans-serif" font-size="${tag.length > 8 ? 15 : 19}" font-weight="800" fill="#ffffff" text-anchor="middle" letter-spacing="1">${tag}</text>` : '')
    + L.map((t, i) => `<text x="72" y="${(y0 + i * step).toFixed(1)}" font-family="Segoe UI,Arial,sans-serif" font-size="${fs}" font-weight="700" fill="${fg}" text-anchor="middle">${esc(t)}</text>`).join('')
    + '</svg>';
}
function paint(ctx, k) {
  if (!send) return;
  const s = k.settings || {}, st = LS.st, ru = st ? st.lang === 'ru' : true;
  let svg;
  if (!LS.ok) svg = keySvg(s.title || (ru ? 'Live Studio не запущен' : 'Live Studio not running'), '', ru, true);
  else if (!s.id) svg = keySvg(ru ? 'Выберите действие' : 'Pick an action', '', ru, true);
  else {
    const a = (st.actions || []).find(x => x.id === s.id);
    svg = keySvg(s.title || (a ? a.short || a.label : s.label || '?'), a ? st.on[s.id] || '' : '', ru, !a);
  }
  if (svg === k.img) return;
  k.img = svg;
  send({ event: 'setImage', context: ctx, payload: { image: 'data:image/svg+xml;charset=utf8,' + encodeURIComponent(svg), target: 0 } });
}
function paintAll() { for (const [c, k] of keys) paint(c, k); }
function toPI(ctx) {
  if (!send) return;
  const st = LS.st;
  send({ event: 'sendToPropertyInspector', context: ctx, action: 'com.livestudio.deck.action', payload: { connected: LS.ok, lang: st ? st.lang : '', actions: st ? st.actions : [] } });
}

function start() {
  wsConnect(SD.port, s => { send = t => s(JSON.stringify(t)); send({ event: SD.reg, uuid: SD.uuid }); paintAll(); }, m => {
    const ctx = m.context, pl = m.payload || {};
    switch (m.event) {
      case 'willAppear': case 'didReceiveSettings': {
        const k = keys.get(ctx) || { img: null }; k.settings = pl.settings || {}; k.img = null; keys.set(ctx, k); paint(ctx, k);
        if (send) send({ event: 'setTitle', context: ctx, payload: { title: '', target: 0 } });
        break;
      }
      case 'willDisappear': keys.delete(ctx); break;
      case 'keyDown': {
        const k = keys.get(ctx), id = k && k.settings && k.settings.id;
        if (!id) { send({ event: 'showAlert', context: ctx }); break; }
        lsRun(id).then(ok => { if (!ok) send({ event: 'showAlert', context: ctx }); else setTimeout(lsGet, 60); });
        break;
      }
      case 'propertyInspectorDidAppear': toPI(ctx); break;
      case 'sendToPlugin': toPI(ctx); break;
      default: break;
    }
  }, () => process.exit(0)); // (the Stream Deck app went away: it starts the plug-in again itself)
}
start();
