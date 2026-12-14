// Self-test of remote-server.js (remote control from SoftProjector Pro): pairing, signed requests, replay, old requests,
// web pages, big bodies, lock-out after wrong codes, "New code". Run: node scripts/remote-selftest.js
'use strict';
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http'), crypto = require('crypto');
const RS = require('../remote-server');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'lsrc-'));
const PORT = 47392 + 7;
const ran = [];
const srv = RS.createRemoteServer({ file: () => path.join(TMP, 'r.json'), port: PORT, state: () => '{"actions":[{"id":"goLive"}],"on":{}}', run: id => { ran.push(id); return true; }, frame: () => ({ buf: Buffer.from([0xff, 0xd8, 0xff]), at: Date.now() }), want: () => {}, event: () => {} });
let bad = 0;
const ok = (n, c, x) => { if (!c) bad++; console.log((c ? 'ok   ' : 'FAIL ') + n + (c || x === undefined ? '' : '  ' + JSON.stringify(x))); };
const req = (method, p, body, auth, extra) => new Promise(res => {
  const q = http.request({ host: '127.0.0.1', port: PORT, method, path: p, headers: Object.assign(auth ? { 'X-LS-Auth': auth } : {}, extra || {}) }, s => { const b = []; s.on('data', d => b.push(d)); s.on('end', () => res([s.statusCode, Buffer.concat(b)])); });
  q.on('error', e => res(['err', e.message])); q.end(body || '');
});
const signed = (who, key, method, p, body, ts) => { ts = ts || Date.now(); return `${who}.${ts}.${RS.sign(key, ts, method, p, body)}`; };
(async () => {
  ok('off by default', !srv.on);
  let r = await req('GET', '/ls/hello'); ok('nothing answers while off', r[0] === 'err');
  srv.set(true); await new Promise(x => setTimeout(x, 150));
  const code = srv.info().code;
  r = await req('GET', '/ls/hello'); ok('hello', r[0] === 200 && JSON.parse(r[1]).app === 'live-studio');
  const nonce = crypto.randomBytes(24).toString('hex'), pb = JSON.stringify({ name: 'TEST', nonce });
  r = await req('POST', '/ls/pair', pb, signed('pair', '000000' === code ? '111111' : '000000', 'POST', '/ls/pair', pb)); ok('wrong code refused', r[0] === 401);
  r = await req('POST', '/ls/pair', pb, signed('pair', code, 'POST', '/ls/pair', pb)); ok('pair', r[0] === 200);
  const j = JSON.parse(r[1]); const d = crypto.createDecipheriv('aes-256-gcm', RS.pairKey(code, nonce), Buffer.from(j.iv, 'hex')); d.setAuthTag(Buffer.from(j.tag, 'hex'));
  const key = Buffer.concat([d.update(Buffer.from(j.box, 'hex')), d.final()]).toString();
  ok('key arrives encrypted, 256-bit', /^[0-9a-f]{64}$/.test(key) && !r[1].toString().includes(key));
  r = await req('GET', '/ls/state', '', signed(j.id, key, 'GET', '/ls/state', '')); ok('state', r[0] === 200);
  const a = signed(j.id, key, 'POST', '/ls/run', '{"id":"goLive"}');
  r = await req('POST', '/ls/run', '{"id":"goLive"}', a); ok('run', r[0] === 200 && ran[0] === 'goLive');
  r = await req('POST', '/ls/run', '{"id":"goLive"}', a); ok('replay refused', r[0] === 401 && ran.length === 1);
  r = await req('POST', '/ls/run', '{"id":"rec"}', a); ok('other body, old signature refused', r[0] === 401);
  r = await req('POST', '/ls/run', '{"id":"goLive"}', signed(j.id, key, 'POST', '/ls/run', '{"id":"goLive"}', Date.now() - 90000)); ok('90 s old refused (with the time)', r[0] === 401 && JSON.parse(r[1]).error === 'time');
  r = await req('POST', '/ls/run', '{"id":"goLive"}', signed(j.id, key, 'POST', '/ls/run', '{"id":"goLive"}'), { Origin: 'https://example.com' }); ok('web page refused', r[0] === 403);
  r = await req('POST', '/ls/run', 'x'.repeat(9000), signed(j.id, key, 'POST', '/ls/run', '')); ok('big body refused', r[0] === 413 || r[0] === 'err');
  r = await req('GET', '/ls/frame', '', signed(j.id, key, 'GET', '/ls/frame', '')); ok('picture', r[0] === 200 && r[1][0] === 0xff);
  srv.set(false); srv.renew(); srv.set(true); await new Promise(x => setTimeout(x, 150));
  r = await req('GET', '/ls/state', '', signed(j.id, key, 'GET', '/ls/state', '')); ok('after New code: pair again', r[0] === 401 && JSON.parse(r[1]).error === 'unpaired');
  const code2 = srv.info().code;
  for (let i = 0; i < 10; i++) await req('POST', '/ls/pair', pb, signed('pair', '999999' === code2 ? '888888' : '999999', 'POST', '/ls/pair', pb, Date.now() + i));
  r = await req('GET', '/ls/hello'); ok('hello still answers', r[0] === 200);
  r = await req('POST', '/ls/pair', pb, signed('pair', code2, 'POST', '/ls/pair', pb)); ok('10 wrong codes: shut out (even with the right one)', r[0] === 429);
  srv.close();
  console.log(bad ? `${bad} FAILED` : 'remote control: all good');
  process.exit(bad ? 1 : 0);
})();
