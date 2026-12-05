/* Packs streamdeck/com.livestudio.deck.sdPlugin into resources/streamdeck/Live Studio.streamDeckPlugin — a zip with the
   .sdPlugin folder at its top, which the Stream Deck app installs when the file is opened. No packages needed. */
'use strict';
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const root = path.join(__dirname, '..'), name = 'com.livestudio.deck.sdPlugin', src = path.join(root, 'streamdeck', name);
const out = path.join(root, 'resources', 'streamdeck', 'Live Studio.streamDeckPlugin');
const CRC = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; return c; });
const crc32 = b => { let c = -1; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
const files = [];
(function walk(d, rel) {
  for (const f of fs.readdirSync(d).sort()) {
    const p = path.join(d, f), r = rel + '/' + f;
    if (fs.statSync(p).isDirectory()) walk(p, r); else files.push({ p, r });
  }
})(src, name);
const parts = [], central = [];
let off = 0;
for (const f of files) {
  const data = fs.readFileSync(f.p), comp = zlib.deflateRawSync(data, { level: 9 }), nm = Buffer.from(f.r, 'utf8'), crc = crc32(data);
  const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6); lh.writeUInt16LE(8, 8);
  lh.writeUInt16LE(0, 10); lh.writeUInt16LE(0x5a21, 12); lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(nm.length, 26);
  const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(8, 10);
  ch.writeUInt16LE(0, 12); ch.writeUInt16LE(0x5a21, 14); ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(nm.length, 28); ch.writeUInt32LE(off, 42);
  parts.push(lh, nm, comp); central.push(ch, nm); off += 30 + nm.length + comp.length;
}
const cd = Buffer.concat(central), end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, Buffer.concat([...parts, cd, end]));
console.log(`Stream Deck plug-in: ${files.length} files → ${path.relative(root, out)}`);
