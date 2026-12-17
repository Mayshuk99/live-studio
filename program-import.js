/* Live Studio — the service program brought in from a photo, a PDF or a Word file (Dec 2026).
   The lines become the names offered when a YouTube timecode mark is made (Space).
   - Photos (JPG / PNG / HEIC … from a phone): read with tesseract.js (Russian + English), offline. The phone's
     EXIF turn is applied first, big photos are made smaller (faster, just as readable).
   - PDF: its own text (Poppler's pdftotext); a scanned PDF (pictures only) is drawn page by page and read like photos.
   - Word (DOCX), ODT, RTF, TXT: the text as it is. Old .doc: asked to be saved as .docx or PDF.
   tesseract.js and its language files sit outside the app archive (resources/ocr), so its worker thread loads them
   from ordinary folders. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, fork } = require('child_process');
const MI = require('./media-import');

const IMG = ['jpg', 'jpeg', 'jfif', 'png', 'bmp', 'gif', 'webp', 'tif', 'tiff', 'heic', 'heif', 'avif'];
const DOC = ['pdf', 'docx', 'docm', 'odt', 'rtf', 'txt', 'text', 'md'];
const extOf = f => path.extname(f).slice(1).toLowerCase();

function run(cmd, args, timeoutMs = 120000) {
  return new Promise(resolve => {
    let out = Buffer.alloc(0), err = '';
    let p;
    try { p = spawn(cmd, args, { windowsHide: true }); } catch (e) { resolve({ code: -1, out, err: e.message }); return; }
    const t = setTimeout(() => { try { p.kill(); } catch (e) { /* */ } }, timeoutMs);
    p.stdout.on('data', d => { out = Buffer.concat([out, d]); });
    p.stderr.on('data', d => { err += d; });
    p.on('error', e => { clearTimeout(t); resolve({ code: -1, out, err: e.message }); });
    p.on('exit', code => { clearTimeout(t); resolve({ code, out, err }); });
  });
}

// the EXIF turn a phone writes into its JPEG (1 = as is, 3 = 180°, 6 = 90° right, 8 = 90° left)
function exifOrientation(file) {
  try {
    const fd = fs.openSync(file, 'r'); const b = Buffer.alloc(131072); const n = fs.readSync(fd, b, 0, b.length, 0); fs.closeSync(fd);
    if (b[0] !== 0xff || b[1] !== 0xd8) return 1;
    let i = 2;
    while (i + 4 < n) {
      if (b[i] !== 0xff) return 1;
      const m = b[i + 1], len = b.readUInt16BE(i + 2);
      if (m === 0xe1 && b.toString('latin1', i + 4, i + 10) === 'Exif\0\0') {
        const t = i + 10, le = b.toString('latin1', t, t + 2) === 'II';
        const u16 = o => le ? b.readUInt16LE(o) : b.readUInt16BE(o), u32 = o => le ? b.readUInt32LE(o) : b.readUInt32BE(o);
        const ifd = t + u32(t + 4), cnt = u16(ifd);
        for (let k = 0; k < cnt; k++) { const e = ifd + 2 + k * 12; if (u16(e) === 0x0112) return u16(e + 8) || 1; }
        return 1;
      }
      if (m === 0xda) return 1;
      i += 2 + len;
    }
  } catch (e) { /* not readable: as is */ }
  return 1;
}

// a photo made ready for reading: turned the right way up, at most 2600 px, PNG
async function readyPhoto(ff, src, dir) {
  const o = exifOrientation(src);
  const turn = { 2: 'hflip', 3: 'hflip,vflip', 4: 'vflip', 5: 'transpose=0', 6: 'transpose=1', 7: 'transpose=3', 8: 'transpose=2' }[o];
  const out = path.join(dir, `photo-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.png`);
  // (-noautorotate: the turn is done here from the EXIF, so a newer FFmpeg must not do it a second time)
  const vf = [turn, "scale='min(2600,iw)':'min(2600,ih)':force_original_aspect_ratio=decrease"].filter(Boolean).join(',');
  const r = await run(ff, ['-hide_banner', '-loglevel', 'error', '-noautorotate', '-y', '-i', src, '-frames:v', '1', '-vf', vf, out]);
  if (r.code === 0 && fs.existsSync(out)) return out;
  const r2 = await run(ff, ['-hide_banner', '-loglevel', 'error', '-y', '-i', src, '-frames:v', '1', '-vf', vf, out]);
  if (r2.code === 0 && fs.existsSync(out)) return out;
  // FFmpeg could not open it (some HEIC): Windows' own picture reader, as for slides
  const c = await MI.convertImage(ff, src, dir).catch(() => null);
  return c && c.path ? c.path : src;
}

/* letters that look the same in both alphabets: OCR mixes them up ("Xop", "Вогп оп Christmas"). Each part of a line
   (split at " - ", " / ", ": ") goes to the alphabet most of its letters are in — the whole text's when unclear; a
   word moves over only if every letter of it has a look-alike there (also the shapes OCR confuses: г/r, п/n …) */
const LAT2CYR = { A: 'А', B: 'В', C: 'С', E: 'Е', H: 'Н', K: 'К', M: 'М', O: 'О', P: 'Р', T: 'Т', X: 'Х', Y: 'У', a: 'а', c: 'с', e: 'е', o: 'о', p: 'р', x: 'х', y: 'у' };
const CYR2LAT = Object.fromEntries(Object.entries(LAT2CYR).filter(([l]) => !'Yy'.includes(l)).map(([l, c]) => [c, l]));
const LOOK = new Set([...Object.keys(LAT2CYR), ...Object.keys(CYR2LAT)]);
const TO_LAT = Object.assign({ г: 'r', п: 'n', к: 'k', м: 'm', т: 't', ь: 'b', и: 'u' }, CYR2LAT);
const TO_CYR = Object.assign({ r: 'г', n: 'п', k: 'к', m: 'м', t: 'т', u: 'и' }, LAT2CYR);
const isCyr = ch => /[\u0400-\u04FF]/.test(ch), isLat = ch => /[A-Za-z]/.test(ch);
function counts(text) { let c = 0, l = 0; for (const ch of text) { if (LOOK.has(ch)) continue; if (isCyr(ch)) c++; else if (isLat(ch)) l++; } return { c, l }; }
const scriptOf = text => { const { c, l } = counts(text); return c > l ? 'cyr' : l > c ? 'lat' : ''; };
function fixAlphabets(lines) {
  const whole = scriptOf(lines.join(' ')) || 'cyr';
  return lines.map(line => line.split(/(\s[-–—\/]\s|:\s)/).map(part => {
    if (/^\s[-–—\/]\s$|^:\s$/.test(part)) return part;
    const { c, l } = counts(part);
    const want = c >= 2 * l && c > 0 ? 'cyr' : l >= 2 * c && l > 0 ? 'lat' : whole;
    const isOwn = want === 'cyr' ? isCyr : isLat, map = want === 'cyr' ? TO_CYR : TO_LAT;
    return part.split(/(\s+)/).map(w => {
      const letters = [...w].filter(ch => isCyr(ch) || isLat(ch));
      if (!letters.length || letters.every(isOwn)) return w;
      if (!letters.every(ch => isOwn(ch) || map[ch])) return w;   // a real word of the other alphabet: left as it is
      return [...w].map(ch => (isCyr(ch) || isLat(ch)) && !isOwn(ch) ? map[ch] : ch).join('');
    }).join('');
  }).join(''));
}

// the lines of a program: no empty lines, no page numbers / stray marks, no bullets or "1." in front
function cleanLines(lines) {
  const out = [];
  for (let l of lines) {
    l = String(l).replace(/[\u00a0\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
    l = l.replace(/^([•●▪■◦·*–—-]|\d{1,2}[.)])\s+/, '').trim();
    const letters = (l.match(/[A-Za-z\u0400-\u04FF]/g) || []).length;
    if (letters < 3 || letters < l.length * 0.4 || /(.)\1{3,}/.test(l)) continue;   // handwriting, noise, page numbers, borders
    out.push(l);
  }
  return fixAlphabets(out);
}

function ocrDir(resourcesPath, appDir) {
  for (const d of [path.resolve(resourcesPath || '', 'ocr'), path.resolve(appDir, 'resources', 'ocr')]) if (fs.existsSync(path.join(d, 'lang'))) return d; // (absolute: require() takes a relative path for a package name)
  return null;
}
/* the reading runs in a child process (Electron as plain Node): tesseract.js's worker thread inside Electron's main
   process held the whole app up. The child's little script is written to the temp folder (a real file to start). */
const CHILD = `
const path = require('path');
const [dir] = process.argv.slice(2);
const T = require(path.join(process.env.LS_OCR_MODS, 'tesseract.js'));
process.on('message', async m => {
  let w;
  try {
    w = await T.createWorker(['rus', 'eng'], 1, { langPath: path.join(dir, 'lang'), cacheMethod: 'none', gzip: true });
    const lines = [];
    for (let i = 0; i < m.files.length; i++) {
      process.send({ pct: Math.round(i / m.files.length * 100) });
      const r = await w.recognize(m.files[i]);
      lines.push(...String(r.data.text || '').split(/\\r?\\n/));
    }
    process.send({ lines });
  } catch (e) { process.send({ error: String(e && (e.message || e)) }); }
  try { if (w) await w.terminate(); } catch (e) { /* */ }
  process.exit(0);
});
`;
function ocrFiles(dir, files, onPct) {
  // the installer leaves out folders called node_modules: tesseract.js and its helpers are shipped in "modules",
  // found through NODE_PATH (in the child and in tesseract's own worker thread)
  const mods = ['modules', 'node_modules'].map(m => path.join(dir, m)).find(m => fs.existsSync(path.join(m, 'tesseract.js')));
  if (!mods) return Promise.reject(new Error('the text reader for photos is incomplete — reinstall Live Studio'));
  const script = path.join(os.tmpdir(), 'live-studio-ocr-child.js');
  try { if (!fs.existsSync(script) || fs.readFileSync(script, 'utf8') !== CHILD) fs.writeFileSync(script, CHILD); } catch (e) { return Promise.reject(e); }
  return new Promise((resolve, reject) => {
    const env = Object.assign({}, process.env, { ELECTRON_RUN_AS_NODE: '1', NODE_PATH: mods, LS_OCR_MODS: mods });
    delete env.NODE_OPTIONS;
    const ch = fork(script, [dir], { env, execPath: process.execPath, stdio: ['ignore', 'ignore', 'pipe', 'ipc'], windowsHide: true });
    let err = '', done = false;
    const t = setTimeout(() => { if (!done) { done = true; try { ch.kill(); } catch (e) { /* */ } reject(new Error('reading the photo took too long')); } }, 10 * 60000);
    ch.stderr.on('data', d => { err = (err + d).slice(-2000); });
    ch.on('message', m => {
      if (m.pct !== undefined) { if (onPct) onPct(m.pct); return; }
      done = true; clearTimeout(t);
      if (m.error) reject(new Error(m.error)); else resolve(m.lines || []);
    });
    ch.on('exit', code => { if (!done) { done = true; clearTimeout(t); reject(new Error(`the text reader stopped (${code})${err ? ': ' + err.trim().split('\n').pop() : ''}`)); } });
    ch.on('error', e => { if (!done) { done = true; clearTimeout(t); reject(e); } });
    ch.send({ files });
  });
}

/* files → { lines: [...], notes: [...] } */
async function importProgram(files, opt) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ls-program-'));
  const notes = [], all = [];
  try {
    for (const f of files) {
      const e = extOf(f), name = path.basename(f);
      try {
        if (IMG.includes(e)) {
          const dir = ocrDir(opt.resourcesPath, opt.appDir);
          if (!dir) { notes.push(`${name}: the text reader for photos is not installed`); continue; }
          const ready = await readyPhoto(opt.ffmpeg, f, tmp);
          all.push(...await ocrFiles(dir, [ready], opt.onPct));
        } else if (e === 'pdf') {
          const r = await run(opt.pdftotext, ['-layout', '-enc', 'UTF-8', f, '-']);
          let text = r.code === 0 ? r.out.toString('utf8') : '';
          if ((text.match(/[A-Za-z\u0400-\u04FF]/g) || []).length < 20) {
            // a scanned PDF: pictures only — drawn page by page (first 10) and read like photos
            const dir = ocrDir(opt.resourcesPath, opt.appDir);
            if (!dir) { notes.push(`${name}: no text in this PDF, and the text reader for photos is not installed`); continue; }
            const pr = await run(opt.pdftoppm, ['-png', '-r', '200', '-l', '10', f, path.join(tmp, 'page')], 300000);
            const pages = fs.readdirSync(tmp).filter(x => /^page.*\.png$/.test(x)).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).map(x => path.join(tmp, x));
            if (pr.code !== 0 || !pages.length) { notes.push(`${name}: this PDF could not be read`); continue; }
            text = (await ocrFiles(dir, pages, opt.onPct)).join('\n');
          }
          // -layout keeps columns apart with many spaces: each column part as its own line
          all.push(...text.split(/\r?\n/).flatMap(l => l.split(/\s{4,}/)));
        } else if (e === 'docx' || e === 'docm') all.push(...MI.docxLines(fs.readFileSync(f)));
        else if (e === 'odt') all.push(...MI.odtLines(fs.readFileSync(f)));
        else if (e === 'rtf') all.push(...MI.rtfLines(fs.readFileSync(f)));
        else if (e === 'doc') notes.push(`${name}: an old Word file (.doc) — save it as .docx or PDF in Word and import that`);
        else all.push(...MI.plainText(fs.readFileSync(f)).split(/\r?\n/));
      } catch (err) { notes.push(`${name}: ${err.message}`); }
    }
  } finally { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* */ } }
  return { lines: cleanLines(all), notes };
}

module.exports = { importProgram, cleanLines, fixAlphabets, exifOrientation, IMG, DOC };
