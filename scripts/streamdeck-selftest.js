/* Self-test of the Stream Deck plug-in (CI): a stand-in Stream Deck app (WebSocket server) and a stand-in Live Studio
   (HTTP on 51327) around the real plugin.js — it registers, paints keys red / green / grey, runs a pressed action,
   alerts on a key without one, answers the settings panel, and shows “not running” when Live Studio goes. */
const http = require('http'), crypto = require('crypto'), { spawn } = require('child_process'), fs = require('fs');
let state = { app: 'Live Studio', lang: 'ru', actions: [{ id: 'shot:A', group: 'Кадры', label: 'Камера 1', short: 'Камера 1 крупно пастор' }, { id: 'take', group: 'Переход', label: 'Take', short: 'ПЕРЕХОД' }], on: { 'shot:A': 'on' } };
const runs = [];
const ls = http.createServer((q, r) => {
  if (q.headers['x-live-studio-deck'] !== '1') { r.writeHead(403); return r.end(); }
  if (q.url === '/state') { r.writeHead(200); return r.end(JSON.stringify(state)); }
  let b = ''; q.on('data', c => b += c); q.on('end', () => { runs.push(JSON.parse(b).id); r.writeHead(200); r.end('ok'); });
}).listen(51327, '127.0.0.1');
const msgs = []; let sockRef = null;
const sendWS = (sock, obj) => { const p = Buffer.from(JSON.stringify(obj)); const n = p.length; const h = n < 126 ? Buffer.from([0x81, n]) : Buffer.from([0x81, 126, n >> 8, n & 255]); sock.write(Buffer.concat([h, p])); };
const sd = http.createServer().on('upgrade', (req, sock) => {
  const acc = crypto.createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${acc}\r\n\r\n`);
  sockRef = sock; let buf = Buffer.alloc(0);
  sock.on('data', d => { buf = Buffer.concat([buf, d]); for (;;) { if (buf.length < 2) return; let n = buf[1] & 127, o = 2; if (n === 126) { n = buf.readUInt16BE(2); o = 4; } else if (n === 127) { n = Number(buf.readBigUInt64BE(2)); o = 10; } const mk = buf.slice(o, o + 4); o += 4; if (buf.length < o + n) return; const p = Buffer.from(buf.slice(o, o + n)); buf = buf.slice(o + n); for (let i = 0; i < p.length; i++) p[i] ^= mk[i & 3]; msgs.push(JSON.parse(p.toString())); } });
}).listen(0, '127.0.0.1', () => {
  const port = sd.address().port;
  const pl = spawn(process.execPath, [process.argv[2] || require('path').join(__dirname, '..', 'streamdeck', 'com.livestudio.deck.sdPlugin', 'plugin.js'), '-port', port, '-pluginUUID', 'UUID1', '-registerEvent', 'registerPlugin', '-info', '{}'], { stdio: 'inherit' });
  const step = (ms, f) => new Promise(r => setTimeout(() => { f(); r(); }, ms));
  (async () => {
    await step(500, () => { console.log('registered:', JSON.stringify(msgs[0])); sendWS(sockRef, { event: 'willAppear', context: 'K1', payload: { settings: { id: 'shot:A' } } }); sendWS(sockRef, { event: 'willAppear', context: 'K2', payload: { settings: { id: 'take' } } }); sendWS(sockRef, { event: 'willAppear', context: 'K3', payload: { settings: {} } }); });
    await step(900, () => { state.on = { 'take': 'cue' }; });
    await step(900, () => { sendWS(sockRef, { event: 'keyDown', context: 'K2', payload: {} }); sendWS(sockRef, { event: 'keyDown', context: 'K3', payload: {} }); sendWS(sockRef, { event: 'sendToPlugin', context: 'K1', payload: { get: 'actions' } }); });
    await step(600, () => { ls.close(); });
    await step(1500, () => {
      const imgs = msgs.filter(m => m.event === 'setImage'), svg = m => decodeURIComponent(m.payload.image.replace(/^data:image\/svg\+xml;charset=utf8,/, ''));
      const of = k => imgs.filter(m => m.context === k).map(svg);
      const checks = [
        ['registered', msgs[0] && msgs[0].event === 'registerPlugin' && msgs[0].uuid === 'UUID1'],
        ['on-air key red', of('K1')[0] && of('K1')[0].includes('#dc2626')],
        ['cued key green', of('K2').some(x => x.includes('#16a34a'))],
        ['key without an action says so', of('K3')[0] && /Выберите/.test(of('K3')[0])],
        ['pressed key ran its action', runs.length === 1 && runs[0] === 'take'],
        ['key without an action alerts', msgs.some(m => m.event === 'showAlert' && m.context === 'K3')],
        ['settings panel gets the actions', (() => { const m = msgs.find(x => x.event === 'sendToPropertyInspector'); return m && m.payload.connected && m.payload.actions.length === 2; })()],
        ['Live Studio closed: keys say so', of('K1').slice(-1)[0] && /запущен/.test(of('K1').slice(-1)[0])],
      ];
      for (const [n, ok] of checks) console.log(`${ok ? 'ok  ' : 'FAIL'} ${n}`);
      const bad = checks.filter(c => !c[1]).length;
      pl.kill(); sd.close();
      process.exit(bad ? 1 : 0);
    });
  })();
});
