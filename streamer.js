/* Live Studio — encoder / output manager (runs in the main process).
 * Receives the finished program feed from the interface and hands it to the bundled
 * FFmpeg encoder, which streams to YouTube (RTMPS) or records to an MP4 file.
 */
'use strict';
const { spawn } = require('child_process');
const { EventEmitter } = require('events');
const fs = require('fs');
const path = require('path');

const ENCODERS = {
  x264: (o, g) => ['-c:v', 'libx264', '-preset', o.preset || 'veryfast', '-tune', 'zerolatency', '-profile:v', 'high',
    '-b:v', `${o.bitrate}k`, '-maxrate', `${o.bitrate}k`, '-bufsize', `${o.bitrate * 2}k`, '-x264-params', 'nal-hrd=cbr', '-g', g, '-keyint_min', g, '-sc_threshold', '0'],
  // (4K / 1440p: a quicker preset, so a stream and a recording both keep up on one card)
  nvenc: (o, g) => ['-c:v', 'h264_nvenc', '-preset', (o.height || 1080) > 1080 ? 'p2' : 'p4', '-tune', 'll', '-rc', 'cbr', '-profile:v', 'high',
    '-b:v', `${o.bitrate}k`, '-maxrate', `${o.bitrate}k`, '-bufsize', `${o.bitrate * 2}k`, '-g', g, '-bf', '2'],
  qsv: (o, g) => ['-c:v', 'h264_qsv', '-preset', 'veryfast', '-profile:v', 'high',
    '-b:v', `${o.bitrate}k`, '-maxrate', `${o.bitrate}k`, '-bufsize', `${o.bitrate * 2}k`, '-g', g],
  // plain versions, used automatically when a graphics card or its driver refuses the tuned settings above
  nvenc_safe: (o, g) => ['-c:v', 'h264_nvenc', '-b:v', `${o.bitrate}k`, '-maxrate', `${o.bitrate}k`, '-bufsize', `${o.bitrate * 2}k`, '-g', g],
  qsv_safe: (o, g) => ['-c:v', 'h264_qsv', '-b:v', `${o.bitrate}k`, '-maxrate', `${o.bitrate}k`, '-g', g],
  amf_safe: (o, g) => ['-c:v', 'h264_amf', '-b:v', `${o.bitrate}k`, '-maxrate', `${o.bitrate}k`, '-g', g],
  amf: (o, g) => ['-c:v', 'h264_amf', '-usage', 'lowlatency', '-rc', 'cbr', '-profile:v', 'high',
    '-b:v', `${o.bitrate}k`, '-maxrate', `${o.bitrate}k`, '-bufsize', `${o.bitrate * 2}k`, '-g', g]
};

/* Decode the picture coming from Live Studio on the graphics card. Which way works on this PC is found by
   probeDecode() at start-up:
     cuda-zc  NVIDIA, and the picture stays on the card from decoding to encoding (lowest processor load)
     cuda / d3d11va / dxva2   decoded on the card, copied back for the encoder
     none     the processor decodes
   The 24 Nov 13:00 log: “-hwaccel auto” did not lower the load (stream + recording still 54–64 %). */
let decodeMode = 'auto';
const getDecodeMode = () => decodeMode;
const setDecodeMode = m => { decodeMode = m; };
const zeroCopy = o => !o.engine && !o.safe && o.hwDecode !== false && decodeMode === 'cuda-zc' && o.encoder === 'nvenc' && !(o.adv && o.adv.on && recScale(o));
const hwDecode = o => {
  if (o.engine || o.safe || o.hwDecode === false || decodeMode === 'none') return [];
  if (zeroCopy(o)) return ['-hwaccel', 'cuda', '-hwaccel_output_format', 'cuda', '-extra_hw_frames', '8'];
  if (decodeMode === 'cuda-zc' || decodeMode === 'cuda') return ['-hwaccel', 'cuda'];
  if (decodeMode === 'd3d11va' || decodeMode === 'dxva2') return ['-hwaccel', decodeMode];
  return ['-hwaccel', 'auto'];
};
// the picture is already in the encoder's format on the card — converting it would bring it back to the processor
const pixFmt = o => zeroCopy(o) ? [] : ['-pix_fmt', 'yuv420p'];
/* where the picture comes from: Live Studio's window (Matroska from the browser's encoder), or the native engine
   (raw frames on the pipe + sound from a local connection) */
const { engineInput, engineTrim, engineCoded, soundChannels, soundMap } = require('./native-engine');
// the engine already delivers exactly one frame per frame time: nothing to repeat or drop
const cfr = (o, fps) => o.engine ? [] : ['-r', rate(fps), '-fps_mode', 'cfr'];
const inputOf = o => o.engine ? [...engineInput(o), '-map', '1:v:0', ...soundMap(o), ...(o.coded ? [] : engineTrim())] : [...hwDecode(o), '-f', 'matroska', '-i', 'pipe:0', '-map', '0:v:0', '-map', '0:a:0?'];

function streamArgs(o) {
  // own encoder settings (Settings → Live stream → Stream encoder settings, like Wirecast's encoder presets)
  if (o.adv && o.adv.on) return [
    '-hide_banner', '-loglevel', 'error', '-stats', '-stats_period', '1',
    '-fflags', '+genpts',
    ...inputOf(o),
    ...advOut(o, true),
    ...sendTo(o.url)
  ];
  const fps = o.fps || 30;
  const g = String(Math.round(fps * 2)); // keyframe every 2 seconds (YouTube requirement)
  const enc = ((o.safe && ENCODERS[o.encoder + '_safe']) || ENCODERS[o.encoder] || ENCODERS.x264)(o, g);
  const url = o.url;
  return [
    '-hide_banner', '-loglevel', 'error', '-stats', '-stats_period', '1',
    '-fflags', '+genpts',
    ...inputOf(o),
    ...(o.coded ? engineCoded.video(o) : [...enc, ...pixFmt(o), ...cfr(o, fps)]),
    '-c:a', 'aac', '-b:a', `${o.audioBitrate || 160}k`, '-ar', '48000', '-ac', '2',
    ...sendTo(url)
  ];
}
// where a stream goes: RTMP / RTMPS (YouTube, Facebook …) as FLV; SRT as MPEG-TS
const sendTo = url => /^srt:\/\//i.test(url)
  ? ['-mpegts_flags', '+resend_headers', '-f', 'mpegts', url]
  : ['-flvflags', 'no_duration_filesize', '-f', 'flv', url];

/* Network sources for the native engine (they are read like a capture card): SRT, RTSP, or any other address FFmpeg
   reads (RTMP, HTTP/HLS, UDP). Low delay; FFmpeg gives up after 5 s without data so the engine starts it again.
   The picture is fitted into the size asked for (black bars when the shape differs). */
function netArgs(d) {
  const url = String(d.url || '').trim(), W = d.w || 1920, H = d.h || 1080;
  const low = ['-fflags', '+nobuffer+discardcorrupt', '-flags', 'low_delay', '-probesize', '2000000', '-analyzeduration', '1000000'];
  const fit = ['-vf', `scale=${W}:${H}:force_original_aspect_ratio=decrease:flags=bicubic,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2,setsar=1`];
  if (/^rtsps?:\/\//i.test(url)) return [...low, '-rtsp_transport', d.udp ? 'udp' : 'tcp', '-timeout', '5000000', '-i', url, ...fit];
  // SRT waiting for a caller (mode=listener) may wait as long as it takes; a caller gives up after 5 s
  if (/^srt:\/\//i.test(url)) return [...low, ...(/mode=listener/i.test(url) ? [] : ['-rw_timeout', '5000000']), '-i', url, ...fit];
  return [...low, '-rw_timeout', '5000000', '-i', url, ...fit];
}

/* ISO recording: one camera in its own file, with the program sound, fed by the native engine (o.src = camera).
   ProRes (.mov) and MJPEG (.avi) for editing; H.264 (.mp4) for small files. The .mov is written in 1-second
   fragments, so a file is readable even if the computer stops — no long copy at the end. */
const ISO_CODECS = {
  'prores-proxy': { ext: 'mov', prores: 0 }, 'prores-lt': { ext: 'mov', prores: 1 }, 'prores-422': { ext: 'mov', prores: 2 }, 'prores-hq': { ext: 'mov', prores: 3 },
  mjpeg: { ext: 'avi' }, 'h264-nvenc': { ext: 'mp4' }, 'h264-x264': { ext: 'mp4' }
};
function isoArgs(o, file) {
  const c = ISO_CODECS[o.codec] ? o.codec : 'prores-lt', C = ISO_CODECS[c], fps = o.fps || 59.94, g = String(Math.round(fps));
  const px = (o.width || 1920) * (o.height || 1080), kbps = Math.round(40000 * px / 2073600 * Math.max(0.5, fps / 59.94));
  let v, a, mux;
  if (C.prores !== undefined) {
    v = ['-c:v', 'prores_aw', '-profile:v', String(C.prores), '-vendor', 'apl0', '-pix_fmt', 'yuv422p10le'];
    a = ['-c:a', 'pcm_s24le'];
    mux = ['-movflags', '+empty_moov+default_base_moof', '-frag_duration', '1000000', '-f', 'mov'];
  } else if (c === 'mjpeg') {
    v = ['-c:v', 'mjpeg', '-q:v', String(Math.min(10, Math.max(2, o.q || 3))), '-pix_fmt', 'yuvj422p'];
    a = ['-c:a', 'pcm_s16le'];
    mux = ['-f', 'avi'];
  } else {
    v = c === 'h264-nvenc'
      ? ['-c:v', 'h264_nvenc', '-preset', 'p4', '-rc', 'vbr', '-cq', '19', '-b:v', `${kbps}k`, '-maxrate', `${Math.round(kbps * 1.5)}k`, '-bufsize', `${kbps * 2}k`, '-profile:v', 'high', '-g', g, '-bf', '0', '-pix_fmt', 'yuv420p']
      : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-profile:v', 'high', '-g', g, '-pix_fmt', 'yuv420p'];
    a = ['-c:a', 'aac', '-b:a', '320k'];
    mux = ['-movflags', '+frag_keyframe+empty_moov+default_base_moof', '-f', 'mp4'];
  }
  return [
    '-hide_banner', '-loglevel', 'error', '-stats', '-stats_period', '1',
    '-fflags', '+genpts',
    ...inputOf(Object.assign({}, o, { engine: true })),
    ...v,
    ...(o.timecode ? ['-timecode', o.timecode] : []),
    ...a, '-ar', '48000', '-ac', '2',
    ...mux, '-y', file
  ];
}

/* Native engine test: FFmpeg reads the capture card itself (DirectShow), encodes on the graphics card and streams /
   records — the camera picture never goes through the Chrome engine. Shows whether an OBS-style engine runs smooth. */
function nativeArgs(o, partFile) {
  const fps = o.fps || 59.94;
  const g = String(Math.round(fps * 2));
  const enc = ((o.safe && ENCODERS[o.encoder + '_safe']) || ENCODERS[o.encoder] || ENCODERS.x264)(o, g);
  const video = ['-f', 'dshow', '-rtbufsize', '1500M',
    ...(o.videoNumber ? ['-video_device_number', String(o.videoNumber)] : []),
    '-video_size', `${o.width || 1920}x${o.height || 1080}`, '-framerate', rate(capRate(o.captureFps || fps)),
    // the card's picture format: a pixel format (uyvy422 …) or a codec the card sends (v210 …)
    ...(o.vcodec ? ['-vcodec', o.vcodec] : o.pixFmt ? ['-pixel_format', o.pixFmt] : []),
    '-i', `video=${o.device}`];
  const audio = o.audioDevice
    ? ['-f', 'dshow', '-audio_buffer_size', '50', ...(o.audioNumber ? ['-audio_device_number', String(o.audioNumber)] : []), '-i', `audio=${o.audioDevice}`]
    : ['-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo'];
  const out = o.url
    ? ['-flvflags', 'no_duration_filesize', '-f', 'flv', o.url]
    : ['-movflags', '+frag_keyframe+empty_moov+default_base_moof', '-f', 'mp4', partFile];
  return [
    '-hide_banner', '-loglevel', 'error', '-stats', '-stats_period', '1',
    ...video, ...audio,
    '-map', '0:v:0', '-map', '1:a:0',
    ...enc,
    '-pix_fmt', 'yuv420p', '-r', rate(fps), '-fps_mode', 'cfr', // repeats / drops here = the card did not deliver evenly
    '-c:a', 'aac', '-b:a', `${o.audioBitrate || 160}k`, '-ar', '48000', '-ac', '2',
    ...out
  ];
}

/* a capture card for the native engine: { name, n, w, h, fps, capFps, deint, pixFmt | vcodec }
   1080i: the card gives whole frames at capFps (1080i59.94 → 29.97); bwdif makes one picture per field
   (deint 'field' → 59.94p) or per frame ('frame'). HD interlaced is top field first. */
function captureArgs(d) {
  const deint = d.deint === 'field' ? ['-vf', 'bwdif=mode=send_field:parity=tff:deint=all'] : d.deint === 'frame' ? ['-vf', 'bwdif=mode=send_frame:parity=tff:deint=all']
    : d.decimate === 2 ? ['-vf', 'framestep=2'] : []; // (a 59.94 card in a 29.97 program: every other picture)
  // the card's own buffer: about 48 pictures. When the PC can't keep up for a moment the card drops pictures instead of
  // piling up seconds of them (1500M let one camera run 4 s behind and then flood the engine with the backlog)
  const rtb = Math.max(100, Math.ceil((d.w || 1920) * (d.h || 1080) * 2 * 48 / 1e6));
  return ['-f', 'dshow', '-rtbufsize', `${rtb}M`,
    ...(d.n ? ['-video_device_number', String(d.n)] : []),
    '-video_size', `${d.w || 1920}x${d.h || 1080}`, '-framerate', rate(capRate(d.capFps || d.fps || 59.94)),
    ...(d.vcodec ? ['-vcodec', d.vcodec] : d.pixFmt ? ['-pixel_format', d.pixFmt] : []),
    '-i', `video=${d.name}`, ...deint];
}

// a card's reported rate like 59.9402 → 59.94
const capRate = f => [59.94, 29.97, 23.98, 60, 50, 30, 25, 24].find(x => Math.abs(x - f) < 0.02) || +f.toFixed(3);
// FFmpeg rate: 59.94 / 29.97 are exactly 60000/1001 and 30000/1001
const rate = fps => fps === 59.94 ? '60000/1001' : fps === 29.97 ? '30000/1001' : fps === 23.98 ? '24000/1001' : String(fps);

/* Own encoder settings for the stream and the recording, like Wirecast's encoder presets:
   o.adv = { on, w, h, fps, speed, profile, gop, cbr, aligned, x264, channels, rate } — 0 / '' = as the program / default.
   o.encoder is that output's encoder (already chosen by the window), o.timecode the recording's start time of day. */
const recScale = o => { const A = o.adv || {}; return A.w > 0 && A.h > 0 && (A.w !== (o.width || 1920) || A.h !== (o.height || 1080)) ? [A.w & ~1, A.h & ~1] : null; };
/* x264 options typed like Wirecast / the x264 program ("--bframes 0 --no-cabac") or like FFmpeg ("bframes=0:ref=2")
   → FFmpeg's -x264-params ("bframes=0:no-cabac=1"). x264 itself skips a name it does not know. */
function x264Opts(str) {
  const s = String(str || '').replace(/["']/g, ' ').trim();
  if (!s) return '';
  const flag = t => /^--?[a-z]/i.test(t);
  if (!s.split(/\s+/).some(flag)) return s.replace(/\s+/g, '').split(':').filter(x => /^[a-z0-9_-]+=./i.test(x)).join(':');
  const out = [], t = s.split(/\s+/);
  for (let i = 0; i < t.length; i++) {
    const m = t[i].match(/^--?([a-z0-9][a-z0-9_-]*)(?:=(.*))?$/i);
    if (!m) continue;
    let v = m[2];
    if (v === undefined) v = i + 1 < t.length && !flag(t[i + 1]) ? t[++i] : '1';
    out.push(`${m[1]}=${v.replace(/:/g, ',')}`);
  }
  return out.join(':');
}
/* stream: the bitrate never goes above the average (YouTube and the upload need an even rate); the recording may peak */
function recAdvVideo(o, enc, kbps, gop, outFps, stream) {
  const A = o.adv, k = `${kbps}k`, prof = ['baseline', 'main', 'high'].includes(A.profile) ? A.profile : 'high';
  const peak = A.cbr || stream ? k : `${Math.round(kbps * 1.5)}k`, buf = `${kbps * 2}k`;
  const forced = A.aligned ? ['-force_key_frames', `expr:gte(t,n_forced*${(gop / outFps).toFixed(4)})`] : [];
  if (enc === 'nvenc') return ['-c:v', 'h264_nvenc', '-preset', /^p[1-7]$/.test(A.speed) ? A.speed : 'p4', '-rc', A.cbr ? 'cbr' : 'vbr', '-profile:v', prof,
    '-b:v', k, '-maxrate', peak, '-bufsize', buf, '-g', String(gop), '-bf', prof === 'baseline' ? '0' : '2', ...(A.aligned ? ['-no-scenecut', '1', '-forced-idr', '1'] : []), ...forced];
  if (enc === 'qsv') return ['-c:v', 'h264_qsv', '-preset', ['veryfast', 'faster', 'fast', 'medium', 'slow', 'slower', 'veryslow'].includes(A.speed) ? A.speed : 'veryfast', '-profile:v', prof,
    '-b:v', k, '-maxrate', peak, '-bufsize', buf, '-g', String(gop), ...forced];
  if (enc === 'amf') return ['-c:v', 'h264_amf', '-quality', ['speed', 'balanced', 'quality'].includes(A.speed) ? A.speed : 'speed', '-rc', A.cbr ? 'cbr' : 'vbr_peak', '-profile:v', prof,
    '-b:v', k, '-maxrate', peak, '-bufsize', buf, '-g', String(gop), ...forced];
  const xp = [A.cbr ? 'nal-hrd=cbr' : '', x264Opts(A.x264)].filter(Boolean).join(':');
  return ['-c:v', 'libx264', '-preset', ['ultrafast', 'superfast', 'veryfast', 'faster', 'fast', 'medium'].includes(A.speed) ? A.speed : 'veryfast', '-profile:v', prof,
    '-b:v', k, ...(A.cbr || stream ? ['-maxrate', k, '-bufsize', buf] : []), '-g', String(gop), '-keyint_min', String(A.aligned ? gop : Math.max(1, Math.round(gop / 10))),
    ...(A.aligned ? ['-sc_threshold', '0'] : []), ...(xp ? ['-x264-params', xp] : []), ...forced];
}
// picture + sound with own encoder settings (after the input); stream: key frame every 2 s unless set, no timecode
/* (60 with 59.94 cameras, 30 with 29.97: kept at the cameras' rate — converting would repeat a frame every 17 s,
   a small jerk; YouTube and editors treat both the same) */
function advOut(o, stream) {
  const A = o.adv, fps = o.fps || 30, conv = A.fps > 0 && Math.abs(A.fps - fps) > 0.1, outFps = conv ? A.fps : fps, enc = o.encoder || 'x264';
  const gop = A.gop > 0 ? Math.round(A.gop) : Math.round(outFps * (stream ? 2 : 1)), sc = recScale(o);
  return [
    ...(o.coded ? engineCoded.video(o) : [
    ...(sc ? ['-vf', `scale=${sc[0]}:${sc[1]}:flags=bicubic`] : []),
    ...recAdvVideo(o, enc, o.bitrate || (stream ? 8000 : 20000), gop, outFps, stream),
    ...(zeroCopy(o) ? [] : ['-pix_fmt', 'yuv420p']),
    ...(conv ? ['-r', rate(A.fps), '-fps_mode', 'cfr'] : cfr(o, fps))]),
    ...(!stream && o.timecode ? ['-timecode', o.timecode] : []),
    '-c:a', 'aac', '-b:a', `${o.audioBitrate || (stream ? 160 : 192)}k`, '-ar', String(A.rate === 44100 ? 44100 : 48000), '-ac', String(A.channels === 1 ? 1 : 2)
  ];
}
/* Encoding inside the engine (OBS-style) instead of in FFmpeg: for the NVIDIA encoder, the stream and the recording, at the
   program's own size and rate. Gives the settings for the engine's encoder — the same ones FFmpeg's h264_nvenc gets above
   (B-pictures aside: the engine's encoder uses none) — or null when FFmpeg has to encode (another encoder, the plain
   fallback settings, another size or frame rate, switched off in Settings). The engine still decides for itself: if its
   encoder does not pass its test or will not open, it runs the usual FFmpeg options. */
function engineEncoder(o) {
  if (!o.engine || o.encoder !== 'nvenc' || o.safe || o.engineEncoder === false || (o.kind !== 'stream' && o.kind !== 'record')) return null;
  const fps = o.fps || 30, stream = o.kind === 'stream';
  if (o.adv && o.adv.on) {
    const A = o.adv;
    if ((A.fps > 0 && Math.abs(A.fps - fps) > 0.1) || recScale(o)) return null;
    const kbps = o.bitrate || (stream ? 8000 : 20000);
    return { kind: 'nvenc', kbps, maxKbps: A.cbr || stream ? kbps : Math.round(kbps * 1.5), bufKbps: kbps * 2, gop: A.gop > 0 ? Math.round(A.gop) : Math.round(fps * (stream ? 2 : 1)),
      preset: /^p[1-7]$/.test(A.speed) ? +A.speed[1] : 4, profile: ['baseline', 'main', 'high'].includes(A.profile) ? A.profile : 'high', cbr: !!A.cbr, tune: 'hq' };
  }
  const kbps = o.bitrate || (stream ? 8000 : 20000);
  return { kind: 'nvenc', kbps, maxKbps: kbps, bufKbps: kbps * 2, gop: Math.round(fps * (stream ? 2 : 1)), preset: (o.height || 1080) > 1080 ? 2 : 4, profile: 'high', cbr: true, tune: 'll' };
}
function recordArgs(o, partFile) {
  if (o.adv && o.adv.on) {
    const hw = ['nvenc', 'qsv', 'amf'].includes(o.encoder || 'x264');
    return [
      '-hide_banner', '-loglevel', 'error', '-stats', '-stats_period', '1',
      '-fflags', '+genpts',
      ...(o.engine ? inputOf(o) : [...(hw ? hwDecode(o) : []), '-f', 'matroska', '-i', 'pipe:0', '-map', '0:v:0', '-map', '0:a:0?']),
      ...advOut(o, false),
      '-movflags', '+frag_keyframe+empty_moov+default_base_moof',
      '-f', 'mp4', '-y', partFile
    ];
  }
  // With a hardware encoder: re-encode to constant frame rate (best for editing in DaVinci Resolve etc.)
  // With software encoding: copy the picture as-is to save processor power.
  const fps = o.fps || 30;
  const hw = ['nvenc', 'qsv', 'amf'].includes(o.encoder);
  const kbps = o.bitrate || 20000;
  let v;
  if (hw) v = [...(o.safe ? ENCODERS[o.encoder + '_safe'] : ENCODERS[o.encoder])({ bitrate: kbps, height: o.height }, String(Math.round(fps))), ...pixFmt(o), ...cfr(o, fps)];
  else if (!o.engine && (o.inputCodec === 'h264' || o.inputCodec === 'vp9')) v = ['-c:v', 'copy'];
  else v = ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p', '-r', rate(fps), '-fps_mode', 'cfr'];
  return [
    '-hide_banner', '-loglevel', 'error', '-stats', '-stats_period', '1',
    '-fflags', '+genpts',
    ...(o.engine ? inputOf(o) : [...(hw ? hwDecode(o) : []), '-f', 'matroska', '-i', 'pipe:0', '-map', '0:v:0', '-map', '0:a:0?']),
    ...(o.coded ? engineCoded.video(o) : v),
    '-c:a', 'aac', '-b:a', `${o.audioBitrate || 256}k`, '-ar', '48000',
    '-movflags', '+frag_keyframe+empty_moov+default_base_moof',
    '-f', 'mp4', '-y', partFile
  ];
}

/* The sound alone in its own file (Settings → Recording → Sound recording): the program sound comes from the window as
   32-bit float stereo, 48 kHz. WAV: 16 / 24 bit or 32-bit float (files over 4 GB get the RF64 header by themselves);
   MP3: constant bitrate, up to 48 kHz (the format has no higher rates). */
const AUDIO_RATES = { wav: [44100, 48000, 88200, 96000], mp3: [32000, 44100, 48000] };
const MP3_KBPS = [96, 128, 160, 192, 224, 256, 320];
function audioArgs(o, file) {
  const mp3 = o.format === 'mp3', rates = AUDIO_RATES[mp3 ? 'mp3' : 'wav'], ar = rates.includes(+o.rate) ? +o.rate : 48000;
  const bits = [16, 24, 32].includes(+o.bits) ? +o.bits : 24, kbps = MP3_KBPS.includes(+o.kbps) ? +o.kbps : 320;
  return [
    '-hide_banner', '-loglevel', 'error', '-stats', '-stats_period', '1',
    '-probesize', '32', '-analyzeduration', '0', '-f', 'f32le', '-ar', String(o.inRate || 48000), '-ac', '2', '-i', 'pipe:0',
    '-map', '0:a:0', '-ac', +o.channels === 1 ? '1' : '2',
    ...(!mp3 && bits === 16 ? ['-af', `aresample=${ar}:osf=s16:dither_method=triangular`] : ['-ar', String(ar)]),
    ...(mp3 ? ['-c:a', 'libmp3lame', '-b:a', `${kbps}k`, '-f', 'mp3'] : ['-c:a', bits === 16 ? 'pcm_s16le' : bits === 32 ? 'pcm_f32le' : 'pcm_s24le', '-rf64', 'auto', '-f', 'wav']),
    '-flush_packets', '1', '-y', file
  ];
}

// Windows refuses to "create" a folder that is a whole drive (D:\), so only create what is missing
function ensureDir(dir) {
  if (!dir) throw new Error('No recording folder chosen (Settings → Recording).');
  try { if (fs.statSync(dir).isDirectory()) return; } catch (e) { /* not there yet */ }
  try { fs.mkdirSync(dir, { recursive: true }); }
  catch (e) { throw new Error(`cannot use the recording folder ${dir} (${e.code || e.message}). Choose another folder in Settings → Recording.`); }
}

function parseStats(line) {
  // frame=  123 fps= 30 q=21.0 size=    1234kB time=00:00:04.10 bitrate=2462.5kbits/s speed=1.00x
  if (!/time=/.test(line)) return null;
  const num = re => { const m = line.match(re); return m ? parseFloat(m[1]) : null; };
  const t = line.match(/time=\s*(-?\d+):(\d+):([\d.]+)/);
  const drop = num(/drop=\s*(\d+)/);
  return {
    frame: num(/frame=\s*(\d+)/), fps: num(/fps=\s*([\d.]+)/), bitrate: num(/bitrate=\s*([\d.]+)kbits/),
    speed: num(/speed=\s*([\d.]+)x/), drop: drop || 0, dup: num(/dup=\s*(\d+)/) || 0,
    time: t ? (+t[1]) * 3600 + (+t[2]) * 60 + (+t[3]) : null
  };
}

/* the recording's file name: the one the window made from its pattern (Settings → Recording → File name), else
   show name + date and time; never over a file that is already there (a pattern without the time could repeat) */
const cleanName = n => String(n || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 150);
function recBase(o) {
  const b = cleanName(o.fileBase);
  return b || `${cleanName(o.name) || 'Live Studio'} ${stamp()}`;
}
function freeBase(dir, base, exts) {
  for (let i = 1; i < 1000; i++) {
    const b = i === 1 ? base : `${base} (${i})`;
    if (!exts.some(e => fs.existsSync(path.join(dir, b + e)))) return b;
  }
  return `${base} ${stamp()}`;
}

function stamp() {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
}

/* how much of the processor an encoder may claim when the PC is fully busy (1 above normal, 0 normal, -1 below).
   A graphics-card encoder (NVENC / Quick Sync / AMF) or a copy needs very little, so the stream and the recording run
   above normal: other programs can never starve them (they did: at 100% the stream fell to 0.7× and lost frames).
   A software encoder (x264) runs at normal, so it cannot starve the picture; ISO files below normal. */
function encPriority(o, args) {
  if (o.kind === 'iso') return -1;
  const i = (args || []).indexOf('-c:v'), c = i >= 0 ? String(args[i + 1] || '') : '';
  return /_(nvenc|qsv|amf|mf|vaapi|videotoolbox)$/.test(c) || c === 'copy' ? 1 : 0;
}

class OutputManager extends EventEmitter {
  constructor(ffmpegPath) {
    super();
    this.ffmpegPath = ffmpegPath;
    this.outs = new Map();
    this.finishing = 0; // recordings being turned into their final MP4 right now
    this.n = 0;
  }

  start(o) {
    const id = 'out' + (++this.n);
    let args, finalFile = null, partFile = null;
    if (o.kind === 'stream') {
      if (!o.url) throw new Error('No stream address / key set.');
      args = streamArgs(o);
    } else if (o.kind === 'iso') {
      ensureDir(o.dir);
      const C = ISO_CODECS[o.codec] || ISO_CODECS['prores-lt'];
      const base = freeBase(o.dir, `${recBase(o)} ISO ${cleanName(o.camName || o.src)}`, ['.' + C.ext, '.recording.mp4']);
      finalFile = path.join(o.dir, `${base}.${C.ext}`);
      // H.264 is written crash-safe and tidied into a normal MP4 at the end (small files); ProRes / MJPEG are used as written
      if (C.ext === 'mp4') partFile = path.join(o.dir, `${base}.recording.mp4`);
      args = isoArgs(o, partFile || finalFile);
    } else if (o.kind === 'audio') {
      ensureDir(o.dir);
      const ext = o.format === 'mp3' ? '.mp3' : '.wav';
      finalFile = path.join(o.dir, freeBase(o.dir, recBase(o), [ext]) + ext);
      args = audioArgs(o, finalFile);
    } else if (o.kind === 'native') {
      if (!o.device) throw new Error('No capture card chosen.');
      if (!o.url) {
        ensureDir(o.dir);
        const base = `Native engine test ${stamp()}`;
        finalFile = path.join(o.dir, base + '.mp4'); partFile = path.join(o.dir, base + '.recording.mp4');
      }
      args = nativeArgs(o, partFile);
    } else {
      ensureDir(o.dir);
      const base = freeBase(o.dir, recBase(o), ['.mp4', '.recording.mp4']);
      finalFile = path.join(o.dir, base + '.mp4');
      partFile = path.join(o.dir, base + '.recording.mp4');
      args = recordArgs(o, partFile);
    }
    // fed by the native engine: the engine runs this FFmpeg itself; here it looks like any other output
    const viaEngine = !!o.engine && o.kind !== 'native';
    if (viaEngine && !(this.engine && this.engine.ready)) throw new Error('The native engine is not running.');
    // encoded inside the engine when that works there: the engine gets both sets of options and reports which it used
    const encIn = viaEngine && !this.noEngineEncoder ? (o.testEncoder || engineEncoder(o)) : null;
    const encArgs = encIn ? (o.kind === 'stream' ? streamArgs(Object.assign({}, o, { coded: true })) : recordArgs(Object.assign({}, o, { coded: true }), partFile)) : null;
    const proc = viaEngine ? this._engineProc(id, args, o, encIn, encArgs) : spawn(this.ffmpegPath, args, { windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] });
    if (!viaEngine) { const P = require('os').constants.priority, lv = encPriority(o, args); try { if (proc.pid) require('os').setPriority(proc.pid, lv > 0 ? P.PRIORITY_ABOVE_NORMAL : lv < 0 ? P.PRIORITY_BELOW_NORMAL : P.PRIORITY_NORMAL); } catch (e) { /* not allowed */ } }
    const out = { id, kind: o.kind, proc, finalFile, partFile, stopping: false, err: [], first: [], frames: 0, bytes: 0, viaEngine, t0: Date.now(), fps: o.fps || 30 };
    this.outs.set(id, out);
    proc.stdin.on('error', () => { /* handled by exit */ });
    let buf = '';
    proc.stderr.on('data', d => {
      buf += d.toString();
      const parts = buf.split(/[\r\n]+/);
      buf = parts.pop();
      for (const line of parts) {
        if (!line.trim() || /ended prematurely/.test(line)) continue;
        const s = parseStats(line);
        // encoded inside the engine: FFmpeg only copies the picture and may report no picture count — worked out from the time
        if (s && out.inEngine && s.frame === null && s.time !== null) {
          s.frame = Math.round(s.time * out.fps);
          const now = Date.now();
          if (out.lastStat && now > out.lastStat.at) s.fps = Math.round((s.frame - out.lastStat.frame) / Math.max(0.2, (now - out.lastStat.at) / 1000));
          out.lastStat = { frame: s.frame, at: now };
        }
        if (s) out.frames = Math.max(out.frames, s.frame || 0);
        if (s) this.emit('event', { id, kind: o.kind, type: 'stats', ...s, backlog: proc.stdin.writableLength });
        else {
          out.err.push(line); if (out.err.length > 30) out.err.shift();
          if (out.first.length < 6) out.first.push(line);
          this.emit('event', { id, kind: o.kind, type: 'log', line });
        }
      }
    });
    proc.on('error', e => {
      this.emit('event', { id, kind: o.kind, type: 'exit', code: -1, error: `Encoder could not start: ${e.message}` });
      this.outs.delete(id);
    });
    proc.on('exit', async code => {
      this.outs.delete(id);
      // graphics-card decoding failed on the real picture: the next start (reconnect / retry) uses a simpler way
      const errText = out.err.join(' ');
      // encoded inside the engine and it went wrong (its encoder stopped, or FFmpeg gave up within the first 20 s): not again this session
      const engFailed = !!out.inEngine && !out.stopping && (!!out.encFailed || (code !== 0 && Date.now() - out.t0 < 20000));
      if (engFailed) { this.noEngineEncoder = true; this.emit('event', { id, kind: o.kind, type: 'log', line: `the encoder inside the engine is switched off until the program is restarted (${out.encFailed || 'FFmpeg did not accept its H.264: ' + (out.err.slice(-2).join(' | ') || 'code ' + code)}) — FFmpeg encodes` }); }
      if (code !== 0 && !out.stopping && o.kind !== 'native' && decodeMode !== 'none' && /hwaccel|cuda|surface|hw_frames|hwframe|Impossible to convert|d3d11|dxva/i.test(errText)) {
        const was = decodeMode; decodeMode = decodeMode === 'cuda-zc' ? 'cuda' : 'none';
        this.emit('event', { id, kind: o.kind, type: 'log', line: `graphics-card decoding (${was}) failed — now using ${decodeMode}` });
      }
      let file = null;
      if ((out.kind === 'record' || out.kind === 'native' || out.kind === 'iso') && partFile && fs.existsSync(partFile)) {
        // (a long recording takes a while: the window is told, and quitting waits — see main.js, outputs.finishing)
        let gb = 0;
        try { gb = fs.statSync(partFile).size / 1e9; } catch (e) { gb = 0; }
        const t0 = Date.now();
        this.finishing++;
        this.emit('event', { id, kind: o.kind, type: 'log', line: `saving the recording: making the final MP4 (${gb.toFixed(1)} GB) — do not close the program until it says “Recording saved”` });
        file = await this._finalize(partFile, finalFile, out.chapters).catch(() => this._finalize(partFile, finalFile).catch(() => partFile));
        // the timecodes beside the recording, ready to paste into the YouTube description
        if (out.chapters && out.chapters.txt && file) { try { fs.writeFileSync(file.replace(/\.[^.\\/]+$/, '') + '.txt', '\ufeff' + out.chapters.txt.replace(/\r?\n/g, '\r\n')); } catch (e) { /* not essential */ } }
        this.finishing--;
        this.emit('event', { id, kind: o.kind, type: 'log', line: file === finalFile ? `final MP4 ready in ${((Date.now() - t0) / 1000).toFixed(1)} s` : `could not make the final MP4 — the recording is kept as it was recorded: ${partFile}` });
      } else if ((out.kind === 'iso' || out.kind === 'audio') && finalFile && fs.existsSync(finalFile)) file = finalFile;
      this.emit('event', {
        id, kind: o.kind, type: 'exit', code, expected: out.stopping, file,
        error: (code !== 0 && !out.stopping) ? (out.err.slice(-3).join(' | ') || `Encoder stopped (code ${code})`) : null,
        // the picture encoder itself refused to start (graphics card / driver), as opposed to an internet problem
        encoderFailed: code !== 0 && !out.stopping && out.frames === 0 && /nvenc|qsv|amf|vost#|opening encoder|No capable devices|driver|hwaccel|cuda|d3d11|dxva/i.test(out.err.join(' ')),
        // the encoder inside the engine gave up, or FFmpeg would not take its H.264: the next start is encoded by FFmpeg again
        engineEncoderFailed: engFailed,
        detail: out.first.slice(0, 3).join(' | ').replace(/\[[^\]]*@ (0x)?[0-9a-f]+\]\s*/gi, '')
      });
    });
    this.emit('event', { id, kind: o.kind, type: 'started', file: finalFile });
    return id;
  }

  /* turn the crash-safe fragmented recording into a normal MP4 (fast, no re-encode). Dec 2026: without “faststart”, which
     wrote the whole file a second time to put its index first — minutes for a 2-hour service, and nothing needs it
     (players and YouTube uploads read the index at the end just as well) */
  _finalize(part, final, chapters) {
    return new Promise((resolve, reject) => {
      // chapters (Dec 2026): an FFMETADATA file as the second input — players (VLC, MPC) and YouTube uploads show them
      let meta = null;
      const list = chapters && Array.isArray(chapters.list) ? chapters.list.filter(c => c && isFinite(c.ms) && c.ms >= 0 && c.title).sort((a, b) => a.ms - b.ms) : [];
      if (list.length) {
        const esc = t => String(t).replace(/[=;#\\\n]/g, m => '\\' + m);
        const end = Math.max(list[list.length - 1].ms + 1000, Math.round(+chapters.endMs || 0));
        const lines = [';FFMETADATA1'];
        list.forEach((c, i) => lines.push('[CHAPTER]', 'TIMEBASE=1/1000', `START=${Math.round(c.ms)}`, `END=${Math.round(i + 1 < list.length ? list[i + 1].ms : end)}`, `title=${esc(c.title)}`));
        meta = part + '.chapters.txt';
        try { fs.writeFileSync(meta, lines.join('\n') + '\n'); } catch (e) { meta = null; }
      }
      const args = ['-hide_banner', '-loglevel', 'error', '-i', part, ...(meta ? ['-f', 'ffmetadata', '-i', meta, '-map_chapters', '1'] : []), '-map', '0', '-c', 'copy', '-y', final];
      const p = spawn(this.ffmpegPath, args, { windowsHide: true });
      p.on('exit', code => {
        if (meta) { try { fs.unlinkSync(meta); } catch (e) { /* */ } }
        if (code === 0 && fs.existsSync(final)) { try { fs.unlinkSync(part); } catch (e) { /* keep */ } resolve(final); }
        else reject(new Error('remux failed'));
      });
      p.on('error', reject);
    });
  }

  write(id, data) {
    const out = this.outs.get(id);
    if (!out || out.viaEngine || out.stopping || !out.proc.stdin.writable) return;
    out.proc.stdin.write(Buffer.from(data));
  }

  stop(id) {
    const out = this.outs.get(id);
    if (!out) return Promise.resolve();
    out.stopping = true;
    return new Promise(resolve => {
      const t = setTimeout(() => { try { out.proc.kill('SIGKILL'); } catch (e) { /* gone */ } resolve(); }, 8000);
      out.proc.once('exit', () => { clearTimeout(t); resolve(); });
      // the native test reads the card itself, so it is told to finish with “q”; the others finish when their input ends
      if (out.viaEngine) { this.engine.send({ cmd: 'output-stop', id }); return; }
      try { if (out.kind === 'native') out.proc.stdin.write('q'); out.proc.stdin.end(); } catch (e) { out.proc.kill(); }
    });
  }

  /* an encoder inside the engine, made to look like a child process (its messages arrive as engine events) */
  _engineProc(id, args, o, enc, encArgs) {
    const p = new EventEmitter();
    p.pid = 0; p.stderr = new EventEmitter();
    p.stdin = { writable: false, writableLength: 0, on() {}, write() {}, end() {} };
    p.kill = () => { if (this.engine) this.engine.send({ cmd: 'output-kill', id }); setTimeout(() => this._engineExit(id, -9), 3000); };
    // src: an ISO recording of that camera; group: started together (the recording and its ISO files)
    this.engine.send({ cmd: 'output-start', id, args, src: (o && o.kind === 'iso' && o.src) || '', group: (o && o.group) || '', groupSize: (o && o.groupSize) || 0, prio: encPriority(o || {}, args),
      ach: soundChannels(o), ...(enc && encArgs ? { enc, encArgs, soundSkipMs: engineCoded.soundSkipMs(o) } : {}) });
    return p;
  }
  engineEvent(h) {
    const out = this.outs.get(h.id);
    if (!out || !out.viaEngine) return;
    if (h.ev === 'out-started') { out.proc.pid = h.pid; if (h.enc) { out.inEngine = h.enc; this.emit('event', { id: h.id, kind: out.kind, type: 'engine-encoder', card: h.enc }); } }
    else if (h.ev === 'enc-failed') { out.encFailed = h.error || 'stopped'; this.noEngineEncoder = true; }
    else if (h.ev === 'out-log') out.proc.stderr.emit('data', Buffer.from(h.line + '\n'));
    else if (h.ev === 'out-exit') this._engineExit(h.id, h.code, h.error);
  }
  _engineExit(id, code, error) {
    const out = this.outs.get(id);
    if (!out || !out.viaEngine || out.exited) return;
    out.exited = true;
    if (error) out.proc.stderr.emit('data', Buffer.from(error + '\n'));
    setTimeout(() => out.proc.emit('exit', code), 20); // after the last messages
  }
  // the engine stopped: so did every encoder it was running
  engineGone() { for (const [id, out] of this.outs) if (out.viaEngine) this._engineExit(id, -1, 'the native engine stopped'); }

  stopAll() { return Promise.all([...this.outs.keys()].map(id => this.stop(id))); }

  /* the service's chapters for a recording (from the window, just before it stops): { list: [{ ms, title }], endMs, txt } */
  setChapters(id, data) {
    const out = this.outs.get(id);
    if (!out || !data || !Array.isArray(data.list)) return false;
    out.chapters = data; return true;
  }
  get active() { return this.outs.size > 0; }
}

/* capture cards and microphones FFmpeg can open (DirectShow), with the picture formats each card offers */
function runFF(ffmpegPath, args, ms = 8000) {
  return new Promise(resolve => {
    let text = '';
    let p; try { p = spawn(ffmpegPath, args, { windowsHide: true }); } catch (e) { return resolve(''); }
    const t = setTimeout(() => { try { p.kill(); } catch (e) { /* */ } }, ms);
    p.stderr.on('data', d => { text += d.toString(); });
    p.on('error', () => { clearTimeout(t); resolve(text); });
    p.on('exit', () => { clearTimeout(t); resolve(text); });
  });
}
async function listCaptureDevices(ffmpegPath) {
  if (process.platform !== 'win32') return { video: [], audio: [], note: 'Only on Windows' };
  const text = await runFF(ffmpegPath, ['-hide_banner', '-list_devices', 'true', '-f', 'dshow', '-i', 'dummy']);
  const video = [], audio = [], seen = {};
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/"([^"]+)"\s+\(([^)]*)\)/);
    if (!m) continue;
    const name = m[1], kinds = m[2];
    const key = name + '|' + kinds; const n = seen[key] = (seen[key] === undefined ? 0 : seen[key] + 1);
    if (/video/.test(kinds)) video.push({ name, n });
    if (/audio/.test(kinds)) audio.push({ name, n });
  }
  for (const v of video) {
    const t = await runFF(ffmpegPath, ['-hide_banner', '-list_options', 'true', '-f', 'dshow', ...(v.n ? ['-video_device_number', String(v.n)] : []), '-i', `video=${v.name}`], 6000);
    v.modes = [];
    for (const line of t.split(/\r?\n/)) {
      const m = line.match(/(pixel_format|vcodec)=(\S+).*?min s=(\d+)x(\d+) fps=([\d.]+)\s+max s=(\d+)x(\d+) fps=([\d.]+)/);
      if (m) v.modes.push({ kind: m[1], fmt: m[2], w: +m[6], h: +m[7], minFps: +m[5], maxFps: +m[8] });
    }
  }
  return { video, audio, raw: text.slice(0, 4000) };
}

/* Which way of decoding on the graphics card works on this PC: makes a 2-second test clip, then tries each way.
   Runs once at start-up, in the background, at low priority. */
async function probeDecode(ffmpegPath) {
  const os = require('os');
  let dir; try { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'live-studio-probe-')); } catch (e) { return { mode: 'auto', note: 'no temp folder' }; }
  const sample = path.join(dir, 'sample.mkv');
  const run = (args, ms = 20000) => new Promise(resolve => {
    let err = '', p;
    try { p = spawn(ffmpegPath, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] }); } catch (e) { return resolve({ ok: false, err: e.message }); }
    try { if (p.pid) os.setPriority(p.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch (e) { /* */ }
    const t = setTimeout(() => { try { p.kill(); } catch (e) { /* */ } }, ms);
    p.stderr.on('data', d => { err += d.toString(); });
    p.on('error', e => { clearTimeout(t); resolve({ ok: false, err: e.message }); });
    p.on('exit', code => { clearTimeout(t); err = err.trim(); resolve({ ok: code === 0 && !/hwaccel|cuda|d3d11|dxva|device|fail|error|cannot|impossible/i.test(err), err: err.split(/\r?\n/).slice(-2).join(' | ').replace(/\[[^\]]*@ (0x)?[0-9a-f]+\]\s*/gi, '').slice(0, 160) }); });
  });
  const tried = [];
  try {
    let made = false;
    for (const enc of [['-c:v', 'libx264', '-preset', 'ultrafast'], ['-c:v', 'h264_nvenc'], ['-c:v', 'h264_qsv'], ['-c:v', 'h264_amf'], ['-c:v', 'h264_mf']]) {
      const r = await run(['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=60000/1001', '-t', '2', ...enc, '-pix_fmt', 'yuv420p', '-g', '60', '-f', 'matroska', '-y', sample]);
      if (r.ok && fs.existsSync(sample) && fs.statSync(sample).size > 1000) { made = true; break; }
    }
    if (!made) return { mode: 'auto', note: 'could not make a test clip' };
    const nv = [...ENCODERS.nvenc({ bitrate: 8000 }, '120'), '-r', '60000/1001', '-fps_mode', 'cfr'];
    const ways = [
      ['cuda-zc', ['-hwaccel', 'cuda', '-hwaccel_output_format', 'cuda', '-extra_hw_frames', '8'], nv],
      ['cuda', ['-hwaccel', 'cuda'], []],
      ['d3d11va', ['-hwaccel', 'd3d11va'], []],
      ['dxva2', ['-hwaccel', 'dxva2'], []]
    ];
    for (const [mode, dec, enc] of ways) {
      const r = await run(['-hide_banner', '-loglevel', 'error', '-fflags', '+genpts', ...dec, '-f', 'matroska', '-i', sample, '-map', '0:v:0', ...enc, '-f', 'null', '-']);
      tried.push(`${mode} ${r.ok ? 'ok' : 'no' + (r.err ? ` (${r.err})` : '')}`);
      if (r.ok) return { mode, tried };
    }
    return { mode: 'none', tried };
  } finally { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* */ } }
}

module.exports = { OutputManager, streamArgs, recordArgs, audioArgs, AUDIO_RATES, MP3_KBPS, engineEncoder, x264Opts, netArgs, isoArgs, ISO_CODECS, nativeArgs, captureArgs, parseStats, ensureDir, listCaptureDevices, probeDecode, getDecodeMode, setDecodeMode, encPriority };
