/* Service plan — one plan of the service shared by SoftProjector Pro, Live Studio and Church Cameras on the church's
 * network (Dec 2026). The same code is in all three programs (SoftProjector Pro: inside main.js, "BEGIN service-plan").
 *
 *   plan   { id, rev, title, date, verse, items: [{ id, text, kind, title, who, time }], from, cleared }
 *   state  { now: an item's id or null, done: [item ids] } (+ the change counters that set them: seq, nowSeq, marks)
 *
 * Bring the plan in on any of the three computers (SoftProjector: its PDF or Word file; Live Studio: a photo, PDF or
 * Word file; Church Cameras: a Word or text file, or typed / pasted — wordLines() below reads .docx and old .doc) and the other two have it within a second. Make a part NOW or tick it off on any of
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
const zlib = require('zlib');
const path = require('path');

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
// dates with the month's name: "December 20, 2026", "Dec 20", "20 December 2026", "20 декабря 2026", "20 грудня"
const MONTHS = [['jan(?:uary)?', 'январ[ья]', 'січ(?:ня|ень)'], ['feb(?:ruary)?', 'феврал[ья]', 'лют(?:ого|ий)'], ['mar(?:ch)?', 'марта?', 'берез(?:ня|ень)'],
  ['apr(?:il)?', 'апрел[ья]', 'квіт(?:ня|ень)'], ['may', 'ма[йя]', 'трав(?:ня|ень)'], ['june?', 'июн[ья]', 'черв(?:ня|ень)'], ['july?', 'июл[ья]', 'лип(?:ня|ень)'],
  ['aug(?:ust)?', 'августа?', 'серп(?:ня|ень)'], ['sep(?:t|tember)?', 'сентябр[ья]', 'верес(?:ня|ень)'], ['oct(?:ober)?', 'октябр[ья]', 'жовт(?:ня|ень)'],
  ['nov(?:ember)?', 'ноябр[ья]', 'листопада?'], ['dec(?:ember)?', 'декабр[ья]', 'груд(?:ня|ень)']];
const MON_SRC = MONTHS.map(m => m.join('|')).join('|');
// (not "Mark 3:16": no ":" or "." and a number after the day)
const DATE_MD = W(`\\b(${MON_SRC})\\b\\.?\\s+(\\d{1,2})(?!\\d)(?:st|nd|rd|th)?\\b(?!\\s*[:.]\\d)(?:,?\\s+(\\d{4})(?!\\d))?`);
const DATE_DM = W(`(?<!\\d)(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${MON_SRC})\\b\\.?(?:,?\\s+(\\d{4})(?!\\d))?`);
const monthOf = w => { const x = w.toLowerCase(); return MONTHS.findIndex(m => m.some(k => new RegExp('^(?:' + k + ')$', 'u').test(x))) + 1; };
/** a date in a line → { iso, at, len } (the numbers first, then a month's name) */
function findDate(line) {
  const ymd = (y, mo, d) => (mo >= 1 && mo <= 12 && d >= 1 && d <= 31 ? `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}` : '');
  let m = DATE_RE.exec(line);
  if (m) { const iso = isoDate(m); if (iso) return { iso, at: m.index, len: m[0].length }; }
  const year = y => (y ? +y : new Date().getFullYear());
  m = DATE_DM.exec(line);
  if (m) { const iso = ymd(year(m[3]), monthOf(m[2]), +m[1]); if (iso) return { iso, at: m.index, len: m[0].length }; }
  m = DATE_MD.exec(line);
  if (m) { const iso = ymd(year(m[3]), monthOf(m[1]), +m[2]); if (iso) return { iso, at: m.index, len: m[0].length }; }
  return null;
}

function classify(text) {
  for (const [kind, re] of RULES) if (re.test(text)) return kind;
  if (REF_RE.test(text)) return 'reading';
  return 'other';
}
// "Общее пение – О Боже мой" → title "О Боже мой"; "Проповедь к молитве – Марк Ш" → who "Марк Ш"
function splitItem(text, kind) {
  const m = /^(.*?)\s+[–—-]\s+(.+)$/.exec(text) || /^(.*?):\s+(.+)$/.exec(text);
  const head = m ? m[1].trim() : text, tail = m ? m[2].trim().replace(/[.;]+$/, '') : '';
  if (kind === 'song' || kind === 'video' || kind === 'reading') {
    // "Worship: Great Are You Lord – Band" (a table row: the leader last) / "Scripture reading – John 3:16-21 – Mark"
    const hc = m && /^(.*?):\s+(.+)$/.exec(head), tt = /^(.*?)\s+[–—]\s+(.+)$/.exec(tail);
    if (hc && tail) return { title: hc[2].trim(), who: tail };
    if (tt) return { title: tt[1].trim(), who: tt[2].trim() };
    return { title: tail || '', who: '' };
  }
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
function parsePlanText(input, opts) {
  opts = opts || {};
  const raw = (Array.isArray(input) ? input : String(input || '').split(/\r?\n/)).map(l => String(l || '').replace(/\s+/g, ' ').trim());
  let lines = raw.filter(Boolean);
  let title = '', date = '', verse = '', verseText = '';
  let start = 0;
  // the heading of the list ("План Богослужения", "Order of service" …): the parts come after it
  const head = lines.findIndex(l => HEAD_RE.test(l.replace(BULLET_RE, '')));
  // the title: the line with the date (or the line before the heading, or the first line)
  const dIdx = lines.findIndex((l, i) => (head < 0 || i < head) && i < 8 && findDate(l));
  if (dIdx >= 0) {
    const f = findDate(lines[dIdx]), l = lines[dIdx];
    date = f.iso;
    title = (l.slice(0, f.at) + ' ' + l.slice(f.at + f.len)).replace(/\s+/g, ' ').replace(/^[\s,–—-]+|[\s,–—-]+$/g, '').trim();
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
  // (a Word file: each paragraph is whole — none of them continues the one before)
  const useMarks = !opts.paragraphs && marked >= Math.max(2, Math.ceil(body.length * 0.5));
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

// ------------------------------------------------------------------ Word files → lines (Dec 2026)
// .docx: word/document.xml — one line a paragraph; a paragraph in a bulleted / numbered list gets "• " (as the PDF of
// the same file has); a table row is one line ("10:00 Welcome – Pastor"); text boxes too. Old .doc (Word 97–2003):
// the text through its piece table. No outside programs.
const XML_ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const xmlText = t => t.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : +e.slice(1)) : (XML_ENT[e] != null ? XML_ENT[e] : m));
function unzipOne(buf, name) {
  let e = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 70000); i--) if (buf.readUInt32LE(i) === 0x06054b50) { e = i; break; }
  if (e < 0) throw new Error('not a Word file (.docx)');
  const n = buf.readUInt16LE(e + 10);
  let p = buf.readUInt32LE(e + 16);
  for (let k = 0; k < n && p + 46 <= buf.length; k++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20), nl = buf.readUInt16LE(p + 28), xl = buf.readUInt16LE(p + 30), cl = buf.readUInt16LE(p + 32), off = buf.readUInt32LE(p + 42);
    if (buf.toString('utf8', p + 46, p + 46 + nl) === name) {
      const d = off + 30 + buf.readUInt16LE(off + 26) + buf.readUInt16LE(off + 28), data = buf.subarray(d, d + csize);
      return method === 0 ? data : method === 8 ? zlib.inflateRawSync(data) : null;
    }
    p += 46 + nl + xl + cl;
  }
  return null;
}
const TIME_CELL = /^\d{1,2}[:.]\d{2}(\s*[ap]\.?m\.?)?$/i;
const rowLine = cells => {
  const c = cells.map(x => x.replace(/\s+/g, ' ').trim()).filter(Boolean);
  if (!c.length || /^(time|время|час|#|№)$/i.test(c[0])) return '';
  return TIME_CELL.test(c[0]) && c.length > 1 ? c[0] + ' ' + c.slice(1).join(' – ') : c.join(' – ');
};
function docxLines(buf) {
  const x = unzipOne(buf, 'word/document.xml');
  if (!x) throw new Error('no text in this Word file');
  const xml = x.toString('utf8').replace(/<mc:Fallback>[\s\S]*?<\/mc:Fallback>/g, '');   // (a text box is there twice)
  const lines = [], paras = [], rows = [], cells = [];
  const TOK = /<(\/?)w:(p|tbl|tr|tc|t|tab|br|cr|numPr|pStyle|noBreakHyphen)\b([^>]*?)(\/?)>|([^<]+)/g;
  let inT = false, m;
  while ((m = TOK.exec(xml))) {
    if (m[5] != null) { if (inT && paras.length) paras[paras.length - 1].t += xmlText(m[5]); continue; }
    const close = m[1] === '/', tag = m[2], self = m[4] === '/', attrs = m[3] || '', P = paras[paras.length - 1];
    if (tag === 't') { inT = !close && !self; continue; }
    if (tag === 'p') {
      if (!close && !self) paras.push({ t: '', list: false });
      else if (close && paras.length) {
        const q = paras.pop();
        if (cells.length) { cells[cells.length - 1] += (cells[cells.length - 1] ? ' ' : '') + q.t.replace(/\n/g, ' '); continue; }
        for (const l of q.t.split('\n')) if (l.trim()) lines.push((q.list ? '• ' : '') + l.replace(/\s+/g, ' ').trim());
      }
      continue;
    }
    if (!P && !['tr', 'tc', 'tbl'].includes(tag)) continue;
    if (tag === 'tab' && !close) P.t += ' ';
    else if ((tag === 'br' || tag === 'cr') && !close) P.t += '\n';
    else if (tag === 'noBreakHyphen') P.t += '-';
    else if (tag === 'numPr' && !close) P.list = true;
    else if (tag === 'pStyle' && /w:val="(List|Спис)/i.test(attrs)) P.list = true;
    else if (tag === 'tr') { if (!close) rows.push([]); else { const r = rows.pop(); const l = r ? rowLine(r) : ''; if (l) lines.push(l); } }
    else if (tag === 'tc') { if (!close && !self) cells.push(''); else if (close) { const c = cells.pop(); if (rows.length) rows[rows.length - 1].push(c || ''); } }
  }
  return lines;
}
// old Word (.doc): a compound file; the text is in WordDocument, where the piece table (in 0Table / 1Table) says
function docLines(buf) {
  if (buf.length < 512 || buf.readUInt32LE(0) !== 0xe011cfd0) throw new Error('not an old Word file (.doc)');
  const ss = 1 << buf.readUInt16LE(30), mss = 1 << buf.readUInt16LE(32), dirStart = buf.readInt32LE(48), miniCut = buf.readUInt32LE(56);
  const sec = n => 512 + n * ss;
  const fatSecs = []; for (let i = 0; i < 109; i++) { const v = buf.readInt32LE(76 + i * 4); if (v >= 0) fatSecs.push(v); }
  for (let d = buf.readInt32LE(68), k = 0; d >= 0 && k < 1000 && sec(d) + ss <= buf.length; k++) {
    for (let i = 0; i < ss / 4 - 1; i++) { const v = buf.readInt32LE(sec(d) + i * 4); if (v >= 0) fatSecs.push(v); }
    d = buf.readInt32LE(sec(d) + ss - 4);
  }
  const fat = []; for (const f of fatSecs) for (let i = 0; i < ss / 4 && sec(f) + i * 4 + 4 <= buf.length; i++) fat.push(buf.readInt32LE(sec(f) + i * 4));
  const chain = (start, from, size, unit, next) => {
    const out = []; let n = start, k = 0;
    while (n >= 0 && k++ < 200000 && out.length * unit < size + unit) { out.push(from(n)); n = next[n]; if (n === undefined) break; }
    return Buffer.concat(out).subarray(0, size);
  };
  const big = (start, size) => chain(start, n => buf.subarray(sec(n), sec(n) + ss), size, ss, fat);
  const dir = big(dirStart, 1 << 24 > buf.length ? buf.length : 1 << 24);
  const ents = [];
  for (let o = 0; o + 128 <= dir.length; o += 128) {
    const nl = dir.readUInt16LE(o + 64); if (!nl) continue;
    ents.push({ name: dir.toString('utf16le', o, o + Math.max(0, nl - 2)), type: dir[o + 66], start: dir.readInt32LE(o + 116), size: dir.readUInt32LE(o + 120) });
  }
  const root = ents.find(e => e.type === 5);
  let mini = null, minifat = null;
  const stream = (nm) => {
    const e = ents.find(x => x.name === nm && x.type === 2); if (!e) return null;
    if (e.size >= miniCut) return big(e.start, e.size);
    if (!mini) {
      mini = root ? big(root.start, root.size) : Buffer.alloc(0);
      const mf = big(buf.readInt32LE(60), buf.readUInt32LE(64) * ss); minifat = []; for (let i = 0; i + 4 <= mf.length; i += 4) minifat.push(mf.readInt32LE(i));
    }
    return chain(e.start, n => mini.subarray(n * mss, n * mss + mss), e.size, mss, minifat);
  };
  const wd = stream('WordDocument');
  if (!wd || wd.length < 0x1a2 + 8 || wd.readUInt16LE(0) !== 0xa5ec) throw new Error('no text in this Word file');
  const tbl = stream(wd.readUInt16LE(0x0a) & 0x0200 ? '1Table' : '0Table');
  const fcClx = wd.readUInt32LE(0x1a2), lcbClx = wd.readUInt32LE(0x1a6);
  if (!tbl || !lcbClx || fcClx + lcbClx > tbl.length) throw new Error('no text in this Word file');
  let i = fcClx;
  while (tbl[i] === 0x01) i += 3 + tbl.readUInt16LE(i + 1);        // (formatting first)
  if (tbl[i] !== 0x02) throw new Error('no text in this Word file');
  const lcb = tbl.readUInt32LE(i + 1), plc = i + 5, n = (lcb - 4) / 12;
  let text = '';
  for (let k = 0; k < n && text.length < 400000; k++) {
    const cp0 = tbl.readUInt32LE(plc + k * 4), cp1 = tbl.readUInt32LE(plc + (k + 1) * 4), fcv = tbl.readUInt32LE(plc + (n + 1) * 4 + k * 8 + 2);
    const len = cp1 - cp0; if (len <= 0) continue;
    if (fcv & 0x40000000) { const o = (fcv & 0x3fffffff) / 2; text += Buffer.from(wd.subarray(o, o + len)).toString('latin1').replace(/[\x80-\x9f]/g, c => ({ '\x91': "'", '\x92': "'", '\x93': '“', '\x94': '”', '\x96': '–', '\x97': '—', '\x95': '•', '\x85': '…' }[c] || ' ')); }
    else text += wd.toString('utf16le', fcv, fcv + len * 2);
  }
  // only the main text (not headers, footnotes …); fields: keep what they show, not their codes
  text = text.slice(0, wd.readUInt32LE(0x4c) || text.length).replace(/\x13[^\x13\x14\x15]*\x14([^\x15]*)\x15/g, '$1').replace(/\x13[^\x15]*\x15/g, '');
  const lines = [];
  for (const para of text.split(/\r/)) {
    if (para.includes('\x07')) {             // table rows: each cell ends with \x07, a row with one more
      for (const row of para.split(/\x07\x07/)) { const l = rowLine(row.split('\x07').map(c => c.replace(/[\x00-\x1f]/g, ' '))); if (l) lines.push(l); }
      continue;
    }
    for (const l of para.split('\x0b')) { const t = l.replace(/[\x00-\x08\x0c-\x1f]/g, ' ').replace(/\s+/g, ' ').trim(); if (t) lines.push(t); }
  }
  return lines;
}
/** the lines of a Word file (.docx, .docm or old .doc), by what is in it rather than its name */
function wordLines(buf) {
  if (buf.length > 4 && buf.readUInt32LE(0) === 0x04034b50) return docxLines(buf);
  if (buf.length > 4 && buf.readUInt32LE(0) === 0xe011cfd0) return docLines(buf);
  throw new Error('not a Word file');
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

// ------------------------------------------------------------------ the service log (Dec 2026)
// What happens during a service, from all three computers, in one file a day: SoftProjector's screens (each slide of
// words, verses, stage-only verses, videos, translation, black), Church Cameras' switcher (every ATEM program change —
// to the video input too — and play-bar scenes), Live Studio's program, stream, recording, graphics and marks, and the
// plan's NOW. Each program writes its own events and the others' as they come over the network (UDP 47395); a
// computer that missed some (or started late) asks for them again, so each of the three has the whole service.
// For the future "works by itself" mode: what the people did, and when.
const LOG_PORT = 47395;
const dayOf = t => { const d = new Date(t), p2 = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`; };
function cleanEv(e) {
  if (!e || typeof e !== 'object' || typeof e.id !== 'string' || typeof e.type !== 'string' || !(+e.t > 0)) return null;
  const out = {};
  for (const [k, v] of Object.entries(e).slice(0, 24)) {
    if (!/^[a-zA-Z][\w-]{0,30}$/.test(k)) continue;
    if (typeof v === 'string') out[k] = v.slice(0, 300);
    else if (typeof v === 'number' && isFinite(v)) out[k] = v;
    else if (typeof v === 'boolean' || v === null) out[k] = v;
  }
  return out;
}
/**
 * o.app      'softprojector' | 'livestudio' | 'cameras'
 * o.dir()    the folder for the day files (YYYY-MM-DD.jsonl, and YYYY-MM-DD.html to look at)
 * o.log(s), o.onEvent(ev, mine)   (each new event, this program's or another's — e.g. Church Cameras' Watch)
 */
function createServiceLog(o) {
  const port = o.port || LOG_PORT, log = o.log || (() => {});
  const me = { app: String(o.app || 'program'), host: os.hostname(), id: crypto.randomBytes(5).toString('hex') };
  let seq = 0, sock = null, on = false, beat = null, flushT = null, again = null;
  const mine = [];                       // this run's events (to send again when asked), the last 4000
  const pending = [];                    // to send now
  const seen = new Set(), seenDay = { day: '' };
  const peers = new Map();               // id → { app, host, addr, at, skews: [], got: Set of seq, top }
  const file = day => path.join(o.dir(), day + '.jsonl');
  function loadSeen(day) {
    if (seenDay.day === day) return;
    seenDay.day = day; seen.clear();
    try { for (const l of fs.readFileSync(file(day), 'utf8').split('\n')) { const m = /"id":"([^"]+)"/.exec(l); if (m) seen.add(m[1]); } } catch (e) { /* a new day */ }
  }
  function write(ev) {
    const day = dayOf(ev.at);
    loadSeen(day);
    if (seen.has(ev.id)) return false;
    seen.add(ev.id);
    try { fs.mkdirSync(o.dir(), { recursive: true }); fs.appendFileSync(file(day), JSON.stringify(ev) + '\n'); } catch (e) { log('service log: ' + e.message); }
    return true;
  }
  function targets() {
    const out = new Set(['127.0.0.1']);
    for (const list of Object.values(os.networkInterfaces())) for (const a of list || []) {
      if ((a.family !== 'IPv4' && a.family !== 4) || a.internal || !a.netmask) continue;
      const ip = a.address.split('.').map(Number), mask = a.netmask.split('.').map(Number);
      out.add(ip.map((b, i) => (b | (~mask[i] & 255)) & 255).join('.'));
    }
    return [...out];
  }
  function sendTo(msg, addr) {
    if (!sock) return;
    const buf = Buffer.from(JSON.stringify(Object.assign({ app: 'service-log', v: 1, from: me }, msg)));
    if (buf.length > 60000) return;
    for (const t of addr ? [addr] : targets()) { try { sock.send(buf, port, t, () => {}); } catch (e) { /* that network went away */ } }
  }
  function sendEvs(evs, addr, kind) { for (let i = 0; i < evs.length; i += 30) sendTo({ kind: kind || 'ev', evs: evs.slice(i, i + 30) }, addr); }
  function flush() {
    flushT = null;
    if (!pending.length) return;
    const evs = pending.splice(0);
    sendEvs(evs);
    clearTimeout(again); again = setTimeout(() => sendEvs(evs), 900);     // once more (a lost packet)
  }
  /** this program's event: type + a few small fields */
  function add(type, data) {
    const t = Date.now();
    const ev = cleanEv(Object.assign({}, data || {}, { id: `${me.id}.${++seq}`, seq, t, at: t, app: me.app, host: me.host, type: String(type) }));
    if (!ev) return null;
    write(ev);
    mine.push(ev); if (mine.length > 4000) mine.splice(0, 500);
    if (on) { pending.push(ev); if (!flushT) flushT = setTimeout(flush, 30); }
    try { if (o.onEvent) o.onEvent(ev, true); } catch (e) { /* */ }
    return ev;
  }
  function peerOf(from, addr) {
    let p = peers.get(from.id);
    if (!p) { p = { app: str(from.app, 30), host: str(from.host, 80), addr, at: 0, skews: [], got: new Set(), top: 0, asked: 0 }; peers.set(from.id, p); }
    p.at = Date.now(); p.addr = addr;
    return p;
  }
  // the other computer's clock: how far it is from ours (the median of what live events show), so its events sit at our time
  const skewOf = p => { if (!p.skews.length) return 0; const a = [...p.skews].sort((x, y) => x - y); return a[a.length >> 1]; };
  function ask(p, from) {
    const missing = [];
    for (let s = 1; s <= p.top && missing.length < 200; s++) if (!p.got.has(s)) missing.push(s);
    if (missing.length && Date.now() - p.asked > 1500) { p.asked = Date.now(); sendTo({ kind: 'need', to: from.id, seqs: missing }); }
  }
  function receive(buf, rinfo) {
    if (buf.length > 60000) return;
    let m; try { m = JSON.parse(buf.toString('utf8')); } catch (e) { return; }
    if (!m || m.app !== 'service-log' || m.v !== 1 || !m.from || typeof m.from.id !== 'string' || m.from.id === me.id) return;
    const p = peerOf(m.from, rinfo.address);
    if (m.kind === 'need' && m.to === me.id && Array.isArray(m.seqs)) {          // send again what they missed
      const want = new Set(m.seqs.slice(0, 400).map(Number)), old = Date.now() - 18 * 3600e3;
      const evs = mine.filter(e => want.has(e.seq) && e.t > old), have = new Set(evs.map(e => e.seq));
      const gone = [...want].filter(s => !have.has(s) && s >= 1 && s <= seq);
      sendEvs(evs, null, 'again');        // (to everyone: two programs on one computer share the port)
      if (gone.length) sendTo({ kind: 'gone', to: m.from.id, seqs: gone });
      return;
    }
    if (m.kind === 'gone' && m.to === me.id) return;      // (handled below by the sender's id)
    if (m.kind === 'have') { const top = +m.seq || 0; if (top > p.top) p.top = top; ask(p, m.from); return; }
    if ((m.kind === 'ev' || m.kind === 'again') && Array.isArray(m.evs)) {
      for (const raw of m.evs.slice(0, 60)) {
        const e = cleanEv(raw); if (!e || !(e.seq > 0)) continue;
        if (m.kind === 'ev') { p.skews.push(Date.now() - e.t); if (p.skews.length > 25) p.skews.shift(); }
        p.got.add(e.seq); if (e.seq > p.top) p.top = e.seq;
        e.at = Math.round(e.t + skewOf(p));
        if (write(e)) { try { if (o.onEvent) o.onEvent(e, false); } catch (x) { /* */ } }
      }
      ask(p, m.from);
    }
  }
  function receiveGone(buf) {       // the sender doesn't have those any more (older than today's service): stop asking
    let m; try { m = JSON.parse(buf.toString('utf8')); } catch (e) { return; }
    if (m && m.app === 'service-log' && m.kind === 'gone' && m.to === me.id && m.from && peers.has(m.from.id) && Array.isArray(m.seqs)) for (const s of m.seqs.slice(0, 400)) peers.get(m.from.id).got.add(+s);
  }
  function start(enable) {
    enable = enable !== false;
    if (enable === on) return;
    on = enable;
    if (!on) { clearInterval(beat); beat = null; if (sock) { try { sock.close(); } catch (e) { /* */ } sock = null; } return; }
    try {
      sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      sock.on('error', e => log('service log: network ' + e.message));
      sock.on('message', (b, r) => { try { receiveGone(b); receive(b, r); } catch (e) { log('service log: ' + e.message); } });
      sock.bind(port, () => { try { sock.setBroadcast(true); } catch (e) { /* */ } sendTo({ kind: 'have', seq }); });
    } catch (e) { log('service log: could not listen: ' + e.message); sock = null; }
    beat = setInterval(() => { sendTo({ kind: 'have', seq }); for (const [id, p] of peers) if (Date.now() - p.at < 60000) ask(p, { id }); }, 5000);
    if (beat.unref) beat.unref();
  }
  function events(day) {
    const out = [];
    try { for (const l of fs.readFileSync(file(day || dayOf(Date.now())), 'utf8').split('\n')) { if (!l.trim()) continue; try { out.push(JSON.parse(l)); } catch (e) { /* a cut line */ } } } catch (e) { /* none */ }
    return out.sort((a, b) => a.at - b.at);
  }
  /** the day as a page to look at (written beside the .jsonl); returns its path */
  function page(day) {
    day = day || dayOf(Date.now());
    const f = path.join(o.dir(), day + '.html');
    fs.mkdirSync(o.dir(), { recursive: true });
    fs.writeFileSync(f, logHtml(events(day), day));
    return f;
  }
  function peerList() { const now = Date.now(); return [...peers.values()].filter(p => now - p.at < 15000).map(p => ({ app: p.app, host: p.host, addr: p.addr })); }
  return { add, start, events, page, day: dayOf, peers: peerList, me, get on() { return on; } };
}

// ---- the day's page: a timeline (screens / switcher / stream lanes) and every event
const APP_NAMES = { softprojector: 'SoftProjector', livestudio: 'Live Studio', cameras: 'Church Cameras' };
function evText(e) {
  const q = s => (s ? `“${s}”` : '');
  switch (e.type) {
    case 'words': return `${e.kind === 'bible' ? '📖' : e.kind === 'song' ? '♪' : '¶'} ${e.title || ''}${e.part ? ' · ' + e.part : ''}${e.line ? ' — ' + e.line : ''}`;
    case 'words-off': return 'words off the screens';
    case 'stage-only': return `🎤 stage only: ${e.title || ''}${e.part ? ' · ' + e.part : ''}${e.line ? ' — ' + e.line : ''}`;
    case 'video': return e.on ? `🎬 video ${q(e.title)}${e.dur ? ` (${Math.floor(e.dur / 60)}:${String(Math.round(e.dur % 60)).padStart(2, '0')})` : ''}` : `🎬 video ended ${q(e.title)}${e.played ? ` after ${Math.round(e.played)} s` : ''}`;
    case 'screen-video': return e.on ? '🎬 video on the screens (their own ATEM — Esc in “Esc = video”)' : `🎬 video off the screens${e.played ? ` after ${Math.round(e.played)} s` : ''}`;
    case 'picture': return `🖼 ${e.kind || 'picture'} ${q(e.title)}${e.i ? ` ${e.i}${e.n ? '/' + e.n : ''}` : ''}`;
    case 'translation': return `🌐 translation ${e.on ? 'on' + (e.split ? ' (with the words)' : '') : 'off'}`;
    case 'black': return e.on ? '⬛ screens black' : 'screens back from black';
    case 'web-page': return `🌍 web page ${e.on ? 'on' : 'off'}`;
    case 'atem': return `🎛 ATEM program: ${e.name || 'input ' + e.src}${e.src != null ? ` (input ${e.src})` : ''}${e.held ? ` — the one before held ${Math.round(e.held)} s` : ''}`;
    case 'scene': return `🎭 play scene ${q(e.name)}`;
    case 'plan': return `📋 NOW: ${e.now || '—'}`;
    case 'atem-black': return e.on ? '⬛ ATEM faded to black' : 'ATEM back from black';
    case 'camera': return `🎥 ${e.text || ''}`;
    case 'program': return `📺 stream picture: ${e.text || ''}`;
    case 'stream': return `📡 ${e.text || ''}`;
    case 'record': return `⏺ ${e.text || ''}`;
    case 'service': return `⛪ service: ${e.text || ''}`;
    case 'fade-black': return `⬛ stream: ${e.text || ''}`;
    case 'graphic': return `🔤 graphic: ${e.text || ''}`;
    case 'caption': return `🏷 caption: ${e.text || ''}`;
    case 'auto-words': return `🤖 AUTO WORDS: ${e.text || ''}`;
    case 'mark': return `🔖 timecode: ${e.text || ''}`;
    case 'glitch': return '⚠ F9: a glitch was seen';
    default: return `${e.type}${e.text ? ': ' + e.text : ''}`;
  }
}
function logHtml(evs, day) {
  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const hms = t => { const d = new Date(t); return [d.getHours(), d.getMinutes(), d.getSeconds()].map(n => String(n).padStart(2, '0')).join(':'); };
  const lane = e => (e.app === 'softprojector' ? 0 : e.app === 'cameras' ? 1 : 2);
  // lanes: what the screens / the switcher / the stream showed, block by block
  const blocks = [[], [], []];
  const open = [null, null, null];
  const startBlock = (l, t, label, color) => { if (open[l]) open[l].end = t; open[l] = { start: t, end: null, label, color }; blocks[l].push(open[l]); };
  for (const e of evs) {
    if (e.app === 'softprojector') {
      if (e.type === 'words') startBlock(0, e.at, e.title || e.kind, e.kind === 'bible' ? '#3d7be0' : '#8a63d2');
      else if (e.type === 'video' && e.on) startBlock(0, e.at, '🎬 ' + (e.title || 'video'), '#d9534f');
      else if (e.type === 'screen-video' && e.on) startBlock(0, e.at, '🎬 video (screens ATEM)', '#d9534f');
      else if (e.type === 'picture') startBlock(0, e.at, e.title || 'picture', '#2f9e8f');
      else if (e.type === 'translation' && e.on) startBlock(0, e.at, '🌐 translation', '#c48a1d');
      else if (e.type === 'stage-only') { /* (the screens kept what they had) */ }
      else if (e.type === 'words-off' || (e.type === 'screen-video' && !e.on) || (e.type === 'video' && !e.on) || (e.type === 'translation' && !e.on) || (e.type === 'black' && e.on)) { if (open[0]) { open[0].end = e.at; open[0] = null; } }
    } else if (e.app === 'cameras' && e.type === 'atem') startBlock(1, e.at, e.name || 'input ' + e.src, ['#4c8f3a', '#2c6fb8', '#b8742c', '#8c3ab8', '#b83a5c', '#3ab8a8', '#777'][((+e.src || 1) - 1) % 7]);
    else if (e.app === 'livestudio' && e.type === 'program') startBlock(2, e.at, String(e.text || '').replace(/\s*\((cut|fade[^)]*)\)$/, ''), '#5a6b7d');
  }
  const t0 = evs.length ? evs[0].at : Date.now(), t1 = evs.length ? evs[evs.length - 1].at : t0 + 1;
  for (const l of open) if (l) l.end = t1;
  const W = 1800, span = Math.max(60000, t1 - t0), x = t => Math.round(((t - t0) / span) * W);
  let svg = `<svg viewBox="0 0 ${W + 140} 150" width="100%" style="min-width:900px">`;
  ['Screens (SoftProjector)', 'Switcher (ATEM)', 'Stream (Live Studio)'].forEach((n, l) => {
    svg += `<text x="0" y="${30 + l * 42}" fill="#bbb" font-size="12">${n}</text>`;
    for (const b of blocks[l]) { const w = Math.max(1, x(b.end) - x(b.start)); svg += `<rect x="${140 + x(b.start)}" y="${16 + l * 42}" width="${w}" height="26" fill="${b.color}" rx="2"><title>${esc(hms(b.start) + ' ' + b.label + ' · ' + Math.round((b.end - b.start) / 1000) + ' s')}</title></rect>`; if (w > 60) svg += `<text x="${144 + x(b.start)}" y="${33 + l * 42}" fill="#fff" font-size="11" clip-path="inset(0)">${esc(b.label.slice(0, Math.floor(w / 7)))}</text>`; }
  });
  for (let m = Math.ceil(t0 / 600000) * 600000; m < t1; m += 600000) svg += `<line x1="${140 + x(m)}" x2="${140 + x(m)}" y1="10" y2="140" stroke="#444"/><text x="${142 + x(m)}" y="148" fill="#888" font-size="10">${hms(m).slice(0, 5)}</text>`;
  svg += '</svg>';
  const counts = {}; for (const e of evs) counts[e.app] = (counts[e.app] || 0) + 1;
  const rows = evs.map(e => `<tr class="a-${esc(e.app)}"><td>${hms(e.at)}</td><td><span class="b b-${esc(e.app)}">${esc(APP_NAMES[e.app] || e.app)}</span></td><td>${esc(evText(e))}</td></tr>`).join('');
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Service log ${esc(day)}</title><style>
body{background:#16181b;color:#e8e8e8;font:14px system-ui,sans-serif;margin:20px}h1{font-size:20px;margin:0 0 4px}.m{color:#999;margin-bottom:14px}
.lanes{overflow-x:auto;background:#1e2125;border-radius:8px;padding:8px;margin-bottom:14px}table{border-collapse:collapse;width:100%}td{padding:3px 8px;border-bottom:1px solid #2a2d31;vertical-align:top}
td:first-child,td:nth-child(2){width:1%}td:first-child{color:#999;font-variant-numeric:tabular-nums;white-space:nowrap}.b{font-size:11px;font-weight:700;padding:1px 6px;border-radius:4px;white-space:nowrap}
.b-softprojector{background:#4b3a7a}.b-cameras{background:#2f5a2a}.b-livestudio{background:#3a4a5a}.f{margin:0 0 10px}.f label{margin-right:14px;cursor:pointer}
</style></head><body><h1>Service log — ${esc(day)}</h1><div class="m">${evs.length} events · ${Object.entries(counts).map(([a, n]) => esc(APP_NAMES[a] || a) + ': ' + n).join(' · ')}${evs.length ? ' · ' + hms(t0) + '–' + hms(t1) : ''}</div>
<div class="lanes">${svg}</div>
<div class="f">${Object.keys(counts).map(a => `<label><input type="checkbox" checked onchange="document.querySelectorAll('tr.a-${esc(a)}').forEach(r=>r.style.display=this.checked?'':'none')"> ${esc(APP_NAMES[a] || a)}</label>`).join('')}</div>
<table>${rows}</table></body></html>`;
}

module.exports = { createPlanLink, parsePlanText, classify, wordLines, docxLines, docLines, createServiceLog, logHtml, evText, KINDS, PORT, LOG_PORT };
