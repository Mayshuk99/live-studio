// Build-time check: runs the bundled FFmpeg with exactly the options Live Studio uses for streaming and
// recording, so an FFmpeg change that rejects an option stops the build instead of reaching a live service.
const { spawn, spawnSync } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');
const { streamArgs, recordArgs, audioArgs, probeDecode } = require('../streamer.js');
const ff = process.argv[2] || 'ffmpeg';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ls-selftest-'));
const src = path.join(tmp, 'in.mkv');
const g = spawnSync(ff, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=60', '-f', 'lavfi', '-i', 'sine=f=440:r=48000',
  '-t', '3', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'libopus', '-f', 'matroska', '-y', src], { encoding: 'utf8' });
if (g.status !== 0) { console.error('could not make the test clip:\n' + g.stderr); process.exit(1); }
function run(name, args, out) {
  return new Promise(resolve => {
    const p = spawn(ff, args, { stdio: ['pipe', 'ignore', 'pipe'] });
    let err = ''; p.stderr.on('data', d => { err += d; });
    p.stdin.on('error', () => {});
    fs.createReadStream(src).pipe(p.stdin);
    p.on('close', code => {
      const size = fs.existsSync(out) ? fs.statSync(out).size : 0;
      const ok = code === 0 && size > 10000;
      console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}  (exit ${code}, ${size} bytes)`);
      if (!ok) console.log(err.split(/\r?\n/).filter(l => !/^frame=/.test(l)).join('\n'));
      resolve(ok);
    });
  });
}
(async () => {
  const flv = path.join(tmp, 'stream.flv'), mp4 = path.join(tmp, 'rec.mp4'), mp4b = path.join(tmp, 'rec-copy.mp4');
  const r = [
    await run('stream (software encoder)', streamArgs({ encoder: 'x264', fps: 59.94, bitrate: 6000, audioBitrate: 198, url: flv }), flv),
    await run('record (re-encode)', recordArgs({ fps: 59.94, audioBitrate: 320 }, mp4), mp4),
    await run('record (copy picture)', recordArgs({ fps: 60, inputCodec: 'h264' }, mp4b), mp4b)
  ];
  // the sound-only recording: every format, bit depth, bitrate and sample rate offered in Settings
  const { AUDIO_RATES, MP3_KBPS } = require('../streamer.js'), pcm = path.join(tmp, 'in.f32');
  spawnSync(ff, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=f=440:r=48000', '-t', '2', '-ac', '2', '-f', 'f32le', '-y', pcm]);
  const snd = (name, o, want) => {
    const out = path.join(tmp, 'snd.' + o.format), p = spawnSync(ff, audioArgs(o, out), { input: fs.readFileSync(pcm), encoding: 'utf8' });
    const info = spawnSync(ff, ['-hide_banner', '-i', out], { encoding: 'utf8' }).stderr, d = info.match(/Duration: 00:00:0([\d.]+)/);
    const ok = p.status === 0 && want.every(w => info.includes(w)) && d && Math.abs(+d[1] - 2) < 0.1;
    console.log(`${ok ? 'OK  ' : 'FAIL'} sound only: ${name}`); if (!ok) console.log(p.stderr + '\n' + info);
    r.push(!!ok);
  };
  for (const rate of AUDIO_RATES.wav) for (const [bits, c] of [[16, 'pcm_s16le'], [24, 'pcm_s24le'], [32, 'pcm_f32le']]) snd(`WAV ${rate} Hz ${bits} bit`, { format: 'wav', rate, bits }, [c, `${rate} Hz`, 'stereo']);
  for (const rate of AUDIO_RATES.mp3) for (const kbps of MP3_KBPS) snd(`MP3 ${rate} Hz ${kbps} kbps`, { format: 'mp3', rate, kbps }, ['mp3', `${rate} Hz`, 'stereo', `${kbps} kb/s`]);
  snd('WAV mono', { format: 'wav', rate: 48000, bits: 24, channels: 1 }, ['mono']); snd('MP3 mono', { format: 'mp3', rate: 44100, kbps: 128, channels: 1 }, ['mono']);
  // information only: which graphics-card decoding this machine has (build machines usually have none)
  try { const d = await probeDecode(ff); console.log(`INFO graphics-card decoding here: ${d.mode}${d.tried ? ' — ' + d.tried.join('; ') : ''}`); } catch (e) { console.log('INFO decode check failed: ' + e.message); }
  process.exit(r.every(Boolean) ? 0 : 1);
})();
