// Self-test: the sound relay (sound-relay.js) against the real engine, with a stand-in for Electron's parentPort and the window's port.
// node scripts/relay-selftest.js <ls-engine>
const { EventEmitter } = require('events');
const { NativeEngine } = require('../native-engine');
const parent = new EventEmitter(); const fromRelay = [];
parent.postMessage = m => fromRelay.push(m);
process.parentPort = parent;
require('../sound-relay');
const e = new NativeEngine(); let ready = null, stats = [];
e.on('msg', h => { if (h.ev === 'ready') ready = h; if (h.ev === 'stats') stats.push(h.audioMs + 'ms under ' + h.audioUnder); });
e.start(process.argv[2], { w: 640, h: 360, fpsNum: 60000, fpsDen: 1001 });
const port = new EventEmitter(); port.start = () => {};
setTimeout(() => {
  console.log('engine ready, sound port', ready && ready.soundPort, '· relay said', JSON.stringify(fromRelay.map(m => m.t)));
  // before the engine line: sound goes back to the main process
  parent.emit('message', { data: { t: 'audio-port' }, ports: [port] });
  port.emit('message', { data: { rate: 48000, ch: 2, pcm: new Float32Array(1920) } });
  console.log('before connect: back to main?', fromRelay.some(m => m.t === 'audio'));
  parent.emit('message', { data: { t: 'engine', port: ready.soundPort, key: e.soundKey } });
  setTimeout(() => {
    let n = 0; const t = setInterval(() => { const f = new Float32Array(960 * 2); for (let i = 0; i < f.length; i++) f[i] = 0.2 * Math.sin(n * 0.1 + i); port.emit('message', { data: { rate: 48000, ch: 2, pcm: f } }); n++; }, 20);
    setTimeout(() => {
      clearInterval(t);
      const back = fromRelay.filter(m => m.t === 'audio').length;
      console.log('logs:', fromRelay.filter(m => m.t === 'log').map(m => m.line).join(' | '));
      console.log('pieces sent', n, '· back to main after connect', back - 1, '· engine sound stats', JSON.stringify(stats.slice(-2)));
      const last = parseFloat(stats[stats.length - 1]) || 0, ok = fromRelay.some(m => m.t === 'port-ok') && back - 1 === 0 && last > 250 && / under 0$/.test(stats[stats.length - 1] || '');
      console.log(ok ? 'OK   sound relay: the sound reaches the engine through its own process' : 'FAIL sound relay');
      try { e.stop && e.stop(); } catch (x) { /* */ }
      process.exit(ok ? 0 : 1);
    }, 3000);
  }, 300);
}, 1500);
