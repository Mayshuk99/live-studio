/* the service program import (program-import.js), tried in the build: a phone photo of a paper program (turned by
   its EXIF, Russian + English), and a Word file made here. Usage: node scripts/program-selftest.js ffmpeg pdftoppm pdftotext */
const fs = require('fs');
const os = require('os');
const path = require('path');
const PI = require('../program-import');
const [ffmpeg = 'ffmpeg', pdftoppm = 'pdftoppm', pdftotext = 'pdftotext'] = process.argv.slice(2);
// LS_RESOURCES: try the files as the installer has them (dist/win-unpacked/resources), not the build folder's
const packed = process.env.LS_RESOURCES || '';
const opt = { ffmpeg, pdftoppm, pdftotext, resourcesPath: packed, appDir: packed ? os.tmpdir() : path.join(__dirname, '..') };
if (packed) console.log(`(the installed program's files: ${packed})`);
let bad = 0;
const want = (name, lines, must) => {
  const miss = must.filter(m => !lines.some(l => l.includes(m)));
  console.log(`${miss.length ? 'FAIL' : 'ok  '} ${name}: ${lines.length} lines${miss.length ? ' — missing: ' + miss.join(' | ') : ''}`);
  if (miss.length) { bad++; console.log(lines.join('\n')); }
};
(async () => {
  const t0 = Date.now();
  const photo = await PI.importProgram([path.join(__dirname, 'program-sample.jpg')], opt);
  if (photo.notes.length) console.log('notes:', photo.notes.join(' · '));
  want(`photo (OCR, ${Date.now() - t0} ms)`, photo.lines, ['Начало служения / Молитва', 'Хор - Born on Christmas Day', 'Once in Royal David', 'Склонилась ночь на Вифлеем']);
  // a Word file
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ls-prog-test-'));
  const xml = '<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="x"><w:body>' + ['Программа', '1. Общее пение - Тихая ночь', '• Слово - пастор'].map(t => `<w:p><w:r><w:t>${t}</w:t></w:r></w:p>`).join('') + '</w:body></w:document>';
  // (a stored, not compressed, zip with one file is enough for the reader)
  const data = Buffer.from(xml, 'utf8'), name = Buffer.from('word/document.xml');
  const crc = (b => { let c, t = []; for (let n = 0; n < 256; n++) { c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } let x = 0xffffffff; for (const v of b) x = t[(x ^ v) & 255] ^ (x >>> 8); return (x ^ 0xffffffff) >>> 0; })(data);
  const loc = Buffer.alloc(30); loc.writeUInt32LE(0x04034b50, 0); loc.writeUInt16LE(20, 4); loc.writeUInt32LE(crc, 14); loc.writeUInt32LE(data.length, 18); loc.writeUInt32LE(data.length, 22); loc.writeUInt16LE(name.length, 26);
  const cen = Buffer.alloc(46); cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(20, 4); cen.writeUInt16LE(20, 6); cen.writeUInt32LE(crc, 16); cen.writeUInt32LE(data.length, 20); cen.writeUInt32LE(data.length, 24); cen.writeUInt16LE(name.length, 28);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10); end.writeUInt32LE(46 + name.length, 12); end.writeUInt32LE(30 + name.length + data.length, 16);
  const docx = path.join(tmp, 'program.docx');
  fs.writeFileSync(docx, Buffer.concat([loc, name, data, cen, name, end]));
  want('Word', (await PI.importProgram([docx], opt)).lines, ['Общее пение - Тихая ночь', 'Слово - пастор']);
  fs.rmSync(tmp, { recursive: true, force: true });
  if (bad) { console.log(`${bad} failed`); process.exit(1); }
  console.log('program import: all good');
})().catch(e => { console.log('FAIL', e.message); process.exit(1); });
