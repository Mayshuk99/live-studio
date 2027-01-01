/* Live Studio — desktop app (Electron main process) */
'use strict';
const { app, BrowserWindow, ipcMain, dialog, session, shell, safeStorage, powerSaveBlocker, Menu, utilityProcess, globalShortcut } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const http = require('http');
const crypto = require('crypto');
const { OutputManager } = require('./streamer');

let autoUpdater = null;
try { autoUpdater = require('electron-updater').autoUpdater; } catch (e) { /* dev without updater */ }

// keep video running smoothly even when the window is covered or minimised
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('force_high_performance_gpu');

if (!app.requestSingleInstanceLock()) { app.quit(); }
// how this window's own pictures and videos are handled by the graphics card (for the log: a video decoded by the processor here shows)
const gpuFeat = () => { try { const f = app.getGPUFeatureStatus() || {}; return { video: f.video_decode, webgl: f.webgl2 || f.webgl, raster: f.gpu_compositing }; } catch (e) { return null; } };

const userDir = () => app.getPath('userData');
const showFile = () => path.join(userDir(), 'current-show.json');
const settingsFile = () => path.join(userDir(), 'settings.json');

function ffmpegPath() {
  const custom = readJSON(settingsFile(), {}).ffmpegPath;
  if (custom && fs.existsSync(custom)) return custom;
  const exe = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  const candidates = [
    path.join(process.resourcesPath || '', 'ffmpeg', exe),
    path.join(__dirname, 'resources', 'ffmpeg', exe)
  ];
  for (const c of candidates) if (fs.existsSync(c)) return c;
  return exe; // fall back to PATH
}

function readJSON(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return fallback; }
}
function writeJSON(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2));
  fs.renameSync(tmp, file);
}
/* the show and the settings are saved often (each change): written without holding the main process up, one write per
   file at a time, in order; the newest one waiting replaces any older one that has not started yet */
const jsonWrites = new Map();
function writeJSONSoon(file, obj) {
  const text = JSON.stringify(obj, null, 2);
  let w = jsonWrites.get(file);
  if (!w) { w = { busy: false, next: null }; jsonWrites.set(file, w); }
  w.next = text;
  const run = async () => {
    if (w.busy || w.next === null) return;
    w.busy = true;
    const t = w.next; w.next = null; w.cur = t;
    try {
      await fs.promises.mkdir(path.dirname(file), { recursive: true });
      await fs.promises.writeFile(file + '.tmp', t);
      await fs.promises.rename(file + '.tmp', file);
    } catch (e) { try { fs.writeFileSync(file, t); } catch (x) { /* */ } }
    w.busy = false; w.cur = null;
    run();
  };
  run();
}
// (on quit: whatever is still waiting is written at once)
function flushJSONWrites() {
  for (const [file, w] of jsonWrites) {
    const t = w.next !== null ? w.next : w.busy ? w.cur : null;
    if (t !== null && t !== undefined) { try { fs.writeFileSync(file, t); } catch (e) { /* */ } }
    w.next = null;
  }
}
app.on('will-quit', flushJSONWrites);

let win = null;
let isLive = false;
let blocker = null;
const outputs = new OutputManager(ffmpegPath());
outputs.on('event', ev => { if (win && !win.isDestroyed()) win.webContents.send('out:event', ev); updateBlocker(); });

/* ---------- native engine (OBS-style): captures the cameras itself, mixes the program and feeds the encoders ---------- */
const { NativeEngine, enginePath } = require('./native-engine');
const nat = new NativeEngine();
outputs.engine = nat;
let natWanted = null; // the settings it was started with (restarted with them if it stops by itself)
const webStills = new Map(); // SoftProjector's words as still pictures (1.85): picture id -> the last one sent
const natWebs = new Map(); // web-page graphic id -> { cfg, sent, w, h }
function natSendEv(h, payload) { if (win && !win.isDestroyed()) win.webContents.send('native:ev', h, payload ? new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength) : null); }
// which FFmpeg is which (from the engine's stats): its camera readers and video files, for the processor shares
const natKids = new Map();
nat.on('msg', (h, payload) => {
  if (h.ev === 'stats') {
    natKids.clear();
    for (const c of Object.values(h.cams || {})) if (c && c.pid) natKids.set(c.pid, 'cam');
    for (const v of Object.values(h.videos || {})) if (v && v.pid) natKids.set(v.pid, 'video');
  }
  if (h.ev === 'out-log' || h.ev === 'out-exit' || h.ev === 'out-started' || h.ev === 'enc-failed') { outputs.engineEvent(h); return; }
  if (h.ev === 'ready') { for (const st of natWebs.values()) st.sent = false; for (const [id] of natWebs) webRepaint(id); relayEngine(h.soundPort); if (h.picPort) h.picKey = nat.soundKey; } // (the window opens the picture line itself: renderer/app.js natPicLine)
  if (h.ev === 'exit') {
    relayPost({ t: 'stop' });
    outputs.engineGone();
    if (natWanted) setTimeout(() => { if (natWanted && !nat.proc) { const exe = enginePath(app); if (exe) nat.start(exe, natWanted); } }, 1500);
  }
  natSendEv(h, payload);
});
ipcMain.handle('native:start', (e, opts) => {
  startRelay();
  const exe = enginePath(app);
  if (!exe) return { error: 'The native engine is missing from this installation — update Live Studio.' };
  natWanted = Object.assign({}, opts, { ffmpeg: outputs.ffmpegPath });
  if (nat.proc) { nat.send(Object.assign({ cmd: 'hello' }, natWanted)); return { ok: true, restarted: true }; }
  return nat.start(exe, natWanted) ? { ok: true } : { error: 'The native engine could not start.' };
});
ipcMain.handle('native:stop', async () => { natWanted = null; natWebs.clear(); await nat.stop(); return true; });
ipcMain.on('native:send', (e, h, payload) => { nat.send(h, payload || undefined); });
ipcMain.on('native:camera', (e, id, dev) => {
  // a network source: NDI through the NDI helper, SRT / RTSP / other addresses through FFmpeg — never the clock
  if (dev.net) {
    if (dev.net.type === 'ndi') {
      const exe = ndiExe();
      if (!exe) { natSendEv({ ev: 'cam-status', id, ok: false, text: 'The NDI helper is missing from this installation — update Live Studio.' }); return; }
      nat.send({ cmd: 'camera', id, exe, free: true, w: dev.w, h: dev.h, args: ['--recv', dev.net.name || '', ...(dev.net.url ? ['--url', dev.net.url] : []), ...(dev.net.low ? ['--low'] : [])] });
    } else nat.send({ cmd: 'camera', id, free: true, w: dev.w, h: dev.h, args: require('./streamer').netArgs(Object.assign({ w: dev.w, h: dev.h }, dev.net)) });
    return;
  }
  // a Blackmagic card through Blackmagic's own interface (engine/camera_dl.go): no FFmpeg for it
  if (dev.dl) { nat.send({ cmd: 'camera', id, fps: dev.fps, w: dev.w, h: dev.h, dl: dev.dl, args: [] }); return; }
  nat.send({ cmd: 'camera', id, fps: dev.fps, w: dev.w, h: dev.h, args: require('./streamer').captureArgs(dev) });
});
/* NDI: the helper finds the sources on the network (needs the NDI Runtime from NDI Tools) */
function ndiExe() {
  const exe = process.platform === 'win32' ? 'ls-ndi.exe' : 'ls-ndi';
  const c = [];
  if (app.isPackaged) c.push(path.join(process.resourcesPath, 'ndi', exe));
  c.push(path.join(__dirname, 'resources', 'ndi', exe), path.join(__dirname, 'ndihost', 'build', exe), path.join(__dirname, 'ndihost', 'build', 'Release', exe));
  return c.find(p => { try { return fs.statSync(p).isFile(); } catch (e) { return false; } }) || null;
}
ipcMain.handle('ndi:list', () => new Promise(resolve => {
  const exe = ndiExe();
  if (!exe) { resolve({ error: 'The NDI helper is missing from this installation — update Live Studio.' }); return; }
  require('child_process').execFile(exe, ['--list', '3000'], { timeout: 15000, windowsHide: true }, (err, out) => {
    try { resolve(JSON.parse(String(out).trim().split(/\r?\n/).pop())); }
    catch (x) { resolve({ error: err ? err.message : 'no answer from the NDI helper' }); }
  });
}));
ipcMain.on('native:audio', (e, rate, pcm, ch) => { if (nat.soundRoom) nat.send({ cmd: 'audio', rate, ch: ch || 2 }, pcm); });
/* the sound relay (sound-relay.js): its own small process between the window's sound thread and the engine, so the main
   process being busy for a moment (saving, starting FFmpeg…) can never hold the program's sound up */
let relay = null, relayUp = false, relayFails = 0, relaySoundPort = 0;
const relayPost = (m, ports) => { if (relay && relayUp) try { relay.postMessage(m, ports || []); return true; } catch (e) { /* */ } return false; };
function relayEngine(port) { if (port) relaySoundPort = port; if (relaySoundPort && nat.soundKey) relayPost({ t: 'engine', port: relaySoundPort, key: nat.soundKey }); }
function startRelay() {
  if (relay || !utilityProcess || relayFails >= 3) return;
  try { relay = utilityProcess.fork(path.join(__dirname, 'sound-relay.js'), [], { serviceName: 'Live Studio sound' }); } catch (e) { relay = null; relayFails = 3; natSendEv({ ev: 'log', line: `sound relay could not start (${e.message}) — the sound goes through the main process` }); return; }
  const me = relay;
  me.on('message', m => {
    if (!m) return;
    if (m.t === 'up') { relayUp = true; if (nat.ready) relayEngine(); }
    else if (m.t === 'audio') { if (nat.soundRoom) nat.send({ cmd: 'audio', rate: m.rate, ch: m.ch || 2 }, m.pcm); }
    else if (m.t === 'port-ok') natSendEv({ ev: 'audio-port-ok' });
    else if (m.t === 'log') natSendEv({ ev: 'log', line: m.line });
  });
  me.on('exit', code => {
    if (relay !== me) return;
    relay = null; relayUp = false; relayFails++;
    natSendEv({ ev: 'log', line: `sound relay stopped (code ${code})${relayFails < 3 ? ' — restarting it' : ' — the sound goes through the main process from now on'}` });
    if (relayFails < 3) setTimeout(startRelay, 500);
    natSendEv({ ev: 'audio-port-lost' }); // (the window opens its line again: to the new relay, or to the main process)
  });
}
// the direct line from the window's sound thread (does not wait for the window when it is busy): handed to the relay
ipcMain.on('native:audio-port', e => {
  const port = e.ports && e.ports[0];
  if (!port) return;
  if (relayPost({ t: 'audio-port' }, [port])) return;
  // (no relay: the main process takes the sound itself, as before)
  let first = true;
  port.on('message', ev => {
    const d = ev.data;
    if (!d || !d.pcm) return;
    if (first) { first = false; natSendEv({ ev: 'audio-port-ok' }); }
    if (nat.soundRoom) nat.send({ cmd: 'audio', rate: d.rate, ch: d.ch || 2 }, d.pcm); // (ch: 2 × (1 + recording tracks))
  });
  port.start();
});
// where and how a web-page graphic is shown (the pictures come straight from the page, below)
ipcMain.on('native:web', (e, id, cfg) => {
  if (!cfg) { natWebs.delete(id); nat.send({ cmd: 'overlay-remove', id: 'web:' + id }); return; }
  const st = natWebs.get(id) || { sent: false };
  const moved = !st.cfg || ['x', 'y', 'w', 'h'].some(k => st.cfg[k] !== cfg[k]) || JSON.stringify(st.cfg.key) !== JSON.stringify(cfg.key);
  st.cfg = cfg; natWebs.set(id, st);
  if (!st.sent) { webRepaint(id); return; }
  nat.send(Object.assign({ cmd: 'overlay-set', id: 'web:' + id, visible: cfg.visible && stillUp(id), opacity: cfg.opacity, fadeMs: cfg.fadeMs, z: cfg.z }, moved ? { x: cfg.x, y: cfg.y, w: cfg.w, h: cfg.h, key: cfg.key } : {}));
});
function natWebFrame(f) {
  const st = natWebs.get(f.id);
  if (!st || !st.cfg || !nat.ready) return;
  const c = st.cfg;
  if (f.full) {
    st.w = f.w; st.h = f.h; st.sent = true;
    nat.send(Object.assign({ cmd: 'overlay', id: 'web:' + f.id, sw: f.w, sh: f.h, bgra: true, premult: true, x: c.x, y: c.y, w: c.w, h: c.h, z: c.z, opacity: c.opacity, fadeMs: f.fadeMs || c.fadeMs, waitMs: f.waitMs || 0, key: c.key, visible: c.visible && stillUp(f.id) }, f.glide), f.data);
  } else if (st.sent && st.w === f.w && st.h === f.h) {
    nat.send({ cmd: 'overlay-patch', id: 'web:' + f.id, px: f.x, py: f.y, pw: f.rw, ph: f.rh }, f.data);
  }
}
function webRepaint(id) { if (webStills.has(id)) { natWebFrame(webStills.get(id)); return; } const w = webPages.get(id); if (w) { w.needFull = true; try { w.win.webContents.invalidate(); } catch (e) { /* */ } } }
app.on('before-quit', () => { natWanted = null; });

/* ---------- interface language: the window tells us; dialogs from here use it too ---------- */
let uiLang = 'en';
const UI_RU = {
  'Folder with VST3 plug-ins': 'Папка с плагинами VST3',
  'Keep streaming': 'Продолжать трансляцию', 'End stream and quit': 'Завершить трансляцию и выйти',
  'Folder with slides (a SoftProjector presentation, or pictures)': 'Папка со слайдами (презентация SoftProjector или картинки)', 'Wait': 'Подождать', 'Close anyway': 'Всё равно закрыть', 'The recording is being saved': 'Запись сохраняется', 'The recording is still being saved.': 'Запись ещё сохраняется.',
  'Wait until it says “Recording saved” (usually under a minute), then close the program.': 'Дождитесь сообщения «Запись сохранена» (обычно меньше минуты), затем закройте программу.',
  'You are live': 'Вы в эфире', 'You are live or recording right now.': 'Сейчас идёт трансляция или запись.',
  'Quitting will end the stream and finish the recording.': 'Выход завершит трансляцию и запись.',
  'Cancel': 'Отмена', 'Close without saving': 'Закрыть без сохранения', 'Could not save': 'Не удалось сохранить',
  'Your changes could not be saved.': 'Не удалось сохранить изменения.',
  'Add video, picture or music': 'Добавить видео, картинку или музыку', 'Video, pictures & music': 'Видео, картинки и музыка', 'All files': 'Все файлы',
  'Import the service program': 'Импорт программы служения', 'Photo, PDF, Word or text': 'Фото, PDF, Word или текст',
  'Add video, picture, music or slides': 'Добавить видео, картинку, музыку или слайды', 'Everything Live Studio opens': 'Всё, что открывает Live Studio',
  'Video': 'Видео', 'Pictures and photos': 'Картинки и фото', 'Music and sound': 'Музыка и звук', 'Slides: PDF, PowerPoint, text': 'Слайды: PDF, PowerPoint, текст',
  'Save show': 'Сохранить шоу', 'Open show': 'Открыть шоу', 'Live Studio show': 'Шоу Live Studio',
  'Folder for recordings': 'Папка для записей',
  'Save': 'Сохранить', "Don't save": 'Не сохранять', 'Save changes?': 'Сохранить изменения?',
  'Do you want to save your changes?': 'Сохранить изменения?',
  'You changed shots, slides, titles, people or settings since you last saved. If you don\'t save, those changes are lost.': 'После последнего сохранения вы меняли кадры, слайды, титры, людей или настройки. Если не сохранить, эти изменения пропадут.',
  'Live Studio — unsaved changes': 'Live Studio — есть несохранённые изменения'
};
const T = s => (uiLang === 'ru' && UI_RU[s]) || s;
ipcMain.on('app:lang', (e, l) => { uiLang = l === 'ru' ? 'ru' : 'en'; if (win && !win.isDestroyed()) win.setTitle(unsaved ? T('Live Studio — unsaved changes') : 'Live Studio'); });

/* ---------- VST3 plug-ins on the Master (inserts): run in their own program (ls-vst), so a plug-in that crashes
   never takes Live Studio or the stream with it — the sound just goes on without it ---------- */
const VST = require('./vst-host');
const vh = new VST.VstHost();
// ports: a direct line from the window's sound thread for each chain ('' the master, 'ch:…' a channel, 'tr:…' a recording track)
const vstS = { want: null, ports: new Map(), ipc: new Set(), sent: 0, lastSent: 0, lastReply: 0, restarts: [], scanning: null };
function vstEv(f, payload) { if (win && !win.isDestroyed()) win.webContents.send('vst:ev', f, payload ? new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength) : null); }
function vstStart() {
  const exe = VST.vstExe(app);
  if (!exe) return { error: 'The plug-in host is missing from this installation — update Live Studio.' };
  if (vh.proc) return { ok: true, ready: vh.ready };
  if (!vh.start(exe)) return { error: 'The plug-in host could not start.' };
  vstS.sent = 0; vstS.lastReply = Date.now();
  vh.send(['init', vstS.want.rate || 48000, 512]);
  return { ok: true, ready: false };
}
vh.on('msg', (f, payload) => {
  if (f[0] === 'audio') { // a processed block: back to the sound thread, the way it came
    vstS.lastReply = Date.now();
    if (!payload) return;
    const pcm = new Float32Array(payload.length >> 2);
    Buffer.from(pcm.buffer).set(payload.subarray(0, pcm.length * 4)); // copied: a Buffer may not sit on a 4-byte boundary
    const chain = f[4] || '', d = { seq: +f[1], lat: +f[3] || 0, pcm, chain }, port = vstS.ports.get(chain);
    if (port && !vstS.ipc.has(chain)) { try { port.postMessage(d); } catch (e) { vstS.ipc.add(chain); } }
    else if (win && !win.isDestroyed()) win.webContents.send('vst:audio', d);
    return;
  }
  if (f[0] === 'host-exit') {
    vstEv(f);
    if (vstS.want) { // came down by itself: back up (the window loads the plug-ins again when it says ready)
      const now = Date.now(); vstS.restarts = vstS.restarts.filter(t => now - t < 120000);
      if (vstS.restarts.length >= 3) { vstEv(['log', 'the plug-in host stopped 3 times in 2 minutes — the sound goes on without plug-ins until you load them again']); vstS.want = null; return; }
      vstS.restarts.push(now);
      setTimeout(() => { if (vstS.want && !vh.proc) vstStart(); }, 1000);
    }
    return;
  }
  vstEv(f, payload);
});
// a plug-in that hangs while processing: no answer for 4 s although sound is being sent → the host is restarted
setInterval(() => {
  if (!vh.proc || !vstS.want || !vh.ready) return;
  const now = Date.now();
  if (vstS.sent > 50 && now - vstS.lastSent < 1000 && now - vstS.lastReply > 4000) {
    vstEv(['log', 'a plug-in stopped answering — restarting the plug-in host']);
    vstS.sent = 0; vstS.lastReply = Date.now();
    try { vh.proc.kill('SIGKILL'); } catch (e) { /* */ }
  }
}, 1000);
function vstAudio(seq, pcm, chain) {
  if (!vh.ready) return;
  if (vh.backlog > (4 << 20)) return; // the host is far behind: drop (the sound thread plays the untouched sound)
  const frames = (pcm.byteLength >> 3);
  if (frames <= 0) return;
  const now = Date.now();
  if (!vstS.sent || now - vstS.lastSent > 2000) vstS.lastReply = now; // (sound starting again after a pause)
  vstS.sent++; vstS.lastSent = now;
  vh.send(chain ? ['audio', seq, frames, chain] : ['audio', seq, frames], pcm);
}
ipcMain.handle('vst:start', (e, opts) => { vstS.want = Object.assign({ rate: 48000 }, opts); vstS.restarts = []; return vstStart(); });
ipcMain.handle('vst:stop', async () => { vstS.want = null; await vh.stop(); return true; });
ipcMain.on('vst:cmd', (e, fields, payload) => { if (Array.isArray(fields) && fields.length) vh.send(fields, payload || undefined); });
ipcMain.on('vst:audio', (e, seq, pcm, chain) => { vstS.ipc.add(chain || ''); vstAudio(seq, pcm, chain || ''); });
// the direct line from the window's sound thread (one for each chain)
ipcMain.on('vst:port', (e, chain) => {
  const port = e.ports && e.ports[0];
  if (!port) return;
  chain = typeof chain === 'string' ? chain : '';
  const old = vstS.ports.get(chain);
  if (old) try { old.close(); } catch (err) { /* */ }
  vstS.ports.set(chain, port); vstS.ipc.delete(chain);
  port.on('message', ev => { const d = ev.data; if (d && d.pcm !== undefined) { vstS.ipc.delete(chain); vstAudio(d.seq, d.pcm, chain); } });
  port.on('close', () => { if (vstS.ports.get(chain) === port) { vstS.ports.delete(chain); vstS.ipc.add(chain); } });
  port.start();
  port.postMessage({ hello: 1 });
});
ipcMain.handle('vst:scan', async (e, force, extra) => {
  const exe = VST.vstExe(app);
  if (!exe) return { error: 'The plug-in host is missing from this installation — update Live Studio.' };
  if (!vstS.scanning) vstS.scanning = VST.scan(exe, VST.vstFolders(extra), path.join(userDir(), 'vst-plugins.json'), !!force,
    p => { if (win && !win.isDestroyed()) win.webContents.send('vst:scan-progress', p); }).finally(() => { vstS.scanning = null; });
  try { return await vstS.scanning; } catch (err) { return { error: err.message }; }
});
ipcMain.handle('vst:pick-folder', async () => {
  const r = await dialog.showOpenDialog(win, { title: T('Folder with VST3 plug-ins'), properties: ['openDirectory'] });
  return r.canceled ? null : r.filePaths[0];
});
app.on('before-quit', () => { vstS.want = null; const p = vh.proc; if (p) { vh.send(['quit']); setTimeout(() => { try { p.kill(); } catch (e) { /* */ } }, 2000).unref(); } });

// automatic service start is on: keep the computer from sleeping (the screen may still turn off)
let schedBlocker = null;
ipcMain.on('power:keep-awake', (_e, on) => {
  if (on && schedBlocker === null) schedBlocker = powerSaveBlocker.start('prevent-app-suspension');
  if (!on && schedBlocker !== null) { powerSaveBlocker.stop(schedBlocker); schedBlocker = null; }
});
function updateBlocker() {
  const need = outputs.active;
  if (need && blocker === null) blocker = powerSaveBlocker.start('prevent-display-sleep');
  if (!need && blocker !== null) { powerSaveBlocker.stop(blocker); blocker = null; }
}

function createWindow() {
  win = new BrowserWindow({
    width: 1680, height: 1000, minWidth: 1100, minHeight: 700,
    backgroundColor: '#0b0e14',
    title: 'Live Studio',
    autoHideMenuBar: true,
    icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
      enableBlinkFeatures: 'AudioVideoTracks' // (video.videoTracks: a video on air with the native engine stops decoding its picture here, see renderer/app.js engine.onAlt)
    }
  });
  Menu.setApplicationMenu(null);
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.maximize();

  win.webContents.on('will-navigate', e => e.preventDefault());
  win.webContents.setWindowOpenHandler(({ url, frameName }) => {
    // a panel opened in its own window (renderer/app.js popOpen): an empty page the main window fills itself
    if (/^lspop-/.test(frameName || '') && (!url || url === 'about:blank')) {
      // the small NOW / NEXT window of the service plan: small, and on top of the other windows when wanted
      const mini = frameName === 'lspop-planmini';
      return { action: 'allow', overrideBrowserWindowOptions: { backgroundColor: '#0b0e14', autoHideMenuBar: true, minWidth: mini ? 260 : 320, minHeight: mini ? 90 : 200, alwaysOnTop: mini && planMiniTop, icon: path.join(__dirname, 'build', 'icon.png'), show: true } };
    }
    if (/^https:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('did-create-window', (child, details) => {
    child.setMenu(null);
    if (details && details.frameName === 'lspop-planmini') { planMiniWin = child; child.on('closed', () => { if (planMiniWin === child) planMiniWin = null; }); }
    child.webContents.on('before-input-event', (e, input) => {
      if (input.type === 'keyDown' && input.key === 'F11') { e.preventDefault(); child.setFullScreen(!child.isFullScreen()); }
      if (input.type === 'keyDown' && input.key === 'F12') child.webContents.toggleDevTools();
    });
    child.webContents.on('will-navigate', e => e.preventDefault());
    child.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  });
  win.webContents.on('before-input-event', (e, input) => {
    if (input.type === 'keyDown' && input.key === 'F12') win.webContents.toggleDevTools();
    if (input.type === 'keyDown' && input.key === 'F11') win.setFullScreen(!win.isFullScreen());
  });

  // hidden web-overlay pages must not keep the app running after the main window closes
  win.on('closed', () => { for (const id of [...webPages.keys()]) webClose(id); app.quit(); });
  win.on('close', e => {
    if (closeOK) return;
    // a recording still being made into its final MP4: closing now would leave it half done (Dec 2026)
    if (outputs.finishing > 0) {
      const r = dialog.showMessageBoxSync(win, {
        type: 'warning', buttons: [T('Wait'), T('Close anyway')], defaultId: 0, cancelId: 0,
        title: T('The recording is being saved'), message: T('The recording is still being saved.'), detail: T('Wait until it says “Recording saved” (usually under a minute), then close the program.')
      });
      if (r === 0) { e.preventDefault(); return; }
    }
    const live = isLive || outputs.active;
    if (live) {
      const r = dialog.showMessageBoxSync(win, {
        type: 'warning', buttons: [T('Keep streaming'), T('End stream and quit')], defaultId: 0, cancelId: 0,
        title: T('You are live'), message: T('You are live or recording right now.'), detail: T('Quitting will end the stream and finish the recording.')
      });
      if (r === 0) { e.preventDefault(); return; }
    }
    const save = askSave();
    if (save === 'cancel') { e.preventDefault(); return; }
    if (!live && save === 'no') return;
    e.preventDefault();
    (async () => {
      if (save === 'yes' && !(await saveFromWindow())) {
        const r = dialog.showMessageBoxSync(win, { type: 'error', buttons: [T('Cancel'), T('Close without saving')], defaultId: 0, cancelId: 0, title: T('Could not save'), message: T('Your changes could not be saved.') });
        if (r === 0) return;
      }
      if (live) { await outputs.stopAll(); isLive = false; }
      closeOK = true; win.destroy();
    })();
  });
}

app.whenReady().then(() => {
  const ses = session.defaultSession;
  // allow cameras / capture cards / audio interfaces
  // midi: USB MIDI controllers (Behringer etc.) for shortcuts and faders. Chromium now asks one bundled permission for
  // all of Web MIDI, which Electron passes as “midiSysex” even when the page asks without sysex — so both are allowed
  // (1.57.0 allowed only “midi”: “Permission to use Web MIDI API was not granted”).
  const ALLOW = ['media', 'fullscreen', 'clipboard-sanitized-write', 'midi', 'midiSysex'];
  ses.setPermissionRequestHandler((wc, perm, cb) => { const ok = ALLOW.includes(perm); if (!ok) console.warn('permission refused:', perm); cb(ok); });
  ses.setPermissionCheckHandler((wc, perm) => ALLOW.includes(perm));
  createWindow();
  setupUpdater();
});

app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.on('window-all-closed', () => app.quit());

/* ---------- IPC ---------- */
ipcMain.handle('app:version', () => app.getVersion());
// the monitors' working areas (a panel window is not reopened on a monitor that is gone)
ipcMain.handle('app:screens', () => require('electron').screen.getAllDisplays().map(d => d.workArea));

/* ---------- service log: one plain text file per session (Documents\Live Studio\Logs) to send for troubleshooting ---------- */
const logDir = () => path.join(app.getPath('documents'), 'Live Studio', 'Logs');
let logFile = null;
function logOpen() {
  if (logFile) return logFile;
  const d = logDir();
  fs.mkdirSync(d, { recursive: true });
  const t = new Date(), z = n => String(n).padStart(2, '0');
  logFile = path.join(d, `Live Studio ${t.getFullYear()}-${z(t.getMonth() + 1)}-${z(t.getDate())} ${z(t.getHours())}-${z(t.getMinutes())}-${z(t.getSeconds())}.log`);
  try { // keep the newest 40
    const old = fs.readdirSync(d).filter(f => /^Live Studio .*\.log$/.test(f)).sort();
    for (const f of old.slice(0, Math.max(0, old.length - 40))) fs.unlinkSync(path.join(d, f));
  } catch (e) { /* */ }
  return logFile;
}
ipcMain.handle('log:write', async (e, text) => { try { await fs.promises.appendFile(logOpen(), String(text)); return true; } catch (err) { return false; } });
ipcMain.handle('log:info', () => { try { return { file: logOpen(), dir: logDir() }; } catch (e) { return { file: '', dir: '' }; } });
ipcMain.handle('log:show', () => { try { shell.showItemInFolder(logOpen()); } catch (e) { /* */ } });
/* A performance recording of this window and the graphics card's process (Chrome's own trace, like chrome://tracing), for
   when the monitors in the window slow down although nothing in Live Studio's own numbers explains it (28 Nov: 8–10 screen
   refreshes a second while a video played). Saved next to the log, a few seconds long, once a session. */
let traceBusy = false;
ipcMain.handle('perf:trace', async (e, secs) => {
  if (traceBusy) return { error: 'already recording' };
  traceBusy = true;
  try {
    const { contentTracing } = require('electron');
    await contentTracing.startRecording({
      included_categories: ['toplevel', 'viz', 'gpu', 'cc', 'benchmark', 'blink', 'media', 'renderer.scheduler', 'disabled-by-default-gpu.service', 'disabled-by-default-viz.gpu_composite_time', 'disabled-by-default-devtools.timeline']
    });
    await new Promise(r => setTimeout(r, Math.max(2, Math.min(10, +secs || 6)) * 1000));
    const t = new Date(), z = n => String(n).padStart(2, '0');
    const file = path.join(logDir(), `Live Studio trace ${t.getFullYear()}-${z(t.getMonth() + 1)}-${z(t.getDate())} ${z(t.getHours())}-${z(t.getMinutes())}-${z(t.getSeconds())}.json`);
    const out = await contentTracing.stopRecording(file);
    let size = 0; try { size = fs.statSync(out).size; } catch (x) { /* */ }
    try { // keep the newest 5
      const old = fs.readdirSync(logDir()).filter(f => /^Live Studio trace .*\.json$/.test(f)).sort();
      for (const f of old.slice(0, Math.max(0, old.length - 5))) fs.unlinkSync(path.join(logDir(), f));
    } catch (x) { /* */ }
    return { file: out, size };
  } catch (err) { return { error: String((err && err.message) || err) }; } finally { traceBusy = false; }
});
// which FFmpeg (the encoder engine) is installed, shown in Settings → About
ipcMain.handle('app:ffmpeg', () => new Promise(resolve => {
  require('child_process').execFile(ffmpegPath(), ['-hide_banner', '-version'], { timeout: 5000, windowsHide: true }, (err, out) => {
    resolve(err ? 'not found' : String(out).split(/\r?\n/)[0].replace(/^ffmpeg version /, '').replace(/ Copyright.*$/, ''));
  });
}));
ipcMain.handle('show:load', () => readJSON(showFile(), null));
ipcMain.handle('show:save', (e, obj) => { writeJSONSoon(showFile(), obj); return true; });

ipcMain.handle('settings:load', () => {
  const s = readJSON(settingsFile(), {});
  if (s.youtube && s.youtube.keyEnc && safeStorage.isEncryptionAvailable()) {
    try { s.youtube.key = safeStorage.decryptString(Buffer.from(s.youtube.keyEnc, 'base64')); } catch (e) { s.youtube.key = ''; }
  }
  if (s.youtube && s.youtube.clientSecretEnc && safeStorage.isEncryptionAvailable()) {
    try { s.youtube.clientSecret = safeStorage.decryptString(Buffer.from(s.youtube.clientSecretEnc, 'base64')); } catch (e) { s.youtube.clientSecret = ''; }
  }
  if (s.youtube) { delete s.youtube.keyEnc; delete s.youtube.clientSecretEnc; }
  for (const d of Array.isArray(s.streams) ? s.streams : []) {
    if (d.keyEnc && safeStorage.isEncryptionAvailable()) { try { d.key = safeStorage.decryptString(Buffer.from(d.keyEnc, 'base64')); } catch (e) { d.key = ''; } }
    delete d.keyEnc;
  }
  if (!s.recordDir) s.recordDir = path.join(app.getPath('videos'), 'Live Studio');
  return s;
});
ipcMain.handle('settings:save', (e, obj) => {
  const s = JSON.parse(JSON.stringify(obj || {}));
  if (s.youtube && s.youtube.key && safeStorage.isEncryptionAvailable()) {
    s.youtube.keyEnc = safeStorage.encryptString(s.youtube.key).toString('base64');
    delete s.youtube.key;
  }
  if (s.youtube && s.youtube.clientSecret && safeStorage.isEncryptionAvailable()) {
    s.youtube.clientSecretEnc = safeStorage.encryptString(s.youtube.clientSecret).toString('base64');
    delete s.youtube.clientSecret;
  }
  for (const d of Array.isArray(s.streams) ? s.streams : []) {
    if (d.key && safeStorage.isEncryptionAvailable()) { d.keyEnc = safeStorage.encryptString(d.key).toString('base64'); delete d.key; }
  }
  writeJSONSoon(settingsFile(), s);
  outputs.ffmpegPath = ffmpegPath();
  applyUpdMode();
  return true;
});

// one switch, written at once (the rest of the file, keys included, stays exactly as it is — or as it is about to be written)
ipcMain.handle('settings:one', (e, k, v) => {
  if (k !== 'autoWordsOn' || typeof v !== 'boolean') return false;
  const w = jsonWrites.get(settingsFile()), wait = w && (w.next || w.cur);
  let s = null; try { s = wait ? JSON.parse(wait) : readJSON(settingsFile(), fs.existsSync(settingsFile()) ? null : {}); } catch (err) { /* */ }
  if (!s) throw new Error('settings not readable');
  s[k] = v; writeJSONSoon(settingsFile(), s); return true;
});

/* files: video, pictures, sound, documents (see media-import.js) */
const MI = require('./media-import');
function pdftoppmPath() {
  const exe = process.platform === 'win32' ? 'pdftoppm.exe' : 'pdftoppm';
  for (const c of [path.join(process.resourcesPath || '', 'poppler', exe), path.join(__dirname, 'resources', 'poppler', exe)]) if (fs.existsSync(c)) return c;
  return exe;
}
const mediaDir = () => path.join(userDir(), 'media');
/* the service program from a photo, PDF or Word file (program-import.js): its lines name the YouTube timecode marks */
const PI = require('./program-import');
ipcMain.handle('program:import', async (e, given) => {
  let files = Array.isArray(given) && given.length ? given : null;
  if (!files) {
    const r = await dialog.showOpenDialog(win, {
      title: T('Import the service program'), properties: ['openFile', 'multiSelections'],
      filters: [{ name: T('Photo, PDF, Word or text'), extensions: [...PI.IMG, ...PI.DOC] }, { name: T('All files'), extensions: ['*'] }]
    });
    if (r.canceled || !r.filePaths.length) return { canceled: true };
    files = r.filePaths;
  }
  const pdftotext = pdftoppmPath().replace(/pdftoppm(\.exe)?$/i, m => m.replace('pdftoppm', 'pdftotext'));
  try {
    return await PI.importProgram(files, { ffmpeg: ffmpegPath(), pdftoppm: pdftoppmPath(), pdftotext, resourcesPath: process.resourcesPath, appDir: __dirname,
      onPct: p => { try { win.webContents.send('program:progress', p); } catch (err) { /* window gone */ } } });
  } catch (err) { return { error: err.message }; }
});
/* the service plan (Dec 2026): one plan for SoftProjector (the projector), Live Studio and Church Cameras on the
   network (service-plan.js, UDP 47394). The program saved in the Program window is shared as the plan; a plan read in
   on another computer comes here; NOW and the ticks show on all three. */
const SPL = require('./service-plan');
let SPlan = null, SLog = null, slogNow = null;
// the service log (1.72.2): Live Studio's program, stream, recording, graphics and marks, with SoftProjector's screens
// and Church Cameras' switcher, one file a day (service-log/YYYY-MM-DD.jsonl + a page to look at)
function slogPlan(doc, from) {
  const now = doc && doc.state ? doc.state.now || null : null;
  if (now === slogNow) return;
  slogNow = now;
  if (from || !SLog) return;
  const it = now && doc.plan ? (doc.plan.items || []).find(x => x.id === now) : null;
  SLog.add('plan', { now: it ? it.text : '' });
}
function planInfo() { return { doc: SPlan ? SPlan.get() : { plan: null, state: null }, peers: SPlan ? SPlan.peers() : [], share: !!(SPlan && SPlan.on) }; }
app.whenReady().then(() => {
  try {
    SPlan = SPL.createPlanLink({ app: 'livestudio', file: () => path.join(userDir(), 'service-plan.json'), log: l => console.log(l),
      onChange: (doc, why, from) => { try { if (win && !win.isDestroyed()) win.webContents.send('plan:update', { doc, why, from }); } catch (e) { /* window gone */ } slogPlan(doc, from); } });
    SPlan.start(true);
  } catch (e) { console.warn('service plan:', e.message); }
  try {
    SLog = SPL.createServiceLog({ app: 'livestudio', dir: () => path.join(userDir(), 'service-log'), log: l => console.log(l) });
    SLog.start(true);
    slogNow = ((SPlan && SPlan.get().state) || {}).now || null;
  } catch (e) { console.warn('service log:', e.message); }
});
ipcMain.handle('plan:info', () => planInfo());
ipcMain.handle('plan:parse', (e, lines) => SPL.parsePlanText(Array.isArray(lines) ? lines.slice(0, 2000).map(String) : String(lines || '')));
ipcMain.handle('plan:set', (e, parsed, name) => { if (SPlan && parsed && Array.isArray(parsed.items)) SPlan.setPlan(parsed, { file: String(name || '').slice(0, 200) }); return planInfo(); });
ipcMain.handle('plan:now', (e, id, check) => { if (SPlan) SPlan.setNow(id ? String(id) : null, !!check); return planInfo(); });
ipcMain.handle('plan:done', (e, id, on) => { if (SPlan && id) SPlan.setDone(String(id), !!on); return planInfo(); });
ipcMain.handle('plan:clear', () => { if (SPlan) SPlan.clear(); return planInfo(); });
ipcMain.handle('plan:share', (e, on) => { if (SPlan) SPlan.start(!!on); if (SLog) SLog.start(!!on); return planInfo(); });
ipcMain.on('slog:add', (e, type, data) => { try { if (SLog && typeof type === 'string') SLog.add(type.slice(0, 30), data && typeof data === 'object' ? data : {}); } catch (err) { /* the log never gets in the way */ } });
ipcMain.handle('slog:open', () => { if (!SLog) return false; try { shell.openPath(SLog.page()); return true; } catch (err) { return false; } });
ipcMain.handle('media:pick', async () => {
  const E = MI.EXT;
  const r = await dialog.showOpenDialog(win, {
    title: T('Add video, picture, music or slides'), properties: ['openFile', 'multiSelections'],
    filters: [
      { name: T('Everything Live Studio opens'), extensions: MI.ALL_EXT },
      { name: T('Video'), extensions: E.video },
      { name: T('Pictures and photos'), extensions: E.image },
      { name: T('Music and sound'), extensions: E.audio },
      { name: T('Slides: PDF, PowerPoint, text'), extensions: [...E.doc, ...E.text] },
      { name: T('All files'), extensions: ['*'] }
    ]
  });
  if (r.canceled) return [];
  return r.filePaths.map(p => Object.assign({ path: p, name: path.basename(p), size: fs.statSync(p).size }, MI.classify(p)));
});
ipcMain.handle('media:read', async (e, p) => {
  const buf = await fs.promises.readFile(p);
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
});
// a copy the player plays: video → MP4, sound → FLAC, picture → PNG (kept and reused)
ipcMain.handle('media:convert', async (e, src, kind) => {
  const prog = pct => { if (win && !win.isDestroyed()) win.webContents.send('media:progress', { src, percent: pct }); };
  try {
    const fn = kind === 'audio' ? MI.convertAudio : kind === 'image' ? MI.convertImage : MI.convertVideo;
    return await fn(ffmpegPath(), src, mediaDir(), prog);
  } catch (err) { return { error: err.message }; }
});
// slides: PDF / PowerPoint pages as pictures, or the words of a text file
// a folder of pictures (a SoftProjector Pro presentation, exported slides, photos) as slide shows
ipcMain.handle('media:folder-decks', async () => {
  const r = await dialog.showOpenDialog(win, { title: T('Folder with slides (a SoftProjector presentation, or pictures)'), properties: ['openDirectory'] });
  if (r.canceled || !r.filePaths.length) return null;
  return { dir: r.filePaths[0], decks: MI.folderDecks(r.filePaths[0]) };
});
ipcMain.handle('media:doc', (e, src) => MI.importDoc({ pdftoppm: pdftoppmPath(), ffmpeg: ffmpegPath() }, src, mediaDir(), p => {
  if (win && !win.isDestroyed()) win.webContents.send('media:progress', Object.assign({ src }, p));
}));
ipcMain.handle('media:exists', (e, list) => (list || []).map(p => { try { return fs.statSync(p).isFile(); } catch (err) { return false; } }));
ipcMain.handle('folder:pick', async () => {
  const r = await dialog.showOpenDialog(win, { title: T('Folder for recordings'), properties: ['openDirectory', 'createDirectory'] });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('folder:open', (e, p) => { if (p) { try { if (!fs.existsSync(p)) fs.mkdirSync(p, { recursive: true }); } catch (err) { /* e.g. a whole drive */ } shell.openPath(p); } });
ipcMain.handle('file:show', (e, p) => { if (p) shell.showItemInFolder(p); });

ipcMain.handle('show:export', async (e, obj) => {
  const r = await dialog.showSaveDialog(win, {
    title: T('Save show'), defaultPath: `${obj.showName || 'Show'}.livestudio.json`,
    filters: [{ name: T('Live Studio show'), extensions: ['json'] }]
  });
  if (r.canceled) return false;
  writeJSON(r.filePath, obj);
  return true;
});
ipcMain.handle('show:import', async () => {
  const r = await dialog.showOpenDialog(win, { title: T('Open show'), filters: [{ name: T('Live Studio show'), extensions: ['json'] }], properties: ['openFile'] });
  if (r.canceled) return null;
  return readJSON(r.filePaths[0], null);
});

ipcMain.handle('out:start', (e, opts) => {
  try { return { id: outputs.start(opts) }; } catch (err) { return { error: err.message }; }
});
ipcMain.on('out:data', (e, id, data) => outputs.write(id, data));
// Live Studio's own picture, camera and graphics processes run above normal priority (like OBS can), so other
// programs and the encoders never make the program miss a frame. Checked every 10 s for new helper processes.
// The same reading also shows which part of Live Studio uses the processor (in the service log, every second).
const procCpu = { prev: new Map(), parts: null, tick: 0 };
function procSample() {
  const os = require('os');
  let metrics; try { metrics = app.getAppMetrics(); } catch (e) { return; }
  const now = Date.now(), cores = os.cpus().length || 1;
  if (procCpu.tick++ % 5 === 0) for (const m of metrics) {
    if (!['GPU', 'Tab', 'Utility', 'Browser'].includes(m.type)) continue;
    try { if (os.getPriority(m.pid) > os.constants.priority.PRIORITY_ABOVE_NORMAL) os.setPriority(m.pid, os.constants.priority.PRIORITY_ABOVE_NORMAL); } catch (e) { /* not allowed */ }
  }
  let pagePid = -1; try { if (win && !win.isDestroyed()) pagePid = win.webContents.getOSProcessId(); } catch (e) { /* */ }
  const overlay = new Set(); for (const w of webPages.values()) { try { if (w.win && !w.win.isDestroyed()) overlay.add(w.win.webContents.getOSProcessId()); } catch (e) { /* */ } }
  const parts = { page: 0, gpu: 0, capture: 0, audio: 0, overlays: 0, main: 0, helpers: 0 }, seen = new Set();
  for (const m of metrics) {
    const c = m.cpu || {}; let pct = 0; seen.add(m.pid);
    if (typeof c.cumulativeCPUUsage === 'number') { // seconds of processor time since the process started
      const p = procCpu.prev.get(m.pid); procCpu.prev.set(m.pid, { t: now, s: c.cumulativeCPUUsage });
      pct = p && now > p.t ? 100 * (c.cumulativeCPUUsage - p.s) / ((now - p.t) / 1000) / cores : 0;
    } else pct = c.percentCPUUsage || 0; // already a share of the whole PC
    const svc = `${m.serviceName || ''} ${m.name || ''}`;
    const k = m.pid === pagePid ? 'page' : m.type === 'GPU' ? 'gpu' : overlay.has(m.pid) ? 'overlays'
      : /video_capture|video capture/i.test(svc) ? 'capture' : /audio/i.test(svc) ? 'audio' : m.type === 'Browser' ? 'main' : 'helpers';
    parts[k] += Math.max(0, pct);
  }
  for (const pid of procCpu.prev.keys()) if (!seen.has(pid)) procCpu.prev.delete(pid);
  procCpu.parts = parts;
}
app.whenReady().then(() => { setTimeout(procSample, 3000); setInterval(procSample, 2000); });
app.whenReady().then(() => startRelay()); // (ready before the window opens its sound line)

/* ---------- Stream Deck (Dec 2026) ----------
   The Live Studio plug-in for Stream Deck asks here, on this computer only, what each action is and whether it is on
   air (to light its key), and runs an action when a key is pressed. Only requests that carry the plug-in's header are
   answered — a web page cannot add it without the browser asking first, and that is never allowed — so no web site can
   press buttons here. The window keeps the state up to date (renderer/app.js deckPublish). */
const DECK_PORT = 51327;
const deck = { state: '{"actions":[],"on":{}}', seen: 0, server: null, on: false };
ipcMain.on('deck:state', (e, json) => { if (typeof json === 'string' && json.length < 2e6) deck.state = json; });
ipcMain.handle('deck:info', () => ({ on: deck.on, port: DECK_PORT, seen: deck.seen ? Date.now() - deck.seen : null, listening: !!(deck.server && deck.server.listening), err: deck.err || '' }));
function deckServe(on) {
  deck.on = !!on;
  if (!on) { if (deck.server) { try { deck.server.close(); } catch (e) { /* */ } deck.server = null; } return; }
  if (deck.server) return;
  const srv = http.createServer((req, res) => {
    if (req.headers['x-live-studio-deck'] !== '1' || req.headers.origin) { res.writeHead(403); res.end(); return; }
    deck.seen = Date.now();
    if (req.method === 'GET' && req.url === '/state') { res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(deck.state); return; }
    if (req.method === 'POST' && req.url === '/run') {
      let body = '';
      req.on('data', c => { body += c; if (body.length > 4096) req.destroy(); });
      req.on('end', () => {
        let id = '';
        try { id = String(JSON.parse(body).id || ''); } catch (e) { id = ''; }
        if (!id || !win || win.isDestroyed()) { res.writeHead(400); res.end(); return; }
        win.webContents.send('deck:run', id);
        res.writeHead(200); res.end('ok');
      });
      return;
    }
    res.writeHead(404); res.end();
  });
  srv.on('error', err => { deck.err = err.code === 'EADDRINUSE' ? `port ${DECK_PORT} is taken by another program` : err.message; deck.server = null; });
  deck.err = '';
  srv.listen(DECK_PORT, '127.0.0.1');
  deck.server = srv;
}
ipcMain.on('deck:enable', (e, on) => deckServe(on));

/* ---------- Remote control from SoftProjector Pro on the projector computer (Dec 2026): remote-server.js ----------
   The same actions as the keyboard shortcuts and Stream Deck (the window's deckPublish keeps them up to date), plus a
   small Program picture, for a SoftProjector that was paired once with the code shown in Settings → SoftProjector Pro.
   Off until it is switched on there. */
const RS = require('./remote-server');
const rcPic = { buf: null, at: 0, wantSent: 0 };
let rcSvc = null;   // the service phase etc. (svc:status) — sent along with the actions
const remote = RS.createRemoteServer({
  file: () => path.join(userDir(), 'remote-control.json'),
  state: () => {
    let d = {};
    try { d = JSON.parse(deck.state); } catch (e) { d = { actions: [], on: {} }; }
    d.name = require('os').hostname(); d.version = app.getVersion(); d.service = rcSvc;
    const now = Date.now(); d.liveFor = d.liveAt ? now - d.liveAt : 0; d.recFor = d.recAt ? now - d.recAt : 0;   // (this computer's clock)
    return JSON.stringify(d);
  },
  run: (id, who) => { if (!win || win.isDestroyed()) return false; win.webContents.send('remote:run', id, who); return true; },
  frame: () => (rcPic.buf && Date.now() - rcPic.at < 2500 ? rcPic : null),
  want: () => { const now = Date.now(); if (now - rcPic.wantSent > 800 && win && !win.isDestroyed()) { rcPic.wantSent = now; win.webContents.send('remote:want', 3000); } },
  event: (kind, text) => { if (win && !win.isDestroyed()) win.webContents.send('remote:event', kind, text); },
});
ipcMain.handle('remote:info', () => remote.info());
ipcMain.handle('remote:set', (e, on) => remote.set(!!on));
ipcMain.handle('remote:newcode', () => remote.renew());
ipcMain.on('remote:frame', (e, buf) => { if (buf && buf.length && buf.length < 4e6) { rcPic.buf = Buffer.from(buf); rcPic.at = Date.now(); } });
app.on('before-quit', () => remote.close());
/* Installing the plug-in: straight into the Stream Deck app's plug-in folder (no file to open — on some computers Windows
   does not know which program opens a .streamDeckPlugin file), then the Stream Deck app is restarted so it loads it.
   The Microsoft Store copy of the Stream Deck app keeps its folder elsewhere: both are looked for. */
function deckDirs() {
  const out = [], roam = app.getPath('appData'), local = process.env.LOCALAPPDATA || path.join(roam, '..', 'Local');
  out.push(path.join(roam, 'Elgato', 'StreamDeck'));
  try { for (const d of fs.readdirSync(path.join(local, 'Packages'))) if (/elgato/i.test(d) && /streamdeck/i.test(d)) out.push(path.join(local, 'Packages', d, 'LocalCache', 'Roaming', 'Elgato', 'StreamDeck')); } catch (e) { /* */ }
  if (process.platform === 'darwin') out.push(path.join(app.getPath('home'), 'Library', 'Application Support', 'com.elgato.StreamDeck'));
  return out.filter(d => fs.existsSync(d));
}
function deckExe() {
  const c = [path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Elgato', 'StreamDeck', 'StreamDeck.exe'), path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Elgato', 'StreamDeck', 'StreamDeck.exe')];
  return c.find(p => fs.existsSync(p)) || null;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
ipcMain.handle('deck:plugin', async () => {
  const folder = 'com.livestudio.deck.sdPlugin', file = 'Live Studio.streamDeckPlugin';
  const src = [path.join(process.resourcesPath || '', 'streamdeck', folder), path.join(__dirname, 'streamdeck', folder)].find(p => fs.existsSync(path.join(p, 'manifest.json')));
  const dirs = deckDirs();
  if (!dirs.length) {
    // no Stream Deck app here: the file goes to Downloads, for when it is installed
    const zip = [path.join(process.resourcesPath || '', 'streamdeck', file), path.join(__dirname, 'resources', 'streamdeck', file)].find(p => fs.existsSync(p));
    let saved = '';
    if (zip) { try { saved = path.join(app.getPath('downloads'), file); fs.copyFileSync(zip, saved); } catch (e) { saved = ''; } }
    return { error: 'nodeck', path: saved };
  }
  if (!src) return { error: 'The plug-in is missing from this installation.' };
  const exe = process.platform === 'win32' ? deckExe() : null;
  // the Stream Deck app closed first (it holds the plug-in's files), then the files copied in, then it is started again
  let wasRunning = false;
  if (process.platform === 'win32') {
    wasRunning = await new Promise(res => require('child_process').execFile('tasklist', ['/FI', 'IMAGENAME eq StreamDeck.exe', '/NH'], { windowsHide: true, timeout: 8000 }, (err, out) => res(!err && /StreamDeck\.exe/i.test(out || ''))));
    if (wasRunning) {
      await new Promise(res => require('child_process').execFile('taskkill', ['/IM', 'StreamDeck.exe', '/F'], { windowsHide: true, timeout: 8000 }, () => res()));
      await sleep(1500);
    }
  }
  const done = [];
  for (const d of dirs) {
    const dst = path.join(d, 'Plugins', folder);
    try {
      fs.mkdirSync(path.join(d, 'Plugins'), { recursive: true });
      fs.rmSync(dst, { recursive: true, force: true });
      fs.cpSync(src, dst, { recursive: true });
      done.push(dst);
    } catch (e) { return { error: `Could not copy the plug-in into ${dst}: ${e.message}` }; }
  }
  let started = false;
  if (exe) { try { spawn(exe, [], { detached: true, stdio: 'ignore', windowsHide: false }).unref(); started = true; } catch (e) { started = false; } }
  return { path: done.join(' · '), restarted: started, wasRunning, exe: exe || '' };
});

/* ---------- global shortcuts (Dec 2026): chosen actions' keys work even when Live Studio is not in front ---------- */
const gkeys = new Map(); // accelerator → action id
ipcMain.handle('keys:global', (e, list) => {
  for (const acc of gkeys.keys()) { try { globalShortcut.unregister(acc); } catch (err) { /* */ } }
  gkeys.clear();
  const failed = [];
  for (const k of Array.isArray(list) ? list : []) {
    if (!k || typeof k.acc !== 'string' || typeof k.id !== 'string' || gkeys.has(k.acc)) continue;
    let ok = false;
    try { ok = globalShortcut.register(k.acc, () => { if (win && !win.isDestroyed()) win.webContents.send('key:global', k.id); }); } catch (err) { ok = false; }
    if (ok) gkeys.set(k.acc, k.id); else failed.push(k.id);
  }
  return { failed };
});
app.on('will-quit', () => { try { globalShortcut.unregisterAll(); } catch (e) { /* */ } });
// which way of decoding on the graphics card works here (the encoders use it from then on)
let decodeInfo = { mode: 'checking' };
app.whenReady().then(() => setTimeout(() => {
  const st = require('./streamer');
  st.probeDecode(outputs.ffmpegPath).then(r => { decodeInfo = r || { mode: 'auto' }; st.setDecodeMode(decodeInfo.mode); })
    .catch(e => { decodeInfo = { mode: 'auto', note: e.message }; });
}, 6000));
ipcMain.handle('native:devices', async () => { try { return await require('./streamer').listCaptureDevices(outputs.ffmpegPath); } catch (e) { return { video: [], audio: [], error: e.message }; } });
ipcMain.handle('out:stop', (e, id) => outputs.stop(id));
ipcMain.handle('out:chapters', (e, id, data) => outputs.setChapters(id, data));
// the service plan's small NOW / NEXT window: on top of the other windows or not (Settings → Service plan, 📌)
let planMiniTop = true, planMiniWin = null;
ipcMain.on('plan:mini-top', (e, on) => { planMiniTop = !!on; try { if (planMiniWin && !planMiniWin.isDestroyed()) planMiniWin.setAlwaysOnTop(planMiniTop, 'floating'); } catch (err) { /* */ } });
ipcMain.on('app:live', (e, live) => { isLive = !!live; });

// ---- the service state for SoftProjector Pro (the projection program) on the local network, UDP 47390: it shows
// LIVE IN … / LIVE ON AIR on its stage display by itself. Sent to every network's broadcast address and to this
// computer; twice a second while the opening or closing video plays, else when something changes or every 2 s.
const SVC_PORT = 47390;
const svc = { sock: null, last: '', lastAt: 0, id: crypto.randomBytes(4).toString('hex'), seq: 0, targets: null, targetsAt: 0 };
function svcTargets() {
  const out = new Set(['127.0.0.1']);
  for (const list of Object.values(require('os').networkInterfaces())) for (const a of list || []) {
    if ((a.family !== 'IPv4' && a.family !== 4) || a.internal || !a.netmask) continue;
    const ip = a.address.split('.').map(Number), m = a.netmask.split('.').map(Number);
    if (ip.length === 4 && m.length === 4) out.add(ip.map((x, i) => (x & m[i]) | (~m[i] & 255)).join('.'));
  }
  return [...out];
}
// messages to and from the projector PC (SoftProjector) and the MP3 PC (Service Player) — UDP 47396 (1.84; church-chat.js is
// the same file in all three programs)
const chat = require('./church-chat.js').createChat({ app: 'live-studio', log: () => {}, on: (e, d) => { if (win && !win.isDestroyed()) win.webContents.send('chat', { e, d }); } });
app.whenReady().then(() => { try { chat.start(); } catch (e) { /* no network */ } });
app.on('before-quit', () => { try { chat.stop(); } catch (e) { /* */ } });
ipcMain.handle('chat:send', (e, to, text, urgent) => chat.send(to, text, urgent));
ipcMain.handle('chat:who', () => chat.online());
ipcMain.on('chat:seen', (e, id, n) => chat.seen(id, n));
// … and SoftProjector Pro tells us when it shows words (songs, Bible, text) — UDP 47391 — so a small pop-up can say
// so when the live stream does not show them
const SP_PORT = 47391;
let spSock = null;
function spListen() {
  if (spSock) return;
  const sock = require('dgram').createSocket({ type: 'udp4', reuseAddr: true });
  sock.on('message', (buf, rinfo) => {
    if (buf.length > 4000) return;
    let m; try { m = JSON.parse(buf.toString('utf8')); } catch (err) { return; }
    if (!m || m.app !== 'softprojector') return;
    m.from = rinfo.address;
    if (win && !win.isDestroyed()) win.webContents.send('sp:status', m);
  });
  sock.on('error', () => { try { sock.close(); } catch (err) { /* */ } if (spSock === sock) spSock = null; });
  try { sock.bind(SP_PORT); } catch (err) { return; }
  spSock = sock;
}
ipcMain.on('svc:status', (e, st) => {
  if (!st || typeof st !== 'object') return;
  const phase = String(st.phase || 'hold').slice(0, 20), now = Date.now();
  const msg = { app: 'live-studio', v: 1, id: svc.id, host: require('os').hostname(), phase,
    left: typeof st.left === 'number' && isFinite(st.left) ? Math.round(st.left * 10) / 10 : null, paused: !!st.paused, live: !!st.live, rec: !!st.rec,
    words: typeof st.words === 'boolean' ? st.words : null, keep: st.keep ? true : undefined,   // keep: the operator pressed KEEP while SoftProjector's words were about to go
    tr: st.tr && typeof st.tr === 'object' ? { sp: Math.max(0, Math.min(100, +st.tr.sp || 0)), from: String(st.tr.from || '').slice(0, 2), to: String(st.tr.to || '').slice(0, 2) } : null,   // our translation page is on the stream
    rc: remote.on ? remote.port : undefined };   // remote control from SoftProjector is on: its port
  rcSvc = { phase, left: msg.left, paused: msg.paused, live: msg.live, rec: msg.rec, words: msg.words };
  const key = JSON.stringify([phase, msg.paused, msg.live, msg.rec, msg.words, msg.tr, msg.rc, msg.keep]);
  spListen();
  if (key === svc.last && phase !== 'opening' && phase !== 'closing' && now - svc.lastAt < 2000) return;
  svc.last = key; svc.lastAt = now; msg.seq = ++svc.seq;
  try {
    if (!svc.sock) {
      const sock = require('dgram').createSocket({ type: 'udp4', reuseAddr: true });
      sock.on('error', () => { try { sock.close(); } catch (err) { /* */ } if (svc.sock === sock) svc.sock = null; });
      sock.bind(0, () => { try { sock.setBroadcast(true); } catch (err) { /* */ } });
      svc.sock = sock;
    }
    if (!svc.targets || now - svc.targetsAt > 30000) { svc.targets = svcTargets(); svc.targetsAt = now; }
    const buf = Buffer.from(JSON.stringify(msg));
    for (const t of svc.targets) svc.sock.send(buf, SVC_PORT, t, () => { /* nobody listening is fine */ });
  } catch (err) { /* no network: nothing to tell */ }
});
// unsaved changes: the window tells us when there are some, and we ask before closing
let unsaved = false, closeOK = false;
ipcMain.on('app:dirty', (e, d) => { unsaved = !!d; if (win && !win.isDestroyed()) win.setTitle(unsaved ? T('Live Studio — unsaved changes') : 'Live Studio'); });
function askSave() {
  if (!unsaved || !win || win.isDestroyed()) return 'no';
  const r = dialog.showMessageBoxSync(win, {
    type: 'question', buttons: [T('Save'), T("Don't save"), T('Cancel')], defaultId: 0, cancelId: 2, noLink: true,
    title: T('Save changes?'), message: T('Do you want to save your changes?'),
    detail: T('You changed shots, slides, titles, people or settings since you last saved. If you don\'t save, those changes are lost.')
  });
  return r === 0 ? 'yes' : r === 1 ? 'no' : 'cancel';
}
function saveFromWindow() {
  return new Promise(resolve => {
    const t = setTimeout(() => { ipcMain.removeListener('app:saved', done); resolve(false); }, 10000);
    function done(e, ok) { clearTimeout(t); resolve(!!ok); }
    ipcMain.once('app:saved', done);
    win.webContents.send('app:save');
  });
}

/* ---------- PC monitoring: CPU / GPU usage and temperatures ---------- */
const os = require('os');
const { execFile } = require('child_process');
const pc = { cpu: null, cpuTemp: null, gpu: null, gpuTemp: null, gpuName: null, mem: null, started: false };
function pcStart() {
  if (pc.started) return; pc.started = true;
  let prev = os.cpus();
  setInterval(() => {
    const cur = os.cpus(); let idle = 0, total = 0;
    cur.forEach((c, i) => { const p = prev[i] ? prev[i].times : { user: 0, nice: 0, sys: 0, idle: 0, irq: 0 }; for (const k of Object.keys(c.times)) total += c.times[k] - (p[k] || 0); idle += c.times.idle - p.idle; });
    prev = cur;
    if (total > 0) pc.cpu = Math.round(100 * (1 - idle / total));
    pc.mem = Math.round(100 * (1 - os.freemem() / os.totalmem()));
  }, 2000);
  // NVIDIA cards: exact usage and temperature from the driver's own tool
  let nvOk = true;
  const nv = () => { if (!nvOk) return; execFile('nvidia-smi', ['--query-gpu=utilization.gpu,temperature.gpu,name', '--format=csv,noheader,nounits'], { timeout: 4000, windowsHide: true }, (err, out) => {
    if (err) { nvOk = false; return; }
    const p = String(out).trim().split('\n')[0].split(',').map(x => x.trim());
    if (p.length >= 2) { pc.gpu = +p[0]; pc.gpuTemp = +p[1]; pc.gpuName = p[2] || 'NVIDIA'; pc.nv = true; }
  }); };
  nv(); setInterval(nv, 3000);
  // Windows: GPU usage for any card, and CPU temperature where the PC reports it
  if (process.platform === 'win32') {
    // (the GPU counters are only read when there is no NVIDIA tool — reading them costs processor time itself)
    // FF| lists each FFmpeg's processor time in ms, and PS| this loop's own, so the log can show what each one costs
    const script = "$ErrorActionPreference='SilentlyContinue'; $nv=[bool](Get-Command nvidia-smi); while($true){ $g=''; $t=''; $s=$null; if(-not $nv){ $s=(Get-Counter '\\GPU Engine(*)\\Utilization Percentage').CounterSamples }; if($s){ $m=0; $s | Group-Object { if($_.InstanceName -match 'engtype_(\\w+)'){$matches[1]} } | ForEach-Object { $v=($_.Group | Measure-Object CookedValue -Sum).Sum; if($v -gt $m){$m=$v} }; $g=[math]::Min(100,[math]::Round($m)) }; $z=Get-CimInstance -Namespace root/wmi -ClassName MSAcpi_ThermalZoneTemperature; if($z){ $t=[math]::Round((($z | Measure-Object CurrentTemperature -Maximum).Maximum/10)-273.15) }; Write-Output ('PC|{0}|{1}' -f $g,$t); $f=(Get-Process -Name ffmpeg,ls-engine,ls-vst | ForEach-Object { '{0}:{1}' -f $_.Id,[long]$_.TotalProcessorTime.TotalMilliseconds }) -join ','; Write-Output ('FF|' + $f); Write-Output ('PS|' + [long](Get-Process -Id $PID).TotalProcessorTime.TotalMilliseconds); $o=(Get-Process | ForEach-Object { if($_.CPU){ '{0}:{1}:{2}' -f $_.Id,$_.ProcessName,[long]($_.CPU*1000) } }) -join ','; Write-Output ('OT|' + $o); $k=($k+1)%3; if($k -eq 0){ $c=(Get-Counter '\\Process(*)\\% Processor Time').CounterSamples | Where-Object { $_.InstanceName -notmatch '^(_total|idle)$' } | Sort-Object CookedValue -Descending | Select-Object -First 12; Write-Output ('OC|' + (($c | ForEach-Object { '{0}:{1}' -f $_.InstanceName,[math]::Round($_.CookedValue) }) -join ',')) }; Start-Sleep -Seconds 3 }";
    try {
      const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
      const ffPrev = new Map(), otPrev = new Map(); let psPrev = null;
      ps.stdout.on('data', d => { for (const line of String(d).split(/\r?\n/)) {
        const now = Date.now(), cores = os.cpus().length || 1;
        if (line.startsWith('FF|')) { // processor share of each FFmpeg, named by what it does
          const by = {}, kindOf = new Map([...outputs.outs.values()].map(o => [o.proc.pid, o.kind]));
          for (const [pid, k] of natKids) kindOf.set(pid, k); // the engine's camera readers and video files
          if (nat.proc && nat.proc.pid) kindOf.set(nat.proc.pid, 'engine');
          if (vh.proc && vh.proc.pid) kindOf.set(vh.proc.pid, 'vst');
          for (const it of line.slice(3).split(',')) { const [pid, ms] = it.split(':').map(Number); if (!pid) continue;
            const p = ffPrev.get(pid); ffPrev.set(pid, { t: now, ms });
            if (p && now > p.t) { const k = { stream: 'yt', record: 'rec', iso: 'iso', native: 'native', engine: 'engine', vst: 'vst', cam: 'cams', video: 'video' }[kindOf.get(pid)] || 'ffmpeg'; by[k] = (by[k] || 0) + Math.max(0, 100 * (ms - p.ms) / (now - p.t) / cores); } }
          pc.ff = by; continue;
        }
        if (line.startsWith('OT|')) { // the other programs that use the processor most, by name (Live Studio's own left out)
          const own = new Set([ps.pid]); try { for (const m of app.getAppMetrics()) own.add(m.pid); } catch (e) { /* */ }
          const byName = {}, seen = new Set();
          for (const it of line.slice(3).split(',')) { const a = it.split(':'); if (a.length < 3) continue; const pid = +a[0], name = a.slice(1, -1).join(':'), ms = +a[a.length - 1];
            if (!pid || !isFinite(ms)) continue; seen.add(pid);
            const p = otPrev.get(pid); otPrev.set(pid, { t: now, ms });
            if (!p || now <= p.t || own.has(pid) || /^(ffmpeg|ls-engine|ls-vst|ls-ndi|Idle|Live Studio)$/i.test(name)) continue;
            const pct = 100 * (ms - p.ms) / (now - p.t) / cores; if (pct > 0) byName[name] = (byName[name] || 0) + pct; }
          for (const pid of otPrev.keys()) if (!seen.has(pid)) otPrev.delete(pid);
          pc.top = Object.entries(byName).filter(([, v]) => v >= 1).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([n, v]) => [n, Math.round(v * 10) / 10]);
          continue;
        }
        if (line.startsWith('OC|')) { // the same from Windows' own counters, which also see the protected system processes (System, antivirus, dwm…)
          const L = [];
          for (const it of line.slice(3).split(',')) { const i = it.lastIndexOf(':'); if (i < 1) continue; const name = it.slice(0, i).replace(/#\d+$/, ''), v = +it.slice(i + 1) / cores;
            if (!isFinite(v) || v < 1 || /^(live studio|ffmpeg|ls-engine|ls-vst|ls-ndi|powershell)$/i.test(name)) continue;
            const o = L.find(x => x[0] === name); if (o) o[1] += v; else L.push([name, v]); }
          pc.topSys = L.sort((a, b) => b[1] - a[1]).slice(0, 5).map(([n, v]) => [n, Math.round(v * 10) / 10]); pc.topSysAt = now;
          continue;
        }
        if (line.startsWith('PS|')) { const ms = +line.slice(3); if (psPrev && now > psPrev.t) pc.ps = Math.max(0, 100 * (ms - psPrev.ms) / (now - psPrev.t) / cores); psPrev = { t: now, ms }; continue; }
        const m = line.match(/^PC\|(\d*)\|(-?\d*)/); if (!m) continue; if (!pc.nv && m[1] !== '') pc.gpu = +m[1]; if (m[2] !== '' && +m[2] > 0 && +m[2] < 120) pc.cpuTemp = +m[2];
      } });
      ps.on('error', () => {});
      app.on('before-quit', () => { try { ps.kill(); } catch (e) { /* */ } });
      if (win) win.on('closed', () => { try { ps.kill(); } catch (e) { /* */ } });
    } catch (e) { /* no powershell */ }
  }
}
ipcMain.handle('pc:stats', () => {
  pcStart();
  // processor share (of the whole PC, %) of each part: Live Studio's own processes, each FFmpeg, and everything else
  let parts = null;
  if (procCpu.parts) {
    const r1 = x => Math.round(x * 10) / 10;
    parts = {}; for (const [k, v] of Object.entries(procCpu.parts)) parts[k] = r1(v);
    for (const [k, v] of Object.entries(pc.ff || {})) parts[k] = r1(v);
    if (pc.ps !== undefined) parts.monitor = r1(pc.ps);
    if (pc.cpu !== null) parts.otherPrograms = r1(Math.max(0, pc.cpu - Object.values(parts).reduce((a, b) => a + b, 0)));
  }
  return { cpu: pc.cpu, cpuTemp: pc.cpuTemp, gpu: pc.gpu, gpuTemp: pc.gpuTemp, gpuName: pc.gpuName, mem: pc.mem, cores: os.cpus().length, cpuName: (os.cpus()[0] || {}).model, parts, topOther: pc.topSys && Date.now() - pc.topSysAt < 15000 && pc.topSys.length ? pc.topSys : pc.top || [], decode: decodeInfo, gpuFeat: gpuFeat() };
});

/* ---------- web page overlays: pages rendered off-screen (like a browser source) ---------- */
const webPages = new Map(); // id -> { win, cfg }
function webSend(ch, payload) { if (ch === 'web:frame') natWebFrame(payload); if (win && !win.isDestroyed()) win.webContents.send(ch, payload); }
function webClose(id) {
  const w = webPages.get(id);
  if (w) { clearTimeout(w.stillT); for (const s of (w.cfg && w.cfg.still) || []) webStills.delete(s); try { w.win.destroy(); } catch (e) { /* */ } webPages.delete(id); }
}
// A translation page without words (1.80): its dark bar stood there empty — between the last sentence and “Song” (up to
// half a minute), before the first words, while it connects — and then with only “Song” in it. This runs in the page:
// nothing to read (or only “Song”) for 0.9 s → it fades out; words → at once in again. A page with a big picture, video or
// canvas is left alone. The same code is in SoftProjector Pro (compositor.js, WEB_HUSH)
const webHush = String.raw`(function (hideSong) {
  if (window.__spHush) return; window.__spHush = 1;
  var STATUS = /^\W*([A-Z0-9]{6,12}\s*[·•|]\s*[a-z]{2}|en|ru|uk|ua|connected\s*[—–-]+\s*waiting\b.{0,60}|(re)?connecting|session ended\s*[—–-].{0,60})\W*$/i;
  var SONG = /^\W*(songs?|singing|music|песня|песни|пение|музыка|пісня|спів|♪+)\W*$/i;
  var root = document.documentElement, off = false, since = 0;
  function shown(e) {
    for (var o = 1; e && e !== root; e = e.parentElement) { var c = getComputedStyle(e); if (c.display === 'none' || c.visibility !== 'visible') return false; o *= +c.opacity; if (o < 0.06) return false; }
    return true;
  }
  function look() {
    var b = document.body; if (!b) return '?';
    var big = b.querySelectorAll('canvas,video,img,svg,iframe,object,embed'), A = innerWidth * innerHeight * 0.15;
    for (var i = 0; i < big.length && i < 60; i++) { var r = big[i].getBoundingClientRect(); if (r.width * r.height > A && shown(big[i])) return '?'; }
    var w = document.createTreeWalker(b, NodeFilter.SHOW_TEXT), n, k = 0, out = [], g = document.createRange();
    while ((n = w.nextNode()) && ++k < 3000) {
      var t = n.nodeValue.replace(/\s+/g, ' ').trim(), p = n.parentElement;
      if (!t || !p || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|TITLE)$/.test(p.tagName)) continue;
      g.selectNodeContents(n); var q = g.getBoundingClientRect();
      if (q.width < 1 || q.height < 1 || q.bottom < 0 || q.top > innerHeight || q.right < 0 || q.left > innerWidth || !shown(p)) continue;
      out.push(t);
    }
    if (!out.length && [].some.call(b.querySelectorAll('*'), function (e) { return e.shadowRoot; })) return '?';
    if (!out.length) { var el = b.querySelectorAll('*'); for (i = -1; i < el.length && i < 300; i++) { var e = i < 0 ? b : el[i]; if (/url\(/.test(getComputedStyle(e).backgroundImage)) { r = e.getBoundingClientRect(); if (r.width * r.height > A && shown(e)) return '?'; } } }
    var words = out.filter(function (t) { return !STATUS.test(t) && (t.match(/\p{L}/gu) || []).length >= 2; });
    return hideSong && words.length && SONG.test(words.join(' ')) ? '' : words.join(' ');
  }
  function tick() {
    var t = '?'; try { t = look(); } catch (e) { /* as it was */ }
    if (t) { since = 0; if (off) { off = false; root.style.transition = 'opacity .25s ease-in-out'; root.style.opacity = ''; } return; }
    if (!since) since = Date.now();
    if (!off && Date.now() - since >= 900) { off = true; root.style.transition = 'opacity .35s ease-in-out'; root.style.setProperty('opacity', '0', 'important'); }
  }
  setInterval(tick, 250); tick();
})`;
/* SoftProjector's words (1.85): the page's own fade came in steps — every step is a whole 1920×1080 picture that has to get
   from the page to the graphics card in time, and they don't come evenly. So the page changes its words at once (the CSS
   below), only the finished picture is taken, and Live Studio fades from one to the next itself, in every frame of the
   stream. Two pictures take turns (cfg.still = their ids); the words and the shade behind them are two pages, so the
   shade stays while the words change */
const STILL_CSS = '*, *::before, *::after { transition-duration: 0s !important; transition-delay: 0s !important; animation-duration: 0s !important; animation-delay: 0s !important; }\n';
function webStill(id, entry) {
  clearTimeout(entry.stillT); entry.stillT = null; entry.stillAt = 0;
  const image = entry.image; entry.image = null;
  if (!image || webPages.get(id) !== entry) return;
  const buf = image.toBitmap(), size = image.getSize();
  if (entry.last && entry.last.length === buf.length && entry.last.equals(buf)) return;      // the same picture drawn again
  entry.last = buf;
  let empty = true;
  const px = new Uint32Array(buf.buffer, buf.byteOffset, buf.length >> 2), t = entry.cfg.turn, now = Date.now(), old = entry.shown || '';
  for (let i = 0; i < px.length; i++) if (px[i]) { empty = false; break; }
  // the turn goes from here straight to the engine, which also counts the pause and moves them: nothing waits for the window.
  // t: out / in = how long they fade, wait = the new one starts that much later, up = how far they glide (part of the height)
  const gone = ms => { if (old) { entry.outAt = now; nat.send(Object.assign({ cmd: 'overlay-set', id: 'web:' + old, visible: false, fadeMs: ms }, glide(0, -1))); } };
  const up = old && !empty && t.up ? Math.round(t.up * ((natWebs.get(old) || {}).cfg || { h: 0 }).h) : 0, glide = (a, b) => ({ moveFrom: a * up, moveTo: b * up, moveMs: up ? t.move : 0 });
  if (empty) { gone(t.off || t.out); entry.shown = ''; webSend('web:still', { id, to: '', out: t.off || t.out }); return; }
  const to = entry.turn = entry.cfg.still[entry.turn === entry.cfg.still[0] ? 1 : 0];
  const f = { id: to, full: true, w: size.width, h: size.height, x: 0, y: 0, rw: size.width, rh: size.height, data: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength) };
  const waitMs = old ? t.wait : Math.max(0, (entry.outAt || 0) + t.wait - now);
  // (the engine gets the new picture ready first, then both start together)
  entry.shown = to; f.fadeMs = t.in; f.waitMs = waitMs; f.glide = glide(1, 0);
  webStills.set(to, f);
  webSend('web:frame', f); gone(t.out);
  webSend('web:still', { id, to, waitMs, out: t.out, in: t.in, up: up ? t.up : 0, move: t.move });
  f.fadeMs = f.waitMs = 0; f.glide = null;            // (sent again later — the engine was started again: simply there)
  // (the other picture is still going: the next change waits until this one is done)
  entry.hold = true;
  setTimeout(() => { entry.hold = false; if (entry.image) webStill(id, entry); }, Math.max(waitMs + t.in, up ? t.move : 0) + 50);
}
// which of the pictures that take turns is the one to see now (any other web page: itself)
const stillUp = id => { for (const w of webPages.values()) if (w.cfg.still && w.cfg.still.includes(id)) return w.shown === id; return true; };
function webStillPaint(id, entry, image) {
  const now = Date.now();
  entry.image = image; if (!entry.stillAt) entry.stillAt = now;
  if (entry.hold) return;
  clearTimeout(entry.stillT);
  // finished when nothing was drawn for 90 ms (fonts, measuring …), at the latest after 300 ms
  entry.stillT = setTimeout(() => webStill(id, entry), Math.max(0, Math.min(90, entry.stillAt + 300 - now)));
}
function webOpen(id, cfg) {
  webClose(id);
  const width = Math.max(64, Math.min(3840, Math.round(cfg.width || 1920)));
  const height = Math.max(64, Math.min(2160, Math.round(cfg.height || 1080)));
  const page = new BrowserWindow({
    show: false, width, height, useContentSize: true, frame: false, transparent: true, backgroundColor: '#00000000',
    webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, partition: 'persist:web-overlays' }
  });
  const entry = { win: page, cfg };
  webPages.set(id, entry);
  const wc = page.webContents;
  wc.setAudioMuted(cfg.muted !== false);
  wc.setFrameRate(Math.max(1, Math.min(60, cfg.fps || 15)));
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('paint', (e, dirty, image) => {
    if (webPages.get(id) !== entry) return;
    if (cfg.still) { if (entry.loaded) webStillPaint(id, entry, image); return; }      // (while it loads a page can be white for a moment)
    // Send only the part of the page that changed (usually a line of text) instead of the whole 1920×1080 picture.
    // The whole picture is sent first, after a resize/reload, when most of the page changed, or if the
    // picture is scaled by Windows display settings (then the changed area can't be mapped exactly).
    const size = image.getSize();
    const unscaled = size.width === width && size.height === height;
    const d = dirty || { x: 0, y: 0, width: size.width, height: size.height };
    const big = d.width * d.height > size.width * size.height * 0.4;
    // (plus a whole picture every 5 s as a safety net, so any piece that went wrong is corrected quickly)
    if (!entry.sentFull || entry.needFull || !unscaled || big || entry.w !== size.width || entry.h !== size.height || Date.now() - (entry.fullAt || 0) > 5000) {
      const buf = image.toBitmap(); // BGRA, premultiplied
      entry.sentFull = true; entry.needFull = false; entry.w = size.width; entry.h = size.height; entry.fullAt = Date.now();
      webSend('web:frame', { id, full: true, w: size.width, h: size.height, x: 0, y: 0, rw: size.width, rh: size.height, data: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength) });
      return;
    }
    const x = Math.max(0, Math.floor(d.x)), y = Math.max(0, Math.floor(d.y));
    const rw = Math.min(size.width - x, Math.ceil(d.width)), rh = Math.min(size.height - y, Math.ceil(d.height));
    if (rw <= 0 || rh <= 0) return;
    const part = image.crop({ x, y, width: rw, height: rh }), ps = part.getSize();
    if (ps.width !== rw || ps.height !== rh) { entry.needFull = true; wc.invalidate(); return; } // unexpected: resend everything
    const buf = part.toBitmap();
    webSend('web:frame', { id, full: false, w: size.width, h: size.height, x, y, rw, rh, data: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength) });
  });
  const css = () => {
    let c = cfg.transparent ? 'html, body { background: transparent !important; background-color: transparent !important; }\n' : '';
    if (cfg.still) c += STILL_CSS;
    if (cfg.css) c += cfg.css;
    if (c) wc.insertCSS(c).catch(() => {});
    if (cfg.zoom) wc.setZoomFactor(Math.max(0.25, Math.min(5, cfg.zoom)));
    if (!cfg.still) wc.executeJavaScript(webHush + '(true)').catch(() => {});
  };
  wc.on('dom-ready', css);
  wc.on('did-start-loading', () => { entry.loaded = false; clearTimeout(entry.stillT); entry.image = null; entry.stillAt = 0; });
  wc.on('did-finish-load', () => { entry.loaded = true; entry.needFull = true; wc.invalidate(); webSend('web:status', { id, ok: true, text: 'Loaded' }); });
  wc.on('did-fail-load', (e, code, desc, url, isMain) => { if (isMain && code !== -3) webSend('web:status', { id, ok: false, text: `Could not load page (${desc})` }); });
  wc.on('render-process-gone', () => { webSend('web:status', { id, ok: false, text: 'Page crashed — reloading…' }); setTimeout(() => { if (webPages.get(id) === entry) wc.reload(); }, 2000); });
  let url = String(cfg.url || '').trim();
  if (url && !/^[a-z]+:/i.test(url)) url = 'https://' + url;
  if (!/^https?:/i.test(url)) { webSend('web:status', { id, ok: false, text: 'Enter a web address (https://…)' }); return; }
  webSend('web:status', { id, ok: false, text: 'Loading…' });
  wc.loadURL(url).catch(() => {});
}
ipcMain.handle('web:open', (e, id, cfg) => { webOpen(id, cfg); return true; });
ipcMain.on('web:turn', (e, id, t) => { const w = webPages.get(id); if (w && w.cfg.still && t) w.cfg.turn = t; });
ipcMain.handle('web:close', (e, id) => { webClose(id); return true; });
ipcMain.handle('web:reload', (e, id) => { const w = webPages.get(id); if (w) { w.needFull = true; w.win.webContents.reloadIgnoringCache(); } return true; });
app.on('before-quit', () => { for (const id of [...webPages.keys()]) webClose(id); });

/* ---------- YouTube account (Google sign-in + YouTube Live API) ---------- */
const ytFile = () => path.join(userDir(), 'youtube-account.json');
const YT_SCOPE = 'https://www.googleapis.com/auth/youtube';
let ytAccess = { token: '', exp: 0 };
// the church's own Google app, built into the installer by the build (GitHub secrets YT_CLIENT_ID / YT_CLIENT_SECRET),
// so signing in is one button, like Wirecast. Not in the source code. Own Client ID typed in Settings still wins.
let YT_BUILTIN = {};
try { YT_BUILTIN = require('./yt-builtin.json'); } catch (e) { /* not built in: the user enters their own */ }
const ytBuiltin = () => !!(YT_BUILTIN.id && YT_BUILTIN.secret);
function ytCreds() {
  const s = readJSON(settingsFile(), {}).youtube || {};
  if (!(s.clientId || '').trim() && ytBuiltin()) return { id: YT_BUILTIN.id.trim(), secret: YT_BUILTIN.secret.trim(), builtin: true };
  let secret = s.clientSecret || '';
  if (s.clientSecretEnc && safeStorage.isEncryptionAvailable()) { try { secret = safeStorage.decryptString(Buffer.from(s.clientSecretEnc, 'base64')); } catch (e) { secret = ''; } }
  return { id: (s.clientId || '').trim(), secret: secret.trim() };
}
function ytSaveRefresh(token, channel) {
  const data = { channel };
  if (safeStorage.isEncryptionAvailable()) data.refreshEnc = safeStorage.encryptString(token).toString('base64');
  else data.refresh = token;
  writeJSON(ytFile(), data);
}
function ytAccount() {
  const d = readJSON(ytFile(), null);
  if (!d) return null;
  let refresh = d.refresh || '';
  if (d.refreshEnc && safeStorage.isEncryptionAvailable()) { try { refresh = safeStorage.decryptString(Buffer.from(d.refreshEnc, 'base64')); } catch (e) { refresh = ''; } }
  return refresh ? { refresh, channel: d.channel } : null;
}
async function ytTokenRequest(params) {
  const c = ytCreds();
  const body = new URLSearchParams(Object.assign({ client_id: c.id, client_secret: c.secret }, params));
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error_description || j.error || `Google sign-in failed (${r.status})`);
  return j;
}
async function ytToken() {
  if (ytAccess.token && Date.now() < ytAccess.exp - 60000) return ytAccess.token;
  const acc = ytAccount();
  if (!acc) throw new Error('Not signed in to YouTube');
  const j = await ytTokenRequest({ grant_type: 'refresh_token', refresh_token: acc.refresh });
  ytAccess = { token: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 };
  return ytAccess.token;
}
async function ytCall(method, endpoint, query, body) {
  const url = new URL('https://www.googleapis.com/youtube/v3/' + endpoint);
  for (const [k, v] of Object.entries(query || {})) if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, v);
  const r = await fetch(url, { method, headers: Object.assign({ Authorization: 'Bearer ' + await ytToken() }, body ? { 'Content-Type': 'application/json' } : {}), body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const e = j.error || {};
    throw new Error(((e.errors && e.errors[0] && e.errors[0].reason) ? e.errors[0].reason + ': ' : '') + (e.message || `YouTube error ${r.status}`));
  }
  return j;
}
ipcMain.handle('yt:status', () => {
  const c = ytCreds(), acc = ytAccount();
  return { configured: !!(c.id && c.secret), builtin: !!c.builtin, signedIn: !!acc, channel: acc ? acc.channel : null };
});
ipcMain.handle('yt:signOut', () => { try { fs.unlinkSync(ytFile()); } catch (e) { /* */ } ytAccess = { token: '', exp: 0 }; return true; });
ipcMain.handle('yt:api', async (e, method, endpoint, query, body) => {
  try { return { data: await ytCall(method, endpoint, query, body) }; } catch (err) { return { error: err.message }; }
});
ipcMain.handle('yt:signIn', () => new Promise(resolve => {
  const c = ytCreds();
  if (!c.id || !c.secret) return resolve({ error: 'Enter the Client ID and Client secret first.' });
  const verifier = crypto.randomBytes(48).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  const state = crypto.randomBytes(16).toString('hex');
  let done = false;
  const finish = r => { if (done) return; done = true; clearTimeout(timer); try { server.close(); } catch (e) { /* */ } if (win && !win.isDestroyed()) win.focus(); resolve(r); };
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    if (u.pathname !== '/') { res.writeHead(404); return res.end(); }
    const page = (msg) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(`<html><body style="font-family:Segoe UI,sans-serif;background:#0b0e14;color:#e8edf6;display:flex;align-items:center;justify-content:center;height:100vh"><div style="text-align:center"><h2>${msg}</h2><p>You can close this window and go back to Live Studio.</p></div></body></html>`); };
    if (u.searchParams.get('state') !== state) { page('Sign-in did not match. Please try again.'); return finish({ error: 'Sign-in did not match' }); }
    if (u.searchParams.get('error')) { page('Sign-in was cancelled.'); return finish({ error: u.searchParams.get('error') }); }
    try {
      const port = server.address().port;
      const j = await ytTokenRequest({ grant_type: 'authorization_code', code: u.searchParams.get('code'), redirect_uri: `http://127.0.0.1:${port}`, code_verifier: verifier });
      if (!j.refresh_token) throw new Error('Google did not return a long-term sign-in. Remove Live Studio from your Google account permissions and try again.');
      ytAccess = { token: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 };
      ytSaveRefresh(j.refresh_token, null);
      let channel = null;
      try { const ch = await ytCall('GET', 'channels', { part: 'snippet', mine: 'true' }); const it = ch.items && ch.items[0]; if (it) channel = { id: it.id, title: it.snippet.title, thumb: (it.snippet.thumbnails.default || {}).url }; } catch (e) { /* */ }
      ytSaveRefresh(j.refresh_token, channel);
      page('Live Studio is connected to YouTube ✓');
      finish({ ok: true, channel });
    } catch (err) { page('Sign-in failed: ' + err.message); finish({ error: err.message }); }
  });
  const timer = setTimeout(() => finish({ error: 'Sign-in timed out' }), 5 * 60 * 1000);
  server.listen(0, '127.0.0.1', () => {
    const port = server.address().port;
    const q = new URLSearchParams({ client_id: c.id, redirect_uri: `http://127.0.0.1:${port}`, response_type: 'code', scope: YT_SCOPE, code_challenge: challenge, code_challenge_method: 'S256', access_type: 'offline', prompt: 'select_account consent', state });
    shell.openExternal('https://accounts.google.com/o/oauth2/v2/auth?' + q.toString());
  });
}));

/* ---------- updates (GitHub Releases) — Settings → About → Updates:
   ask  (default) look for a new version and offer it; nothing downloads or installs until the user presses the button
   off  never look by itself — only when "Check for updates" is pressed (then it asks the same way)
   auto download in the background and install when the program closes ---------- */
let lastUpdate = null;
function sendUpdate(status, extra) { lastUpdate = { status, ...extra }; if (win && !win.isDestroyed()) win.webContents.send('update:status', lastUpdate); }
const updMode = () => { const m = readJSON(settingsFile(), {}).updates; return ['ask', 'off', 'auto'].includes(m) ? m : 'ask'; };
function applyUpdMode() {
  if (!autoUpdater) return;
  const auto = updMode() === 'auto';
  autoUpdater.autoDownload = auto;
  autoUpdater.autoInstallOnAppQuit = auto;
}
function setupUpdater() {
  if (!autoUpdater || !app.isPackaged) return;
  applyUpdMode();
  autoUpdater.on('checking-for-update', () => sendUpdate('checking'));
  autoUpdater.on('update-available', i => sendUpdate(autoUpdater.autoDownload ? 'downloading' : 'available', { version: i.version }));
  autoUpdater.on('update-not-available', () => sendUpdate('current'));
  autoUpdater.on('download-progress', p => sendUpdate('downloading', { percent: Math.round(p.percent) }));
  autoUpdater.on('update-downloaded', i => sendUpdate('ready', { version: i.version }));
  autoUpdater.on('error', err => sendUpdate('error', { message: String(err && err.message || err) }));
  const check = () => { if (!outputs.active && !outputs.finishing && updMode() !== 'off') autoUpdater.checkForUpdates().catch(() => {}); };
  setTimeout(check, 4000);
  setInterval(check, 2 * 60 * 60 * 1000);
}
ipcMain.handle('update:check', async () => {
  if (!autoUpdater || !app.isPackaged) return { status: 'dev' };
  try { if (lastUpdate && lastUpdate.status === 'ready') { sendUpdate('ready', { version: lastUpdate.version }); return { status: 'ready' }; } await autoUpdater.checkForUpdates(); return { status: 'checking' }; } catch (e) { return { status: 'error', message: e.message }; }
});
// the user chose to get the version that was found
ipcMain.handle('update:download', async () => {
  if (!autoUpdater || !app.isPackaged) return { status: 'dev' };
  if (outputs.active || outputs.finishing) return { status: 'error', message: 'Finish streaming/recording first.' };
  try { sendUpdate('downloading', { version: lastUpdate && lastUpdate.version }); await autoUpdater.downloadUpdate(); return { status: 'ok' }; }
  catch (e) { sendUpdate('error', { message: e.message }); return { status: 'error', message: e.message }; }
});
ipcMain.on('update:install', () => {
  if (outputs.active || outputs.finishing) return;
  if (!autoUpdater) return;
  (async () => {
    const save = askSave();
    if (save === 'cancel') return;
    if (save === 'yes' && !(await saveFromWindow())) return;
    isLive = false; closeOK = true; autoUpdater.quitAndInstall(false, true);
  })();
});
