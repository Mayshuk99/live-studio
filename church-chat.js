'use strict';
// Messages between the church's programs (SoftProjector Pro, Live Studio, Service Player): short texts that pop up on the
// other operators' screens. One UDP port for all of them (47396), sent to every network's broadcast address and to this
// computer. Plain text only (500 characters); nothing in a message is ever run or opened.
//   { app: 'church-msg', v: 1, from, id, seq, type: 'here' }                       every 4 s: this program is on
//   { … type: 'msg', to: 'all' | program, text, urgent }                           repeated until every program it is for answers
//   { … type: 'ack' | 'seen', for: id, n: seq }                                    arrived / the operator pressed OK or answered
// This file is the same in every program (SoftProjector has it inside main.js). chat-box.js is the part that is seen.
const CHAT_PORT = 47396, CHAT_APPS = ['softprojector', 'live-studio', 'service-player'];
/** o: { app, log(…), on(event, data) } — events: 'msg' { from, id, seq, text, urgent, at }, 'state' { seq, got: [app], seen: [app], failed: [app] },
 *  'who' [app], and with o.video: 'video' { title, dur, left, paused } | null (what SoftProjector plays, from UDP 47391) */
function createChat(o) {
  const dgram = require('dgram'), os = require('os'), crypto = require('crypto');
  const id = crypto.randomBytes(4).toString('hex'), log = o.log || (() => {});
  const peers = new Map(), got = new Map(), sent = new Map(), flood = new Map();       // app → last heard; 'id:seq' → time; seq → what was sent
  let sock = null, seq = 0, tick = null, retry = null, off = false, whoKey = '', addr = null, addrAt = 0, vsock = null, vAt = 0;
  const emit = (e, d) => { try { o.on(e, d); } catch (x) { log('messages', x.message); } };
  const targets = () => {
    if (addr && Date.now() - addrAt < 30000) return addr;
    const out = new Set(['127.0.0.1']);
    for (const list of Object.values(os.networkInterfaces())) for (const a of list || []) {
      if ((a.family !== 'IPv4' && a.family !== 4) || a.internal || !a.netmask) continue;
      const ip = a.address.split('.').map(Number), m = a.netmask.split('.').map(Number);
      if (ip.length === 4 && m.length === 4) out.add(ip.map((x, i) => (x & m[i]) | (~m[i] & 255)).join('.'));
    }
    addrAt = Date.now(); return (addr = [...out]);
  };
  const put = (m) => {
    if (!sock) return;
    const b = Buffer.from(JSON.stringify(Object.assign({ app: 'church-msg', v: 1, from: o.app, id }, m)));
    for (const t of targets()) { try { sock.send(b, CHAT_PORT, t, () => { /* nobody there is fine */ }); } catch (e) { /* no network */ } }
  };
  const online = () => CHAT_APPS.filter(a => a !== o.app && Date.now() - (peers.get(a) || 0) < 13000);
  const who = () => { const l = online(), k = l.join(); if (k !== whoKey) { whoKey = k; emit('who', l); } };
  const clean = (t) => String(t).replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f\u2028-\u202e\u2066-\u2069]/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, 500);
  const state = (s) => emit('state', { seq: s.seq, got: [...s.got], seen: [...s.seen], failed: s.over ? s.want.filter(a => !s.got.has(a)) : [] });
  function heard(buf) {
    if (buf.length > 4000) return;
    let m; try { m = JSON.parse(buf.toString('utf8')); } catch (e) { return; }
    if (!m || m.app !== 'church-msg' || !CHAT_APPS.includes(m.from) || typeof m.id !== 'string' || !/^[0-9a-f]{8}$/.test(m.id) || m.id === id) return;
    const now = Date.now();
    if (m.type === 'bye') { peers.delete(m.from); who(); return; }
    if (m.from !== o.app) { const isNew = !online().includes(m.from); peers.set(m.from, now); if (isNew) { put({ type: 'here' }); who(); } }
    if (m.type === 'msg' && typeof m.text === 'string' && Number.isInteger(m.seq) && m.from !== o.app && (m.to === 'all' || m.to === o.app)) {
      put({ type: 'ack', for: m.id, n: m.seq });
      const k = m.id + ':' + m.seq; if (got.has(k)) return;
      got.set(k, now); if (got.size > 400) for (const [x, t] of got) { if (now - t > 60000) got.delete(x); }
      const f = (flood.get(m.id) || []).filter(t => now - t < 10000); if (f.length >= 12) return; f.push(now); flood.set(m.id, f);      // (nobody types that fast)
      const text = clean(m.text); if (!text) return;
      log('message from', m.from, JSON.stringify(text)); emit('msg', { from: m.from, id: m.id, seq: m.seq, text, urgent: m.urgent === true, all: m.to === 'all', at: now });
    } else if ((m.type === 'ack' || m.type === 'seen') && m.for === id && sent.has(m.n)) {
      const s = sent.get(m.n), a = s.got.size + s.seen.size; s.got.add(m.from); if (m.type === 'seen') s.seen.add(m.from);
      if (s.got.size + s.seen.size !== a) state(s);
    }
  }
  function open() {
    if (sock || off) return;
    const s = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    s.on('message', heard);
    s.on('error', (e) => { log('messages', e.message); try { s.close(); } catch (x) { /* */ } if (sock === s) sock = null; clearTimeout(retry); retry = setTimeout(open, 5000); });
    s.bind(CHAT_PORT, () => { try { s.setBroadcast(true); } catch (e) { /* */ } sock = s; put({ type: 'here' }); });
  }
  // what SoftProjector plays (it says so every second on UDP 47391)
  function openVideo() {
    if (!o.video || vsock || off) return;
    const s = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    s.on('message', (buf) => {
      let m; try { m = JSON.parse(buf.toString('utf8')); } catch (e) { return; }
      if (!m || m.app !== 'softprojector' || !('video' in m)) return;
      const v = m.video; vAt = Date.now();
      emit('video', v && +v.dur > 0 && isFinite(+v.left) ? { title: clean(v.title || '').slice(0, 90), dur: +v.dur, left: Math.max(0, +v.left), paused: !!v.paused, loop: !!v.loop } : null);
    });
    s.on('error', (e) => { log('video time', e.message); try { s.close(); } catch (x) { /* */ } vsock = null; setTimeout(openVideo, 5000); });
    s.bind(47391, () => { vsock = s; });
  }
  return {
    id, online,
    start() { off = false; open(); openVideo(); clearInterval(tick); tick = setInterval(() => { put({ type: 'here' }); who(); if (vAt && Date.now() - vAt > 6000) { vAt = 0; emit('video', null); } }, 4000); },
    stop() { if (sock) put({ type: 'bye' }); off = true; clearInterval(tick); clearTimeout(retry); const a = [sock, vsock]; sock = vsock = null; setTimeout(() => a.forEach(s => { try { if (s) s.close(); } catch (e) { /* */ } }), 60); },
    /** → { seq, want: [app] }: who it is for and is on. Not on = not delivered (said in 'state') */
    send(to, text, urgent) {
      text = clean(text || ''); if (!text) return null;
      to = CHAT_APPS.includes(to) && to !== o.app ? to : 'all';
      const s = { seq: ++seq, want: to === 'all' ? online() : [to], got: new Set(), seen: new Set(), over: false }; sent.set(s.seq, s); if (sent.size > 100) sent.delete(sent.keys().next().value);
      const m = { type: 'msg', to, seq: s.seq, text, urgent: !!urgent };
      for (const t of [0, 150, 500, 1500, 3500, 6000]) setTimeout(() => { if (t === 0 || !s.want.length || s.want.some(a => !s.got.has(a))) put(m); }, t);
      setTimeout(() => { s.over = true; if (!s.got.size && !s.want.length) emit('state', { seq: s.seq, got: [], seen: [], failed: ['all'] }); else state(s); }, 7500);
      log('message to', to, JSON.stringify(text));
      return { seq: s.seq, to, text, urgent: !!urgent, want: s.want, at: Date.now() };
    },
    seen(from, n) { if (typeof from !== 'string' || !Number.isInteger(n)) return; for (const t of [0, 200, 800]) setTimeout(() => put({ type: 'seen', for: from, n }), t); },
  };
}
module.exports = { createChat, CHAT_PORT };
