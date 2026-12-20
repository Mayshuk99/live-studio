/* Service plan — one plan of the service shared by SoftProjector Pro, Live Studio and Church Cameras on the church's
 * network (Dec 2026). The same code is in all three programs (SoftProjector Pro: inside main.js, "BEGIN service-plan").
 *
 *   plan   { id, rev, title, date, verse, items: [{ id, text, kind, title, who, time }], from, cleared }
 *   state  { now: an item's id or null, done: [item ids] } (+ the change counters that set them: seq, nowSeq, marks)
 *
 * Bring the plan in on any of the three computers (SoftProjector: its PDF; Live Studio: a photo, PDF or Word file;
 * Church Cameras: typed or pasted) and the other two have it within a second. Make a part NOW or tick it off on any of
 * them and it changes on all of them: the newest change wins (a counter, as in Church Cameras' play bar). A newer
 * plan replaces an older one everywhere.
 *
 * UDP 47394, to each network's broadcast address and 127.0.0.1: when something changes (three times — a datagram can
 * get lost) and every 5 seconds while there is a plan. Each program keeps the plan in a file of its own, so it is still
 * there after a restart. What comes in: at most 60 KB, JSON, this kind only, checked field by field; nothing in it is
 * ever run. Pure Node (no Electron); Node 16 is enough (Church Cameras on Windows 7 runs Electron 22).
 */
'use strict';
const dgram = require('dgram');
const os = require('os');
const fs = require('fs');
const crypto = require('crypto');

const PORT = 47394;
const KINDS = ['song', 'sermon', 'prayer', 'reading', 'video', 'news', 'offering', 'communion', 'part', 'other'];

// ------------------------------------------------------------------ reading a plan from its lines of text
// (SoftProjector reads the PDF's text, Live Studio a photo / PDF / Word file; both hand the lines here)
// (a whole word in any alphabet: JavaScript's \b only knows Latin letters)
const W = (src, flags) => new RegExp(src.replace(/\\b/g, '(?:(?<!\\p{L})|(?!\\p{L}))'), (flags || 'i') + 'u');
const RULES = [
  ['sermon', W('проповед|проповід|\\bслово\\b|назидани|sermon|message|preach')],
  ['song', W('пени[ея]|\\bспів|песн|пісн|гимн|прославлени|поклонени|\\bхор\\b|хоров|choir|worship|hymn|\\bsong|singing')],
  ['communion', W('вечер[яию]\\s+господн|причаст|хлебопреломл|communion|lord.?s supper')],
  ['offering', W('пожертвов|\\bсбор\\b|десятин|offering|tithe')],
  ['reading', W('чтени[ея]|читанн|писани[ея]|reading|scripture')],
  ['video', W('видео|відео|\\bvideo|ролик|фильм|\\bклип')],
  ['news', W('объявлени|оголошенн|announcement|notices|\\bnews\\b')],
  ['prayer', W('молитв|prayer|\\bpray|благословени|benediction|приветстви|привітанн|welcome|greeting')],
  ['part', W('участи|свидетельств|свідоцтв|стихотворени|\\bстих[иа]?\\b|poem|testimon|special|сценк|drama|детск|дитяч')],
];
const REF_RE = /^\s*((?:[1-4]\s*-?\s*)?[A-Za-zА-Яа-яЁёІіЇїЄєҐґ][A-Za-zА-Яа-яЁёІіЇїЄєҐґ.]{1,24}\.?)\s+(\d{1,3})\s*[:.]\s*(\d{1,3})(?:\s*[-–—]\s*(\d{1,3}))?/;
const BULLET_RE = /^[\s•●○◦▪■□►▶‣⁃∙·*\-–—\u2022\u25cf\uf0a7\uf0b7\uf076\uf0d8\uf0fc\uf06e\uf0a8]+/;
const NUM_RE = /^\s*\d{1,2}\s*[.)]\s+/;
const TIME_RE = /^\s*(\d{1,2}[:.]\d{2})\s*(am|pm|a\.m\.|p\.m\.)?\s*[-–—:]?\s*/i;
const HEAD_RE = /^(план\s+(богослужени|служени|служінн|вечера|собрани)\p{L}*|порядок\s+(богослужени|служени)\p{L}*|программа|програма|order\s+of\s+(the\s+)?service|service\s+(plan|order)|program(me)?|run\s+sheet|set\s*list)[\s:.]*$/iu;
const DATE_RE = /(\d{1,2})\s*([/.])\s*(\d{1,2})\s*\2\s*(\d{2,4})/;

function classify(text) {
  for (const [kind, re] of RULES) if (re.test(text)) return kind;
  if (REF_RE.test(text)) return 'reading';
  return 'other';
}
// "Общее пение – О Боже мой" → title "О Боже мой"; "Проповедь к молитве – Марк Ш" → who "Марк Ш"
function splitItem(text, kind) {
  const m = /^(.*?)\s+[–—-]\s+(.+)$/.exec(text) || /^(.*?):\s+(.+)$/.exec(text);
  const head = m ? m[1].trim() : text, tail = m ? m[2].trim().replace(/[.;]+$/, '') : '';
  if (kind === 'song' || kind === 'video' || kind === 'reading') return { title: tail || '', who: '' };
  if (kind === 'sermon' || kind === 'prayer' || kind === 'part') {
    // "молитва Пастора" / "пастора": the pastor
    const past = /пастор|pastor/i.test(head) && !tail ? 'Pastor' : '';
    return { title: '', who: tail || past };
  }
  return { title: tail, who: '' };
}
function isoDate(m) {
  let a = +m[1], b = +m[3], y = +m[4];
  if (y < 100) y += 2000;
  const [mo, d] = m[2] === '/' ? [a, b] : [b, a];     // 12/06/26 = December 6 (US); 06.12.2026 = 6 December
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return '';
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}
/** lines of text → { title, date, verse, verseText, items: [{ text, kind, title, who, time }] } */
function parsePlanText(input) {
  const raw = (Array.isArray(input) ? input : String(input || '').split(/\r?\n/)).map(l => String(l || '').replace(/\s+/g, ' ').trim());
  let lines = raw.filter(Boolean);
  let title = '', date = '', verse = '', verseText = '';
  let start = 0;
  // the heading of the list ("План Богослужения", "Order of service" …): the parts come after it
  const head = lines.findIndex(l => HEAD_RE.test(l.replace(BULLET_RE, '')));
  // the title: the line with the date (or the line before the heading, or the first line)
  const dIdx = lines.findIndex((l, i) => (head < 0 || i < head) && DATE_RE.test(l));
  if (dIdx >= 0) {
    const m = DATE_RE.exec(lines[dIdx]);
    date = isoDate(m);
    title = lines[dIdx].replace(m[0], '').replace(/[\s,–—-]+$/, '').trim();
  }
  // a Bible verse at the top (an epigraph): "Исаии 9:6. “Ибо младенец …”"
  const top = head >= 0 ? head : Math.min(lines.length, dIdx >= 0 ? dIdx + 1 : 2);
  for (let i = 0; i < top; i++) {
    const m = REF_RE.exec(lines[i]);
    if (m && m.index === 0 && i !== dIdx) {
      verse = m[0].trim();
      // its words can run over several lines, up to the title
      const end = dIdx > i ? dIdx : head > i ? head : i + 1;
      verseText = lines.slice(i, end).join(' ').slice(m[0].length).replace(/^[\s.:,]+/, '').trim();
      break;
    }
  }
  if (head >= 0) start = head + 1;
  else if (dIdx >= 0) start = dIdx + 1;
  else {
    // no heading, no date: the first line is the title if it does not look like a part
    if (lines.length > 1 && classify(lines[0]) === 'other' && !BULLET_RE.test(raw.find(Boolean) || '')) { title = lines[0]; start = 1; }
  }
  if (!title && head > 0 && !REF_RE.test(lines[head - 1])) title = lines[head - 1];
  const body = lines.slice(start);
  // bullets or numbers in front of most lines: a line without one continues the part before it
  const marked = body.filter(l => BULLET_RE.test(l) || NUM_RE.test(l)).length;
  const useMarks = marked >= Math.max(2, Math.ceil(body.length * 0.5));
  const items = [];
  for (const l of body) {
    const isNew = !useMarks || BULLET_RE.test(l) || NUM_RE.test(l) || TIME_RE.test(l);
    let t = l.replace(BULLET_RE, '').replace(NUM_RE, '').trim();
    if (!t) continue;
    if (!isNew && items.length) { items[items.length - 1].text += ' ' + t; continue; }
    let time = '';
    const tm = TIME_RE.exec(t);
    if (tm && /\d/.test(tm[1])) { time = tm[1].replace('.', ':') + (tm[2] ? ' ' + tm[2].replace(/\./g, '').toUpperCase() : ''); t = t.slice(tm[0].length).trim(); }
    items.push({ text: t.replace(/\s*[.;]+$/, ''), time });
  }
  for (const it of items) {
    it.text = it.text.replace(/\s+[–—-]\s+/g, ' – ').replace(/\s+[–—-]\s*$/, '').trim();
    it.kind = classify(it.text);
    Object.assign(it, splitItem(it.text, it.kind));
  }
  return { title, date, verse, verseText, items };
}

// ------------------------------------------------------------------ checking what comes in
const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');
function cleanPlan(p) {
  if (!p || typeof p !== 'object' || typeof p.id !== 'string' || !/^[\w-]{4,40}$/.test(p.id)) return null;
  const rev = Number(p.rev);
  if (!Number.isFinite(rev) || rev <= 0) return null;
  const items = Array.isArray(p.items) ? p.items.slice(0, 200).map(it => ({
    id: str(it && it.id, 24), text: str(it && it.text, 300), kind: KINDS.includes(it && it.kind) ? it.kind : 'other',
    title: str(it && it.title, 200), who: str(it && it.who, 120), time: str(it && it.time, 12),
  })).filter(it => /^[\w-]{1,24}$/.test(it.id) && it.text) : [];
  return {
    id: p.id, rev, title: str(p.title, 200), date: /^\d{4}-\d{2}-\d{2}$/.test(p.date || '') ? p.date : '', verse: str(p.verse, 60),
    verseText: str(p.verseText, 600), items, cleared: !!p.cleared,
    from: p.from && typeof p.from === 'object' ? { app: str(p.from.app, 30), host: str(p.from.host, 80), file: str(p.from.file, 200) } : null,
  };
}
// state: NOW and each tick are kept with the change counter that set them, so two computers ticking different parts at
// the same moment both keep their tick; for the same thing the newest change wins (then the name, so all agree)
const later = (a, b) => (a.seq - b.seq) || (a.by > b.by ? 1 : a.by < b.by ? -1 : 0);
function cleanState(s, plan) {
  const ids = new Set((plan ? plan.items : []).map(i => i.id));
  const out = { seq: 0, by: '', at: 0, now: null, nowSeq: 0, nowBy: '', marks: {}, done: [] };
  if (!s || typeof s !== 'object') return out;
  const num = v => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Math.floor(Number(v)) : 0);
  out.seq = num(s.seq); out.by = str(s.by, 80); out.at = Number(s.at) || 0;
  out.now = typeof s.now === 'string' && ids.has(s.now) ? s.now : null;
  out.nowSeq = num(s.nowSeq != null ? s.nowSeq : s.seq); out.nowBy = str(s.nowBy != null ? s.nowBy : s.by, 80);
  if (s.marks && typeof s.marks === 'object') {
    for (const [id, m] of Object.entries(s.marks)) if (ids.has(id) && m && typeof m === 'object') out.marks[id] = { on: !!m.on, seq: num(m.seq), by: str(m.by, 80) };
  } else if (Array.isArray(s.done)) {
    for (const id of s.done) if (typeof id === 'string' && ids.has(id)) out.marks[id] = { on: true, seq: out.seq, by: out.by };
  }
  for (const m of Object.values(out.marks)) if (m.seq > out.seq) out.seq = m.seq;
  if (out.nowSeq > out.seq) out.seq = out.nowSeq;
  out.done = Object.keys(out.marks).filter(id => out.marks[id].on);
  return out;
}
// both sides' changes together; .gained: theirs had something newer, .behind: ours had something they lack
function mergeState(mine, theirs) {
  const out = { seq: Math.max(mine.seq, theirs.seq), by: mine.by, at: Math.max(mine.at, theirs.at), now: mine.now, nowSeq: mine.nowSeq, nowBy: mine.nowBy, marks: Object.assign({}, mine.marks), done: [] };
  let gained = false, behind = false;
  const n = later({ seq: theirs.nowSeq, by: theirs.nowBy }, { seq: mine.nowSeq, by: mine.nowBy });
  if (n > 0) { out.now = theirs.now; out.nowSeq = theirs.nowSeq; out.nowBy = theirs.nowBy; gained = true; } else if (n < 0) behind = true;
  for (const id of new Set([...Object.keys(mine.marks), ...Object.keys(theirs.marks)])) {
    const a = mine.marks[id], b = theirs.marks[id];
    if (b && (!a || later(b, a) > 0)) { out.marks[id] = b; gained = true; } else if (a && (!b || later(a, b) > 0)) behind = true;
  }
  out.done = Object.keys(out.marks).filter(id => out.marks[id].on);
  return { state: out, gained, behind };
}
const newerPlan = (a, b) => !b || a.rev > b.rev || (a.rev === b.rev && a.id > b.id);

// ------------------------------------------------------------------ the link
/**
 * o.app     'softprojector' | 'live-studio' | 'church-cameras'
 * o.file()  where this program keeps the plan (JSON)
 * o.log(s)  a line for the program's log
 * o.onChange(doc, why, from)   the plan or its state changed (why: 'plan' | 'state'; from: who changed it, or null = here)
 * o.port    (tests) another port
 */
function createPlanLink(o) {
  const port = o.port || PORT;
  const me = { app: String(o.app || 'program'), host: os.hostname(), id: crypto.randomBytes(5).toString('hex') };
  const meKey = `${me.app}@${me.host}#${me.id}`;
  const log = o.log || (() => {});
  let doc = { plan: null, state: cleanState(null, null) };
  let sock = null, on = false, beat = null, soon = null;
  const peers = new Map();
  try {
    const d = JSON.parse(fs.readFileSync(o.file(), 'utf8'));
    const p = cleanPlan(d && d.plan);
    if (p) doc = { plan: p, state: cleanState(d.state, p) };
  } catch (e) { /* none yet */ }
  const save = () => { try { fs.writeFileSync(o.file(), JSON.stringify(doc)); } catch (e) { log('service plan: could not save ' + e.message); } };
  const changed = (why, from) => { try { if (o.onChange) o.onChange(doc, why, from || null); } catch (e) { log('service plan: ' + e.message); } };

  function targets() {
    const out = new Set(['127.0.0.1']);
    for (const list of Object.values(os.networkInterfaces())) {
      for (const a of list || []) {
        if (a.family !== 'IPv4' && a.family !== 4) continue;
        if (a.internal || !a.netmask) continue;
        const ip = a.address.split('.').map(Number), mask = a.netmask.split('.').map(Number);
        out.add(ip.map((b, i) => (b | (~mask[i] & 255)) & 255).join('.'));
      }
    }
    return [...out];
  }
  function send() {
    if (!sock || !doc.plan) return;
    const buf = Buffer.from(JSON.stringify({ app: 'service-plan', v: 1, from: me, plan: doc.plan, state: doc.state }));
    if (buf.length > 60000) { log('service plan: too long to send (' + buf.length + ' bytes)'); return; }
    for (const t of targets()) { try { sock.send(buf, port, t, () => {}); } catch (e) { /* that network went away */ } }
  }
  function burst() { send(); setTimeout(send, 300); setTimeout(send, 1200); }
  function sendSoon() { if (soon) return; soon = setTimeout(() => { soon = null; send(); }, 400 + Math.random() * 400); }

  function receive(buf, rinfo) {
    if (buf.length > 60000) return;
    let m;
    try { m = JSON.parse(buf.toString('utf8')); } catch (e) { return; }
    if (!m || m.app !== 'service-plan' || m.v !== 1 || !m.from || typeof m.from.id !== 'string' || m.from.id === me.id) return;
    peers.set(m.from.id, { app: str(m.from.app, 30), host: str(m.from.host, 80), addr: rinfo.address, at: Date.now() });
    const p = cleanPlan(m.plan);
    if (!p) return;
    const from = { app: str(m.from.app, 30), host: str(m.from.host, 80) };
    if (!doc.plan || (p.id !== doc.plan.id && newerPlan(p, doc.plan))) {
      doc = { plan: p, state: cleanState(m.state, p) };
      save(); changed('plan', from);
      log(`service plan: “${p.title || p.items.length + ' parts'}” from ${from.app} on ${from.host}`);
      return;
    }
    if (p.id !== doc.plan.id) { sendSoon(); return; }       // theirs is older: let them have ours
    const r = mergeState(doc.state, cleanState(m.state, doc.plan));
    if (r.gained) { doc.state = r.state; save(); changed('state', from); }
    if (r.behind) sendSoon();
  }

  function start(enable) {
    enable = enable !== false;
    if (enable === on) return;
    on = enable;
    if (!on) {
      clearInterval(beat); beat = null;
      if (sock) { try { sock.close(); } catch (e) { /* */ } sock = null; }
      return;
    }
    try {
      sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      sock.on('error', e => { log('service plan: network ' + e.message); });
      sock.on('message', (b, r) => { try { receive(b, r); } catch (e) { log('service plan: ' + e.message); } });
      sock.bind(port, () => { try { sock.setBroadcast(true); } catch (e) { /* */ } burst(); });
    } catch (e) { log('service plan: could not listen: ' + e.message); sock = null; }
    beat = setInterval(send, 5000);
    if (beat.unref) beat.unref();
  }

  function mutate(fn) {
    if (!doc.plan) return doc;
    const st = cleanState(doc.state, doc.plan);
    const seq = (st.seq || 0) + 1;
    fn(st, { seq, by: meKey });
    st.seq = seq; st.by = meKey; st.at = Date.now();
    doc = { plan: doc.plan, state: cleanState(st, doc.plan) };
    save(); burst(); changed('state', null);
    return doc;
  }
  /** a new plan from parsePlanText()'s result: replaces the one on every computer */
  function setPlan(parsed, source) {
    const items = (parsed.items || []).map((it, i) => Object.assign({}, it, { id: 'i' + (i + 1) }));
    const p = cleanPlan({ id: crypto.randomBytes(6).toString('hex'), rev: Date.now(), title: parsed.title, date: parsed.date, verse: parsed.verse,
      verseText: parsed.verseText, items, from: Object.assign({ app: me.app, host: me.host }, source || {}) });
    doc = { plan: p, state: cleanState({ seq: 1, by: meKey, at: Date.now() }, p) };
    save(); burst(); changed('plan', null);
    return doc;
  }
  function clear() {
    doc = { plan: { id: crypto.randomBytes(6).toString('hex'), rev: Date.now(), title: '', date: '', verse: '', verseText: '', items: [], cleared: true, from: { app: me.app, host: me.host, file: '' } }, state: cleanState(null, null) };
    save(); burst(); changed('plan', null);
    return doc;
  }
  /** make a part NOW (null: none); check: the part that was NOW before is ticked off */
  function setNow(id, check) {
    return mutate((st, c) => {
      if (check && st.now && st.now !== id && !(st.marks[st.now] && st.marks[st.now].on)) st.marks[st.now] = { on: true, seq: c.seq, by: c.by };
      st.now = id || null; st.nowSeq = c.seq; st.nowBy = c.by;
      if (id && st.marks[id] && st.marks[id].on) st.marks[id] = { on: false, seq: c.seq, by: c.by };
    });
  }
  function setDone(id, done) {
    return mutate((st, c) => { st.marks[id] = { on: !!done, seq: c.seq, by: c.by }; });
  }
  function peerList() {
    const now = Date.now();
    return [...peers.values()].filter(p => now - p.at < 15000).map(p => ({ app: p.app, host: p.host, addr: p.addr }));
  }
  return { get: () => doc, setPlan, clear, setNow, setDone, start, peers: peerList, me, get on() { return on; } };
}

module.exports = { createPlanLink, parsePlanText, classify, KINDS, PORT };
