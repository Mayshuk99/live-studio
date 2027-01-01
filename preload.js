/* Live Studio — safe bridge between the interface and the desktop app */
'use strict';
const { contextBridge, ipcRenderer } = require('electron');
window.addEventListener('message', e => {
  if (e.source !== window || !e.ports || !e.ports[0]) return;
  if (e.data === 'ls-native-audio-port') ipcRenderer.postMessage('native:audio-port', null, [e.ports[0]]);
  else if (e.data === 'ls-vst-port') ipcRenderer.postMessage('vst:port', '', [e.ports[0]]);
  else if (e.data && e.data.t === 'ls-vst-port') ipcRenderer.postMessage('vst:port', String(e.data.chain || ''), [e.ports[0]]);
});

contextBridge.exposeInMainWorld('studio', {
  isApp: true,
  platform: process.platform,
  version: () => ipcRenderer.invoke('app:version'),
  keepAwake: on => ipcRenderer.send('power:keep-awake', !!on),
  logWrite: text => ipcRenderer.invoke('log:write', text),
  perfTrace: secs => ipcRenderer.invoke('perf:trace', secs),
  nativeDevices: () => ipcRenderer.invoke('native:devices'),
  // native engine (OBS-style)
  nativeStart: opts => ipcRenderer.invoke('native:start', opts),
  nativeStop: () => ipcRenderer.invoke('native:stop'),
  nativeSend: (h, payload) => ipcRenderer.send('native:send', h, payload || null),
  nativeCamera: (id, dev) => ipcRenderer.send('native:camera', id, dev),
  ndiList: () => ipcRenderer.invoke('ndi:list'),
  nativeAudio: (rate, pcm, ch) => ipcRenderer.send('native:audio', rate, pcm, ch || 2),
  nativeWeb: (id, cfg) => ipcRenderer.send('native:web', id, cfg),
  onNative: cb => ipcRenderer.on('native:ev', (e, h, payload) => cb(h, payload)),
  setLang: l => ipcRenderer.send('app:lang', l),
  // the service state for SoftProjector Pro on the local network
  serviceStatus: st => ipcRenderer.send('svc:status', st),
  // messages to and from SoftProjector and Service Player (1.84)
  chatSend: (to, text, urgent) => ipcRenderer.invoke('chat:send', to, text, urgent), chatWho: () => ipcRenderer.invoke('chat:who'), chatSeen: (id, n) => ipcRenderer.send('chat:seen', id, n), onChat: cb => ipcRenderer.on('chat', (e, m) => cb(m)),
  onSoftProjector: cb => ipcRenderer.on('sp:status', (e, m) => cb(m)),
  // VST3 plug-ins on the master
  vstStart: opts => ipcRenderer.invoke('vst:start', opts),
  vstStop: () => ipcRenderer.invoke('vst:stop'),
  vstCmd: (fields, payload) => ipcRenderer.send('vst:cmd', fields, payload || null),
  vstAudio: (seq, pcm, chain) => ipcRenderer.send('vst:audio', seq, pcm, chain || ''),
  vstScan: (force, extra) => ipcRenderer.invoke('vst:scan', !!force, extra || []),
  vstPickFolder: () => ipcRenderer.invoke('vst:pick-folder'),
  onVst: cb => ipcRenderer.on('vst:ev', (e, f, payload) => cb(f, payload)),
  onVstAudio: cb => ipcRenderer.on('vst:audio', (e, d) => cb(d)),
  onVstScan: cb => ipcRenderer.on('vst:scan-progress', (e, p) => cb(p)),
  logInfo: () => ipcRenderer.invoke('log:info'),
  logShow: () => ipcRenderer.invoke('log:show'),
  ffmpegVersion: () => ipcRenderer.invoke('app:ffmpeg'),
  loadShow: () => ipcRenderer.invoke('show:load'),
  saveShow: obj => ipcRenderer.invoke('show:save', obj),
  loadSettings: () => ipcRenderer.invoke('settings:load'),
  saveSettings: obj => ipcRenderer.invoke('settings:save', obj),
  saveOne: (k, v) => ipcRenderer.invoke('settings:one', k, v),
  setDirty: d => ipcRenderer.send('app:dirty', !!d),
  onSaveRequest: fn => ipcRenderer.on('app:save', () => fn()),
  saved: ok => ipcRenderer.send('app:saved', !!ok),
  pickMedia: () => ipcRenderer.invoke('media:pick'),
  // reads a video/image file; the interface turns it into a playable in-memory URL
  readMedia: p => ipcRenderer.invoke('media:read', p),
  // converts a video the app can't play (e.g. ProRes .mov) into an MP4 copy; reports progress 0–100
  importDoc: (p, onProgress) => {
    const h = (e, d) => { if (d.src === p && onProgress) onProgress(d); };
    ipcRenderer.on('media:progress', h);
    return ipcRenderer.invoke('media:doc', p).finally(() => ipcRenderer.removeListener('media:progress', h));
  },
  filesExist: list => ipcRenderer.invoke('media:exists', list),
  convertMedia: (p, onProgress, kind) => {
    const h = (e, d) => { if (d && d.src === p && typeof onProgress === 'function') onProgress(d.percent); };
    ipcRenderer.on('media:progress', h);
    return ipcRenderer.invoke('media:convert', p, kind || 'video').finally(() => ipcRenderer.removeListener('media:progress', h));
  },
  pickFolder: () => ipcRenderer.invoke('folder:pick'),
  folderDecks: () => ipcRenderer.invoke('media:folder-decks'),
  openFolder: p => ipcRenderer.invoke('folder:open', p),
  showFile: p => ipcRenderer.invoke('file:show', p),
  exportShow: obj => ipcRenderer.invoke('show:export', obj),
  importShow: () => ipcRenderer.invoke('show:import'),
  outStart: opts => ipcRenderer.invoke('out:start', opts),
  outWrite: (id, buf) => ipcRenderer.send('out:data', id, new Uint8Array(buf)),
  outStop: id => ipcRenderer.invoke('out:stop', id),
  // the YouTube timecodes of a recording: written into its final MP4 as chapters, and as a .txt beside it
  outChapters: (id, data) => ipcRenderer.invoke('out:chapters', id, data),
  planMiniTop: on => ipcRenderer.send('plan:mini-top', !!on),
  // the service program: photo (read by OCR), PDF, Word, text → its lines
  programImport: files => ipcRenderer.invoke('program:import', files || null),
  onProgramProgress: cb => ipcRenderer.on('program:progress', (e, p) => cb(p)),
  // the service plan shared with SoftProjector and Church Cameras
  planInfo: () => ipcRenderer.invoke('plan:info'),
  planParse: lines => ipcRenderer.invoke('plan:parse', lines),
  planSet: (parsed, name) => ipcRenderer.invoke('plan:set', parsed, name),
  planNow: (id, check) => ipcRenderer.invoke('plan:now', id, !!check),
  planDone: (id, on) => ipcRenderer.invoke('plan:done', id, !!on),
  planClear: () => ipcRenderer.invoke('plan:clear'),
  planShare: on => ipcRenderer.invoke('plan:share', !!on),
  onPlan: cb => ipcRenderer.on('plan:update', (e, m) => cb(m)),
  slogAdd: (type, data) => ipcRenderer.send('slog:add', type, data),
  slogOpen: () => ipcRenderer.invoke('slog:open'),
  onOutEvent: cb => ipcRenderer.on('out:event', (e, ev) => cb(ev)),
  setLive: live => ipcRenderer.send('app:live', live),
  onUpdate: cb => ipcRenderer.on('update:status', (e, s) => cb(s)),
  checkUpdates: () => ipcRenderer.invoke('update:check'),
  installUpdate: () => ipcRenderer.send('update:install'),
  downloadUpdate: () => ipcRenderer.invoke('update:download'),
  webOpen: (id, cfg) => ipcRenderer.invoke('web:open', id, cfg),
  webClose: id => ipcRenderer.invoke('web:close', id),
  webReload: id => ipcRenderer.invoke('web:reload', id),
  onWebFrame: cb => ipcRenderer.on('web:frame', (e, f) => cb(f)),
  webTurn: (id, t) => ipcRenderer.send('web:turn', id, t),
  onWebStill: cb => ipcRenderer.on('web:still', (e, m) => cb(m)),
  onWebStatus: cb => ipcRenderer.on('web:status', (e, st) => cb(st)),
  pcStats: () => ipcRenderer.invoke('pc:stats'),
  screens: () => ipcRenderer.invoke('app:screens'),
  // Stream Deck plug-in (state for its keys, its presses) and global shortcuts
  deckState: json => ipcRenderer.send('deck:state', json),
  deckEnable: on => ipcRenderer.send('deck:enable', !!on),
  deckInfo: () => ipcRenderer.invoke('deck:info'),
  deckPlugin: () => ipcRenderer.invoke('deck:plugin'),
  onDeckRun: cb => ipcRenderer.on('deck:run', (e, id) => cb(id)),
  // remote control from SoftProjector Pro on the projector computer (remote-server.js)
  remoteInfo: () => ipcRenderer.invoke('remote:info'),
  remoteSet: on => ipcRenderer.invoke('remote:set', !!on),
  remoteNewCode: () => ipcRenderer.invoke('remote:newcode'),
  remoteFrame: buf => ipcRenderer.send('remote:frame', buf),
  onRemoteRun: cb => ipcRenderer.on('remote:run', (e, id, who) => cb(id, who)),
  onRemoteWant: cb => ipcRenderer.on('remote:want', (e, ms) => cb(ms)),
  onRemoteEvent: cb => ipcRenderer.on('remote:event', (e, kind, text) => cb(kind, text)),
  globalKeys: list => ipcRenderer.invoke('keys:global', list),
  onGlobalKey: cb => ipcRenderer.on('key:global', (e, id) => cb(id)),
  yt: {
    status: () => ipcRenderer.invoke('yt:status'),
    signIn: () => ipcRenderer.invoke('yt:signIn'),
    signOut: () => ipcRenderer.invoke('yt:signOut'),
    api: (method, endpoint, query, body) => ipcRenderer.invoke('yt:api', method, endpoint, query, body)
  }
});
