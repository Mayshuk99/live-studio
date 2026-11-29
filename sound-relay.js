/* Live Studio — the sound relay: a small process of its own between the window's sound thread and the native engine.
   The program's sound used to pass through the main process, which also saves the show, starts FFmpeg, talks to
   YouTube… and when it was busy for a moment (a few hundred ms), the stream had a gap in its sound (28 Nov log:
   at the start of the stream, and once on the holding screen). Here nothing else happens: each 20 ms piece of sound
   is written straight to the engine's own sound line.
   If the line is not open (yet), the sound goes back to the main process, which sends it the old way. */
const net = require('net');

function frame(header, payload) {
  const hb = Buffer.from(JSON.stringify(header));
  const pb = payload ? Buffer.from(payload.buffer ? payload.buffer : payload, payload.byteOffset || 0, payload.byteLength !== undefined ? payload.byteLength : payload.length) : null;
  const pre = Buffer.alloc(8);
  pre.writeUInt32LE(hb.length, 0); pre.writeUInt32LE(pb ? pb.length : 0, 4);
  return pb ? Buffer.concat([pre, hb, pb]) : Buffer.concat([pre, hb]);
}

const parent = process.parentPort;
const say = m => { try { parent.postMessage(m); } catch (e) { /* */ } };
let sock = null, open = false, gen = 0, firstPiece = true, toMain = 0, saidToMain = false;

function connect(port, key) {
  const my = ++gen;
  if (sock) { try { sock.destroy(); } catch (e) { /* */ } }
  sock = null; open = false;
  if (!port || !key) return;
  const s = net.connect({ port, host: '127.0.0.1' });
  s.setNoDelay(true);
  s.on('connect', () => {
    if (my !== gen) { s.destroy(); return; }
    s.write(frame({ cmd: 'sound-hello', key }));
    sock = s; open = true; saidToMain = false;
    say({ t: 'log', line: 'sound goes to the engine through its own process (the main process being busy cannot hold it up)' });
  });
  s.on('error', () => { if (my === gen) { open = false; } });
  s.on('close', () => { if (my === gen) { open = false; sock = null; } });
}

function piece(d) {
  if (!d || !d.pcm) return;
  if (firstPiece) { firstPiece = false; say({ t: 'port-ok' }); }
  const ch = d.ch || 2;
  if (open && sock && sock.writable && sock.writableLength < (8 << 20)) { sock.write(frame({ cmd: 'audio', rate: d.rate, ch }, d.pcm)); return; }
  // not connected (the engine is starting or restarting): the main process sends it the old way
  toMain++;
  if (!saidToMain && toMain > 50) { saidToMain = true; say({ t: 'log', line: 'sound relay: the engine line is not open — sending through the main process meanwhile' }); }
  say({ t: 'audio', rate: d.rate, ch, pcm: d.pcm });
}

parent.on('message', e => {
  const m = e.data || {};
  if (m.t === 'engine') connect(m.port, m.key);
  else if (m.t === 'stop') connect(0, null);
  else if (m.t === 'audio-port' && e.ports && e.ports[0]) {
    const p = e.ports[0];
    firstPiece = true;
    p.on('message', ev => piece(ev.data));
    p.start();
  }
});
say({ t: 'up' });
