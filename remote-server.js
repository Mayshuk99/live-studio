/* Live Studio — remote control from SoftProjector Pro on the projector computer (Dec 2026, 1.67.0).
 *
 * Off until it is switched on (Settings → SoftProjector Pro). Then this computer answers on TCP 47392 on the church's
 * network — to a SoftProjector that was paired once with the 6-digit code shown in Settings:
 *   GET  /ls/hello            who this is and its clock (no code needed, nothing else)
 *   POST /ls/pair  {name,nonce}  signed with the code → a long random key for that computer (sent encrypted)
 *   GET  /ls/state            every action (shots, GO LIVE, REC, AUTO WORDS …) and which are on air / in Preview
 *   POST /ls/run   {id}       press one — the same actions as the keyboard shortcuts and Stream Deck
 *   GET  /ls/frame            the Program picture, small (JPEG)
 *
 * Safety:
 *   - every request but hello is signed: X-LS-Auth: <who>.<time>.<HMAC-SHA256(key, time \n method \n path \n body)>;
 *     the code and the keys never travel over the network; a signed request is good once, for 30 seconds;
 *   - the code is only used to pair; after that each computer has its own 256-bit key. "New code" forgets them all;
 *   - a computer that gets the code wrong 10 times in a minute is shut out for a minute;
 *   - requests from web pages (with an Origin header) are refused, so no web site can press anything here;
 *   - bodies over 4 KB are cut off; it never runs anything but the program's own actions.
 * Pure Node (no Electron) so it can be tested on its own (scripts/remote-selftest.js).
 */
'use strict';
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');

const RC_PORT = 47392;
const SKEW_MS = 30000;

const sign = (key, ts, method, pathQ, body) => crypto.createHmac('sha256', String(key)).update(`${ts}\n${method}\n${pathQ}\n${body || ''}`).digest('hex');
const pairKey = (code, nonce) => crypto.createHmac('sha256', String(code)).update('pair\n' + nonce).digest();
const sameHex = (a, b) => { try { const x = Buffer.from(a, 'hex'), y = Buffer.from(b, 'hex'); return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y); } catch (e) { return false; } };
const newCode = () => String(crypto.randomInt(0, 1000000)).padStart(6, '0');

/**
 * o.file()           where the on/off, the code and the paired computers are kept (JSON)
 * o.state()          the actions and their state, as JSON text (renderer/app.js deckPublish)
 * o.run(id, who)     press an action; false if the window is not there
 * o.frame()          { buf, at } the newest small Program picture, or null
 * o.want()           someone is watching the picture: keep making it for a few seconds
 * o.event(kind, text) something to log / show (paired, wrong code, …)
 * o.port             (tests) another port
 */
function createRemoteServer(o) {
  const st = { on: false, code: '', paired: {}, server: null, listening: false, err: '', port: o.port || RC_PORT, fails: new Map(), used: new Map(), clients: new Map(), toldUnpaired: new Map() };

  function load() {
    let d = {};
    try { d = JSON.parse(fs.readFileSync(o.file(), 'utf8')) || {}; } catch (e) { d = {}; }
    st.on = !!d.on;
    st.code = /^\d{6}$/.test(d.code || '') ? d.code : newCode();
    st.paired = d.paired && typeof d.paired === 'object' ? d.paired : {};
    if (d.code !== st.code) save();
  }
  function save() {
    try { fs.writeFileSync(o.file(), JSON.stringify({ on: st.on, code: st.code, paired: st.paired }, null, 1)); } catch (e) { st.err = 'could not save: ' + e.message; }
  }
  function info() {
    const now = Date.now();
    return {
      on: st.on, code: st.code, port: st.port, listening: st.listening, err: st.err,
      paired: Object.values(st.paired).map(p => ({ name: p.name, at: p.at })),
      clients: [...st.clients.values()].filter(c => now - c.at < 15000).map(c => ({ name: c.name, ip: c.ip, ago: now - c.at })),
    };
  }
  function set(on) { st.on = !!on; save(); apply(); return info(); }
  function renew() {
    st.code = newCode(); st.paired = {}; save();
    if (o.event) o.event('code', 'new pairing code — every computer has to pair again');
    return info();
  }

  function apply() {
    if (!st.on) {
      if (st.server) { try { st.server.close(); } catch (e) { /* */ } st.server = null; st.listening = false; }
      return;
    }
    if (st.server) return;
    const srv = http.createServer(handle);
    srv.requestTimeout = 10000; srv.headersTimeout = 8000; srv.keepAliveTimeout = 4000;
    srv.on('error', err => { st.err = err.code === 'EADDRINUSE' ? `port ${st.port} is taken by another program` : err.message; st.listening = false; st.server = null; });
    srv.on('listening', () => { st.err = ''; st.listening = true; });
    srv.listen(st.port, '0.0.0.0');
    st.server = srv;
  }

  function fail(ip) {
    const now = Date.now(), f = st.fails.get(ip) || { n: 0, since: now, until: 0 };
    if (now - f.since > 60000) { f.n = 0; f.since = now; }
    f.n++;
    if (f.n >= 10) { f.until = now + 60000; f.n = 0; f.since = now; if (o.event) o.event('blocked', `${ip}: wrong code 10 times — shut out for a minute`); }
    st.fails.set(ip, f);
  }

  function handle(req, res) {
    const ip = String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
    const send = (code, body, type) => {
      if (res.headersSent) return;
      res.writeHead(code, { 'Content-Type': type || 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(body === undefined ? '' : body);
    };
    if (req.headers.origin) { req.resume(); return send(403, '{"error":"web pages may not use this"}'); }
    let url;
    try { url = new URL(req.url, 'http://x'); } catch (e) { req.resume(); return send(400, '{"error":"bad"}'); }
    const p = url.pathname, now = Date.now();
    if (req.method === 'GET' && p === '/ls/hello') { req.resume(); return send(200, JSON.stringify({ app: 'live-studio', v: 1, name: os.hostname(), time: now, pairs: true })); }
    const bl = st.fails.get(ip);
    if (bl && bl.until > now) { req.resume(); return send(429, '{"error":"blocked"}'); }
    let body = '', big = false;
    req.setEncoding('utf8');
    req.on('data', c => { if (big) return; body += c; if (body.length > 4096) { big = true; send(413, '{"error":"too big"}'); req.destroy(); } });
    req.on('end', () => {
      if (big) return;
      const m = /^([\w-]{1,40})\.(\d{10,16})\.([0-9a-f]{64})$/.exec(String(req.headers['x-ls-auth'] || ''));
      if (!m) { fail(ip); return send(401, '{"error":"code"}'); }
      const who = m[1], ts = +m[2], sig = m[3], pathQ = p + url.search;
      const pair = who === 'pair';
      const dev = pair ? null : st.paired[who];
      const key = pair ? st.code : dev && dev.key;
      if (!key || !sameHex(sig, sign(key, ts, req.method, pathQ, body))) {
        // only a wrong pairing code counts towards being shut out (the code is what could be guessed; a computer's own
        // key cannot) — so a computer still using a key from before "New code" is told to pair again, not locked out
        if (pair) fail(ip);
        else if (!dev && o.event && now - (st.toldUnpaired.get(ip) || 0) > 60000) { st.toldUnpaired.set(ip, now); o.event('unpaired', `${ip}: not paired (or paired before “New code”)`); }
        return send(401, JSON.stringify({ error: pair ? 'code' : (dev ? 'code' : 'unpaired') }));
      }
      if (Math.abs(now - ts) > SKEW_MS) return send(401, JSON.stringify({ error: 'time', time: now }));   // a good signature, an old time
      if (st.used.has(sig)) return send(401, '{"error":"again"}');
      st.used.set(sig, now + 2 * SKEW_MS);
      if (st.used.size > 2000) for (const [k, t] of st.used) if (t < now) st.used.delete(k);
      st.fails.delete(ip);

      let j = {};
      if (body) { try { j = JSON.parse(body) || {}; } catch (e) { return send(400, '{"error":"bad"}'); } }
      if (req.method === 'POST' && p === '/ls/pair') {
        const nonce = String(j.nonce || ''), name = String(j.name || ip).slice(0, 60);
        if (!/^[0-9a-f]{32,64}$/.test(nonce)) return send(400, '{"error":"bad"}');
        const id = crypto.randomBytes(6).toString('hex'), dkey = crypto.randomBytes(32).toString('hex');
        const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', pairKey(st.code, nonce), iv);
        const box = Buffer.concat([c.update(dkey, 'utf8'), c.final()]);
        st.paired[id] = { name, key: dkey, at: now, ip };
        save();
        st.clients.set(id, { name, ip, at: now });
        if (o.event) o.event('paired', `${name} (${ip}) paired`);
        return send(200, JSON.stringify({ id, iv: iv.toString('hex'), box: box.toString('hex'), tag: c.getAuthTag().toString('hex'), name: os.hostname() }));
      }
      if (pair) return send(401, '{"error":"code"}');
      const prev = st.clients.get(who);
      st.clients.set(who, { name: dev.name, ip, at: now });
      if (!prev || now - prev.at > 60000) { if (o.event) o.event('connected', `${dev.name} (${ip}) connected`); }
      if (req.method === 'GET' && p === '/ls/state') return send(200, o.state());
      if (req.method === 'POST' && p === '/ls/run') {
        const id = String(j.id || '');
        if (!id || id.length > 200) return send(400, '{"error":"no action"}');
        return o.run(id, dev.name) ? send(200, '{"ok":true}') : send(503, '{"error":"window"}');
      }
      if (req.method === 'GET' && p === '/ls/frame') {
        if (o.want) o.want();
        const f = o.frame && o.frame();
        if (!f || !f.buf || !f.buf.length) return send(204);
        return send(200, f.buf, 'image/jpeg');
      }
      send(404, '{"error":"unknown"}');
    });
  }

  load();
  apply();
  return { info, set, renew, close: () => { st.on = false; apply(); }, get on() { return st.on; }, get port() { return st.port; } };
}

module.exports = { createRemoteServer, sign, pairKey, RC_PORT };
