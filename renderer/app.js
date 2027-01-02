/* Live Studio — interface and show control */
(async function () {
  'use strict';
  const S = window.studio;
  const { Engine, makeBars, NEUTRAL, LABEL_PRESETS, LABEL_STYLES, LABEL_ANIMS, labelDesign, labelAnimMs, drawLabel } = window.LiveEngine;
  const { Mixer, compCurve } = window.LiveAudio;

  /* ================= helpers ================= */
  const $ = (s, r = document) => r.querySelector(s);
  // a text as it will appear on screen (translated) — for code that compares before it sets, so nothing is redrawn needlessly
  const T = s => (window.I18N ? window.I18N.tr(s) : s);
  const escapeHTML = t => String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  function el(tag, props, ...kids) {
    const e = document.createElement(tag);
    if (props) for (const [k, v] of Object.entries(props)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') e.className = v;
      else if (k === 'style') e.setAttribute('style', v);
      else if (k === 'html') e.innerHTML = v;
      else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v);
      else if (k === 'value' || k === 'checked' || k === 'selected' || k === 'disabled') e[k] = v;
      else if (k === 'dataset') Object.assign(e.dataset, v);
      else e.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) e.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    return e;
  }
  // append children, skipping empty values and flattening lists
  function put(parent, ...kids) { for (const k of kids.flat(Infinity)) if (k !== null && k !== undefined && k !== false) parent.append(k); return parent; }
  const uid = p => `${p}_${Math.random().toString(36).slice(2, 8)}${Date.now().toString(36).slice(-3)}`;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  /* service log (see “service log” near the end): events are collected here and written to the file every 5 s */
  const LOG = { buf: [], on: !!S.logWrite };
  const logTime = () => { const d = new Date(), z = n => String(n).padStart(2, '0'); return `${z(d.getHours())}:${z(d.getMinutes())}:${z(d.getSeconds())}.${Math.floor(d.getMilliseconds() / 100)}`; };
  // the service log (with SoftProjector and Church Cameras, one file a day): these kinds of events go there too
  const SLOG_KIND = { PROGRAM: 'program', LIVE: 'stream', REC: 'record', SERVICE: 'service', BLACK: 'fade-black', GRAPHIC: 'graphic', CAPTION: 'caption', 'AUTO WORDS': 'auto-words', TIMECODE: 'mark', MARK: 'glitch' };
  function logEvent(kind, msg) {
    if (LOG.on) { LOG.buf.push(`${logTime()}  ${kind.padEnd(8)} ${msg}`); if (LOG.buf.length > 5000) LOG.buf.splice(0, 1000); }
    if (SLOG_KIND[kind] && S.slogAdd) { try { S.slogAdd(SLOG_KIND[kind], { text: String(msg).slice(0, 280) }); } catch (e) { /* */ } }
  }
  function logFlush() { if (!LOG.on || !LOG.buf.length) return; const t = LOG.buf.join('\r\n') + '\r\n'; LOG.buf = []; S.logWrite(t).catch(() => {}); }
  setInterval(logFlush, 5000);
  const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
  const fmt = s => { s = Math.max(0, Math.floor(s)); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = s % 60; return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}`; };
  const fmtShort = s => { s = Math.max(0, Math.ceil(s)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
  const clone = o => JSON.parse(JSON.stringify(o));
  let toastBox = null, popHost = () => document.body; // (panels in their own windows: see popOpen)
  function toast(msg, type = '', action) {
    logEvent(type === 'error' ? 'ERROR' : 'MESSAGE', String(msg));
    const t = el('div', { class: `toast ${type}` }, msg);
    if (action) t.append(' ', el('button', { class: 'btn small', onclick: () => { action.fn(); t.remove(); } }, action.label));
    const tc = toastBox || (toastBox = $('#toasts')), tb = popHost(); if (tc.parentNode !== tb) tb.append(tc); // (in the window being worked in)
    tc.append(t);
    setTimeout(() => t.remove(), type === 'error' ? 9000 : 5000);
  }
  function select(options, value, onchange, attrs = {}) {
    const s = el('select', attrs, options.map(([v, l]) => el('option', { value: v, selected: String(v) === String(value) }, l)));
    s.addEventListener('change', () => onchange(s.value));
    return s;
  }
  function check(label, value, onchange) {
    const i = el('input', { type: 'checkbox', checked: !!value });
    i.addEventListener('change', () => onchange(i.checked));
    return el('label', { class: 'check' }, i, label);
  }
  function slider({ label, min, max, step, value, fmt: f, onInput, reset }) {
    const val = el('span', { class: 'val mono' }, f(value));
    const inp = el('input', { type: 'range', min, max, step, value });
    inp.addEventListener('input', () => { val.textContent = f(+inp.value); onInput(+inp.value); });
    inp.addEventListener('dblclick', () => { if (reset !== undefined) { inp.value = reset; val.textContent = f(reset); onInput(reset); } });
    return el('div', { class: 'slider', title: 'Double-click to reset' }, el('span', { class: 'lbl' }, label), inp, val);
  }

  /* vertical fader (like a plug-in fader): drag up / down anywhere on it (hold Shift for fine moves), mouse wheel
     for small steps, double-click to reset, or type a number in the box under it */
  function vfader({ min, max, value, log = false, round = v => Math.round(v * 10) / 10, fmt, onInput, reset, title }) {
    const toF = v => log ? Math.log(v / min) / Math.log(max / min) : (v - min) / (max - min);
    const fromF = f => { f = clamp(f, 0, 1); return round(log ? min * Math.pow(max / min, f) : min + f * (max - min)); };
    let cur = clamp(value, min, max);
    const cap = el('div', { class: 'vf-cap' }, el('i'));
    const track = el('div', { class: 'vf-track', title: title || 'Drag up / down · Shift = fine · double-click = reset' }, el('div', { class: 'vf-slot' }), cap);
    const box = el('input', { class: 'vf-val mono', type: 'text', value: fmt(cur), title: 'Type a value and press Enter' });
    const place = () => { cap.style.top = `${(1 - toF(cur)) * 100}%`; if (document.activeElement !== box) box.value = fmt(cur); };
    const set = v => { v = clamp(round(v), min, max); if (v === cur) return; cur = v; place(); onInput(v); };
    track.addEventListener('pointerdown', e => {
      e.preventDefault(); track.setPointerCapture(e.pointerId);
      const h = track.getBoundingClientRect().height, y0 = e.clientY, f0 = toF(cur);
      const move = ev => set(fromF(f0 - (ev.clientY - y0) / h * (ev.shiftKey ? 0.15 : 1)));
      const up = () => { track.removeEventListener('pointermove', move); track.removeEventListener('pointerup', up); track.removeEventListener('pointercancel', up); };
      track.addEventListener('pointermove', move); track.addEventListener('pointerup', up); track.addEventListener('pointercancel', up);
    });
    track.addEventListener('wheel', e => { e.preventDefault(); set(fromF(toF(cur) + (e.deltaY < 0 ? 1 : -1) * (log ? 0.01 : 0.1 / (max - min)) * (e.shiftKey ? 1 : 1))); }, { passive: false });
    track.addEventListener('dblclick', () => { if (reset !== undefined) set(reset); });
    const typed = () => { const v = parseFloat(String(box.value).replace('−', '-').replace(',', '.')); if (isFinite(v)) set(v); box.value = fmt(cur); };
    box.addEventListener('keydown', e => { if (e.key === 'Enter') { typed(); box.blur(); } if (e.key === 'Escape') { box.value = fmt(cur); box.blur(); } });
    box.addEventListener('blur', typed);
    place();
    return { track, box };
  }

  /* ================= defaults ================= */
  const SHOT_COLORS = ['#64748b', '#2563eb', '#16a34a', '#d97706', '#dc2626', '#9333ea', '#0891b2', '#db2777'];
  const PANEL_DEFS = {
    monitors: { title: 'Video', hint: 'left = preview (next) · right = live' },
    audio: { title: 'Audio', hint: 'what the stream hears' },
    shots: { title: 'Shots', hint: 'click = next · double-click = on air' },
    media: { title: 'Service', hint: 'start and end the service' },
    speakers: { title: 'People', hint: 'click = preview, then TAKE · double-click = on screen now' },
    labels: { title: 'Titles & Graphics', hint: 'click = Preview, then TAKE · double-click = on air now' },
    quick: { title: 'Translation & Logo' }, // (no hint: the title needs the room; the buttons say it when pointed at)
    words: { title: 'Words', hint: 'from SoftProjector' },
    ticker: { title: 'Ticker', hint: 'running text along the picture' },
    inputs: { title: 'Cameras & Files' },
    editor: { title: 'Shot Framing', hint: 'zoom and move the picture' },
    color: { title: 'Color & Exposure' },
    timecodes: { title: 'Timecodes', hint: 'YouTube chapters · Space = a mark' },
    plan: { title: 'Service plan', hint: 'shared with SoftProjector and the cameras' },
    planmini: { title: 'NOW / NEXT', hint: 'service plan', popOnly: true } // (a small window of its own only — never in the grid)
  };
  // Two screens: "Run Show" has only what you touch during a service; "Setup" has the things you prepare beforehand.
  const LAYOUTS = {
    // like Wirecast: big Preview and Program across the whole width, everything else in rows underneath
    live: [['monitors', 12, 6], ['shots', 5, 4], ['labels', 4, 2], ['media', 3, 4], ['speakers', 4, 2]], // audio controls sit under the monitors
    classic: [['monitors', 9, 6], ['media', 3, 3], ['audio', 3, 3], ['shots', 12, 2], ['speakers', 5, 2], ['labels', 4, 2], ['quick', 3, 2]], // (Service and Audio both beside the monitors; Shots across the whole width; translation and logo buttons in the corner)
    // A · Even grid (Dec 2026 design): monitors with Service and Audio beside them, then four panels of the same size in a row; the even look with it (look: 'cards')
    grid: [['monitors', 9, 6], ['media', 3, 3], ['audio', 3, 3], ['shots', 3, 3], ['speakers', 3, 3], ['labels', 3, 3], ['quick', 3, 3]],
    setup: [['monitors', 9, 5], ['audio', 3, 5], ['inputs', 4, 5], ['editor', 4, 5], ['color', 4, 5]]
  };
  const layoutFrom = name => {
    const L = LAYOUTS[name].map(([id, w, h]) => ({ id, w, h, hidden: false }));
    for (const id of Object.keys(PANEL_DEFS)) if (!PANEL_DEFS[id].popOnly && !L.find(x => x.id === id)) L.push({ id, w: 4, h: 4, hidden: true });
    return L;
  };
  const defaultLayouts = () => ({ live: layoutFrom('live'), setup: layoutFrom('setup') });

  const newShot = (name, source, color) => ({
    id: uid('shot'), name, color: color || SHOT_COLORS[1], role: '',
    main: { source: source || 'bars', frame: { zoom: 1, x: 0.5, y: 0.5 } },
    pip: { enabled: false, source: '', corner: 'tr', size: 0.3, frame: { zoom: 1, x: 0.5, y: 0.5 } },
    labelId: '', onEnd: { action: 'none', target: '' }
  });
  function defaultShow() {
    return {
      version: 1, showName: 'Live Show', firstRunDone: false,
      cameras: [], files: [],
      shots: [Object.assign(newShot('Color Bars', 'bars', SHOT_COLORS[0]), { id: 'shot_bars' }), Object.assign(newShot('Black', 'black', '#111827'), { id: 'shot_black' })],
      labels: [
        { id: uid('lbl'), title: 'Welcome', subtitle: 'We are glad you are here', style: 'lower', color: '#2563eb', autoHide: 0 },
        { id: uid('lbl'), title: 'LIVE', subtitle: '', style: 'corner', color: '#dc2626', autoHide: 0 }
      ],
      audio: { inputs: [], media: { gain: 0, mute: false }, master: { gain: 0, limiter: true, monitor: false, monitorGain: -6, mono: false } },
      transition: { ms: 600 },
      service: {
        hold: { musicId: '', musicLoop: true, mode: 'clock', target: '10:00', org: 'Pilgrim Baptist Church · Spokane, WA', title: 'Welcome', subtitle: 'Service will begin shortly', title2: 'Добро пожаловать', subtitle2: 'Служение скоро начнётся', lang2: 'ru', layout: 'side', dim: 0.35, blur: 0, accent: '#d4a24c', zoom: 1.06, focusX: 0.4, focusY: 0, bgColor: '#0b1a33', bgColor2: '#1e1b4b', bgFile: '', textColor: '#ffffff', autoStart: false },
        start: { record: true, goLive: true, videoId: '', fadeMs: 2000, cameraShot: '', ytLive: true },
        end: { mode: 'video', videoId: '', slideImg: '', musicId: '', musicLoop: false, slideSecs: 60, fadeMs: 1500, then: 'hold', stopRec: true, endStream: true, endAfter: 30, ytComplete: true }
      },
      webs: [],
      pics: [],
      speakers: [
        { id: uid('spk'), name: 'Pastor Name', title: 'Senior Pastor', hotkey: '' },
        { id: uid('spk'), name: 'Worship Leader', title: 'Worship Team', hotkey: '' }
      ],
      speakerStyle: { style: 'lower', color: '#2563eb', autoHide: 8 }
    };
  }
  const defaultSettings = () => ({
    youtube: { server: 'rtmps://a.rtmps.youtube.com:443/live2', custom: '', key: '' },
    output: { width: 1920, height: 1080, fps: 30, bitrate: 8000, encoder: 'x264', audioBitrate: 160, recordBitrate: 20000, recordAudioBitrate: 256 },
    recordDir: '', autoRecord: false, ftbAudio: true, zebra: false, moveSpeed: 0.12, updates: 'ask',
    ui: { scale: 1, accent: '#3b82f6', card: 1, spk: 1, gfx: 1, layouts: defaultLayouts(), layoutV: 5 },
    hotkeys: {},
    midi: { on: true, actions: {}, faders: {} }
  });
  function merge(base, over) {
    if (!over || typeof over !== 'object' || Array.isArray(over)) return over === undefined ? base : over;
    const out = Array.isArray(base) ? [] : Object.assign({}, base);
    for (const k of Object.keys(over)) out[k] = (base && typeof base[k] === 'object' && !Array.isArray(base[k]) && base[k] !== null) ? merge(base[k], over[k]) : over[k];
    return out;
  }

  /* ================= state ================= */
  let show = merge(defaultShow(), (await S.loadShow()) || {});
  let settings = merge(defaultSettings(), (await S.loadSettings()) || {});
  /* 4K / 1440p: only the native engine makes those (it scales the 1080p cameras up and draws graphics at full size).
     The window's own picture — the monitors, and the whole output with the classic engine — stays at most 1080p. */
  const bigOut = () => (settings.output.height || 1080) > 1080;
  const uiH = () => Math.min(1080, settings.output.height || 1080), uiW = () => Math.round(uiH() * (settings.output.width || 1920) / (settings.output.height || 1080));
  // interface language (everything on screen is translated as it appears — see i18n.js)
  const setLanguage = l => { if (window.I18N) window.I18N.setLang(l); if (S.setLang) S.setLang(l); };
  setLanguage(settings.lang || 'en');
  if (settings.ui.layoutV < 4 || !settings.ui.layouts) { settings.ui.layouts = defaultLayouts(); settings.ui.layoutV = 5; delete settings.ui.layout; }
  if (settings.ui.layoutV === 4) { settings.ui.layouts.live = layoutFrom('live'); settings.ui.layoutV = 5; } // 1.25: big monitors (the Setup page is kept)
  for (const v of ['live', 'setup']) {
    if (!Array.isArray(settings.ui.layouts[v]) || !settings.ui.layouts[v].length) settings.ui.layouts[v] = layoutFrom(v);
    for (const id of Object.keys(PANEL_DEFS)) if (!PANEL_DEFS[id].popOnly && !settings.ui.layouts[v].find(x => x.id === id)) settings.ui.layouts[v].push({ id, w: 4, h: 4, hidden: true });
  }
  // 1.4.1: slimmer audio panel — give its space to the Service panel (keeps any other changes you made)
  if (!settings.ui.audioSlim) {
    const L = settings.ui.layouts.live, au = L.find(p => p.id === 'audio'), me = L.find(p => p.id === 'media');
    if (au && me && au.h === 5 && me.h === 3) { au.h = 4; me.h = 4; }
    settings.ui.audioSlim = true;
  }
  // 1.52.4: classic layout — the audio panel starts where the monitors end (Service one row taller), so the monitor
  // size slider never squeezes it
  if (!settings.ui.classicV) {
    const L = settings.ui.layouts.live, vis = L.filter(p => !p.hidden), i = id => vis.findIndex(p => p.id === id), g = id => vis[i(id)];
    if (g('monitors') && g('media') && g('audio') && g('monitors').w === 9 && g('monitors').h === 5 && g('media').w === 3 && g('media').h === 4 && g('audio').w === 3 && g('audio').h === 4
      && g('shots') && g('shots').w === 9 && i('monitors') === 0 && i('media') === 1 && i('audio') === 2 && i('shots') === 3) {
      g('media').h = 5; g('audio').h = 3;
      // (and it comes after Shots, so it is placed beside them on the right — not on the left under the monitors)
      const au = g('audio'); L.splice(L.indexOf(au), 1); L.splice(L.indexOf(g('shots')) + 1, 0, au);
    }
    settings.ui.classicV = 1;
  }
  /* 1.54.2: the translation and logo buttons get their own panel in the bottom right corner, beside Titles & Graphics
     (People gives 1 column and Titles 2 when they are side by side, otherwise Titles gives 3). Where there is no room it
     stays hidden and the buttons stay on top of Titles & Graphics, as before. */
  if (!settings.ui.quickV) {
    const L = settings.ui.layouts.live, lb = L.find(p => p.id === 'labels' && !p.hidden), sp = L.find(p => p.id === 'speakers' && !p.hidden), q = L.find(p => p.id === 'quick');
    if (lb && q && q.hidden) {
      const placed = lb.x !== undefined && lb.y !== undefined, vis = L.filter(p => !p.hidden);
      const besideP = sp && (placed ? sp.x !== undefined && sp.y === lb.y && sp.x + sp.w === lb.x : vis.indexOf(sp) === vis.indexOf(lb) - 1);
      const right = placed ? lb.x + lb.w : 0;
      let ok = true;
      if (besideP && sp.w >= 5 && lb.w >= 5) { sp.w -= 1; lb.w -= 2; if (placed) lb.x -= 1; }
      else if (lb.w >= 6) lb.w -= 3;
      else ok = false;
      if (ok) {
        Object.assign(q, { hidden: false, w: 3, h: lb.h });
        if (placed) Object.assign(q, { x: right - 3, y: lb.y }); else { delete q.x; delete q.y; }
        L.splice(L.indexOf(q), 1); L.splice(L.indexOf(lb) + 1, 0, q);
      }
    }
    settings.ui.quickV = 1;
  }
  /* 1.58.0: the new Ticker panel is shown by itself where the Run Show page has an empty space; otherwise it waits under
     “+ Show hidden panel…” (and a note says so) */
  let tkNoteFirst = false;
  if (!settings.ui.tickerV) {
    const L = settings.ui.layouts.live, p = L.find(q => q.id === 'ticker'), placed = L.filter(q => !q.hidden && q.x !== undefined);
    let shown = false;
    if (p && p.hidden && placed.length) {
      const maxY = Math.max(0, ...placed.map(q => q.y + q.h));
      outer: for (const [w, h] of [[4, 3], [3, 3], [4, 2], [3, 2]]) for (let y = 0; y + h <= maxY; y++) for (let x = 0; x + w <= 12; x++) if (!layOverlaps(L, p, x, y, w, h)) { Object.assign(p, { x, y, w, h, hidden: false }); shown = true; break outer; }
    }
    if (p && p.hidden) Object.assign(p, { w: 4, h: 3 });
    tkNoteFirst = !shown;
    settings.ui.tickerV = 1;
  }
  // 1.52.5: classic layout — Audio moved up beside the monitors, under Service; Shots across the whole width
  if (settings.ui.classicV === 1) {
    const L = settings.ui.layouts.live, vis = L.filter(p => !p.hidden), g = id => vis.find(p => p.id === id);
    const shape = vis.map(p => `${p.id}:${p.w}x${p.h}`).join(' ');
    if (shape === 'monitors:9x5 media:3x5 shots:9x3 audio:3x3 speakers:6x2 labels:6x2') settings.ui.layouts.live = layoutFrom('classic');
    settings.ui.classicV = 2;
  }
  // 1.8.2: the stripe pattern on bright areas of the Preview (zebra) is now off unless you turn it on in Color & Exposure
  if (!settings.zebraV) { settings.zebra = false; settings.zebraV = 1; }
  // 1.21: GO LIVE only connects to YouTube; recording starts with START SERVICE
  if (!settings.autoRecV) { settings.autoRecord = false; settings.autoRecV = 1; }
  let view = 'live';
  const curLayout = () => settings.ui.layouts[view];

  /* Nothing is written to disk until you press Save. A change only marks the show (or the settings) as
     unsaved; closing the program then asks whether to save. */
  let booting = true;
  const dirty = { show: false, settings: false };
  function updateSaveBtn() {
    const b = $('#btnSave'), d = dirty.show || dirty.settings;
    if (!b || b.classList.contains('ok')) return;
    b.classList.toggle('dirty', d);
    b.textContent = d ? '💾 Save •' : '💾 Save';
    b.title = d ? 'You have unsaved changes — click to save them (Ctrl+Shift+S)' : 'Everything is saved (Ctrl+Shift+S)';
    if (S.setDirty) S.setDirty(d);
  }
  function markDirty(which) { if (booting) return; if (!dirty[which]) { dirty[which] = true; updateSaveBtn(); } }
  const saveShow = () => markDirty('show');
  const saveSettings = () => markDirty('settings');
  const changed = () => markDirty('show');

  const rt = {
    previewId: null, editingId: null, colorSrc: null, padTarget: 'main',
    cams: new Map(), camStatus: new Map(), files: new Map(), audRetry: new Map(), audFail: new Map(),
    bodies: {}, thumbs: new Map(), views: new Map(), meters: new Map(),
    devices: { video: [], audio: [] },
    live: null, rec: null, liveStart: 0, recStart: 0, liveStats: null, recStats: null,
    reconnecting: false, slowSince: 0, labelTimers: new Map(), editing: false
  };
  const getShot = id => show.shots.find(s => s.id === id);
  const fileById = id => show.files.find(f => f.id === id);
  const camById = id => show.cameras.find(c => c.id === id);

  // 1.27: the output runs at the cameras' exact rate. 60.00 with 59.94 cameras means one camera picture is shown
  // twice about every 17 seconds (a small hitch on YouTube); 59.94 avoids it.
  if (!settings.output.fpsV) {
    const camRates = show.cameras.map(c => String(c.fps || ''));
    if (settings.output.fps === 60 && camRates.includes('59.94')) settings.output.fps = 59.94;
    if (settings.output.fps === 30 && camRates.includes('29.97')) settings.output.fps = 29.97;
    settings.output.fpsV = 1;
    setTimeout(() => S.saveSettings(settings).catch(() => {}), 3000);
  }
  /* ================= engine + mixer ================= */
  let engine;
  try {
    engine = new Engine({ width: uiW(), height: uiH(), fps: settings.output.fps });
    engine.frameSync = false; // see engine.js — the normal camera path is used
  } catch (e) {
    document.body.innerHTML = `<div style="padding:40px;font-size:18px">Live Studio could not start the video engine.<br><br>${e.message}<br><br>Update your graphics driver and restart.</div>`;
    return;
  }
  engine.getShot = getShot;
  engine.moveSpeed = settings.moveSpeed;
  engine.zebra = settings.zebra;
  engine.setSource('bars', makeBars(uiW(), uiH()), 'image');
  const blackCanvas = el('canvas', { width: 16, height: 9 }); blackCanvas.getContext('2d').fillRect(0, 0, 16, 9);
  engine.setSource('black', blackCanvas, 'image');
  engine.onTransitionEnd = () => { renderTally(); };
  // a title's logo is one of the show's pictures (engine.js labelLayout); redrawn when that picture has loaded
  window.LiveEngine.setLabelImages(id => { const f = rt.files.get(id); return f && f.ok && f.el && f.el.tagName === 'IMG' && f.el.complete && f.el.naturalWidth ? f.el : null; });
  function labelPicLoaded(id) {
    const uses = d => d && d.design && d.design.logo === id;
    if (!show || !(show.labels || []).some(uses) && !uses(show.speakerStyle)) return;
    rt.imgVer = (rt.imgVer || 0) + 1; engine.refreshLabelLooks(); refresh('labels'); refresh('speakers');
  }
  /* a video on air with the native engine: its monitors show the engine's pictures (engine.js altFrame), so this window's own
     copy stops decoding its picture and plays only its sound (28 Nov: the monitors dropped to 8–10 fps while the opening video
     played, on a GTX 1080 and on an RTX 2080 alike). Off air it decodes its picture again, for Preview and the thumbnails. */
  engine.onAlt = (id, on, v) => {
    const t = v && v.videoTracks && v.videoTracks.length ? v.videoTracks[0] : null;
    if (!t) { if (on && !rt.vtNote) { rt.vtNote = 1; logEvent('NATIVE', 'video on air: the monitors show the engine’s pictures (this window still decodes its own copy too)'); } return; }
    if (on && t.selected) { t.selected = false; if (rt.vtNote !== 2) { rt.vtNote = 2; logEvent('NATIVE', `video “${natName(id)}” on air: the monitors show the engine’s pictures, this window plays only its sound`); } }
    else if (!on && !t.selected) { t.selected = true; if (v.paused) { try { v.currentTime = v.currentTime; } catch (e) { /* */ } } } // (a picture again where it stands)
  };
  const previewCanvas = el('canvas', { width: 960, height: Math.round(960 * settings.output.height / settings.output.width) });
  engine.previewCanvas = previewCanvas;
  engine.previewCtx = previewCanvas.getContext('2d');
  // keep the Preview picture pixel-sharp: match its resolution to the size it is shown at
  new ResizeObserver(() => {
    const w = Math.min(engine.W, Math.max(320, Math.round(previewCanvas.clientWidth * devicePixelRatio)));
    const h = Math.round(w * engine.H / engine.W);
    if (w && (previewCanvas.width !== w || previewCanvas.height !== h)) { previewCanvas.width = w; previewCanvas.height = h; }
  }).observe(previewCanvas);

  const mixer = new Mixer();
  mixer.setMaster(show.audio.master);
  mixer.update('media', show.audio.media);

  const BUILTIN = [['bars', 'Color bars'], ['black', 'Black']];
  function sourceOptions(includeNone) {
    const o = [];
    if (includeNone) o.push(['', '— none —']);
    show.cameras.forEach(c => o.push([c.id, `🎥 ${c.name}`]));
    show.files.filter(f => f.kind !== 'audio').forEach(f => o.push([f.id, `${f.kind === 'image' ? '🖼' : f.kind === 'deck' ? '📄' : '🎞'} ${f.name}`]));
    BUILTIN.forEach(b => o.push(b));
    return o;
  }
  const sourceName = id => (camById(id) || fileById(id) || { name: (BUILTIN.find(b => b[0] === id) || [0, '—'])[1] }).name;

  /* ================= cameras ================= */
  /* Windows hands out new device ids each time the program starts, so devices are remembered by
     name + position among same-named devices (e.g. the 2nd "Blackmagic WDM Capture") and matched again on start-up. */
  function rememberDevice(item, kind) {
    const list = rt.devices[kind], d = list.find(x => x.id === item.deviceId);
    if (!d) return;
    item.deviceLabel = d.label; item.deviceIdx = list.filter(x => x.label === d.label).indexOf(d);
  }
  // Windows sometimes renames a card slightly ("Line In (2- Blackmagic…)", "Default - …"); compare without those bits
  const devKey = l => String(l || '').toLowerCase().replace(/^(default|communications)\s*-\s*/, '').replace(/\(\d+-\s*/g, '(').replace(/\s*\([0-9a-f]{4}:[0-9a-f]{4}\)/g, '').replace(/\s+/g, ' ').trim();
  function resolveDevices() {
    for (const [kind, items] of [['video', show.cameras.filter(c => !c.net)], ['audio', show.audio.inputs]]) {
      const list = rt.devices[kind], claimed = new Set();
      for (const it of items) {                       // 1st pass: by remembered name + position
        if (!it.deviceLabel) { if (list.find(d => d.id === it.deviceId)) { rememberDevice(it, kind); claimed.add(it.deviceId); } continue; }
        const same = list.filter(d => d.label === it.deviceLabel);
        const d = it.deviceIdx !== undefined ? same[it.deviceIdx] : null;
        if (d && !claimed.has(d.id)) { it.deviceId = d.id; claimed.add(d.id); it._ok = true; } else it._ok = false;
      }
      for (const it of items) {                       // 2nd pass: next free device with the same name
        if (!it.deviceLabel || it._ok) { delete it._ok; continue; }
        delete it._ok;
        const d = list.find(x => x.label === it.deviceLabel && !claimed.has(x.id))
          || list.find(x => devKey(x.label) === devKey(it.deviceLabel) && !claimed.has(x.id) && x.id !== 'default' && x.id !== 'communications')
          || list.find(x => devKey(x.label) === devKey(it.deviceLabel));
        if (d) { if (kind === 'audio' && d.label !== it.deviceLabel) logEvent('AUDIO', `${it.name}: “${it.deviceLabel}” not found — using “${d.label}”`); it.deviceId = d.id; claimed.add(d.id); rememberDevice(it, kind); }
      }
    }
    changed();
  }
  async function refreshDevices() {
    try {
      let list = await navigator.mediaDevices.enumerateDevices();
      if (!list.some(d => d.kind === 'audioinput' && d.label) || !list.some(d => d.kind === 'videoinput' && d.label)) {
        try { const p = await navigator.mediaDevices.getUserMedia({ video: true, audio: true }); p.getTracks().forEach(t => t.stop()); } catch (e) { /* no permission */ }
        list = await navigator.mediaDevices.enumerateDevices();
      }
      rt.devices.video = list.filter(d => d.kind === 'videoinput').map(d => ({ id: d.deviceId, label: d.label || 'Camera' }));
      rt.devices.audio = list.filter(d => d.kind === 'audioinput').map(d => ({ id: d.deviceId, label: d.label || 'Audio input' }));
      rt.devices.out = list.filter(d => d.kind === 'audiooutput' && d.deviceId !== 'communications').map(d => ({ id: d.deviceId, label: d.label || 'Sound output' }));
    } catch (e) { console.warn(e); }
  }
  /* headphone / monitor output (e.g. the SSL 2, feeding a loudness meter): remembered by name, because Windows
     gives devices new ids each time the program starts */
  function outChoices() {
    const list = rt.devices.out || [];
    return list.filter(d => d.id !== 'default').map(d => [d.label + '|' + list.filter(x => x.label === d.label).indexOf(d), d.label]);
  }
  async function applyOutput(quiet) {
    const o = settings.monitorOut;
    const list = rt.devices.out || [];
    let dev = null;
    if (o && o.label) { const same = list.filter(d => d.label === o.label); dev = same[o.idx || 0] || same[0] || null; }
    try {
      await mixer.setOutput(dev ? dev.id : '');
      rt.outNote = o && o.label && !dev ? `“${o.label}” not found — using the Windows default for now` : '';
    } catch (e) { rt.outNote = e.message; if (!quiet) toast('Could not switch the sound output: ' + e.message, 'error'); }
  }
  /* program playback (separate from the headphones): the program sound goes to this device all the time */
  async function applyPlayback(quiet) {
    const o = settings.playbackOut;
    const list = rt.devices.out || [];
    let dev = null;
    if (o && o.label) { const same = list.filter(d => d.label === o.label); dev = same[o.idx || 0] || same[0] || null; }
    try {
      await mixer.setPlayback(dev ? dev.id : null, settings.playbackGain ?? 0);
      rt.playNote = o && o.label && !dev ? `“${o.label}” not found — program playback is off until it is plugged in` : '';
    } catch (e) { rt.playNote = e.message; if (!quiet) toast('Could not switch the program playback: ' + e.message, 'error'); }
  }
  navigator.mediaDevices && navigator.mediaDevices.addEventListener('devicechange', async () => {
    await refreshDevices();
    resolveDevices();
    applyOutput(true);
    applyPlayback(true);
    if (!rt.nativeTest) for (const c of show.cameras) if (!rt.cams.has(c.id) && rt.devices.video.find(d => d.id === c.deviceId)) openCamera(c);
    for (const a of show.audio.inputs) if (!mixer.strips.has(a.id) && rt.devices.audio.find(d => d.id === a.deviceId)) openAudioInput(a, true);
    refresh('inputs');
  });
  function closeCamera(id) {
    if (NAT.on) { natCloseCamera(id); engine.removeSource(id); return; }
    const c = rt.cams.get(id);
    if (c) { c.stream.getTracks().forEach(t => t.stop()); c.v.remove(); rt.cams.delete(id); }
    engine.removeSource(id);
  }
  rt.camNote = new Map();
  async function openCamera(cam) {
    if (NAT.on) { natOpenCamera(cam); return; }
    rt.camNote.delete(cam.id);
    closeCamera(cam.id);
    if (cam.net) { rt.camStatus.set(cam.id, { ok: false, text: 'Network sources (NDI / SRT / RTSP) work with the native engine — Settings → Video output → Picture engine: Native.' }); refreshInputStatus(); return; }
    if (!cam.deviceId) { rt.camStatus.set(cam.id, { ok: false, text: 'Choose a device' }); refresh('inputs'); return; }
    if (!rt.devices.video.find(d => d.id === cam.deviceId)) {
      // device ids can change; try matching by name
      const byLabel = rt.devices.video.find(d => d.label === cam.deviceLabel);
      if (byLabel) cam.deviceId = byLabel.id;
    }
    const res = { 2160: [3840, 2160], 1080: [1920, 1080], 720: [1280, 720] }[cam.res || '1080'];
    rt.camStatus.set(cam.id, { ok: false, text: 'Connecting…' });
    try {
      // Blackmagic cards only give a picture when the requested format matches the camera's signal exactly (e.g. 1080p59.94)
      if (cam.fps === undefined) cam.fps = /blackmagic|decklink|intensity|ultrastudio/i.test(cam.deviceLabel || '') ? '59.94' : '';
      // 1080i: the card gives whole frames at half the field rate (1080i59.94 → 29.97), blended so lines do not comb
      const fps = cam.signal === 'i' && +cam.fps > 30 ? +cam.fps / 2 : +cam.fps || 0;
      if (cam.signal === 'i') engine.deint.add(cam.id); else engine.deint.delete(cam.id);
      const base = { deviceId: { exact: cam.deviceId }, width: fps ? { exact: res[0] } : { ideal: res[0] }, height: fps ? { exact: res[1] } : { ideal: res[1] } };
      let stream;
      try { stream = await navigator.mediaDevices.getUserMedia({ video: Object.assign({}, base, { frameRate: fps ? { min: fps - 0.5, max: fps + 0.5, ideal: fps } : { ideal: settings.output.fps } }), audio: false }); }
      catch (e1) {
        if (!fps || e1.name !== 'OverconstrainedError') throw e1;
        stream = await navigator.mediaDevices.getUserMedia({ video: { deviceId: { exact: cam.deviceId }, width: { ideal: res[0] }, height: { ideal: res[1] }, frameRate: { ideal: fps } }, audio: false });
        rt.camNote.set(cam.id, ` — the card did not offer ${cam.res || 1080}p at ${cam.fps} fps`);
      }
      const v = el('video', { playsinline: true });
      v.muted = true; v.srcObject = stream;
      $('#sourceBin').append(v);
      await v.play().catch(() => {});
      rt.cams.set(cam.id, { stream, v });
      engine.setSource(cam.id, v, 'video');
      engine.setColor(cam.id, cam.color);
      const tr = stream.getVideoTracks()[0];
      const update = () => { const st = tr.getSettings(); rt.camStatus.set(cam.id, { ok: true, text: `${v.videoWidth || st.width}×${v.videoHeight || st.height} · ${(+(st.frameRate || 0).toFixed(2))} fps${rt.camNote.get(cam.id) || ''}` }); refreshInputStatus(); };
      v.addEventListener('resize', update); v.addEventListener('loadedmetadata', update);
      tr.addEventListener('ended', () => {
        rt.camStatus.set(cam.id, { ok: false, text: 'Disconnected — retrying…' }); refreshInputStatus();
        setTimeout(() => { if (camById(cam.id) && !rt.nativeTest) refreshDevices().then(() => openCamera(cam)); }, 3000);
      });
    } catch (e) {
      rt.camStatus.set(cam.id, { ok: false, text: e.name === 'NotReadableError' ? 'Device busy (close other apps using it)' : `Not available: ${e.message || e.name}` });
    }
    refreshInputStatus();
  }

  /* ================= native engine (OBS-style) =================
     A separate program captures the cameras itself, mixes the program on its own steady clock (locked to the camera
     on air) and feeds YouTube and the recording. This window still does everything you see and touch: it tells the
     engine what is on air and sends it the graphics, captions and sound; the engine sends back small camera pictures. */
  /* NAT.dl: the Blackmagic devices Blackmagic's own interface sees (engine "decklink-list"); a camera with cam.direct is
     read through it — no FFmpeg (29 Nov: the two cameras through FFmpeg took about a processor core each). dlBad: cameras
     whose direct way did not work this session (the engine said why) — those go the usual way. */
  const NAT = { on: false, ready: false, devices: null, cams: new Map(), M: null, force: new Map(), tried: new Map(), noI: new Set(), dl: null, dlErr: '', dlBad: new Map() }; // force / tried: 1080i vs 1080p chosen automatically; noI: cameras whose card gave no picture as 1080i (not switched there again from combing)
  rt.eng = null; // NAT while the native engine is in use
  const natW = () => settings.output.width || 1920, natH = () => settings.output.height || 1080;
  // the size a camera is captured at: the output size up to 1080p; for 4K / 1440p output the camera's own size (Inputs → resolution)
  const natCap = cam => natH() <= 1080 ? [natW(), natH()] : ({ 2160: [3840, 2160], 1080: [1920, 1080], 720: [1280, 720] }[(cam && cam.res) || '1080'] || [1920, 1080]);
  const fpsND = fps => fps === 59.94 ? [60000, 1001] : fps === 29.97 ? [30000, 1001] : fps === 23.98 ? [24000, 1001] : [Math.round(fps * 1000), 1000];
  const hexRGB = h => { const m = /^#?([0-9a-f]{6})$/i.exec(h || ''); const n = m ? parseInt(m[1], 16) : 0; return [n >> 16 & 255, n >> 8 & 255, n & 255]; };
  // a card's formats at exactly the output size and rate (as in the native test), best first
  function natExact(v, loose, cam, rateOverride) {
    const [W, H] = natCap(cam), t = rateOverride || settings.output.fps || 59.94, tol = loose ? 0.1 : 0.05, near = f => Math.abs(f - t) < tol;
    const FMT = ['uyvy422', 'yuyv422', 'nv12', 'yuv420p', 'v210'], r = m => (FMT.indexOf(m.fmt) + 10) % 10;
    return (v.modes || []).filter(m => m.w === W && m.h === H && (near(m.maxFps) || near(m.minFps) || (t > m.minFps && t < m.maxFps))).sort((a, b) => r(a) - r(b));
  }
  // 60 output with 59.94 cards (or 30 / 29.97): still usable, one repeated frame about every 17 s — and said so
  const natFits = (v, cam) => natExact(v, false, cam).length ? natExact(v, false, cam) : natExact(v, true, cam);
  /* the card's format for a camera, and whether every other picture is taken: a 29.97 / 30 / 25 program with a card
     that only gives twice that (59.94 → 29.97) captures it at the card's rate and sends the engine every other picture —
     half the data through the engine, the encoders and the window */
  function natPick(v, cam) {
    const f = natFits(v, cam);
    if (f.length) return { m: f[0], decimate: 1 };
    const out = settings.output.fps || 59.94;
    if (out <= 30) { const d = natExact(v, true, cam, +(out * 2).toFixed(3)); if (d.length) return { m: d[0], decimate: 2 }; }
    return { m: null, decimate: 1 };
  }
  /* the card a camera uses: the one chosen in Inputs, or the same card the classic engine used (same name and place
     in the list — e.g. “Blackmagic WDM Capture” 2 and 3), or the next free card that has the right format */
  function natCard(cam) {
    const list = (NAT.devices && NAT.devices.video) || [];
    let v = null;
    if (cam.native && cam.native.name) v = list.find(x => x.name === cam.native.name && x.n === (cam.native.n || 0)) || null;
    if (!v) {
      const taken = new Set([...NAT.cams].filter(([id]) => id !== cam.id).map(([, c]) => c.key)), free = x => natPick(x, cam).m && !taken.has(x.name + '#' + x.n);
      const same = list.filter(x => x.name === cam.deviceLabel);
      v = (cam.deviceIdx !== undefined && same.find(x => x.n === cam.deviceIdx && free(x))) || same.find(free) || list.find(free) || null;
    }
    if (!v) return null;
    const plan = natPlan(v, cam, natForce(cam));
    if (plan.deint) {
      const m = plan.mode, cap = natCap(cam), out = settings.output.fps || 59.94;
      return { name: v.name, n: v.n, w: cap[0], h: cap[1], fps: plan.deint === 'field' ? out : +m.maxFps.toFixed(2), capFps: +m.maxFps.toFixed(2), deint: plan.deint, pixFmt: m.kind === 'pixel_format' ? m.fmt : null, vcodec: m.kind === 'vcodec' ? m.fmt : null, exact: true, key: v.name + '#' + v.n, label: plan.label };
    }
    const { m, decimate } = natPick(v, cam), cap = natCap(cam), out = settings.output.fps || 59.94;
    if (m && decimate === 2) logEvent('NATIVE', `${v.name} ${v.n + 1} sends ${(+m.maxFps.toFixed(2))} fps: every other picture is taken for the ${out} fps program`);
    else if (m && !natExact(v, false, cam).length) logEvent('NATIVE', `warning: ${v.name} ${v.n + 1} has no ${out} fps — capturing its ${(+m.maxFps.toFixed(2))} fps; set Settings → Video output → Frame rate to ${(+m.maxFps.toFixed(2))} for a perfectly smooth picture`);
    return { name: v.name, n: v.n, w: cap[0], h: cap[1], fps: m ? (decimate === 2 ? out : +m.maxFps.toFixed(2)) : out, capFps: m && decimate === 2 ? +m.maxFps.toFixed(2) : undefined, decimate: decimate === 2 ? 2 : undefined,
      pixFmt: m && m.kind === 'pixel_format' ? m.fmt : null, vcodec: m && m.kind === 'vcodec' ? m.fmt : null, exact: !!m, key: v.name + '#' + v.n };
  }
  /* 1080i: an interlaced camera shows up on the card as whole frames at half its field rate (1080i59.94 = 29.97
     frames). Those are captured and deinterlaced (bwdif) back to full motion: 1080i59.94 → 59.94p (one picture per
     field), or to one picture per frame when the output itself is 25 / 29.97 / 30.
     cam.signal: 'auto' (default) | 'p' (progressive) | 'i' (interlaced). Automatic uses the progressive format when
     the card has it, the interlaced one when it has only that, and switches by itself when the picture says otherwise
     (combing seen, or no picture / black on the format it tried) — see natAuto. */
  const natForce = cam => (NAT.force.get(cam.id) || (cam.signal === 'i' ? 'i' : cam.signal === 'p' ? 'p' : null));
  function natPlan(v, cam, want) {
    const out = settings.output.fps || 59.94, P = natExact(v, false, cam), half = out > 30 ? natExact(v, false, cam, out / 2) : [];
    const iName = r => `1080i${(+(r * 2).toFixed(2))}`;
    if (want !== 'p') {
      if (out > 30 && half.length && (want === 'i' || !P.length)) return { deint: 'field', mode: half[0], label: `${iName(half[0].maxFps)} → ${out}p` };
      if (out <= 30 && P.length && want === 'i') return { deint: 'frame', mode: P[0], label: `${iName(P[0].maxFps)} → ${out}p` };
    }
    return { deint: null };
  }
  /* how sharp the cameras look in the window's monitors with the native engine (the stream and the recording always get
     the full picture). Sent as YUV 4:2:0 and turned into colour by the graphics card; the cameras take turns frame by
     frame, so two cameras at "every 2" means each one 30 times a second. */
  const NAT_MON = {
    eco: { w: 384, h: 216, every: 3, label: 'Economy — 384×216, 20 fps' },
    normal: { w: 640, h: 360, every: 2, label: 'Normal — 640×360, 30 fps' },
    sharp: { w: 960, h: 540, every: 2, label: 'Sharp — 960×540, 30 fps' },
    max: { w: 1280, h: 720, every: 2, label: 'Highest — 1280×720, 30 fps' }
  };
  const natMon = () => NAT_MON[settings.output.natMon] || NAT_MON.sharp;
  function natPreviewCams() {
    const m = natMon(), fps = Math.round((settings.output.fps || 59.94) / m.every);
    S.nativeSend({ cmd: 'preview', cam: { w: m.w, h: m.h, every: m.every, fmt: 'yuv' }, cams: [...NAT.cams.keys()], vids: true, pgm: { w: 0, h: 0, every: 0 } });
    const said = `${m.w}×${m.h} at ${fps} fps`;
    if (NAT.monSaid !== said) { NAT.monSaid = said; logEvent('ENGINE', `cameras in the window's monitors: ${said} (stream and recording get the full picture)`); }
  }
  const dlKey = c => c.pid && c.pid !== '0' ? 'p' + c.pid : 'i' + c.idx;
  function natDirect(cam) {
    if (!cam.direct || NAT.dlBad.has(cam.id) || !NAT.dl) return null;
    const d = cam.direct;
    return NAT.dl.find(c => c.capture && d.pid && d.pid !== '0' && c.pid === d.pid) || NAT.dl.find(c => c.capture && c.idx === d.idx && c.name === d.name) || null;
  }
  function natOpenDirect(cam, c) {
    const [W, H] = natCap(cam), fps = settings.output.fps || 59.94, key = 'dl:' + dlKey(c), prev = NAT.cams.get(cam.id);
    if (prev && prev.key === key) return;
    const dev = { dl: { idx: c.idx, pid: c.pid || '', name: c.name }, w: W, h: H, fps, name: c.name, n: 0, direct: true };
    NAT.cams.set(cam.id, { key, fmt: 'dl', deint: null, dev, since: performance.now(), bad: 0, comb: 0 });
    rt.camStatus.set(cam.id, { ok: false, text: `Connecting to ${c.name} (Blackmagic direct)…` });
    S.nativeCamera(cam.id, dev);
    if (cam.color) S.nativeSend(Object.assign({ cmd: 'color', id: cam.id }, cam.color));
    natPreviewCams();
    logEvent('NATIVE', `camera ${cam.name}: Blackmagic direct — ${c.name} · ${W}×${H} at ${fps} (no FFmpeg)`);
    refreshInputStatus();
  }
  function natOpenCamera(cam) {
    if (!engine.sources.has(cam.id) || engine.sources.get(cam.id).kind !== 'raw') engine.setRawSource(cam.id);
    if (cam.net) { natOpenNet(cam); return; }
    if (NAT.ready && cam.direct && !NAT.dlBad.has(cam.id)) {
      if (NAT.dl === null && NAT.dlAsked) { rt.camStatus.set(cam.id, { ok: false, text: 'Looking for the Blackmagic devices…' }); refreshInputStatus(); return; } // (opened when the list comes)
      const c = natDirect(cam); if (c) { natOpenDirect(cam, c); return; }
    }
    if (!NAT.ready || !NAT.devices) { rt.camStatus.set(cam.id, { ok: false, text: 'Starting the native engine…' }); refreshInputStatus(); return; }
    const d = natCard(cam);
    if (!d) { const c = natCap(cam); rt.camStatus.set(cam.id, { ok: false, text: `No free capture card with ${c[0]}×${c[1]} at ${settings.output.fps} fps — choose one below` }); refreshInputStatus(); return; }
    const prev = NAT.cams.get(cam.id);
    if (prev && prev.key === d.key && prev.fmt === (d.pixFmt || d.vcodec) && prev.deint === (d.deint || null)) return; // already capturing it
    NAT.cams.set(cam.id, { key: d.key, fmt: d.pixFmt || d.vcodec, deint: d.deint || null, dev: d, since: performance.now(), bad: 0, comb: 0 });
    rt.camStatus.set(cam.id, { ok: false, text: `Connecting to ${d.name} ${d.n + 1}…` });
    S.nativeCamera(cam.id, d);
    if (cam.color) S.nativeSend(Object.assign({ cmd: 'color', id: cam.id }, cam.color));
    natPreviewCams();
    logEvent('NATIVE', `camera ${cam.name}: ${d.name} #${d.n + 1} · ${d.w}×${d.h} at ${d.capFps || d.fps}${d.deint ? ` interlaced (${d.label}, deinterlaced)` : ''} · ${d.pixFmt || d.vcodec || 'the card’s own format'}`);
    refreshInputStatus();
  }
  /* a network source (NDI / SRT / RTSP / other address): read like a capture card, at the output size (up to 1080p) */
  const netLabel = n => n.type === 'ndi' ? `NDI ${n.name || ''}`.trim() : `${(n.type || 'url').toUpperCase()} ${String(n.url || '').replace(/\/\/[^/@]*@/, '//…@')}`;
  function natOpenNet(cam) {
    if (!NAT.ready) { rt.camStatus.set(cam.id, { ok: false, text: 'Starting the native engine…' }); refreshInputStatus(); return; }
    const n = cam.net, need = n.type === 'ndi' ? !String(n.name || '').trim() : !String(n.url || '').trim();
    if (need) { natCloseCamera(cam.id); rt.camStatus.set(cam.id, { ok: false, text: n.type === 'ndi' ? 'Choose an NDI source' : 'Type the address of the stream' }); refreshInputStatus(); return; }
    const [W, H] = natCap(cam), dev = { net: clone(n), w: W, h: H, name: netLabel(n) }, key = 'net:' + JSON.stringify(n) + W + 'x' + H;
    const prev = NAT.cams.get(cam.id);
    if (prev && prev.key === key) return;
    NAT.cams.set(cam.id, { key, fmt: 'net', deint: null, dev, since: performance.now(), bad: 0, comb: 0 });
    rt.camStatus.set(cam.id, { ok: false, text: `Connecting to ${dev.name}…` });
    S.nativeCamera(cam.id, dev);
    if (cam.color) S.nativeSend(Object.assign({ cmd: 'color', id: cam.id }, cam.color));
    natPreviewCams();
    logEvent('NATIVE', `network source ${cam.name}: ${dev.name} → ${W}×${H}`);
    refreshInputStatus();
  }
  function natCloseCamera(id) { if (NAT.cams.delete(id) && NAT.ready) { S.nativeSend({ cmd: 'camera-close', id }); natPreviewCams(); } }
  /* the picture line: the monitors' pictures straight from the engine (engine/picline.go), not through the main process —
     at "Highest" that was about 120 MB a second and the window got only 8–19 screen refreshes a second (28 Nov) */
  const natTD = new TextDecoder();
  function natPicLine(port, key) {
    if (NAT.pic) { try { NAT.pic.onclose = null; NAT.pic.close(); } catch (e) { /* */ } NAT.pic = null; }
    if (!port || !key || typeof WebSocket !== 'function') return;
    let ws; try { ws = new WebSocket(`ws://127.0.0.1:${port}/?key=${encodeURIComponent(key)}`); } catch (e) { return; }
    ws.binaryType = 'arraybuffer'; NAT.pic = ws;
    ws.onopen = () => { NAT.picFails = 0; if (NAT.picSaid !== port) { NAT.picSaid = port; logEvent('ENGINE', 'the monitors\u2019 pictures come straight from the engine (not through the main process)'); } };
    ws.onmessage = e => {
      const b = e.data; if (!(b instanceof ArrayBuffer) || b.byteLength < 8) return;
      const dv = new DataView(b), hl = dv.getUint32(0, true), pl = dv.getUint32(4, true);
      if (8 + hl + pl > b.byteLength) return;
      let h; try { h = JSON.parse(natTD.decode(new Uint8Array(b, 8, hl))); } catch (x) { return; }
      natEvent(h, pl ? new Uint8Array(b, 8 + hl, pl) : null);
    };
    // closed: the engine sends them the old way meanwhile; tried again, but not for ever if it never opens
    ws.onclose = () => {
      if (NAT.pic !== ws) return;
      NAT.pic = null; NAT.picFails = (NAT.picFails || 0) + 1;
      if (NAT.picFails === 5) logEvent('ENGINE', 'the direct line for the monitors\u2019 pictures does not open — they come through the main process (as before)');
      if (NAT.ready && NAT.picFails < 5) setTimeout(() => { if (!NAT.pic && NAT.ready) natPicLine(port, key); }, 1000);
    };
  }
  function natEvent(h, payload) {
    switch (h.ev) {
      case 'ready': NAT.ready = true; NAT.monSaid = null; NAT.dl = null; NAT.dlAsked = false; natDLList(); logEvent('ENGINE', `ready · ${h.w}×${h.h} · ${h.threads} threads`); natPicLine(h.picPort, h.picKey); natResync(); natEncProbe(false); break;
      case 'decklink': { // the Blackmagic devices for "Blackmagic direct" (Inputs)
        NAT.dl = h.cards || []; NAT.dlErr = h.error || '';
        const said = h.error ? `Blackmagic direct: ${h.error}` : `Blackmagic direct: ${NAT.dl.filter(c => c.capture).map(c => c.name).join(', ') || 'no Blackmagic device that captures'}`;
        if (NAT.dlSaid !== said) { NAT.dlSaid = said; logEvent('NATIVE', said); }
        for (const cam of show.cameras) if (cam.direct && !cam.net) natOpenCamera(cam);
        refresh('inputs');
        break;
      }
      case 'ticker-done': tickerDone(); break;
      case 'cam-direct-fail': { // the direct way does not work for this camera: the usual way (FFmpeg)
        const cam = camById(h.id);
        if (!cam || !cam.direct) break;
        NAT.dlBad.set(h.id, h.why || '');
        logEvent('NATIVE', `camera ${cam.name}: Blackmagic direct does not work (${h.why}) — the usual way (FFmpeg)`);
        toast(`${cam.name}: Blackmagic direct did not work (${h.why}) — captured the usual way.`, 'error');
        NAT.cams.delete(cam.id);
        natOpenCamera(cam);
        refresh('inputs');
        break;
      }
      case 'cam-status': {
        const cam = camById(h.id), d = NAT.cams.get(h.id);
        rt.camStatus.set(h.id, { ok: h.ok, text: h.ok ? (d && d.dev.direct ? `${d.dev.w}×${d.dev.h} · ${d.dev.fps} fps · Blackmagic direct (${d.dev.name})` : d && d.dev.net ? `${d.dev.name} · ${d.dev.w}×${d.dev.h} · native` : d && d.dev.deint ? `${d.dev.label} · deinterlaced · native (${d.dev.name} ${d.dev.n + 1})` : `${d ? d.dev.w : natW()}×${d ? d.dev.h : natH()} · ${settings.output.fps} fps · native${d ? ` (${d.dev.name} ${d.dev.n + 1})` : ''}`) : h.text });
        refreshInputStatus();
        if (cam) logEvent('NATIVE', `camera ${cam.name}: ${h.ok ? 'picture is coming in' : h.text}`);
        break;
      }
      case 'cam-frame': if (payload && NAT.cams.has(h.id)) engine.rawPatch(h.id, { full: true, w: h.w, h: h.h, data: payload, yuv: h.fmt === 'yuv' }); break;
      case 'vid-frame': if (payload && h.fmt === 'yuv') engine.altFrame(h.id, { w: h.w, h: h.h, data: payload }); break; // a video on air (engine.js altFrame)
      case 'stats': rt.engStats = h; natAuto(h); isoCheck(h); break;
      case 'audio-port-ok': if (!NAT.portOK) logEvent('ENGINE', 'sound goes straight from the sound thread to the engine'); NAT.portOK = true; break;
      case 'audio-port-lost': NAT.portOK = false; if (NAT.on) natAudioPort(); break; // (the sound relay restarted: a new line to it)
      case 'log': logEvent('ENGINE', h.line); break;
      case 'enc-probe': // the answer to natEncProbe() below (the engine also wrote it to the log)
        rt.encProbe = h;
        if (NAT.encAsked) { NAT.encAsked = false; toast(h.ok ? `The NVIDIA encoder inside the engine passed its test (${h.card}). It is used from the next time the stream or recording starts.` : h.noCard ? `No NVIDIA encoder was found here (${h.error}) — FFmpeg keeps encoding.` : `The NVIDIA encoder inside the engine did not pass its test: ${h.error} — FFmpeg keeps encoding.`, h.ok ? 'ok' : 'error'); }
        if (rt.encProbeDraw) rt.encProbeDraw();
        break;
      case 'exit':
        natPicLine(null);
        if (NAT.on) { NAT.ready = false; NAT.cams.clear(); logEvent('ENGINE', `stopped (${h.error || 'code ' + h.code}) — restarting`); toast('The native engine stopped — restarting it…', 'error'); }
        break;
    }
  }
  if (S.onNative) S.onNative(natEvent);
  // ask the engine to test its own NVIDIA encoder now (when it is switched on, and each time the engine starts with it on)
  function natEncProbe(say) { if (!NAT.ready || settings.output.encoder !== 'nvenc' || settings.output.engineEncoder !== 'on') return; NAT.encAsked = !!say; S.nativeSend({ cmd: 'enc-probe' }); }
  // the sound goes straight from the sound thread to the engine (through the sound relay); if that line does not work, through the window
  function natAudioPort() {
    if (!S.isApp || NAT.portOK) return;
    const ch = new MessageChannel();
    window.postMessage('ls-native-audio-port', '*', [ch.port2]);
    mixer.pcmTapPort(ch.port1);
    setTimeout(() => { if (NAT.on && !NAT.portOK) { mixer.pcmTapPort(null); logEvent('ENGINE', 'sound goes to the engine through the window (the direct line did not answer)'); } }, 4000);
  }
  async function natStart() {
    if (!S.nativeStart) return false;
    const [num, den] = fpsND(settings.output.fps || 59.94);
    const r = await S.nativeStart({ w: natW(), h: natH(), fpsNum: num, fpsDen: den, moveSpeed: settings.moveSpeed ?? 0.12 });
    if (!r || r.error) { toast(`Native engine: ${r ? r.error : 'no answer'} — using the classic engine.`, 'error'); logEvent('ENGINE', `could not start: ${r ? r.error : 'no answer'}`); return false; }
    NAT.on = true; rt.eng = NAT;
    mixer.enablePcmTap((pcm, rate, ch) => { if (NAT.ready) S.nativeAudio(rate, pcm, ch); }).then(natAudioPort).catch(e => logEvent('ENGINE', 'sound could not be connected: ' + e.message));
    if (!NAT.devices) S.nativeDevices().then(d => {
      NAT.devices = d || { video: [] };
      for (const v of NAT.devices.video) logEvent('NATIVE', `card ${v.name} #${v.n + 1}: ${(v.modes || []).length} formats${natExact(v).length ? ` · has ${natW()}×${natH()} at ${settings.output.fps} ✓` : ''}`);
      // the cameras not open yet (a full resync here reopened the Blackmagic direct ones a second after they started)
      if (NAT.ready) { for (const c of show.cameras) if (!c.net && !NAT.cams.has(c.id)) natOpenCamera(c); natPreviewCams(); }
      refresh('inputs');
    }).catch(() => { NAT.devices = { video: [] }; });
    engine.onFrame = natFrame;
    logEvent('ENGINE', 'native engine (OBS-style) started');
    return true;
  }
  async function natStop() {
    NAT.on = false; NAT.ready = false; rt.eng = null; engine.onFrame = null; NAT.M = null; natPicLine(null);
    mixer.disablePcmTap();
    for (const id of [...NAT.cams.keys()]) { NAT.cams.delete(id); engine.removeSource(id); }
    if (S.nativeStop) await S.nativeStop();
    logEvent('ENGINE', 'native engine stopped — classic engine');
  }
  async function switchEngine(v) {
    for (const c of show.cameras) closeCamera(c.id);
    if (v === 'native') { if (NAT.on) await natStop(); if (!(await natStart())) { settings.output.engine = 'classic'; saveSettings(); } }
    else if (NAT.on) await natStop();
    vstApplyD();
    await wait(1600); // the cards need a moment before another program can open them (24 Nov: “device already in use”)
    for (const c of show.cameras) openCamera(c);
    refreshAll();
  }
  // everything is sent again (after a start or restart of the engine)
  function natAuto(st) {
    for (const [id, c] of NAT.cams) {
      const cam = camById(id), s2 = st.cams && st.cams[id];
      if (!cam || !s2 || cam.net || c.dev.direct || (cam.signal && cam.signal !== 'auto')) continue; // (direct: the card itself notices the signal)
      const age = performance.now() - c.since, out = settings.output.fps || 59.94;
      /* whole frames that are combed: the camera is interlaced → deinterlace them. Only when the card gives whole frames at
         half the field rate (≤ 30 a second): a card that delivers 59.94 real pictures a second is getting a progressive
         signal, and "combing" there is the picture itself (slide text, thin lines, an LED wall) — 29 Nov a 1080p camera was
         switched to 1080i twice in the service, the card refused it and the camera was black for 8 s each time, and the
         projector's card (no 1080i format at all) said "interlaced" every second for minutes. Not again once 1080i was
         tried and gave no picture, nor when this card has no 1080i format to switch to. */
      const capFps = +(c.dev.capFps || c.dev.fps) || out, v0 = (NAT.devices && NAT.devices.video || []).find(x => x.name + '#' + x.n === c.key);
      const triedI = (NAT.tried.get(id) || new Set()).has('i') || NAT.noI.has(id);
      const combCan = !c.deint && capFps <= 31 && !triedI && v0 && !!natPlan(v0, cam, 'i').deint;
      c.comb = combCan && s2.ok && s2.comb > 3 ? c.comb + 1 : 0;
      if (combCan && c.comb >= 3) {
        NAT.force.set(id, 'i');
        logEvent('NATIVE', `camera ${cam.name}: the picture is interlaced (combing ${s2.comb}‰) — deinterlacing it`);
        toast(`${cam.name}: interlaced signal (1080i) recognised — deinterlacing it.`, 'ok');
        natOpenCamera(cam); continue;
      }
      // no picture, or only black, on the format tried: the camera may send the other kind (1080i vs 1080p)
      c.bad = (!s2.ok || s2.dark) && age > 3000 ? c.bad + 1 : 0;
      c.good = s2.ok && !s2.dark ? (c.good || 0) + 1 : 0;
      if (c.good >= 10) NAT.tried.delete(id); // a good picture again: free to try again next time
      const tried = NAT.tried.get(id) || new Set();
      if (c.bad >= 5 && out > 30 && !tried.has('done')) {
        tried.add(c.deint ? 'i' : 'p'); NAT.tried.set(id, tried);
        if (c.deint) NAT.noI.add(id);
        const other = c.deint ? 'p' : 'i', v = (NAT.devices.video || []).find(x => x.name + '#' + x.n === c.key);
        if (!tried.has(other) && v && (other === 'p' ? natExact(v, false, cam).length : natExact(v, false, cam, out / 2).length)) {
          NAT.force.set(id, other);
          logEvent('NATIVE', `camera ${cam.name}: no picture as ${c.deint ? '1080i' : '1080p'} — trying ${other === 'i' ? '1080i' : '1080p'}`);
          natOpenCamera(cam);
        } else {
          tried.add('done');
          logEvent('NATIVE', `camera ${cam.name}: no picture as 1080p or 1080i — check the camera, the cable and the card's input`);
          if (NAT.force.has(id)) { NAT.force.delete(id); natOpenCamera(cam); }
        }
      }
    }
  }
  function natDLList() { if (NAT.ready && (!S.isApp || /^Win/.test(navigator.platform))) {
    NAT.dlAsked = true; S.nativeSend({ cmd: 'decklink-list' });
    // no answer: the cameras waiting for it go the usual way
    setTimeout(() => { if (NAT.ready && NAT.dl === null) { NAT.dl = []; NAT.dlErr = 'no answer'; for (const cam of show.cameras) if (cam.direct && !cam.net) natOpenCamera(cam); } }, 8000);
  } }
  function natResync() {
    if (!NAT.ready) return;
    NAT.M = { pid: undefined, sig: '', trans: null, black: null, webs: new Map(), labels: new Map(), stills: new Map(), videos: new Map(), bands: new Map(), noted: new Set() };
    for (const w of show.webs) S.nativeWeb(w.id, null);
    NAT.cams.clear();
    for (const c of show.cameras) if (c.net) natOpenCamera(c); // network sources need no card list
    if (!NAT.devices) return; // the cameras once the cards are known
    for (const c of show.cameras) if (!c.net) natOpenCamera(c);
    natPreviewCams();
  }
  function natNote(M, key, text) { if (!M.noted.has(key)) { M.noted.add(key); logEvent('NATIVE', text); } }
  const natCanvas = (() => { let c = null; return (w, h) => { if (!c) { const cv = document.createElement('canvas'); c = { cv, ctx: cv.getContext('2d', { willReadFrequently: true }) }; } if (c.cv.width !== w || c.cv.height !== h) { c.cv.width = w; c.cv.height = h; } return c; }; })();
  const natFit = (nw, nh, maxW, maxH) => { const s = Math.min(1, maxW / nw, maxH / nh); return [Math.max(2, Math.round(nw * s)), Math.max(2, Math.round(nh * s))]; };
  const natSize = el2 => [el2.naturalWidth || el2.videoWidth || el2.width || 0, el2.naturalHeight || el2.videoHeight || el2.height || 0];
  // the pixels of a picture (straight alpha RGBA) made right here — only when the background way below can't be used
  function natPixels(el2, maxW = 3840, maxH = 3840) {
    const [nw, nh] = natSize(el2);
    if (!nw || !nh) return null;
    const [w, h] = natFit(nw, nh, maxW, maxH);
    const c = natCanvas(w, h); c.ctx.clearRect(0, 0, w, h); c.ctx.drawImage(el2, 0, 0, w, h);
    return { w, h, px: new Uint8Array(c.ctx.getImageData(0, 0, w, h).data.buffer), how: 'here' };
  }
  // pictures for the engine without holding up this window (a big slide took 0.1–0.4 s here, the stream's sound and the buttons waited):
  // a worker reads the file, the browser decodes and scales it on its own threads, and the worker hands back the pixels. One at a time.
  const natPix = (() => {
    let wk = null, seq = 0, chain = Promise.resolve();
    const wait = new Map();
    const code = `const read = async d => {
        let bmp = d.bmp;
        if (!bmp) {
          let bl = d.blob;
          if (!bl) { const r = await fetch(d.url); if (!r.ok) throw new Error('read ' + r.status); bl = await r.blob(); }
          bmp = await createImageBitmap(bl, d.w && d.h ? { resizeWidth: d.w, resizeHeight: d.h, resizeQuality: 'high' } : {});
        }
        const c = new OffscreenCanvas(bmp.width, bmp.height), x = c.getContext('2d', { willReadFrequently: true });
        x.drawImage(bmp, 0, 0); bmp.close();
        return { w: c.width, h: c.height, data: x.getImageData(0, 0, c.width, c.height).data };
      };
      onmessage = e => { const d = e.data; read(d).then(r => postMessage({ id: d.id, w: r.w, h: r.h, buf: r.data.buffer }, [r.data.buffer]), err => postMessage({ id: d.id, err: String((err && err.message) || err) })); };`;
    const worker = () => {
      if (wk === null) {
        try {
          wk = new Worker(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));
          wk.onmessage = e => { const r = wait.get(e.data.id); if (r) { wait.delete(e.data.id); r(e.data); } };
          wk.onerror = () => { wk = false; for (const r of wait.values()) r({ err: 'the worker stopped' }); wait.clear(); };
        } catch (e) { wk = false; }
      }
      return wk;
    };
    const ask = (W, msg, tr) => new Promise(res => {
      const id = ++seq, t = setTimeout(() => { if (wait.delete(id)) res({ err: 'no answer in 8 s' }); }, 8000);
      wait.set(id, r => { clearTimeout(t); res(r); });
      W.postMessage(Object.assign({ id }, msg), tr || []);
    });
    async function one(el2, maxW, maxH) {
      const [nw, nh] = natSize(el2);
      if (!nw || !nh) return null;
      const [w, h] = natFit(nw, nh, maxW, maxH), W = worker();
      if (W && typeof createImageBitmap === 'function') {
        const url = el2.tagName === 'IMG' ? el2.currentSrc || el2.src : '', blob = pictureBlob.get(el2), same = w === nw && h === nh;
        // a picture from a file: everything off this window's thread
        if (blob || /^blob:/.test(url)) {
          const r = await ask(W, { blob, url, w: same ? 0 : w, h: same ? 0 : h });
          if (!r.err) return { w: r.w, h: r.h, px: new Uint8Array(r.buf), how: 'worker' };
        }
        // anything else (a drawn slide, the hold screen): a quick snapshot here, the slow part in the worker
        try {
          const bmp = await createImageBitmap(el2, w === nw && h === nh ? {} : { resizeWidth: w, resizeHeight: h, resizeQuality: 'high' });
          const r = await ask(W, { bmp }, [bmp]);
          if (!r.err) return { w: r.w, h: r.h, px: new Uint8Array(r.buf), how: 'snapshot' };
        } catch (e) { /* the old way below */ }
      }
      return natPixels(el2, maxW, maxH);
    }
    return (el2, maxW, maxH) => { const p = chain.then(() => one(el2, maxW, maxH)).catch(() => null); chain = p; return p; };
  })();
  // which version of a picture the engine has: a new picture element, or a drawn one (canvas) that was redrawn
  const natElId = (() => { const m = new WeakMap(); let n = 0; return el2 => { let v = m.get(el2); if (!v) { v = ++n; m.set(el2, v); } return v; }; })();
  const natVer = so => natElId(so.el) + (/^(IMG|VIDEO)$/.test(so.el.tagName || '') ? '' : ':' + (so.ver || 0));
  const natLoaded = el2 => el2.tagName === 'IMG' ? !!(el2.complete && el2.naturalWidth) : el2.tagName === 'VIDEO' ? el2.readyState >= 2 : !!(el2.width && el2.height);
  const natName = id => { const f = fileById(id), sh = f ? null : show.shots.find(x => x.main && x.main.source === id); return f ? f.name || id : sh ? sh.name || id : id; };
  const natHow = p => p.how === 'here' ? 'in this window' : p.how === 'snapshot' ? 'in the background (from a snapshot)' : 'in the background';
  // how far a shot zooms into this picture (more pixels kept for that, up to 2× the program size)
  function natZoom(id) {
    let z = 1;
    for (const sh of show.shots) {
      if (sh.main && sh.main.source === id) z = Math.max(z, (sh.main.frame && sh.main.frame.zoom) || 1);
      if (sh.pip && sh.pip.source === id) z = Math.max(z, (sh.pip.frame && sh.pip.frame.zoom) || 1);
    }
    return Math.min(2, z);
  }
  // a picture used as a shot. It is made in the background the first time (usually already while the shot sits in Preview);
  // false only while that first picture is still being made (a take waits for it, at most 1.5 s)
  function natStill(M, id, so, ahead) {
    const ver = natVer(so), now = performance.now();
    let st = M.stills.get(id);
    if (!st) { st = { ok: false }; M.stills.set(id, st); }
    const wait = () => st.ok || now - st.since > 1500;
    if (st.busy) return wait();                                           // being made
    if (st.ver === ver) return true;                                      // up to date
    if (ahead && st.ok && st.el === so.el) return true;                   // not on air: a drawn slide (the holding screen's clock) is brought up to date when it is
    if (st.ok && st.el === so.el && now - st.at < 1000) return true;      // a slide that redraws itself: at most once a second
    if (!natLoaded(so.el)) return true;
    st.busy = ver; st.since = now;
    const z = natZoom(id), el2 = so.el, alpha = !!el2.__see; // (the holding slide over a video: with its see-through parts)
    natPix(el2, natW() * z, natH() * z).then(p => {
      st.busy = null;
      if (NAT.M !== M || M.stills.get(id) !== st) return;
      st.ver = ver; st.el = el2; st.at = performance.now();
      if (!p) return; // nothing to show (it keeps what it had)
      S.nativeSend(alpha ? { cmd: 'still', id, w: p.w, h: p.h, alpha } : { cmd: 'still', id, w: p.w, h: p.h }, p.px);
      st.ok = true;
      natNote(M, 'still' + id, `picture “${natName(id)}” is in the native engine: ${p.w}×${p.h}, made ${natHow(p)} (${Math.round(st.at - now)} ms)`);
    });
    return st.ok;
  }
  // the pictures of every shot go to the engine ahead of time (in the background, one after another), so taking a slide is instant
  function natPrepare(M) {
    let n = 0;
    if (holdVid()) natSource(M, holdVid()); // (the holding slide's video: its first picture ready before it is taken)
    for (const sh of show.shots) {
      const g = window.LiveEngine.greenOf(sh);
      for (const src of [sh.main && sh.main.source, sh.pip && sh.pip.enabled && sh.pip.source, g && g.bg]) {
        const so = src && !camById(src) && engine.sources.get(src);
        if (so && so.el && so.kind === 'image' && n++ < 48) natStill(M, src, so, true);
      }
    }
  }
  // the graphics card's decoder that works on this PC (found for the encoders), for the engine's videos; '' = the engine tries
  const natVidHW = () => { const m = rt.pc && rt.pc.decode && rt.pc.decode.mode; return m === 'cuda-zc' || m === 'cuda' ? 'cuda' : m === 'd3d11va' ? m : ''; }; // (not DXVA2: see engine/video.go hwOrder)
  // the engine's name for one of this window's sources (sent to it the first time)
  function natSource(M, src) {
    if (!src) return null;
    if (/^#[0-9a-f]{6}$/i.test(src)) return src; // a plain colour
    if (camById(src)) return src;
    const f = fileById(src), m = f && rt.files.get(src);
    if (f && f.kind === 'video') {
      if (!m || !m.el) return null;
      if (M.videos.get(src) !== m.el) {
        M.videos.set(src, m.el);
        S.nativeSend({ cmd: 'video', id: src, path: f.path, name: f.name || '', loop: !!m.el.loop, hw: natVidHW() });
        if (f.color) S.nativeSend(Object.assign({ cmd: 'color', id: src }, f.color));
        const v = m.el, st = () => { if (NAT.M === M && M.videos.get(src) === v) S.nativeSend({ cmd: 'video-state', id: src, playing: !v.paused && !v.ended, t: v.currentTime, loop: !!v.loop, dur: v.duration || 0,
          free: src === holdVid() && !holdVidSound() && (getShot(engine.trans ? engine.trans.to : engine.programId) || {}).role === 'hold' }); };
        for (const ev of ['play', 'playing', 'pause', 'seeked', 'ended', 'lsloop']) v.addEventListener(ev, st);
        st();
      }
      return src;
    }
    const so = engine.sources.get(src);
    if (so && so.el && so.kind === 'image') return natStill(M, src, so) ? src : false; // false: being made, a moment
    return null;
  }
  function natBase(M, id) {
    const sh = id ? getShot(id) : null;
    if (!sh || !sh.main || !sh.main.source) return null;
    const src = natSource(M, sh.main.source);
    if (src === false) return false;
    if (!src) { natNote(M, 'src' + sh.id, `“${sh.name}”: its picture is not in the native engine yet`); return null; }
    const fr = sh.main.frame || {};
    const b = { key: sh.id, src, zoom: fr.zoom || 1, x: fr.x ?? 0.5, y: fr.y ?? 0.5 };
    const g = window.LiveEngine.greenOf(sh);
    if (g) {
      const bg = natSource(M, g.bg);
      if (bg === false) return false;
      if (!bg && g.bg) natNote(M, 'gbg' + sh.id, `“${sh.name}”: the green screen background is not in the native engine yet — black for now`);
      b.green = { cb: +g.cb.toFixed(4), cr: +g.cr.toFixed(4), sim: +g.sim.toFixed(4), smooth: +g.smooth.toFixed(4), spill: +g.spill.toFixed(4), bg: bg ? { src: bg } : null };
    }
    const u = !g && holdUnder(sh), us = u ? natSource(M, u.source) : null; // the holding slide over a video
    if (us) { const q = window.LiveEngine.underFrame(u, true, engine.W, engine.H); b.under = { src: us, zoom: +q.zoom.toFixed(4), x: +q.x.toFixed(4), y: +q.y.toFixed(4), rect: u.rect }; }
    const mr = window.LiveEngine.mainRect(sh, engine.W, engine.H); // the picture made smaller and placed anywhere
    if (mr) {
      const P = sh.main.place, bg = natSource(M, P.bg || '#000000');
      if (bg === false) return false;
      if (!bg && P.bg) natNote(M, 'mbg' + sh.id, `“${sh.name}”: the background around the picture is not in the native engine yet — black for now`);
      b.place = { rect: mr.map(v => +v.toFixed(4)), border: !!P.border, bg: bg ? { src: bg } : null };
    }
    const p = sh.pip;
    if (p && p.enabled && p.source) {
      const ps = natSource(M, p.source);
      if (ps === false) return false;
      if (ps) {
        const r = window.LiveEngine.pipRect(p, engine.W, engine.H), pf = p.frame || {};
        b.pip = { key: sh.id + ':p', src: ps, zoom: pf.zoom || 1, x: pf.x ?? 0.5, y: pf.y ?? 0.5, rect: r.map(v => +v.toFixed(4)), border: p.border !== false };
      } else natNote(M, 'pip' + sh.id, `“${sh.name}”: the small picture is not in the native engine yet`);
    }
    return b;
  }
  // the rows a caption covers, worked out from its layout (no drawing, no reading back): its box with room for the animations
  const natMeasure = (() => { let c = null; return () => c || (c = document.createElement('canvas').getContext('2d')); })();
  function natBand(M, L) {
    const key = (L.key || '') + '|' + (rt.imgVer || 0); // (a logo that loaded since makes the band taller / wider)
    if (M.bands.has(key)) return M.bands.get(key);
    const H = engine.H, lay = L.data ? window.LiveEngine.labelLayout(natMeasure(), engine.W, H, L.data) : null;
    let band = null;
    if (lay && lay.block) {
      // (the layout's block already has 40 px of room around the caption's box)
      // (centred captions that slide in come up from below: room for that too)
      const a = (lay.D && lay.D.anim) || 'fade', up = lay.align === 'c' ? Math.ceil((a === 'stagger' ? 0.07 : a === 'slide' ? 0.042 : 0) * H) : 0;
      const m = Math.round(H * 0.015), t = Math.max(0, Math.floor(lay.block.y) - m) & ~1, e = Math.min(H, Math.ceil(lay.block.y + lay.block.h) + m + up);
      if (e - t >= 2) band = { y: t, h: Math.min(H - t, e - t + 1) & ~1 };
    }
    M.bands.set(key, band);
    return band;
  }
  // captions for the engine are drawn again on a canvas of just that band, kept in memory (reading the window's own caption canvas
  // back from the graphics card made the window wait at every step, and made Chrome move that canvas off the graphics card)
  const natLabelCanvas = (() => { let c = null; return (w, h) => { if (!c) { const cv = document.createElement('canvas'); c = { cv, ctx: cv.getContext('2d', { willReadFrequently: true }) }; } if (c.cv.width !== w || c.cv.height !== h) { c.cv.width = w; c.cv.height = h; } return c; }; })();
  // every frame of this window: tell the engine what changed
  function natFrame(now) {
    const M = NAT.M;
    if (!NAT.ready || !M) return;
    const W = natW(), H = natH();
    // program
    // (a picture that is still being made for the engine holds the take back a moment: natBase gives false)
    const tr = engine.trans;
    if (tr && tr !== M.trans) {
      const b = natBase(M, tr.to);
      if (b !== false) {
        M.trans = tr;
        S.nativeSend({ cmd: 'program', base: b, ms: Math.max(1, tr.dur - (now - tr.start)) });
        M.pid = tr.to; M.sig = JSON.stringify(b);
      }
    } else if (!tr) {
      M.trans = null;
      const b = natBase(M, engine.programId), sig = JSON.stringify(b);
      if (b !== false && (engine.programId !== M.pid || sig !== M.sig)) { S.nativeSend({ cmd: 'program', base: b, ms: 0 }); M.pid = engine.programId; M.sig = sig; }
    }
    if (!(M.tick = ((M.tick || 0) + 1) % 20)) natPrepare(M); // a few times a second
    if (engine.black !== M.black) { M.black = engine.black; S.nativeSend({ cmd: 'black', on: engine.black.to === 1, ms: engine.black.dur }); }
    // graphics: web pages (pictures come from the page itself) and pictures (sent once)
    let k = 0; const seen = new Set();
    for (const [id, w] of engine.webs) {
      k++; seen.add(id);
      const d = w.data || {}, r = d.rect || [0, 0, 1, 1], kc = d.key && d.key.on ? hexRGB(d.key.color) : null;
      const cfg = { x: Math.round(r[0] * W), y: Math.round(r[1] * H), w: Math.round(r[2] * W), h: Math.round(r[3] * H), z: 10 + k, opacity: d.opacity ?? 1, fadeMs: d.air === undefined ? d.fadeMs ?? 400 : 400,
        key: kc ? { on: true, r: kc[0] / 255, g: kc[1] / 255, b: kc[2] / 255, tol: d.key.tol ?? 0.15 } : { on: false }, visible: d.air === undefined ? w.target > 0 : d.air };      // (air: SoftProjector's words — which of their pictures is up, main.js knows)
      const sig = JSON.stringify(cfg), prev = M.webs.get(id) || {};
      const so = engine.sources.get(d.src || id);
      if (so && so.kind === 'raw') { if (prev.sig !== sig) { S.nativeWeb(id, cfg); M.webs.set(id, { sig, raw: true }); } continue; }
      if (!so || !so.el || !natLoaded(so.el)) continue; // not loaded yet
      // a picture: made in the background as soon as it is loaded (not when it is first switched on), sent once
      const pver = (d.src || id) + ':' + natVer(so), cur = prev.raw ? {} : prev;
      cur.cfg = cfg; M.webs.set(id, cur);
      if (cur.pver !== pver && cur.busy !== pver) {
        cur.busy = pver;
        const t0 = performance.now();
        natPix(so.el, W, H).then(p => {
          if (NAT.M !== M || M.webs.get(id) !== cur || cur.busy !== pver) return;
          cur.busy = null; cur.pver = pver;
          if (!p) return;
          S.nativeSend(Object.assign({ cmd: 'overlay', id: 'pic:' + id, sw: p.w, sh: p.h, premult: false }, cur.cfg), p.px);
          cur.sig = JSON.stringify(cur.cfg); cur.sent = true;
          const x = show.pics.find(q => q.id === id);
          natNote(M, 'pic' + id, `graphic “${(x && x.name) || natName(d.src || id)}” is in the native engine: ${p.w}×${p.h}, made ${natHow(p)} (${Math.round(performance.now() - t0)} ms)`);
        });
      }
      if (cur.sent && cur.sig !== sig) { S.nativeSend(Object.assign({ cmd: 'overlay-set', id: 'pic:' + id }, cfg)); cur.sig = sig; }
    }
    for (const [id, v] of M.webs) if (!seen.has(id)) { M.webs.delete(id); if (v.raw) S.nativeWeb(id, null); else S.nativeSend({ cmd: 'overlay-remove', id: 'pic:' + id }); }
    // captions: every step of their animation (about 30 a second), then nothing while they stay up
    let li = 0;
    for (const [id, L] of engine.labels) {
      li++;
      const state = L.alpha > 0 && L.data && L.shown ? L.shown + '|' + L.key + '|' + (rt.imgVer || 0) : null, prev = M.labels.get(id);
      if (state === (prev ? prev.state : null)) continue;
      if (!state) { S.nativeSend({ cmd: 'overlay-remove', id: 'lbl:' + id }); M.labels.delete(id); continue; }
      if (!L.shown.startsWith('full') && prev && now - prev.at < 30) continue;
      const band = natBand(M, L);
      if (!band || band.h < 2) continue;
      const c = natLabelCanvas(engine.W, band.h), full = L.shown.startsWith('full');
      window.LiveEngine.drawLabel(c.ctx, engine.W, engine.H, L.data, full ? 1 : +L.shown.slice(1), !full && L.shown[0] === 'o', band.y);
      const px = c.ctx.getImageData(0, 0, engine.W, band.h).data, k = H / engine.H; // (drawn at ≤1080p; 4K / 1440p: scaled up by the engine)
      S.nativeSend({ cmd: 'overlay', id: 'lbl:' + id, z: 1000 + li, sw: engine.W, sh: band.h, x: 0, y: Math.round(band.y * k) & ~1, w: W, h: Math.round(band.h * k) & ~1, premult: false, alpha: 1, fadeMs: 0 }, new Uint8Array(px.buffer));
      M.labels.set(id, { state, at: now });
    }
    for (const [id] of M.labels) if (!engine.labels.has(id)) { S.nativeSend({ cmd: 'overlay-remove', id: 'lbl:' + id }); M.labels.delete(id); }
    natTicker(M, now);
  }
  /* the ticker in the native engine: the bar is a picture like the others; the text is one strip the engine moves itself
     (“ticker” in engine/scroll.go) — this window only sends it again when the text or its look changes */
  function natTicker(M, now) {
    const T = engine.ticker, st = M.tk || (M.tk = {});
    const on = !!(T && T.data && T.target > 0);
    if (!T || !T.data) { if (st.sent) { S.nativeSend({ cmd: 'overlay-remove', id: 'tk:bar' }); S.nativeSend({ cmd: 'overlay-remove', id: 'tk:text' }); M.tk = {}; } return; }
    if (!on && !st.sent) return; // never on air yet: nothing to send
    const LE = window.LiveEngine, W = natW(), H = natH(), d = T.data, g = LE.tickerGeom(W, H, d);
    const fadeMs = d.fadeMs ?? 400;
    let restart = (T.restarts || 0) !== st.restarts;
    const stripKey = [W, H, g.h, g.font, g.look.fg, LE.tickerText(d), d.sep, d.repeat].join('|');
    const barKey = [g.x, g.y, g.w, g.h, g.lw, g.lfont, d.label, JSON.stringify(g.look)].join('|');
    const speed = LE.tickerSpeed(d, H), loops = LE.tickerLoops(d);
    if (stripKey !== st.stripKey) {
      const S2 = LE.tickerStrip(d, g);
      if (!S2) { if (st.sent) S.nativeSend({ cmd: 'ticker-set', id: 'tk:text', visible: false }); }
      else {
        const px = S2.canvas.getContext('2d').getImageData(0, 0, S2.w, g.h).data;
        S.nativeSend({ cmd: 'ticker', id: 'tk:text', sw: S2.w, sh: g.h, y: g.y, cx0: g.tx0, cx1: g.tx1, speed, loops, z: 901, fadeMs, visible: on, restart }, new Uint8Array(px.buffer));
        st.sentAt = now;
      }
      if (S2) { st.restarts = T.restarts || 0; st.on = on; restart = false; } // (said in the strip's own message)
      st.stripKey = stripKey; st.speed = speed; st.loops = loops; st.geo = [g.y, g.tx0, g.tx1].join(',');
    }
    if (barKey !== st.barKey && (on !== st.barOn || !st.barAt || now - st.barAt > 40)) { // (dragged: at most 25 times a second)
      const c = document.createElement('canvas'); c.width = g.w; c.height = g.h;
      LE.drawTickerBar(c.getContext('2d'), g, d);
      const px = c.getContext('2d').getImageData(0, 0, g.w, g.h).data;
      S.nativeSend({ cmd: 'overlay', id: 'tk:bar', sw: g.w, sh: g.h, x: g.x, y: g.y, w: g.w, h: g.h, z: 900, premult: false, fadeMs, visible: on }, new Uint8Array(px.buffer));
      st.barKey = barKey; st.barAt = now; st.barOn = on;
    }
    const geo = [g.y, g.tx0, g.tx1].join(','), set = {};
    if (geo !== st.geo) { Object.assign(set, { y: g.y, cx0: g.tx0, cx1: g.tx1 }); st.geo = geo; }
    if (speed !== st.speed) { set.speed = speed; st.speed = speed; }
    if (loops !== st.loops) { set.loops = loops; st.loops = loops; }
    if (on !== st.on || restart) { Object.assign(set, { visible: on, fadeMs, restart }); st.on = on; st.restarts = T.restarts || 0; }
    if (Object.keys(set).length) S.nativeSend(Object.assign({ cmd: 'ticker-set', id: 'tk:text' }, set));
    if (on !== st.barOn) { S.nativeSend({ cmd: 'overlay-set', id: 'tk:bar', visible: on, fadeMs }); st.barOn = on; }
    st.sent = true;
  }

  /* ================= files (intro / ending / clips / images) ================= */
  // the bytes behind a picture, so the native engine's pictures can be decoded off this window's thread (natPix)
  const mediaBlobs = new Map(), pictureBlob = new WeakMap();
  const keepBlob = (img, url) => { const bl = mediaBlobs.get(url); if (bl) pictureBlob.set(img, bl); return img; };
  const freeURL = url => { mediaBlobs.delete(url); URL.revokeObjectURL(url); };
  async function urlForFile(f) {
    if (S.readMedia) {
      const bytes = await S.readMedia(f.path);
      const ext = (f.path.split('.').pop() || '').toLowerCase();
      const types = { mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mkv: 'video/x-matroska', mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', flac: 'audio/flac', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', jfif: 'image/jpeg', bmp: 'image/bmp', avif: 'image/avif', webp: 'image/webp', gif: 'image/gif' };
      const bl = new Blob([bytes], { type: types[ext] || '' }), u = URL.createObjectURL(bl);
      mediaBlobs.set(u, bl);
      return u;
    }
    return S.mediaURL(f.path);
  }
  function unloadFile(id) {
    const m = rt.files.get(id);
    if (m && m.el) { try { m.el.pause(); } catch (e) { /* */ } m.el.remove(); if (m.url && m.url.startsWith('blob:') && S.isApp) freeURL(m.url); }
    mixer.detachMedia(id);
    engine.removeSource(id);
    rt.files.delete(id);
  }
  async function loadFile(f) {
    unloadFile(f.id);
    rt.files.set(f.id, { ok: false, text: 'Loading…' });
    let v = null;
    try {
      const url = f.kind === 'deck' ? null : await urlForFile(f);
      if (f.kind === 'deck') {
        const n = deckCount(f);
        if (!n) throw new Error('no slides');
        const D = deckState(f);
        D.page = clamp(D.page || 0, 0, n - 1);
        const img = await deckImage(f, D.page);
        engine.setSource(f.id, img, 'image');
        rt.files.set(f.id, { ok: true, el: img, url: null, text: deckText(f) });
        deckPreload(f);
        if (f.auto && f.auto.on) deckAutoRun(f);
      } else if (f.kind === 'image') {
        const img = new Image(); img.src = url; await img.decode(); keepBlob(img, url);
        engine.setSource(f.id, img, 'image');
        rt.files.set(f.id, { ok: true, el: img, url, text: `${img.naturalWidth}×${img.naturalHeight}` });
        labelPicLoaded(f.id);
      } else if (f.kind === 'audio') {
        // music: sound only, played under a shot (no picture)
        v = el('audio', { preload: 'auto' });
        v.src = url; v.loop = !!f.loop;
        $('#sourceBin').append(v);
        await new Promise((res, rej) => {
          v.addEventListener('loadedmetadata', res, { once: true });
          v.addEventListener('error', () => { const err = new Error('This music file can\'t be played directly.'); err.unsupported = true; rej(err); }, { once: true });
        });
        v.pause(); v.currentTime = 0;
        mixer.attachMedia(f.id, v);
        v.addEventListener('ended', () => onMediaEnded(f.id));
        rt.files.set(f.id, { ok: true, el: v, url, text: `♪ music · ${fmtShort(v.duration)}`, duration: v.duration });
      } else {
        v = el('video', { playsinline: true, preload: 'auto' });
        v.src = url; v.loop = !!f.loop;
        $('#sourceBin').append(v);
        await new Promise((res, rej) => {
          v.addEventListener('loadeddata', res, { once: true });
          v.addEventListener('error', () => { const err = new Error('This video format can\'t be played directly.'); err.unsupported = !!(v.error && v.error.code >= 3); rej(err); }, { once: true });
        });
        if (!v.videoWidth) { const err = new Error('The picture in this video can\'t be played directly (only sound).'); err.unsupported = true; throw err; }
        v.pause(); v.currentTime = 0;
        engine.setSource(f.id, v, 'video');
        engine.setColor(f.id, f.color);
        mixer.attachMedia(f.id, v);
        v.addEventListener('ended', () => onMediaEnded(f.id));
        rt.files.set(f.id, { ok: true, el: v, url, text: `${v.videoWidth}×${v.videoHeight} · ${fmtShort(v.duration)}`, duration: v.duration, aspect: v.videoWidth / v.videoHeight });
      }
    } catch (e) {
      if (v) { v.removeAttribute('src'); v.remove(); }
      // the file is not where it was (moved, renamed, deleted, a USB stick taken out): said plainly, with “Find the file…”
      if (S.isApp && f.kind !== 'deck' && f.path && S.filesExist) {
        const there = await S.filesExist([f.path]).catch(() => null);
        if (there && there[0] === false) { rt.files.set(f.id, { ok: false, gone: true, text: `The file is no longer there (moved, renamed or deleted): ${f.path}` }); logEvent('FILES', `${f.name}: not found: ${f.path}`); refresh('inputs'); refresh('media'); return; }
      }
      // not playable as it is (ProRes, ALAC, PCM in MOV …): converted once, by itself
      if (e.unsupported && S.convertMedia && !f.autoConverted) { f.autoConverted = true; convertFile(f); return; }
      if (f.kind === 'deck' && f.doc && S.importDoc && !rt.deckRemade.has(f.id)) { rt.deckRemade.add(f.id); reimportDeck(f); return; }
      if (e.unsupported) rt.files.set(f.id, { ok: false, unsupported: true, text: `${e.message} Click “Convert to MP4”.` });
      else rt.files.set(f.id, { ok: false, text: S.isApp ? `Missing or unreadable: ${e.message}` : 'Re-add this file (browser mode)' });
    }
    if (SV().hold.bgFile === f.id) { drawHold(); if (f.kind === 'video' && engine.programId === 'shot_hold') refreshOnAir(getShot('shot_hold')); }
    refresh('inputs'); refresh('media');
    if (show.pics.some(p2 => p2.fileId === f.id)) { refreshWebs(); refresh('labels'); }
  }
  // the file was moved or renamed: show where it is now (everything that uses it stays as it was)
  async function findFile(f) {
    const p = ((await S.pickMedia()) || [])[0]; if (!p) return;
    const kind = p.kind || '';
    if (kind && kind !== f.kind) { toast(f.kind === 'audio' ? 'That is not a music file (MP3, WAV, M4A).' : f.kind === 'video' ? 'That file is not a video.' : 'That file is not a picture. Use JPG or PNG.', 'error'); return; }
    f.path = p.path; delete f.orig; delete f.autoConverted; changed();
    logEvent('FILES', `${f.name}: found again: ${p.path}`);
    if (p.convert && S.convertMedia) { f.autoConverted = true; await convertFile(f); } else await loadFile(f);
    refreshAll();
  }
  async function addFiles() {
    const picked = await S.pickMedia();
    const added = [];
    for (const p of picked || []) {
      const kind = p.kind || (/\.(png|jpe?g|jfif|webp|gif|bmp|avif)$/i.test(p.name) ? 'image' : /\.(mp3|wav|m4a|aac|ogg|oga|opus|flac|wma)$/i.test(p.name) ? 'audio' : 'video');
      if (kind === 'doc' || kind === 'text') { const d = await addDeck(p); if (d) added.push(d); continue; }
      const f = { id: uid('file'), name: p.name.replace(/\.[^.]+$/, ''), path: p.path, kind, loop: false, color: clone(NEUTRAL) };
      show.files.push(f); added.push(f);
      logEvent('FILES', `added ${p.name} (${kind}${p.convert ? ', converting' : ''})`);
      if (p.convert && S.convertMedia) { f.autoConverted = true; refreshAll(); await convertFile(f); } else await loadFile(f);
    }
    if (added.length) { changed(); refreshAll(); }
    return added;
  }
  /* ---------- slides: PDF / PowerPoint pages (pictures made by the app) or text slides drawn here. One file =
     one deck; the shot shows its current slide; ◀ ▶, PageUp / PageDown (presentation clickers) step through it. */
  const deckCount = f => (f.pages || f.textPages || []).length;
  const deckState = f => { let D = rt.decks.get(f.id); if (!D) { D = { page: 0, cache: new Map() }; rt.decks.set(f.id, D); } return D; };
  rt.decks = new Map(); rt.deckRemade = new Set();
  const deckKind = f => f.textPages ? 'Text' : f.folder ? 'Pictures' : /\.pdf$/i.test(f.doc || '') ? 'PDF' : /\.(odp)$/i.test(f.doc || '') ? 'Slides' : /\.(pptx?|pptm|pps[xm]?|pot[xm]?)$/i.test(f.doc || '') ? 'PowerPoint' : 'Pictures';
  const deckText = f => `${deckKind(f)} · slide ${deckState(f).page + 1} of ${deckCount(f)}`;
  // a slide as a 1920×1080 picture: pages of another shape get black bars, so nothing is stretched
  async function deckImage(f, i) {
    const D = deckState(f);
    if (D.cache.has(i)) return D.cache.get(i);
    let src;
    if (f.textPages) src = textSlide(f.textPages[i]);
    else {
      const url = await urlForFile({ path: f.pages[i] });
      const img = new Image(); img.src = url; await img.decode(); keepBlob(img, url);
      if (Math.abs(img.naturalWidth / img.naturalHeight - 16 / 9) < 0.02) src = img;
      else {
        const c = document.createElement('canvas'); c.width = 1920; c.height = 1080;
        const g = c.getContext('2d'), k = Math.min(1920 / img.naturalWidth, 1080 / img.naturalHeight), w = img.naturalWidth * k, h = img.naturalHeight * k;
        g.fillStyle = '#000'; g.fillRect(0, 0, 1920, 1080); g.drawImage(img, (1920 - w) / 2, (1080 - h) / 2, w, h);
        src = c;
      }
      if (url && url.startsWith('blob:')) freeURL(url);
    }
    D.cache.set(i, src);
    // keep a few slides around the current one, no more
    for (const k of [...D.cache.keys()]) if (Math.abs(k - D.page) > 3) D.cache.delete(k);
    return src;
  }
  // text slide: white words on the dark background, as large as fits
  function textSlide(text) {
    const W = 1920, H = 1080, c = document.createElement('canvas'); c.width = W; c.height = H;
    const g = c.getContext('2d');
    const bg = g.createLinearGradient(0, 0, W, H); bg.addColorStop(0, '#0b1023'); bg.addColorStop(1, '#1a1f3d');
    g.fillStyle = bg; g.fillRect(0, 0, W, H);
    const maxW = W * 0.86, maxH = H * 0.8, paras = String(text || '').split('\n');
    const wrap = size => {
      g.font = `600 ${size}px Inter, "Segoe UI", sans-serif`;
      const out = [];
      for (const p of paras) {
        const words = p.split(/(\s+)/); let line = '';
        for (const w of words) { const t = line + w; if (line && g.measureText(t.trimEnd()).width > maxW) { out.push(line.trimEnd()); line = w.trimStart(); } else line = t; }
        out.push(line.trimEnd());
      }
      return out;
    };
    let size = 112, lines = wrap(size);
    while (size > 26 && (lines.length * size * 1.28 > maxH || lines.some(l => g.measureText(l).width > maxW))) { size -= 4; lines = wrap(size); }
    g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.shadowColor = 'rgba(0,0,0,.45)'; g.shadowBlur = size * 0.12;
    const lh = size * 1.28, y0 = H / 2 - (lines.length - 1) * lh / 2;
    lines.forEach((l, i) => g.fillText(l, W / 2, y0 + i * lh));
    return c;
  }
  function deckPreload(f) { const D = deckState(f); for (const i of [D.page + 1, D.page - 1]) if (i >= 0 && i < deckCount(f)) deckImage(f, i).catch(() => {}); }
  async function deckGo(f, i, auto) {
    const n = deckCount(f); if (!n) return;
    const D = deckState(f); i = clamp(i, 0, n - 1);
    if (f.auto && f.auto.on) deckAutoRun(f); // (stepped — by hand or by the show — the next step waits the full time)
    if (i === D.page && rt.files.get(f.id) && rt.files.get(f.id).ok) return;
    D.page = i; rt.lastDeck = f.id;
    try {
      const img = await deckImage(f, i);
      if (D.page !== i) return; // stepped on meanwhile
      if (!engine.swapImage(f.id, img)) engine.setSource(f.id, img, 'image');
      rt.files.set(f.id, { ok: true, el: img, text: deckText(f) });
      document.querySelectorAll(`[data-file-status="${f.id}"]`).forEach(n => { n.textContent = T(deckText(f)); });
      document.querySelectorAll(`[data-deck-page="${f.id}"]`).forEach(n => { if (document.activeElement !== n) n.value = i + 1; });
      document.querySelectorAll(`[data-deck-tile="${f.id}"]`).forEach(n => { n.textContent = `${i + 1}/${n.dataset.total}`; });
      deckPreload(f);
    } catch (e) { toast(`Slide ${i + 1}: ${e.message}`, 'error'); }
  }
  // the deck the clicker drives: the one on air, otherwise the one in Preview, otherwise the last one used
  function deckNow() {
    const deckOf = id => { const sh = getShot(id); if (!sh) return null; for (const s of [sh.main && sh.main.source, sh.pip && sh.pip.enabled ? sh.pip.source : null]) { const f = fileById(s); if (f && f.kind === 'deck') return f; } return null; };
    const f = deckOf(engine.programId) || deckOf(rt.previewId) || fileById(rt.lastDeck);
    return f && f.kind === 'deck' ? f : null;
  }
  function deckStep(d) {
    const f = deckNow();
    if (!f) { toast('No slides on air or in Preview.', ''); return; }
    deckGo(f, deckState(f).page + d);
  }
  /* slide show (Dec 2026): the slides step on by themselves every few seconds, round and round or stopping at the
     last one. A slide stepped by hand (◀ ▶, clicker, Stream Deck) gets the full time again. */
  const AUTO_SECS = [2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 30, 45, 60];
  const deckAuto = f => f.auto || (f.auto = { on: false, sec: 6, loop: true });
  const deckTimers = new Map();
  function deckAutoRun(f) {
    clearTimeout(deckTimers.get(f.id)); deckTimers.delete(f.id);
    const A = f.auto;
    if (!A || !A.on || !fileById(f.id)) return;
    deckTimers.set(f.id, setTimeout(() => {
      deckTimers.delete(f.id);
      if (!fileById(f.id) || !f.auto || !f.auto.on) return;
      const n = deckCount(f), D = deckState(f);
      if (D.page < n - 1) deckGo(f, D.page + 1, true);
      else if (A.loop && n > 1) deckGo(f, 0, true);
      else { deckSlideshow(f, false); }
    }, clamp(+A.sec || 6, 1, 600) * 1000));
  }
  function deckSlideshow(f, on) {
    const A = deckAuto(f);
    A.on = typeof on === 'boolean' ? on : !A.on;
    logEvent('FILES', `${f.name}: slide show ${A.on ? `on · every ${A.sec} s${A.loop ? ' · round and round' : ''}` : 'off'}`);
    changed(); deckAutoRun(f); refresh('inputs'); refresh('media'); refresh('shots');
  }
  function deckControls(f) {
    const n = deckCount(f), D = deckState(f);
    return el('div', { class: 'row wrap', style: 'margin-top:5px;gap:6px;align-items:center' },
      el('button', { class: 'btn small', title: 'Previous slide (Page Up)', onclick: () => deckGo(f, deckState(f).page - 1) }, '◀'),
      el('input', { type: 'number', min: 1, max: n, value: D.page + 1, style: 'width:64px', dataset: { deckPage: f.id }, onchange: e => deckGo(f, (+e.target.value || 1) - 1) }),
      el('span', { class: 'muted' }, `/ ${n}`),
      el('button', { class: 'btn small', title: 'Next slide (Page Down)', onclick: () => deckGo(f, deckState(f).page + 1) }, '▶'),
      n > 1 ? deckAutoRow(f) : null);
  }
  function deckAutoRow(f) {
    const A = deckAuto(f);
    return el('div', { class: 'row wrap', style: 'gap:6px;align-items:center;flex-basis:100%;margin-top:4px' },
      el('button', { class: 'btn small deck-auto' + (A.on ? ' on' : ''), title: A.on ? 'The slides step on by themselves — click to stop' : 'Step through the slides by themselves', onclick: () => deckSlideshow(f) }, A.on ? '■ Stop slide show' : '▶ Slide show'),
      el('span', { class: 'muted' }, 'every'),
      select(AUTO_SECS.map(v => [String(v), `${v} s`]), String(A.sec), v => { A.sec = +v; changed(); deckAutoRun(f); logEvent('FILES', `${f.name}: slide show every ${A.sec} s`); }),
      check(' Round and round', A.loop !== false, v => { A.loop = v; changed(); }));
  }
  // PDF / PowerPoint / text → a deck
  async function addDeck(p) {
    if (!S.importDoc) { toast('Slides need the installed app.', 'error'); return null; }
    const f = { id: uid('file'), name: p.folder ? p.name : p.name.replace(/\.[^.]+$/, ''), path: p.path, doc: p.path, kind: 'deck', loop: false, color: clone(NEUTRAL) };
    if (p.folder) f.folder = true;
    show.files.push(f); rt.files.set(f.id, { ok: false, text: 'Opening…' }); refreshAll();
    logEvent('FILES', `added ${p.name} (slides${p.folder ? ' from a folder' : ''})`);
    const r = await importInto(f);
    if (!r) { show.files = show.files.filter(x => x !== f); rt.files.delete(f.id); refreshAll(); return null; }
    changed(); await loadFile(f);
    return f;
  }
  // a folder of pictures → slide show(s): one folder, or every presentation folder inside the one chosen
  async function addFolderDecks() {
    if (!S.folderDecks) { toast('Slides need the installed app.', 'error'); return; }
    const r = await S.folderDecks();
    if (!r) return;
    if (!r.decks.length) { toast('There are no pictures in this folder (or in the folders inside it).', 'error'); return; }
    const have = new Set(show.files.filter(f => f.kind === 'deck').map(f => f.doc));
    const todo = r.decks.filter(d => !have.has(d.path));
    if (!todo.length) { toast(r.decks.length === 1 ? 'This slide show is already here.' : 'These slide shows are already here.'); return; }
    let n = 0;
    for (const d of todo) { if (await addDeck({ name: d.name, path: d.path, folder: true })) n++; }
    if (n) toast(n === 1 ? `Slide show added: ${todo[0].name} — PageUp / PageDown to step through.` : `${n} slide shows added.`);
  }
  async function importInto(f) {
    const r = await S.importDoc(f.doc, d => {
      const t = `Opening ${d.stage || ''}… ${d.percent || 0}%`.replace(' …', '…');
      rt.files.set(f.id, { ok: false, text: t });
      document.querySelectorAll(`[data-file-status="${f.id}"]`).forEach(n => { n.textContent = T(t); });
    }).catch(e => ({ error: e.message }));
    if (!r || r.error) { toast(`${f.name}: ${r ? r.error : 'could not be opened'}`, 'error'); logEvent('FILES', `${f.name}: ${r ? r.error : 'failed'}`); return null; }
    if (r.pages) { f.pages = r.pages; delete f.textPages; } else { f.textPages = r.text; delete f.pages; }
    if (r.slideshow && !f.auto) f.auto = { on: false, sec: AUTO_SECS.reduce((a, b) => Math.abs(b - (+r.slideshow.interval || 6)) < Math.abs(a - (+r.slideshow.interval || 6)) ? b : a), loop: r.slideshow.loop !== false };
    rt.decks.delete(f.id);
    logEvent('FILES', `${f.name}: ${deckCount(f)} slides${r.reused ? ' (made before)' : ''}`);
    return r;
  }
  // the slide pictures were removed (another computer, cleaned up): made again from the document
  async function reimportDeck(f) {
    rt.files.set(f.id, { ok: false, text: 'Opening…' }); refresh('inputs');
    if (await importInto(f)) { changed(); await loadFile(f); } else { rt.files.set(f.id, { ok: false, text: 'The slides could not be made again — is the document still there?' }); refresh('inputs'); }
  }
  /* a video as the background of the holding slide (Dec 2026): it plays round and round behind the slide, which is then
     drawn with see-through parts (drawHold). holdVid(): its file when it can be shown, else '' (the slide's colours) */
  const holdVid = () => { const id = SV().hold.bgFile, f = id && fileById(id), m = f && f.kind === 'video' && rt.files.get(id); return m && m.ok && m.el ? id : ''; };
  const holdVidSound = () => !!(SV().hold.bgSound && holdVid());
  function holdUnder(sh) {
    const id = sh && sh.role === 'hold' ? holdVid() : ''; if (!id) return null;
    const h = SV().hold;
    return { source: id, rect: h.bgStyle === 'side' ? [0.3, 0, 0.7, 1] : [0, 0, 1, 1], zoom: h.zoom || 1, x: h.focusX ?? 0.5, y: h.focusY ?? 0.5, aspect: rt.files.get(id).aspect || 16 / 9 };
  }
  engine.underOf = holdUnder;
  // the files a shot plays: its video(s) and the music under it
  const mediaOf = shot => shot ? [shot.main && shot.main.source, shot.pip && shot.pip.enabled ? shot.pip.source : null, shot.music || null, shot.role === 'hold' ? holdVid() || null : null]
    .filter(id => id && ['video', 'audio'].includes((fileById(id) || {}).kind)) : [];

  /* sound follows the shot: what the stream hears while a shot is live.
     auto = a video plays with only its own sound, everything else uses the cameras / sound desk */
  const SOUND_MODES = [['auto', 'Automatic — videos & music: their own sound · everything else: sound desk'], ['video', 'Only the video / music'], ['live', 'Only the sound desk / cameras'], ['both', 'Both together']];
  function soundMode(sh) {
    // the holding slide: its music (if any), and the sound desk only when it is not muted
    if (sh && sh.role === 'hold') return SV().hold.mute !== false ? 'video' : sh.music || holdVidSound() ? 'both' : 'live';
    const m = (sh && sh.sound) || 'auto';
    if (m !== 'auto') return m;
    const main = sh && sh.main && sh.main.source;
    if (main && (fileById(main) || {}).kind === 'video') return 'video';
    if (sh.music && (fileById(sh.music) || {}).kind === 'audio') return 'video'; // a slide with music: just the music
    return mediaOf(sh).length ? 'both' : 'live'; // a video picture-in-picture over a camera keeps both
  }
  const liveInputsOn = sh => !!sh && soundMode(sh) !== 'video';
  const videoSoundOn = sh => !!sh && soundMode(sh) !== 'live';
  /* each shot's own mix: volume of its music, its video sound and the sound desk (dB; −40 = off) */
  const holdMuted = sh => !!sh && sh.role === 'hold' && SV().hold.mute !== false;
  const holdMusicOk = () => { const id = SV().hold.musicId; return !!(id && rt.files.get(id) && rt.files.get(id).ok); };
  const dbGain = db => db <= -40 ? 0 : Math.pow(10, db / 20);
  const mixOf = sh => Object.assign({ music: 0, video: 0, live: 0 }, sh && sh.mix);
  const mediaLevel = (sh, id) => sh && sh.role === 'hold' && id === holdVid() && !holdVidSound() ? 0 : videoSoundOn(sh) ? dbGain((fileById(id) || {}).kind === 'audio' ? mixOf(sh).music : mixOf(sh).video) : 0;
  const liveLevel = sh => liveInputsOn(sh) && !holdMuted(sh) ? dbGain(mixOf(sh).live) : 0;
  const loopFor = (sh, id) => sh.role === 'hold' && id === holdVid() ? true : sh.role === 'hold' ? SV().hold.musicLoop !== false
    : sh.role === 'close' ? !!(SV().end.mode === 'slide' && SV().end.musicLoop && id === sh.music)
    : !!(fileById(id) || {}).loop && !sh.role;
  // apply a shot's mix straight away if it is on air (after its sliders or music were changed)
  function refreshOnAir(sh) {
    if (sh && engine.programId === sh.id && !engine.inTransition) {
      const want = mediaOf(sh);
      for (const id of want) { const f = rt.files.get(id); if (f && f.el && f.el.paused) { f.el.loop = loopFor(sh, id); f.el.currentTime = 0; f.el.play().catch(() => {}); } }
      for (const [id, f] of rt.files) if (f.el && (f.el.tagName === 'AUDIO' || f.el.tagName === 'VIDEO') && !want.includes(id) && !f.el.paused && !f.cued && !f.pvManual) { mixer.setMediaLevel(id, 0, 150); setTimeout(() => { if (!mediaOf(getShot(engine.programId)).includes(id)) f.el.pause(); }, 200); }
      audioGate(150, sh.id);
      for (const id of want) mixer.setMediaLevel(id, mediaLevel(sh, id), 120);
    }
    updatePfl();
  }

  /* busy moments: anything that holds up the program thread for more than 50 ms (shown in the frame monitor) */
  try {
    new PerformanceObserver(list => {
      const L = rt.longTasks || (rt.longTasks = []);
      for (const e of list.getEntries()) { L.push([performance.now(), e.duration]); rt.longWin = rt.longWin || []; rt.longWin.push(e.duration); }
      const cut = performance.now() - 60000; while (L.length && L[0][0] < cut) L.shift();
    }).observe({ entryTypes: ['longtask'] });
  } catch (e) { /* not available */ }
  /* the on-screen size of a canvas, remembered and only re-measured when it actually changes size */
  const sizeCache = new WeakMap();
  const sizeObs = new ResizeObserver(es => { for (const e of es) sizeCache.set(e.target, { width: e.contentRect.width, height: e.contentRect.height }); });
  function cssSize(c) {
    let r = sizeCache.get(c);
    if (!r) { const b = c.getBoundingClientRect(); r = { width: b.width, height: b.height }; sizeCache.set(c, r); sizeObs.observe(c); }
    return r;
  }
  // write text / styles only when they change (each write makes the browser redo the page layout)
  const setText = (n, t) => { t = T(t); if (n.textContent !== t) n.textContent = t; };

  /* ================= switching ================= */
  function setPreview(id) {
    if (rt.armedWords) armWords(false);
    rt.pvPickAt = Date.now(); // (a shot picked by hand stays in Preview: SoftProjector's words do not take its place)
    if (rt.armedGfx) armGfx(null); // (a title or person cued in Preview gives way to the shot just picked: TAKE takes the shot)
    if (rt.armedSpk) armSpeaker(null);
    if (rt.armedTk) armTicker(false);
    rt.previewId = id; engine.previewId = id;
    const onAir = mediaOf(getShot(engine.programId));
    for (const m of mediaOf(getShot(id))) {
      const f = rt.files.get(m);
      if (f && f.el && !onAir.includes(m) && f.el.paused) f.el.currentTime = 0;
    }
    updatePfl();
    renderTally();
  }
  function startProgram(toId, fromId, ms) {
    const to = getShot(toId), from = getShot(fromId);
    const toM = mediaOf(to), fromM = mediaOf(from);
    for (const id of toM) {
      if (fromM.includes(id)) {
        mixer.setMediaLevel(id, mediaLevel(to, id), Math.max(60, ms));
        // the same video behind the holding slide (round and round) and as the opening / closing video (once, from its start)
        const m = rt.files.get(id), lp = loopFor(to, id);
        if (m && m.el && (to.role || (from && from.role)) && m.el.loop !== lp) { m.el.loop = lp; if (!lp) m.el.currentTime = 0; m.el.play().catch(() => {}); m.el.dispatchEvent(new Event('lsloop')); }
        continue;
      }
      const f = rt.files.get(id);
      if (f && f.el) {
        f.el.loop = loopFor(to, id);
        f.el.currentTime = 0; f.el.play().catch(() => {}); mixer.setMediaLevel(id, mediaLevel(to, id), Math.max(60, ms));
      }
    }
    for (const id of fromM) {
      if (toM.includes(id)) continue;
      mixer.setMediaActive(id, false, Math.max(60, ms));
      setTimeout(() => {
        if (!mediaOf(getShot(engine.programId)).includes(id)) { const f = rt.files.get(id); if (f && f.el) f.el.pause(); }
      }, ms + 80);
    }
    // labels linked to shots
    if (from && from.labelId && (!to || to.labelId !== from.labelId)) setLabelVisible(from.labelId, false);
    if (to && to.labelId) setLabelVisible(to.labelId, true);
  }
  function take(kind, msOverride) {
    // SoftProjector's words waiting in Preview: TAKE / CUT puts them on the stream (the shot stays)
    if (rt.armedWords && msOverride === undefined) { spnShow(true); return; }
    // a person cued in Preview goes on air with TAKE / CUT (the camera shot stays as it is)
    if (rt.armedSpk && msOverride === undefined) { const id = rt.armedSpk; armSpeaker(null); showSpeaker(id); return; }
    // a title / graphic cued in Preview: TAKE shows it (or hides it, if it was already on)
    if (rt.armedGfx && msOverride === undefined) { const it = gfxItems().find(x => x.id === rt.armedGfx); armGfx(null); if (it) { it.toggle(); refresh('labels'); } return; }
    // the ticker cued in Preview: TAKE puts it on air (the shot stays)
    if (rt.armedTk && msOverride === undefined) { armTicker(false); tickerAir(true); return; }
    if (engine.inTransition) return;
    const to = rt.previewId, from = engine.programId;
    // the words are over the camera picked for Preview: what is seen there goes on, the shot with the words
    const words = rt.wordsOver === 'on' && wordsOverPreview() === 'on' && msOverride === undefined && Date.now() - (rt.pvTookAt || 0) > 3000;
    if (!to || to === from) { if (words) spnShow(true); return; }
    const ms = kind === 'cut' ? 0 : (msOverride !== undefined ? msOverride : show.transition.ms);
    // titles, pictures and the person's caption on air go off with the change of shot — each with its own way out, so it
    // is smooth even when a hide timer was still counting (the translation and logo quick buttons stay)
    if (settings.takeHidesTitles !== false) takeTitlesOff();
    for (const f of rt.files.values()) { f.cued = false; f.pvManual = false; } // a video that was previewed starts from the beginning on air
    startProgram(to, from, ms);
    if (ms) engine.fade(to, ms); else engine.cut(to);
    audioGate(ms, to);
    rt.previewId = from || to; engine.previewId = rt.previewId; rt.pvPickAt = Date.now() - 57000; rt.pvTookAt = Date.now(); // (3 s: TAKE pressed twice must not put SoftProjector's words on)
    if (words) spnShow(true);
    rt.webSuppress.clear();
    refreshWebs();
    if (rt.pvListen) setPvListen(false); else updatePfl(); // once it is on air, the headphones go back to normal
    renderTally();
  }
  function takeTitlesOff() {
    const keep = quickIds(), off = [];
    for (const it of gfxItems()) if (!keep.has(it.id) && it.on()) { it.toggle(); off.push(it.name); }
    if (rt.speakerId && engine.labelVisible(SPK)) { hideSpeaker(); off.push('caption'); }
    if (off.length) { refresh('labels'); logEvent('SWITCH', `TAKE took off: ${off.join(', ')}`); }
  }
  function takeShot(id, kind, ms) { if (!getShot(id) || id === engine.programId) return; setPreview(id); take(kind, ms); }
  // the stream is silent while the holding slide is on air (and during fade to black)
  function audioGate(ms, targetId) {
    const sh = getShot(targetId || (engine.trans ? engine.trans.to : engine.programId));
    // silent: fade to black (if set), or the holding slide when it is muted and has no music
    const silent = (engine.isBlack && settings.ftbAudio) || (holdMuted(sh) && !(sh.music && holdMusicOk()) && !holdVidSound());
    // coming out of the holding slide, the sound fades in gently even on a hard cut
    if (!silent && rt.holdSilent && !holdMuted(sh)) ms = Math.max(ms || 0, SV().hold.audioFade ?? 1500);
    rt.holdSilent = holdMuted(sh);
    rt.gated = silent;
    mixer.fadeMaster(!silent, Math.max(50, ms || 300));
    const lv = liveLevel(sh);
    mixer.setLiveInputs(lv > 0, Math.max(60, ms || 0), lv);
  }
  function setBlack(on) {
    engine.setBlack(on, show.transition.ms || 500);
    audioGate(show.transition.ms || 500);
    renderTally();
  }
  function onMediaEnded(fileId) {
    const shot = getShot(engine.programId);
    if (!shot) return;
    const main = shot.main && shot.main.source, trigger = (fileById(main) || {}).kind === 'video' ? main : shot.music;
    if (fileId !== trigger) return;
    const a = shot.onEnd || {};
    if (a.action === 'goto' && getShot(a.target)) takeShot(a.target, 'auto', a.fadeMs);
    else if (a.action === 'black') setBlack(true);
    else if (a.action === 'stop') { setBlack(true); setTimeout(() => { if (rt.live) stopLive(); }, (show.transition.ms || 500) + 1500); }
    else if (a.action === 'serviceEnded') serviceEnded();
    if (a.action === 'goto' && shot.role === 'open') setServiceState('running');
  }

  /* ================= service: holding screen → START SERVICE → … → END SERVICE ================= */
  // Three built-in shots with a role: 'hold' (clock screen), 'open' (opening video), 'close' (closing video).
  const firstCameraShot = () => show.shots.find(x => !x.role && show.cameras.some(c => c.id === x.main.source)) || show.shots.find(x => !x.role);
  const roleShot = role => show.shots.find(x => x.role === role);
  const SV = () => show.service;
  function syncRoleShots() {
    show.shots = show.shots.filter(x => !['intro', 'ending'].includes(x.role)); // older versions
    let h = roleShot('hold');
    if (!h) { h = newShot('Holding screen', 'hold', '#0891b2'); h.role = 'hold'; h.id = 'shot_hold'; show.shots.unshift(h); }
    // if the slide's picture source was swapped for a photo (older versions allowed that), use the photo as the slide's background instead
    if (h.main.source !== 'hold') { const f = fileById(h.main.source); if (f && f.kind === 'image') SV().hold.bgFile = f.id; h.main.frame = { zoom: 1, x: 0.5, y: 0.5 }; }
    h.main.source = 'hold';
    h.main.frame = { zoom: 1, x: 0.5, y: 0.5 }; h.pip.enabled = false;
    h.music = SV().hold.musicId && fileById(SV().hold.musicId) ? SV().hold.musicId : '';
    for (const [role, cfg, vname] of [['open', SV().start, 'Opening video'], ['close', SV().end, 'Closing video']]) {
      const slide = role === 'close' && cfg.mode === 'slide';
      const src = slide ? cfg.slideImg : cfg.videoId, name = slide ? 'Closing slide' : vname;
      let s = roleShot(role);
      if (!src || !fileById(src)) { if (s && s.id !== engine.programId) show.shots = show.shots.filter(x => x !== s); continue; }
      if (!s) { s = newShot(name, src, '#d97706'); s.role = role; show.shots.push(s); }
      s.main.source = src; s.name = name;
      s.music = slide && cfg.musicId && fileById(cfg.musicId) ? cfg.musicId : '';
    }
    if (!getShot(SV().start.cameraShot)) { const c = firstCameraShot(); SV().start.cameraShot = c ? c.id : ''; }
    const o = roleShot('open');
    if (o) o.onEnd = { action: 'goto', target: SV().start.cameraShot, fadeMs: SV().start.fadeMs };
    const c = roleShot('close');
    if (c) c.onEnd = { action: 'serviceEnded' };
  }
  function setServiceState(st) {
    const was = rt.service; rt.service = st; refreshServiceState();
    // YouTube timecodes: where the service starts and where the closing starts; the list after it ends
    if ((st === 'opening' || st === 'running') && was !== 'opening' && was !== 'running') chAdd('service');
    if (st === 'closing' && was !== 'closing') chAdd('end');
    if (st === 'ended' && chLast() && chLast().items.length && settings.chaptersAfter !== false) setTimeout(() => openChapters(), 1500);
  }
  async function startService() {
    syncRoleShots();
    const st = SV().start;
    const cam = getShot(st.cameraShot) || firstCameraShot();
    if (!cam) { toast('Add a camera first (Setup → Cameras).', 'error'); return; }
    clearEndTimer();
    if (engine.isBlack) setBlack(false);
    if (st.goLive && !rt.live) await goLive(true);
    if (st.record && !rt.rec) startRec();
    if (arCfg().auto === 'service' && !rt.arec) startRecAudio('service');
    const o = roleShot('open');
    if (o && rt.files.get(o.main.source) && rt.files.get(o.main.source).ok) { takeShot(o.id, 'auto', 800); setServiceState('opening'); }
    else { takeShot(cam.id, 'auto', st.fadeMs); setServiceState('running'); }
    if (st.ytLive) ytGoLiveWhenReady();
  }
  function endService() {
    if (rt.service === 'closing') { serviceEnded(); return; } // pressing END SERVICE again finishes straight away
    syncRoleShots();
    clearEndTimer();
    const c = roleShot('close'), en = SV().end, ok = id => !!(id && rt.files.get(id) && rt.files.get(id).ok);
    if (c && ok(c.main.source)) {
      takeShot(c.id, 'auto', en.fadeMs); setServiceState('closing');
      // a closing slide with no music (or with looping music) has no natural end: it stays up for the time you chose
      clearTimeout(rt.closeTimer); rt.closeEndAt = 0;
      if (en.mode === 'slide' && (!ok(c.music) || en.musicLoop) && (en.slideSecs || 60) < 36000) {
        rt.closeEndAt = Date.now() + (en.slideSecs || 60) * 1000;
        rt.closeTimer = setTimeout(() => { if (rt.service === 'closing') serviceEnded(); }, (en.slideSecs || 60) * 1000);
      }
    } else serviceEnded();
  }
  function serviceEnded() {
    const e = SV().end;
    clearTimeout(rt.closeTimer); rt.closeEndAt = 0;
    if (e.then === 'hold') { const go = () => engine.inTransition ? setTimeout(go, 50) : takeShot('shot_hold', 'auto', e.fadeMs); go(); } // wait for a fade still running
    else {
      setBlack(true);
      // fading to black: the closing music / video sound fades out with the picture
      for (const m of mediaOf(getShot(engine.programId))) {
        mixer.setMediaActive(m, false, e.fadeMs);
        setTimeout(() => { const f = rt.files.get(m); if (f && f.el && engine.isBlack) f.el.pause(); }, e.fadeMs + 150);
      }
    }
    if (e.stopRec && rt.rec) setTimeout(stopRec, e.fadeMs + 500);
    if (rt.arec && rt.arec.by === 'service') setTimeout(stopRecAudio, e.fadeMs + 500);
    setServiceState('ended');
    if (e.endStream && rt.live) {
      rt.endAt = Date.now() + e.endAfter * 1000;
      rt.endTimer = setInterval(() => {
        if (!rt.live) return clearEndTimer();
        if (Date.now() >= rt.endAt) { clearEndTimer(); if (e.ytComplete) ytComplete(); stopLive(); }
        refreshServiceState();
      }, 500);
    } else if (e.ytComplete && !rt.live) ytComplete();
  }
  function clearEndTimer() { clearInterval(rt.endTimer); rt.endTimer = null; rt.endAt = 0; refreshServiceState(); }
  function showHold() { if (engine.isBlack) setBlack(false); takeShot('shot_hold', 'auto'); setServiceState('hold'); }

  /* the holding screen: a clock or countdown drawn into its own picture source */
  const holdCanvas = el('canvas', { width: 1920, height: 1080 });
  const holdCtx = holdCanvas.getContext('2d');
  let holdBg = null, holdBgKey = '';
  function holdTarget() {
    const h = SV().hold;
    if (h.mode === 'youtube' && rt.yt && rt.yt.event && rt.yt.event.start) return new Date(rt.yt.event.start);
    const [hh, mm] = (h.target || '10:00').split(':').map(Number);
    const t = new Date(); t.setHours(hh || 0, mm || 0, 0, 0);
    if (t - Date.now() < -60 * 60 * 1000) t.setDate(t.getDate() + 1);
    return t;
  }
  /* The holding slide is made of items (text lines, accent line, clock) that can each be moved and styled. */
  const HOLD_LAYOUTS = {
    side: { org: [150, 150, 30, 'left'], bar: [150, 190, 0, 'left'], title: [145, 320, 124, 'left'], title2: [148, 406, 66, 'left'], sub: [150, 486, 46, 'left'], sub2: [150, 544, 46, 'left'], clock: [146, 640, 150, 'left'] },
    center: { org: [960, 110, 30, 'center'], bar: [960, 150, 0, 'center'], title: [960, 290, 110, 'center'], title2: [960, 372, 62, 'center'], sub: [960, 450, 46, 'center'], sub2: [960, 508, 46, 'center'], clock: [960, 590, 150, 'center'] }
  };
  function ensureHold() {
    const h = SV().hold;
    if (!Array.isArray(h.elements)) {
      const T = (id, name, text, weight, color, extra) => Object.assign({ id, type: 'text', name, text: text || '', weight, color, on: true }, extra);
      h.elements = [
        T('org', 'Church name', h.org, 600, '#e6e9f0', { upper: true, spacing: 4 }),
        { id: 'bar', type: 'bar', name: 'Accent line', w: 90, h: 8, on: true },
        T('title', 'Title', h.title, 700, '#ffffff'), T('title2', 'Title (2nd language)', h.title2, 600, '#f1f3f7'),
        T('sub', 'Message', h.subtitle, 300, '#eef0f5'), T('sub2', 'Message (2nd language)', h.subtitle2, 300, '#c9ced9'),
        { id: 'clock', type: 'clock', name: 'Clock', color: h.textColor || '#ffffff', card: true, label: true, on: true }
      ];
      h.bgStyle = h.layout === 'center' ? 'full' : 'side';
      applyHoldLayout(h, h.layout === 'center' ? 'center' : 'side');
    }
    if (!h.font) h.font = 'Segoe UI';
    return h;
  }
  function applyHoldLayout(h, name) {
    const L = HOLD_LAYOUTS[name];
    for (const e of h.elements) { const p = L[e.id]; if (!p) continue; e.x = p[0]; e.y = p[1]; if (p[2]) e.size = p[2]; e.align = p[3]; }
  }
  /* the second picture of the background (Dec 2026): lies on the first one, under the texts; placed and sized freely.
     { file, on, x, y = its centre, w = width on the 1920-wide slide, dim, blur, opacity, fade, fadeSide, round, shadow }.
     Its finished look (blur, faded edges …) is kept and made again only when a setting changes — the slide is redrawn
     every second for the clock. */
  const HOLD_PIC2 = () => ({ file: '', on: true, x: 960, y: 540, w: 700, dim: 0, blur: 0, opacity: 1, fade: 0, fadeSide: 'all', round: 0, shadow: false });
  let pic2Look = null, pic2Key = '';
  const holdImg = id => { const f = id && rt.files.get(id); return f && f.ok && f.el && f.el.tagName === 'IMG' && f.el.naturalWidth ? f.el : null; };
  function holdPic2Box(h) {
    const p = h.pic2, im = p && p.on !== false && holdImg(p.file); if (!im) return null;
    const w = p.w, hh = w * im.naturalHeight / im.naturalWidth;
    return { x: p.x - w / 2, y: p.y - hh / 2, w, h: hh, im };
  }
  function drawHoldPic2(g, h) {
    const b = holdPic2Box(h); if (!b) return;
    const p = h.pic2, k = Math.min(1, 2400 / Math.max(b.w, b.h)), cw = Math.max(1, Math.round(b.w * k)), ch = Math.max(1, Math.round(b.h * k));
    const key = [p.file, b.im.src, cw, ch, p.dim, p.blur, p.fade, p.fadeSide, p.round].join('|');
    if (key !== pic2Key || !pic2Look) {
      pic2Key = key; pic2Look = pic2Look || document.createElement('canvas'); pic2Look.width = cw; pic2Look.height = ch;
      const c = pic2Look.getContext('2d'), m = p.blur ? p.blur * k * 2 : 0; // (a blurred picture is drawn a little larger, so its edges stay solid)
      if (p.round) { roundRectPath(c, 0, 0, cw, ch, Math.min(cw, ch) * p.round / 200); c.clip(); }
      if (m) c.filter = `blur(${p.blur * k}px)`;
      c.drawImage(b.im, -m, -m, cw + 2 * m, ch + 2 * m); c.filter = 'none';
      if (p.dim) { c.globalCompositeOperation = 'source-atop'; c.fillStyle = `rgba(6,8,14,${p.dim})`; c.fillRect(0, 0, cw, ch); }
      if (p.fade) {
        c.globalCompositeOperation = 'destination-in';
        const all = !p.fadeSide || p.fadeSide === 'all', f = p.fade * (all ? 0.5 : 1);
        for (const [side, x0, y0, x1, y1] of [['left', 0, 0, cw * f, 0], ['right', cw, 0, cw - cw * f, 0], ['top', 0, 0, 0, ch * f], ['bottom', 0, ch, 0, ch - ch * f]]) {
          if (!all && p.fadeSide !== side) continue;
          const gr = c.createLinearGradient(x0, y0, x1, y1);
          for (let i = 0; i <= 8; i++) { const t = i / 8; gr.addColorStop(t, `rgba(0,0,0,${t * t * (3 - 2 * t)})`); }
          c.fillStyle = gr; c.fillRect(0, 0, cw, ch);
        }
      }
    }
    g.save(); g.globalAlpha = p.opacity ?? 1;
    if (p.shadow) { g.shadowColor = 'rgba(0,0,0,.6)'; g.shadowBlur = 36; g.shadowOffsetY = 8; }
    g.drawImage(pic2Look, b.x, b.y, b.w, b.h); g.restore();
  }
  // the whole slide on a small canvas (its designer, the editor, the service window): the video, then the slide
  const holdSeen = document.createElement('canvas');
  function paintHold(g, w, h) {
    const u = holdUnder(roleShot('hold')), v = u && rt.files.get(u.source).el;
    if (u) {
      const x = u.rect[0] * w, bw = u.rect[2] * w, bh = u.rect[3] * h;
      g.fillStyle = '#090b12'; g.fillRect(0, 0, w, h);
      if (v.videoTracks && v.videoTracks.length && !v.videoTracks[0].selected) v.videoTracks[0].selected = true; // (on air this window plays only its sound: its picture is wanted here)
      // (its last picture is kept: at the moment it starts its next round there is none, and the slide would blink)
      const L = holdSeen;
      if (v.videoWidth && v.readyState >= 2) { const k = Math.min(1, 960 / v.videoWidth), cw = Math.round(v.videoWidth * k), ch = Math.round(v.videoHeight * k); if (L.width !== cw || L.height !== ch) { L.width = cw; L.height = ch; } L.getContext('2d').drawImage(v, 0, 0, cw, ch); L.__id = u.source; }
      if (L.__id === u.source) {
        const sc = Math.max(bw / L.width, bh / L.height) * u.zoom, dw = L.width * sc, dh = L.height * sc;
        g.save(); g.beginPath(); g.rect(x, u.rect[1] * h, bw, bh); g.clip(); g.drawImage(L, x + (bw - dw) * u.x, (bh - dh) * u.y, dw, dh); g.restore();
      }
    }
    g.drawImage(holdCanvas, 0, 0, w, h);
  }
  function drawHold() {
    const h = Object.assign({ dim: 0.35, blur: 0, accent: '#d4a24c' }, ensureHold()), W = 1920, H = 1080, g = holdCtx;
    const f = h.bgFile && rt.files.get(h.bgFile);
    if (holdBgKey !== h.bgFile) { holdBgKey = h.bgFile; holdBg = null; }
    if (f && f.ok && f.el && f.el.tagName === 'IMG') holdBg = f.el;
    const vid = holdVid();
    holdCanvas.__see = !!vid;
    g.save();
    if (vid) {   // over a video: only what darkens it is drawn, the video shows through
      g.clearRect(0, 0, W, H);
      if (h.bgStyle === 'side') {
        const x0 = W * 0.30, fw = (W - x0) * (h.fade ?? 0.5), gr = g.createLinearGradient(x0, 0, x0 + fw, 0);
        gr.addColorStop(0, 'rgba(9,11,18,1)'); gr.addColorStop(0.3, 'rgba(9,11,18,.82)'); gr.addColorStop(0.65, 'rgba(9,11,18,.35)'); gr.addColorStop(1, 'rgba(9,11,18,0)');
        g.fillStyle = '#090b12'; g.fillRect(0, 0, x0, H);
        g.fillStyle = gr; g.fillRect(x0, 0, fw, H);
        g.fillStyle = `rgba(6,8,14,${h.dim * 0.45})`; g.fillRect(x0, 0, W - x0, H);
      } else { g.fillStyle = `rgba(6,8,14,${h.dim})`; g.fillRect(0, 0, W, H); }
    } else if (holdBg && h.bgFile) {
      const iw = holdBg.naturalWidth, ih = holdBg.naturalHeight;
      if (h.bgStyle === 'side') {
        const x0 = W * 0.30, rw = W - x0;
        g.fillStyle = '#090b12'; g.fillRect(0, 0, W, H);
        g.filter = h.blur ? `blur(${h.blur}px)` : 'none';
        const sc = Math.max(rw / iw, H / ih) * (h.zoom || 1), dw = iw * sc, dh = ih * sc;
        g.save(); g.beginPath(); g.rect(x0, 0, rw, H); g.clip();
        g.drawImage(holdBg, x0 + (rw - dw) * (h.focusX ?? 0.5), (H - dh) * (h.focusY ?? 0.5), dw, dh);
        g.restore(); g.filter = 'none';
        const fw = rw * (h.fade ?? 0.5);
        const gr = g.createLinearGradient(x0 - 1, 0, x0 + fw, 0);
        gr.addColorStop(0, 'rgba(9,11,18,1)'); gr.addColorStop(0.3, 'rgba(9,11,18,.82)'); gr.addColorStop(0.65, 'rgba(9,11,18,.35)'); gr.addColorStop(1, 'rgba(9,11,18,0)');
        g.fillStyle = gr; g.fillRect(x0 - 1, 0, fw + 1, H);
        g.fillStyle = `rgba(6,8,14,${h.dim * 0.45})`; g.fillRect(x0, 0, rw, H);
      } else {
        const sc = Math.max(W / iw, H / ih) * (h.blur ? 1.04 : 1) * (h.zoom || 1);
        if (h.blur) g.filter = `blur(${h.blur}px)`;
        g.drawImage(holdBg, (W - iw * sc) * (h.focusX ?? 0.5), (H - ih * sc) * (h.focusY ?? 0.5), iw * sc, ih * sc);
        g.filter = 'none';
        g.fillStyle = `rgba(6,8,14,${h.dim})`; g.fillRect(0, 0, W, H);
      }
    } else {
      const gr = g.createLinearGradient(0, 0, W, H); gr.addColorStop(0, h.bgColor); gr.addColorStop(1, h.bgColor2 || h.bgColor);
      g.fillStyle = gr; g.fillRect(0, 0, W, H);
    }
    g.restore();
    drawHoldPic2(g, h);
    const font = `"${h.font}", "Segoe UI", Inter, system-ui, sans-serif`;
    const now = new Date();
    let big, small;
    const second = h.lang2 && Math.floor(now / 6000) % 2 === 1;
    const loc = second ? h.lang2 : 'en-US';
    const TX = { en: ['Service starts in', 'Starting now'], ru: ['Служение начнётся через', 'Начинаем'], uk: ['Служіння почнеться через', 'Починаємо'] };
    const tx = TX[second ? h.lang2 : 'en'] || TX.en;
    if (h.mode === 'clock') { big = now.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }); small = now.toLocaleDateString(loc, { weekday: 'long', month: 'long', day: 'numeric' }); }
    else {
      const left = Math.round((holdTarget() - now) / 1000);
      if (left > 0) { const m = Math.floor(left / 60), sec = left % 60, hr = Math.floor(m / 60); big = hr ? `${hr}:${String(m % 60).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`; small = tx[0]; }
      else { big = now.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }); small = tx[1]; }
      if (left <= 0 && h.autoStart && rt.service === 'hold' && !rt.autoStarted) { rt.autoStarted = true; startService(); }
    }
    const boxes = [];
    g.textBaseline = 'alphabetic';
    for (const e of h.elements) {
      if (!e.on) continue;
      const al = e.align || 'left';
      const left = w => al === 'left' ? e.x : al === 'center' ? e.x - w / 2 : e.x - w;
      if (e.type === 'bar') { // accent lines: as many as wanted, across or upright
        const bw = e.vert ? e.h : e.w, bh = e.vert ? e.w : e.h, x0 = left(bw);
        g.save(); g.globalAlpha = e.opacity ?? 1; g.fillStyle = e.color || h.accent;
        if (e.round) { roundRectPath(g, x0, e.y, bw, bh, Math.min(bw, bh) / 2); g.fill(); } else g.fillRect(x0, e.y, bw, bh);
        g.restore();
        boxes.push({ id: e.id, x: x0 - (e.vert ? 8 : 0), y: e.y - (e.vert ? 0 : 8), w: bw + (e.vert ? 16 : 0), h: bh + (e.vert ? 0 : 16) });
      } else if (e.type === 'pic') {
        const pf = rt.files.get(e.file), im = pf && pf.ok && pf.el && pf.el.tagName === 'IMG' ? pf.el : null;
        const w = e.size, hh = im && im.naturalWidth ? w * im.naturalHeight / im.naturalWidth : w * 0.6, x0 = left(w);
        if (im) {
          g.save(); g.globalAlpha = e.opacity ?? 1;
          if (e.shadow) { g.shadowColor = 'rgba(0,0,0,.5)'; g.shadowBlur = 24; g.shadowOffsetY = 4; }
          if (e.round) { roundRectPath(g, x0, e.y, w, hh, Math.min(w, hh) * e.round / 200); g.clip(); }
          g.drawImage(im, x0, e.y, w, hh); g.restore();
        } else { g.strokeStyle = 'rgba(255,255,255,.5)'; g.setLineDash([10, 8]); g.lineWidth = 3; g.strokeRect(x0, e.y, w, hh); g.setLineDash([]); g.font = `400 28px ${font}`; g.textAlign = 'left'; g.fillStyle = '#fff'; g.fillText('picture not found', x0 + 14, e.y + 44); }
        boxes.push({ id: e.id, x: x0, y: e.y, w, h: hh });
      } else if (e.type === 'clock') {
        const z = e.size, pad = z * 0.27;
        g.font = `200 ${z}px ${font}`; const tw = g.measureText(big).width;
        const lab = e.label !== false ? small.toUpperCase() : '';
        g.font = `600 ${z * 0.2}px ${font}`; const lw = lab ? g.measureText(lab).width : 0;
        const cw = Math.max(tw, lw) + pad * 2, top = lab ? z * 0.5 : z * 0.15, chh = top + z * 1.15;
        const x0 = left(cw);
        if (e.card !== false) { g.fillStyle = 'rgba(255,255,255,.08)'; roundRectPath(g, x0, e.y, cw, chh, z * 0.15); g.fill(); g.strokeStyle = 'rgba(255,255,255,.16)'; g.lineWidth = 2; g.stroke(); }
        g.textAlign = al === 'center' ? 'center' : 'left';
        const tx0 = al === 'center' ? x0 + cw / 2 : x0 + pad;
        if (lab) { g.fillStyle = h.accent; g.font = `600 ${z * 0.2}px ${font}`; g.fillText(lab, tx0, e.y + z * 0.4); }
        g.shadowColor = 'rgba(0,0,0,.5)'; g.shadowBlur = e.card !== false ? 0 : 20;
        g.fillStyle = e.color || '#fff'; g.font = `200 ${z}px ${font}`; g.fillText(big, tx0 - (al === 'center' ? 0 : z * 0.04), e.y + top + z * 0.87);
        g.shadowBlur = 0;
        boxes.push({ id: e.id, x: x0, y: e.y, w: cw, h: chh });
      } else {
        const txt = e.upper ? (e.text || '').toUpperCase() : (e.text || '');
        g.font = `${e.weight || 400} ${e.size}px ${font}`; g.letterSpacing = `${e.spacing || 0}px`;
        g.textAlign = al; g.fillStyle = e.color || '#fff';
        g.shadowColor = 'rgba(0,0,0,.55)'; g.shadowBlur = e.shadow === false ? 0 : Math.max(6, e.size * 0.18); g.shadowOffsetY = 2;
        g.fillText(txt, e.x, e.y);
        const w = Math.max(40, g.measureText(txt).width);
        g.shadowBlur = 0; g.shadowOffsetY = 0; g.letterSpacing = '0px';
        boxes.push({ id: e.id, x: left(w), y: e.y - e.size * 0.85, w, h: e.size * 1.1 });
      }
    }
    g.textAlign = 'left';
    rt.holdBoxes = boxes;
    const src = engine.sources.get('hold'); if (src) src.dirty = true;
  }

  /* slide designer: drag items on the preview, style each one, set the background and the clock */
  function openHoldDesigner() {
    const h = ensureHold();
    let sel = 'title', tab = 'items', raf = 0, drag = null, bgN = 1;
    const pv = el('canvas', { width: 960, height: 540, class: 'hold-stage' });
    const side = el('div', { class: 'hd-side' });
    const done = () => { changed(); drawHold(); };
    const E = () => h.elements.find(e => e.id === sel);
    const paint = () => {
      if (!pv.isConnected) { const so = holdVid() && engine.sources.get(holdVid()); if (so && so.useAlt) engine.onAlt(holdVid(), true, so.el); return; } // (closed: back to only its sound)
      const g = pv.getContext('2d');
      paintHold(g, 960, 540);
      const b = (rt.holdBoxes || []).find(x => x.id === sel);
      if (b && tab === 'items') { g.strokeStyle = '#38bdf8'; g.lineWidth = 2; g.setLineDash([6, 4]); g.strokeRect(b.x / 2 - 4, b.y / 2 - 4, b.w / 2 + 8, b.h / 2 + 8); g.setLineDash([]); }
      const b2 = tab === 'bg' && bgN === 2 && holdPic2Box(h);
      if (b2) {   // the second picture: a frame, and corners to pull
        g.strokeStyle = '#38bdf8'; g.lineWidth = 2; g.setLineDash([6, 4]); g.strokeRect(b2.x / 2, b2.y / 2, b2.w / 2, b2.h / 2); g.setLineDash([]);
        for (const [x, y] of corners(b2)) { g.fillStyle = '#38bdf8'; g.fillRect(x / 2 - 6, y / 2 - 6, 12, 12); g.strokeStyle = '#fff'; g.strokeRect(x / 2 - 6, y / 2 - 6, 12, 12); }
      }
      raf = requestAnimationFrame(paint);
    };
    // corners of the second picture's frame, kept inside the slide so they can always be reached
    const corners = b => [[b.x, b.y], [b.x + b.w, b.y], [b.x + b.w, b.y + b.h], [b.x, b.y + b.h]].map(([x, y]) => [clamp(x, 14, 1906), clamp(y, 14, 1066)]);
    const keepIn = () => { const p = h.pic2, b = holdPic2Box(h); if (!b) return; p.x = Math.round(clamp(p.x, 60 - b.w / 2, 1860 + b.w / 2)); p.y = Math.round(clamp(p.y, 60 - b.h / 2, 1020 + b.h / 2)); };
    const pic2At = (x, y) => { // what the mouse is on: a corner (0…3), 'in', or null
      const b = holdPic2Box(h); if (!b) return null;
      if (tab === 'bg' && bgN === 2) { const i = corners(b).findIndex(([cx, cy]) => Math.abs(x - cx) < 24 && Math.abs(y - cy) < 24); if (i >= 0) return i; }
      return x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h ? 'in' : null;
    };
    const pos = ev => { const r = pv.getBoundingClientRect(); return [(ev.clientX - r.left) / r.width * 1920, (ev.clientY - r.top) / r.height * 1080]; };
    pv.addEventListener('pointerdown', ev => {
      const [x, y] = pos(ev), on2 = pic2At(x, y);
      const take2 = () => {
        const p = h.pic2, b = holdPic2Box(h); tab = 'bg'; bgN = 2;
        drag = { pic2: on2, x, y, ex: p.x, ey: p.y, b }; pv.setPointerCapture(ev.pointerId); draw(); [drag.x, drag.y] = pos(ev); // (another page of settings may have moved the slide a little)
      };
      if (on2 !== null && tab === 'bg') { take2(); return; } // (on the Background page the picture comes before the texts on it)
      const hit = [...(rt.holdBoxes || [])].reverse().find(b => x >= b.x - 10 && x <= b.x + b.w + 10 && y >= b.y - 10 && y <= b.y + b.h + 10);
      if (!hit) { if (on2 !== null) take2(); return; }
      sel = hit.id; tab = 'items'; const e = E();
      drag = { x, y, ex: e.x, ey: e.y }; pv.setPointerCapture(ev.pointerId); draw(); [drag.x, drag.y] = pos(ev);
    });
    pv.addEventListener('pointermove', ev => {
      const [x, y] = pos(ev);
      if (!drag) {
        const o = pic2At(x, y), txt = (rt.holdBoxes || []).some(b => x >= b.x - 10 && x <= b.x + b.w + 10 && y >= b.y - 10 && y <= b.y + b.h + 10);
        pv.style.cursor = (txt && (tab !== 'bg' || o === null)) || o === 'in' ? 'move' : o === null ? 'default' : o % 2 ? 'nesw-resize' : 'nwse-resize'; return;
      }
      if (drag.pic2 !== undefined) {
        const p = h.pic2, b = drag.b;
        if (drag.pic2 === 'in') { p.x = Math.round(drag.ex + x - drag.x); p.y = Math.round(drag.ey + y - drag.y); }
        else { // a corner: the opposite one stays where it is, the shape stays the same
          const i = drag.pic2, sx = i === 1 || i === 2 ? 1 : -1, sy = i >= 2 ? 1 : -1, r = b.h / b.w;
          const w = clamp(Math.round(b.w + ((x - drag.x) * sx + (y - drag.y) * sy * r) / (1 + r * r)), 60, 4800);
          p.w = w; p.x = Math.round(drag.ex + sx * (w - b.w) / 2); p.y = Math.round(drag.ey + sy * (w - b.w) * r / 2);
        }
        keepIn(); drawHold(); return;
      }
      const e = E(); e.x = Math.round(drag.ex + x - drag.x); e.y = Math.round(drag.ey + y - drag.y); drawHold(); });
    pv.addEventListener('pointerup', () => { if (drag) { drag = null; done(); draw(); } });
    let wheelT = 0;
    pv.addEventListener('wheel', ev => { // the wheel over the second picture: larger / smaller
      if (tab !== 'bg' || bgN !== 2 || pic2At(...pos(ev)) === null) return;
      ev.preventDefault(); h.pic2.w = clamp(Math.round(h.pic2.w * (ev.deltaY < 0 ? 1.04 : 1 / 1.04)), 60, 4800); keepIn(); done();
      clearTimeout(wheelT); wheelT = setTimeout(draw, 250);
    }, { passive: false });
    const colorIn = (label, value, fn) => el('label', { class: 'inline' }, el('input', { type: 'color', value, oninput: e => fn(e.target.value) }), label);
    // Background → Picture 2
    const drawPic2 = imgs => {
      const p = Object.assign(HOLD_PIC2(), h.pic2), st = p.file ? rt.files.get(p.file) : null;
      h.pic2 = p;
      const use = id => { const first = !p.file; p.file = id; p.on = true; if (first) { p.x = 960; p.y = 540; } done(); draw(); setTimeout(drawHold, 400); setTimeout(() => { drawHold(); if (side.isConnected && tab === 'bg' && bgN === 2 && !drag) draw(); }, 1500); };
      const sl = (label, k, min, max, step, reset, f) => slider({ label, min, max, step, value: p[k], reset, fmt: f, onInput: v => { p[k] = v; done(); } });
      const pc = v => `${Math.round(v * 100)}%`, off = v => v ? pc(v) : 'off';
      put(side,
        el('div', { class: 'field' }, el('span', null, 'Second picture'), el('div', { class: 'row' },
          select([['', '— none —'], ...imgs.map(f => [f.id, f.name])], p.file, v => { if (v) use(v); else { p.file = ''; done(); draw(); } }, { class: 'grow' }),
          el('button', { class: 'btn small primary', onclick: async () => { const a2 = await addFiles(); const i = a2.find(f => f.kind === 'image'); if (i) use(i.id); else if (a2.length) toast('That file is not a picture. Use JPG or PNG.', 'error'); } }, 'Import picture…'))),
        p.file ? el('div', { class: st && st.ok ? 'status-ok' : 'status-bad', style: 'font-size:.9em;margin:-4px 0 10px' }, st ? (st.ok ? `✓ Picture loaded (${st.text})` : `✗ ${st.text}`) : '✗ Picture file not found — import it again') : null,
        !p.file ? el('div', { class: 'muted' }, 'It lies on the first picture, under the texts. Drag it with the mouse on the slide, pull a corner or turn the wheel to change its size.') : el('div', null,
          check(' Show the second picture', p.on !== false, v => { p.on = v; done(); }),
          sl('Darken', 'dim', 0, 0.9, 0.01, 0, pc),
          sl('Blur', 'blur', 0, 20, 1, 0, v => v ? `${v}` : 'off'),
          slider({ label: 'Size', min: 0.03, max: 2.5, step: 0.01, value: p.w / 1920, reset: 700 / 1920, fmt: pc, onInput: v => { p.w = Math.round(v * 1920); done(); } }),
          slider({ label: 'Move left / right', min: -0.5, max: 1.5, step: 0.005, value: p.x / 1920, reset: 0.5, fmt: v => `${Math.round(v * 100)}`, onInput: v => { p.x = Math.round(v * 1920); done(); } }),
          slider({ label: 'Move up / down', min: -0.5, max: 1.5, step: 0.005, value: p.y / 1080, reset: 0.5, fmt: v => `${Math.round(v * 100)}`, onInput: v => { p.y = Math.round(v * 1080); done(); } }),
          sl('Edge fade', 'fade', 0, 1, 0.01, 0, off),
          el('div', { class: 'field' }, el('span', null, 'Which edges fade'), select([['all', 'All edges'], ['left', 'Left edge'], ['right', 'Right edge'], ['top', 'Top edge'], ['bottom', 'Bottom edge']], p.fadeSide, v => { p.fadeSide = v; if (!p.fade) p.fade = 0.5; done(); draw(); })),
          sl('See-through', 'opacity', 0.05, 1, 0.01, 1, pc),
          sl('Round corners', 'round', 0, 100, 1, 0, v => v ? `${v}` : 'off'),
          el('div', { style: 'margin:6px 0' }, check(' Shadow', !!p.shadow, v => { p.shadow = v; done(); })),
          el('div', { class: 'row wrap', style: 'gap:8px;margin-top:8px' },
            el('button', { class: 'btn small', onclick: () => { p.x = 960; p.y = 540; done(); draw(); } }, 'To the centre'),
            el('button', { class: 'btn small', onclick: () => { const im = holdImg(p.file); if (!im) return; p.w = Math.ceil(Math.max(1920, 1080 * im.naturalWidth / im.naturalHeight)); p.x = 960; p.y = 540; done(); draw(); } }, 'Fill the slide'),
            el('button', { class: 'btn small danger', onclick: () => { h.pic2 = null; done(); draw(); } }, 'Remove this picture')),
          el('div', { class: 'muted', style: 'font-size:.85em;margin-top:8px' }, 'Drag the picture on the slide; pull a corner or turn the mouse wheel to change its size.')));
    };
    const draw = () => {
      side.innerHTML = '';
      put(side, el('div', { class: 'tabs' }, [['items', '✏ Text & items'], ['bg', '🖼 Background'], ['clock', '🕘 Clock']].map(([k, t]) => el('button', { class: 'tab' + (tab === k ? ' sel' : ''), onclick: () => { tab = k; draw(); } }, t))));
      if (tab === 'items') {
        const e = E() || h.elements[0]; sel = e.id;
        put(side,
          el('div', { class: 'hd-list' }, h.elements.map(x => el('div', { class: 'hd-item' + (x.id === sel ? ' sel' : ''), onclick: () => { sel = x.id; draw(); } },
            el('input', { type: 'checkbox', checked: x.on, title: 'Show / hide', onclick: ev => ev.stopPropagation(), onchange: ev => { x.on = ev.target.checked; done(); } }),
            x.type === 'bar' ? el('i', { class: 'hd-swatch' + (x.vert ? ' v' : ''), style: `background:${x.color || h.accent}` }) : null,
            el('span', { class: 'grow' }, x.type === 'text' ? (x.text || x.name) : x.name)))),
          el('button', { class: 'btn small', style: 'margin:6px 0 12px', onclick: () => { const n = { id: uid('txt'), type: 'text', name: 'Text line', text: 'New text', x: 150, y: 900, size: 46, weight: 400, color: '#ffffff', align: 'left', on: true, custom: true }; h.elements.push(n); sel = n.id; done(); draw(); } }, '+ Add text line'),
          el('button', { class: 'btn small', style: 'margin:6px 0 12px 8px', title: 'A line in the accent colour (or any colour) — add as many as you need', onclick: () => {
            const n2 = h.elements.filter(x => x.type === 'bar').length + 1, from = E() && E().type === 'bar' ? E() : null;
            const n = from ? Object.assign(clone(from), { id: uid('bar'), name: `Line ${n2}`, y: from.y + (from.vert ? 0 : 40), x: from.x + (from.vert ? 40 : 0), custom: true, on: true })
              : { id: uid('bar'), type: 'bar', name: `Line ${n2}`, x: 150, y: 600, w: 300, h: 6, align: 'left', on: true, custom: true };
            h.elements.push(n); sel = n.id; done(); draw();
          } }, '+ Add line'),
          el('button', { class: 'btn small', style: 'margin:6px 0 12px 8px', onclick: async () => {
            const a2 = await addFiles(); const i = a2.find(f => f.kind === 'image');
            if (!i) { if (a2.length) toast('That file is not a picture. Use PNG or JPG (PNG keeps a see-through background).', 'error'); return; }
            const n = { id: uid('pic'), type: 'pic', name: '🖼 ' + i.name, file: i.id, x: 1500, y: 80, size: 300, align: 'left', opacity: 1, round: 0, on: true, custom: true };
            h.elements.push(n); sel = n.id; done(); draw(); setTimeout(drawHold, 400); setTimeout(drawHold, 1500);
          } }, '+ Add picture / logo'),
          el('h3', null, e.name),
          e.type === 'text' ? el('div', { class: 'field' }, el('span', null, 'Text'), el('input', { type: 'text', value: e.text, oninput: ev => { e.text = ev.target.value; done(); } })) : null,
          e.type === 'pic' ? [
            el('div', { class: 'field' }, el('span', null, 'Picture'), select(show.files.filter(f => f.kind === 'image').map(f => [f.id, f.name]), e.file, v => { e.file = v; e.name = '🖼 ' + (fileById(v) || {}).name; done(); draw(); })),
            slider({ label: 'Size', min: 40, max: 1920, step: 2, value: e.size, fmt: v => `${v}`, onInput: v => { e.size = v; done(); } }),
            slider({ label: 'See-through', min: 0.05, max: 1, step: 0.01, value: e.opacity ?? 1, reset: 1, fmt: v => `${Math.round(v * 100)}%`, onInput: v => { e.opacity = v; done(); } }),
            slider({ label: 'Round corners', min: 0, max: 100, step: 1, value: e.round || 0, reset: 0, fmt: v => v ? `${v}` : 'off', onInput: v => { e.round = v; done(); } }),
            el('div', { style: 'margin:6px 0' }, check(' Shadow', !!e.shadow, v => { e.shadow = v; done(); }))] : null,
          e.type !== 'bar' && e.type !== 'pic' ? slider({ label: 'Size', min: 16, max: 320, step: 1, value: e.size, fmt: v => `${v}`, onInput: v => { e.size = v; done(); } }) : null,
          e.type === 'bar' ? slider({ label: 'Length', min: 20, max: 1200, step: 2, value: e.w, fmt: v => `${v}`, onInput: v => { e.w = v; done(); } }) : null,
          e.type === 'bar' ? slider({ label: 'Thickness', min: 1, max: 120, step: 1, value: e.h, fmt: v => `${v}`, onInput: v => { e.h = v; done(); } }) : null,
          e.type === 'bar' ? slider({ label: 'See-through', min: 0.05, max: 1, step: 0.01, value: e.opacity ?? 1, reset: 1, fmt: v => `${Math.round(v * 100)}%`, onInput: v => { e.opacity = v; done(); } }) : null,
          e.type === 'bar' ? el('div', { class: 'row wrap', style: 'gap:14px;margin:6px 0' },
            check(' Upright (vertical)', !!e.vert, v => { e.vert = v; done(); draw(); }), check(' Rounded ends', !!e.round, v => { e.round = v; done(); })) : null,
          slider({ label: 'Left ↔ right', min: -400, max: 1920, step: 1, value: e.x, fmt: v => `${v}`, onInput: v => { e.x = v; done(); } }),
          slider({ label: 'Up ↕ down', min: -200, max: 1080, step: 1, value: e.y, fmt: v => `${v}`, onInput: v => { e.y = v; done(); } }),
          el('div', { class: 'row wrap', style: 'gap:10px;margin:8px 0' },
            select([['left', 'Align left'], ['center', 'Centre'], ['right', 'Align right']], e.align || 'left', v => { e.align = v; done(); }),
            e.type === 'text' ? select([[300, 'Light'], [400, 'Regular'], [600, 'Semi-bold'], [700, 'Bold'], [800, 'Extra bold']], e.weight, v => { e.weight = +v; done(); }) : null,
            e.type !== 'pic' ? colorIn('Colour', e.color || h.accent, v => { e.color = v; done(); }) : null),
          e.type === 'text' ? el('div', { class: 'row wrap', style: 'gap:14px' }, check(' ALL CAPS', e.upper, v => { e.upper = v; done(); }), check(' Shadow', e.shadow !== false, v => { e.shadow = v; done(); }),
            el('label', { class: 'inline' }, 'Letter spacing', el('input', { type: 'number', value: e.spacing || 0, min: 0, max: 30, style: 'width:64px', oninput: ev => { e.spacing = +ev.target.value || 0; done(); } }))) : null,
          e.type === 'clock' ? el('div', { class: 'row wrap', style: 'gap:14px' }, check(' Box behind the clock', e.card !== false, v => { e.card = v; done(); }), check(' Date / “starts in” line', e.label !== false, v => { e.label = v; done(); })) : null,
          e.type === 'bar' && e.color ? el('button', { class: 'btn small', style: 'margin:0 0 8px', onclick: () => { delete e.color; done(); draw(); } }, 'Use the accent colour') : null,
          e.custom ? el('button', { class: 'btn small danger', style: 'margin-top:10px', onclick: () => { h.elements = h.elements.filter(x => x !== e); sel = 'title'; done(); draw(); } }, e.type === 'pic' ? 'Remove this picture' : e.type === 'bar' ? 'Remove this accent line' : 'Delete this line') : null,
          el('h3', null, 'Whole slide'),
          el('div', { class: 'row wrap', style: 'gap:8px' },
            el('button', { class: 'btn small', onclick: () => { applyHoldLayout(h, 'side'); h.bgStyle = 'side'; done(); draw(); } }, 'Arrange: text on left'),
            el('button', { class: 'btn small', onclick: () => { applyHoldLayout(h, 'center'); h.bgStyle = 'full'; done(); draw(); } }, 'Arrange: centred'),
            select(['Segoe UI', 'Arial', 'Calibri', 'Verdana', 'Trebuchet MS', 'Bahnschrift', 'Georgia', 'Times New Roman', 'Impact'].map(f => [f, 'Font: ' + f]), h.font, v => { h.font = v; done(); }),
            colorIn('Accent', h.accent || '#d4a24c', v => { h.accent = v; done(); })));
      } else if (tab === 'bg') {
        const imgs = show.files.filter(f => f.kind === 'image'), st = h.bgFile ? rt.files.get(h.bgFile) : null;
        const bgs = show.files.filter(f => f.kind === 'image' || f.kind === 'video'), isVid = (fileById(h.bgFile) || {}).kind === 'video';
        const setBg = id => { h.bgFile = id; done(); refreshOnAir(getShot('shot_hold')); refresh('editor'); draw(); };
        put(side, el('div', { class: 'row', style: 'gap:6px;margin-bottom:10px' }, [[1, isVid ? 'Video (background)' : 'Picture 1 (background)'], [2, h.pic2 && h.pic2.file ? 'Picture 2 (on top)' : '+ Picture 2']].map(([n, t]) => el('button', { class: 'btn small hd-pic' + (bgN === n ? ' primary' : ''), onclick: () => { bgN = n; draw(); } }, t))));
        if (bgN === 2) drawPic2(imgs);
        else put(side,
          el('div', { class: 'field' }, el('span', null, 'Background picture or video'), el('div', { class: 'row' },
            select([['', '— none (use colours) —'], ...bgs.map(f => [f.id, `${f.kind === 'video' ? '🎬' : '🖼'} ${f.name}`])], h.bgFile, setBg, { class: 'grow' }),
            el('button', { class: 'btn small primary', onclick: async () => { const a2 = await addFiles(); const i = a2.find(f => f.kind === 'image' || f.kind === 'video'); if (i) setBg(i.id); else { if (a2.length) toast('That file is not a picture or a video.', 'error'); draw(); } } }, 'Import picture or video…'))),
          h.bgFile ? el('div', { class: st && st.ok ? 'status-ok' : 'status-bad', style: 'font-size:.9em;margin:-4px 0 10px' }, st ? (st.ok ? (isVid ? `✓ Video loaded (${st.text})` : `✓ Picture loaded (${st.text})`) : `✗ ${st.text}`) : '✗ Picture file not found — import it again',
            st && st.gone ? el('button', { class: 'btn small primary', style: 'margin-left:8px', onclick: async () => { await findFile(fileById(h.bgFile)); draw(); } }, 'Find the file…') : null) : null,
          isVid ? el('div', { style: 'margin:0 0 10px' }, el('div', { class: 'muted', style: 'font-size:.85em;margin-bottom:6px' }, '🔁 The video plays round and round by itself while the holding slide is on air.'),
            check(' Sound of the video', !!h.bgSound, v => { h.bgSound = v; done(); refreshOnAir(getShot('shot_hold')); const m = rt.files.get(h.bgFile); if (m && m.el) m.el.dispatchEvent(new Event('lsloop')); refresh('editor'); })) : null,
          h.bgFile ? el('div', null,
            el('div', { class: 'field' }, el('span', null, 'Picture style'), select(isVid ? [['side', 'Video on the right, dark panel behind text'], ['full', 'Video fills the whole slide']] : [['side', 'Picture on the right, dark panel behind text'], ['full', 'Picture fills the whole slide']], h.bgStyle, v => { h.bgStyle = v; done(); draw(); })),
            slider({ label: 'Darken', min: 0, max: 0.9, step: 0.01, value: h.dim ?? 0.35, reset: 0.35, fmt: v => `${Math.round(v * 100)}%`, onInput: v => { h.dim = v; done(); } }),
            isVid ? null : slider({ label: 'Blur', min: 0, max: 20, step: 1, value: h.blur || 0, reset: 0, fmt: v => v ? `${v}` : 'off', onInput: v => { h.blur = v; done(); } }),
            slider({ label: 'Zoom', min: 1, max: 2.5, step: 0.01, value: h.zoom || 1, reset: 1, fmt: v => `${Math.round(v * 100)}%`, onInput: v => { h.zoom = v; done(); } }),
            slider({ label: 'Move left / right', min: 0, max: 1, step: 0.01, value: h.focusX ?? 0.5, reset: 0.5, fmt: v => `${Math.round(v * 100)}`, onInput: v => { h.focusX = v; done(); } }),
            slider({ label: 'Move up / down', min: 0, max: 1, step: 0.01, value: h.focusY ?? 0.5, reset: 0.5, fmt: v => `${Math.round(v * 100)}`, onInput: v => { h.focusY = v; done(); } }),
            h.bgStyle === 'side' ? slider({ label: 'Edge fade', min: 0.05, max: 1, step: 0.01, value: h.fade ?? 0.5, reset: 0.5, fmt: v => `${Math.round(v * 100)}%`, onInput: v => { h.fade = v; done(); } }) : null) : null,
          el('h3', null, 'Colours (when there is no picture)'),
          el('div', { class: 'row wrap', style: 'gap:14px' }, colorIn('Colour 1', h.bgColor, v => { h.bgColor = v; done(); }), colorIn('Colour 2', h.bgColor2 || h.bgColor, v => { h.bgColor2 = v; done(); })));
      } else {
        put(side,
          el('div', { class: 'field' }, el('span', null, 'The clock shows'), select([['clock', 'The time now'], ['countdown', 'Countdown to a start time'], ['youtube', 'Countdown to the YouTube event time']], h.mode, v => { h.mode = v; done(); draw(); })),
          h.mode === 'countdown' ? el('div', { class: 'field' }, el('span', null, 'Service starts at'), el('input', { type: 'time', value: h.target, oninput: e => { h.target = e.target.value; done(); } })) : null,
          h.mode !== 'clock' ? check(' Press START SERVICE automatically when the countdown ends', h.autoStart, v => { h.autoStart = v; done(); }) : null,
          el('div', { class: 'field', style: 'margin-top:10px' }, el('span', null, 'Date and countdown words'), select([['', 'English only'], ['ru', 'English and Russian (switch every 6 s)'], ['uk', 'English and Ukrainian (switch every 6 s)']], h.lang2 || '', v => { h.lang2 = v; done(); })),
          el('div', { style: 'margin:10px 0' }, check(' Mute the cameras / sound desk while the holding slide is on air (its music still plays)', h.mute !== false, v => { h.mute = v; done(); refreshOnAir(getShot('shot_hold')); })),
          el('div', { class: 'field' }, el('span', null, 'Sound fades in when leaving the slide'), select([[300, 'Quick — 0.3 s'], [1000, '1 second'], [1500, '1.5 seconds'], [2000, '2 seconds'], [3000, '3 seconds'], [5000, '5 seconds']], h.audioFade ?? 1500, v => { h.audioFade = +v; done(); })),
          el('div', { class: 'muted', style: 'font-size:.85em' }, 'To move or resize the clock, click it on the slide (Text & items tab).'));
      }
      put(side, el('div', { class: 'row', style: 'margin-top:16px' }, el('span', { class: 'grow' }), el('button', { class: 'btn primary', onclick: () => { closeModal(); refresh('media'); refresh('shots'); } }, 'Done')));
      { const si = side.querySelector('.hd-item.sel'); if (si) si.scrollIntoView({ block: 'nearest' }); } // (the one picked, in sight in a long list)
    };
    draw();
    openModal('Design the holding slide', el('div', { class: 'hold-designer' }, el('div', { class: 'hd-stage' }, pv, el('div', { class: 'muted', style: 'font-size:.85em;margin-top:6px' }, 'Click an item on the slide to select it, then drag it to move it.')), side));
    cancelAnimationFrame(raf); raf = requestAnimationFrame(paint);
  }
  function roundRectPath(g, x, y, w, h, r) { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); }
  engine.setSource('hold', holdCanvas, 'image');
  let lastHoldSec = -1;
  // the clock on the holding slide is redrawn every second only while the slide is on the Program / Preview or its
  // designer is open; otherwise every 10 s (enough for its shot tile) — redrawing a full-size slide is not free
  let holdStale = true, holdLazyAt = 0;
  setInterval(() => {
    const s2 = Math.floor(Date.now() / 1000);
    const shown = engine.usedRecently('hold', 1500) || !!document.querySelector('.hold-stage');
    if (shown) { if (s2 !== lastHoldSec || holdStale) { lastHoldSec = s2; holdStale = false; drawHold(); } }
    else if (Date.now() - holdLazyAt > 10000) { holdLazyAt = Date.now(); lastHoldSec = s2; holdStale = true; drawHold(); }
  }, 100);

  /* ================= labels ================= */
  function setLabelVisible(id, on) {
    if (id && id.startsWith('spk_')) { if (on) showSpeaker(id); else if (rt.speakerId === id) hideSpeaker(); return; }
    const L = show.labels.find(l => l.id === id);
    if (!L) return;
    engine.setLabel(L, on);
    clearTimeout(rt.labelTimers.get(id));
    rt.hideAt.delete(id);
    if (on && L.autoHide > 0) { rt.labelTimers.set(id, setTimeout(() => setLabelVisible(id, false), L.autoHide * 1000)); rt.hideAt.set(id, { at: Date.now() + L.autoHide * 1000, total: L.autoHide * 1000 }); }
    refreshLabelStates();
  }
  const toggleLabel = id => setLabelVisible(id, !engine.labelVisible(id));
  show.labels.forEach(l => engine.setLabel(l, false));

  /* ================= speakers: one-click name captions for the person talking ================= */
  const SPK = '__speaker';
  const speakerLabel = p => ({ id: SPK, title: p.name, subtitle: p.title, style: show.speakerStyle.style, color: show.speakerStyle.color, design: show.speakerStyle.design });
  // countdown until a caption hides itself: shown on its tile and on the Hide button
  rt.hideAt = new Map();
  setInterval(() => {
    const now = Date.now();
    let spkLeft = 0;
    document.querySelectorAll('.spk[data-spk], .gtile[data-gid]').forEach(t => {
      const id = t.dataset.spk || t.dataset.gid, h = rt.hideAt.get(id);
      const left = h ? Math.max(0, h.at - now) : 0;
      t.style.setProperty('--cd', h ? left / h.total : 0);
      t.classList.toggle('counting', !!h && left > 0);
      const air = t.querySelector('.spk-air');
      if (air && h && left > 0) air.textContent = `ON AIR · ${Math.ceil(left / 1000)} s`;
      if (t.dataset.spk && left > 0) spkLeft = left;
    });
    const b = document.querySelector('#spkHide span');
    if (b) b.textContent = spkLeft ? `Hide · ${Math.ceil(spkLeft / 1000)} s` : 'Hide';
    for (const [id, h] of rt.hideAt) if (h.at < now - 500) rt.hideAt.delete(id);
  }, 150);
  function showSpeaker(id) {
    const p = show.speakers.find(x => x.id === id);
    if (!p) return;
    clearTimeout(rt.speakerTimer); clearTimeout(rt.speakerSwap);
    const go = () => {
      if (['opening', 'running'].includes(rt.service)) chAdd('speaker', p.title ? `${p.name} — ${p.title}` : p.name);
      rt.speakerObj = speakerLabel(p);
      engine.setLabel(rt.speakerObj, true);
      rt.speakerId = id;
      refreshSpeakerStates();
      const sec = show.speakerStyle.autoHide;
      if (sec > 0) { rt.speakerTimer = setTimeout(hideSpeaker, sec * 1000); rt.hideAt.set(id, { at: Date.now() + sec * 1000, total: sec * 1000 }); }
    };
    if (rt.speakerObj && engine.labelVisible(SPK) && rt.speakerId !== id) {
      // another person's caption is up: slide it out, then bring the new one in
      engine.setLabel(rt.speakerObj, false);
      rt.speakerId = id; refreshSpeakerStates();
      rt.speakerSwap = setTimeout(go, labelAnimMs(rt.speakerObj, true) + 80);
    } else go();
  }
  function hideSpeaker() {
    if (rt.armedSpk) armSpeaker(null);
    clearTimeout(rt.speakerTimer); clearTimeout(rt.speakerSwap);
    show.speakers.forEach(p => rt.hideAt.delete(p.id));
    if (rt.speakerObj) engine.setLabel(rt.speakerObj, false);
    rt.speakerId = null;
    refreshSpeakerStates();
  }
  const speakerOnAir = id => rt.speakerId === id && engine.labelVisible(SPK);
  function toggleSpeaker(id) { if (speakerOnAir(id)) hideSpeaker(); else showSpeaker(id); }
  function hideAllGraphics() { show.labels.forEach(l => { if (engine.labelVisible(l.id)) setLabelVisible(l.id, false); }); hideSpeaker(); }

  /* ================= outputs: YouTube stream + recording ================= */
  function pickMime() {
    const c = ['video/x-matroska;codecs=avc1,opus', 'video/webm;codecs=h264,opus', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
    return c.find(m => window.MediaRecorder && MediaRecorder.isTypeSupported(m)) || '';
  }
  const codecOf = m => /avc1|h264/.test(m) ? 'h264' : /vp9/.test(m) ? 'vp9' : 'vp8';
  function streamURL() {
    const y = settings.youtube;
    if (y.server === 'custom') return (y.custom || '').trim().replace(/\/$/, '') + (y.key ? '/' + y.key.trim() : '');
    return y.server.replace(/\/$/, '') + '/' + (y.key || '').trim();
  }
  /* ---------- one encoder for everything that goes out ----------
     The stream and the recording each ran their own MediaRecorder: the program picture was captured and encoded
     twice at the same time, which roughly doubled the load (the 22 Nov log: CPU 20% → 60–87% with both running).
     Now one MediaRecorder runs while anything is going out and the stream and the recording both take its output.
     Whoever starts later joins at the next keyframe (about once a second). */
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const concatU8 = (a, b) => { const n = new Uint8Array(a.length + b.length); n.set(a, 0); n.set(b, a.length); return n; };
  const Feed = {
    rec: null, subs: [],
    bitrate() { const o = settings.output; return clamp(Math.max(o.bitrate * 2000, (o.recordBitrate || 0) * 3000), 10e6, 30e6); },
    running() { return !!(this.rec && this.rec.state !== 'inactive'); },
    start(mime) {
      this.track = engine.videoTrack().clone();
      const ms = new MediaStream([this.track, ...mixer.stream().getAudioTracks()]);
      this.scan = new EbmlScanner(); this.offset = 0; this.pre = new Uint8Array(0); this.header = null; this.hist = []; this.chain = Promise.resolve();
      this.mime = mime;
      this.rec = new MediaRecorder(ms, { mimeType: mime, videoBitsPerSecond: this.bitrate(), audioBitsPerSecond: 510000, videoKeyFrameIntervalDuration: 1000 });
      // each piece is read right away (in parallel) and handled in order, so nothing piles up
      this.rec.ondataavailable = e => { if (!e.data || !e.data.size) return; const ab = e.data.arrayBuffer(); this.chain = this.chain.then(() => ab).then(b => this._data(new Uint8Array(b))).catch(() => {}); };
      for (const sub of this.subs) sub.joined = true; // whoever is here at the start gets everything from the beginning
      this.rec.start(250);
      logEvent('ENCODER', `shared encoder started (${(this.bitrate() / 1e6).toFixed(0)} Mbps, keyframe about every second)`);
    },
    _send(sub, u8) { const id = sub.id; sub.chain = sub.chain.then(() => S.outWrite(id, u8.buffer.byteLength === u8.length ? u8.buffer : u8.slice().buffer)).catch(() => {}); },
    _data(u8) {
      const at = this.offset; this.offset += u8.length;
      const evs = this.scan.push(u8);
      if (!this.header) { this.pre = concatU8(this.pre, u8); if (this.scan.headerEnd >= 0) { this.header = this.pre.slice(0, this.scan.headerEnd); this.pre = null; } }
      // keep the last few seconds, so a newcomer can begin exactly at a keyframe cluster (whose first video block
      // may only arrive in a later piece than the cluster's start — 24 Nov log: the recording began mid-cluster)
      this.hist.push({ at, u8 });
      while (this.hist.length > 32) this.hist.shift();
      for (const sub of this.subs) if (sub.joined && !sub.justJoined) this._send(sub, u8);
      for (const sub of this.subs) sub.justJoined = false;
      const key = evs.filter(e => e.type === 'key' && this.hist.length && e.offset >= this.hist[0].at).pop();
      if (key && this.header) {
        const waiting = this.subs.filter(sub => !sub.joined);
        if (waiting.length) {
          const parts = this.hist.filter(h => h.at + h.u8.length > key.offset);
          let tail = new Uint8Array(0);
          for (const h of parts) tail = concatU8(tail, h.at >= key.offset ? h.u8 : h.u8.subarray(key.offset - h.at));
          for (const sub of waiting) { this._send(sub, concatU8(this.header, tail)); sub.joined = true; sub.justJoined = false; if (sub.onJoin) sub.onJoin(true); }
        }
      }
    },
    // add an output; resolves true once it is receiving data (false if no keyframe came in time)
    join(id, mime) {
      const sub = { id, joined: false, chain: Promise.resolve(), t0: performance.now() };
      this.subs.push(sub);
      if (!this.running()) { this.start(mime); return Promise.resolve(true); }
      if (this.mime !== mime) { this.subs = this.subs.filter(x => x !== sub); return Promise.resolve(false); }
      return new Promise(res => {
        sub.onJoin = ok => { sub.onJoin = null; logEvent('ENCODER', `joined the shared encoder after ${Math.round(performance.now() - sub.t0)} ms`); res(ok); };
        setTimeout(() => { if (!sub.joined && sub.onJoin) { sub.onJoin = null; this.subs = this.subs.filter(x => x !== sub); res(false); } }, 5000);
      });
    },
    async leave(id) {
      const sub = this.subs.find(x => x.id === id);
      if (!sub) return;
      if (this.subs.length === 1 && this.running()) {
        // the last one out: stop the encoder so its final bytes are written
        const rec = this.rec; this.rec = null;
        await Promise.race([new Promise(res => { rec.addEventListener('stop', res, { once: true }); rec.stop(); }), wait(3000)]);
        await Promise.race([this.chain, wait(3000)]);
        if (this.track) this.track.stop();
        logEvent('ENCODER', 'shared encoder stopped');
      } else if (this.running()) {
        // hand over what has been encoded so far before letting go
        this.rec.requestData(); await wait(150); await Promise.race([this.chain, wait(1500)]);
      }
      this.subs = this.subs.filter(x => x !== sub);
      await Promise.race([sub.chain, wait(3000)]);
    }
  };

  /* own encoder settings for the stream and for the recording (Settings → Live stream quality / Recording quality,
     like Wirecast's encoder presets); kept in settings.output.liveAdv and settings.output.rec */
  const REC_DEF = () => ({ on: false, encoder: '', w: 0, h: 0, fps: 0, speed: '', profile: 'high', gop: 0, cbr: false, aligned: false, x264: '', channels: 2, rate: 48000, timecode: false });
  const ADV_KEY = { live: 'liveAdv', rec: 'rec' };
  const advSettings = kind => { const r = settings.output[ADV_KEY[kind]]; return r && r.on ? Object.assign(REC_DEF(), r) : null; };
  const SPEEDS = {
    x264: [['ultrafast', '1 - Ultra fast encoding'], ['superfast', '2 - Super fast encoding'], ['veryfast', '3 - Very fast encoding'], ['faster', '4 - Faster encoding'], ['fast', '5 - Fast encoding'], ['medium', '6 - Medium (best picture, most processor)']],
    nvenc: [['p1', '1 - Fastest'], ['p2', '2 - Faster'], ['p3', '3 - Fast'], ['p4', '4 - Medium'], ['p5', '5 - Slow (better picture)'], ['p6', '6 - Slower'], ['p7', '7 - Slowest (best picture)']],
    qsv: [['veryfast', '1 - Very fast'], ['faster', '2 - Faster'], ['fast', '3 - Fast'], ['medium', '4 - Medium'], ['slow', '5 - Slow'], ['slower', '6 - Slower'], ['veryslow', '7 - Very slow (best picture)']],
    amf: [['speed', '1 - Speed'], ['balanced', '2 - Balanced'], ['quality', '3 - Quality']]
  };
  const SPEED_DEF = { x264: 'veryfast', nvenc: 'p4', qsv: 'veryfast', amf: 'speed' };
  function recAdvText(r, enc) {
    const sp = (SPEEDS[enc] || []).find(x => x[0] === r.speed) || (SPEEDS[enc] || []).find(x => x[0] === SPEED_DEF[enc]) || ['', ''];
    return [enc, r.w && r.h ? `${r.w}×${r.h}` : 'program size', r.fps ? `${r.fps} fps` : 'program fps', sp[1], r.profile, r.gop ? `key frame every ${r.gop}` : 'key frame default',
      r.cbr ? 'strict CBR' : 'average bitrate', r.aligned ? 'aligned key frames' : '', r.x264 && enc === 'x264' ? `x264 ${r.x264}` : '', r.channels === 1 ? 'mono' : 'stereo', `${r.rate === 44100 ? '44.1' : '48'} kHz`, r.timecode ? 'timecode' : ''].filter(Boolean).join(' · ');
  }
  // the time of day as a timecode (non-drop), so an editor shows when each moment was recorded
  function timecodeNow(fps) {
    const d = new Date(), z = n => String(n).padStart(2, '0'), r = Math.round(fps || 30);
    return `${z(d.getHours())}:${z(d.getMinutes())}:${z(d.getSeconds())}:${z(Math.min(r - 1, Math.floor(d.getMilliseconds() / 1000 * r)))}`;
  }

  class Output {
    // dest: one of the extra stream destinations (Facebook, another channel …); none = the YouTube stream / recording
    constructor(kind, dest) { this.kind = kind; this.dest = dest || null; this.active = false; this.id = null; this.chain = Promise.resolve(); }
    async start() {
      const o = settings.output, D = this.dest;
      const kbps = D && D.own ? D.bitrate || 6000 : o.bitrate, akbps = D && D.own ? D.audioBitrate || 128 : o.audioBitrate;
      const url = D ? destURL(D) : this.kind === 'stream' ? streamURL() : '', who = D ? D.name : this.kind;
      if (rt.eng) { // native engine: it already has the finished picture and sound; FFmpeg is started next to it
        if (!rt.eng.ready) throw new Error('The native engine is still starting — try again in a moment.');
        const rec = D ? destAdv(D) : advSettings(this.kind === 'stream' ? 'live' : 'rec'), enc0 = rec && rec.encoder ? rec.encoder : o.encoder;
        const fb = rt.encFallback && rt.encFallback.for === enc0 ? rt.encFallback.level : 0;
        const encoder = fb >= 2 ? 'x264' : enc0, safe = fb === 1;
        this.enc0 = enc0; this.conv = !!(rec && rec.fps > 0 && Math.abs(rec.fps - o.fps) > 0.1);
        const fx = vstMs(); // the master plug-ins put the sound this much behind: the picture waits for it
        const base = { engine: true, width: o.width, height: o.height, videoDelayMs: (o.videoDelayMs ?? 20) + fx, fps: o.fps, encoder, safe, engineEncoder: o.engineEncoder === 'on' };
        if (fx) logEvent('ENCODER', `${this.kind}: picture delayed ${(o.videoDelayMs ?? 20) + fx} ms (sync ${o.videoDelayMs ?? 20} + plug-ins ${fx})`);
        const opts = this.kind === 'stream'
          ? Object.assign({ kind: 'stream', url, bitrate: kbps, audioBitrate: akbps, adv: rec }, base)
          : Object.assign({ kind: 'record', dir: settings.recordDir, name: show.showName, fileBase: recBaseNow(), bitrate: o.recordBitrate, audioBitrate: o.recordAudioBitrate || 256, adv: rec, timecode: this.tc || (rec && rec.timecode ? timecodeNow(rec.fps || o.fps) : ''), group: this.group || '', groupSize: this.groupSize || 0,
            tracks: tracksOn().map(t => ({ n: t.n, name: trackName(t) })) }, base);
        if (opts.kind === 'record' && opts.tracks.length) logEvent('RECORD', `sound tracks: 1 Program${opts.tracks.map(t => ` · ${t.n} ${t.name}`).join('')}`);
        if (rec) logEvent('ENCODER', `${who}: own encoder settings — ${recAdvText(rec, encoder)}`);
        const r = await S.outStart(opts);
        if (!r || r.error) throw new Error(r ? r.error : 'Encoder did not start');
        this.id = r.id; this.viaEngine = true; this.active = true;
        logEvent('ENCODER', `${who}: fed by the native engine (${encoder})`);
        return;
      }
      const mime = pickMime();
      if (!mime) throw new Error('This computer cannot encode video in the app.');
      // if the graphics-card encoder refused to start: 1 = plain settings, 2 = software encoder (for this session)
      const rec = D ? destAdv(D) : advSettings(this.kind === 'stream' ? 'live' : 'rec'), enc0 = rec && rec.encoder ? rec.encoder : o.encoder;
      const fb = rt.encFallback && rt.encFallback.for === enc0 ? rt.encFallback.level : 0;
      const encoder = fb >= 2 ? 'x264' : enc0, safe = fb === 1;
      this.enc0 = enc0; this.conv = !!(rec && rec.fps > 0 && Math.abs(rec.fps - o.fps) > 0.1);
      const opts = this.kind === 'stream'
        ? { kind: 'stream', url, fps: o.fps, bitrate: kbps, encoder, safe, audioBitrate: akbps, inputCodec: codecOf(mime), adv: rec, width: engine.W, height: engine.H }
        : { kind: 'record', dir: settings.recordDir, name: show.showName, fileBase: recBaseNow(), fps: o.fps, encoder, safe, bitrate: o.recordBitrate, audioBitrate: o.recordAudioBitrate || 256, inputCodec: codecOf(mime), adv: rec, timecode: rec && rec.timecode ? timecodeNow(rec.fps || o.fps) : '', width: engine.W, height: engine.H };
      if (rec) logEvent('ENCODER', `${who}: own encoder settings — ${recAdvText(rec, encoder)}`);
      const r = await S.outStart(opts);
      if (!r || r.error) throw new Error(r ? r.error : 'Encoder did not start');
      this.id = r.id;
      // shared encoder: for everything FFmpeg encodes again (the stream; the recording with a graphics-card encoder)
      const reencode = this.kind === 'stream' || ['nvenc', 'qsv', 'amf'].includes(encoder) || !!rec;
      if (reencode && settings.sharedEncoder !== false && window.EbmlScanner && codecOf(mime) === 'h264') {
        this.shared = true;
        if (await Feed.join(this.id, mime)) { this.active = true; return; }
        this.shared = false;
        logEvent('ENCODER', `${this.kind}: could not join the shared encoder in time — using its own`);
      }
      this.track = engine.videoTrack().clone();
      const ms = new MediaStream([this.track, ...mixer.stream().getAudioTracks()]);
      // the picture handed to FFmpeg: when FFmpeg encodes it again (always for the stream; for the recording with a
      // graphics-card encoder) it gets a clean, high-quality copy, so the final file is not compressed twice at a low rate
      const reenc = this.kind === 'stream' || ['nvenc', 'qsv', 'amf'].includes(encoder) || !!rec;
      const vbps = this.kind === 'stream' ? clamp(kbps * 2000, 8e6, 30e6) : reenc ? clamp(o.recordBitrate * 3000, 10e6, 100e6) : clamp(o.recordBitrate * 1000, 1e6, 100e6);
      this.rec = new MediaRecorder(ms, { mimeType: mime, videoBitsPerSecond: vbps, audioBitsPerSecond: 510000 });
      const id = this.id;
      this.rec.ondataavailable = e => {
        if (!e.data || !e.data.size) return;
        const ab = e.data.arrayBuffer();
        this.chain = this.chain.then(() => ab).then(b => S.outWrite(id, b)).catch(() => {});
      };
      this.rec.start(250);
      this.active = true;
    }
    async stopRecorder() {
      if (this.viaEngine) return;
      if (this.shared) { this.shared = false; await Feed.leave(this.id); return; }
      if (this.rec && this.rec.state !== 'inactive') await new Promise(res => { this.rec.addEventListener('stop', res, { once: true }); this.rec.stop(); });
      await this.chain;
      if (this.track) this.track.stop();
    }
    async stop() { this.active = false; await this.stopRecorder(); if (this.id) await S.outStop(this.id); }
  }

  /* ---------- more destinations: the same program to several places at once (Facebook, another YouTube channel,
     any RTMP / RTMPS / SRT server). Each has its own encoder and its own reconnect, so one failing never stops the
     others. They start with GO LIVE and stop with END STREAM. ---------- */
  const STREAM_SERVICES = {
    facebook: { name: 'Facebook Live', url: 'rtmps://live-api-s.facebook.com:443/rtmp/', kbps: 6000 },
    youtube: { name: 'YouTube — another channel', url: 'rtmps://a.rtmps.youtube.com:443/live2', kbps: 0 },
    custom: { name: 'Other server (RTMP / RTMPS / SRT)', url: '', kbps: 6000 }
  };
  function destURL(D) {
    const base = String((D.service === 'custom' ? D.server : (STREAM_SERVICES[D.service] || {}).url) || '').trim(), key = String(D.key || '').trim();
    if (!key || /^srt:/i.test(base)) return base;
    return base.replace(/\/+$/, '') + '/' + key;
  }
  const destReady = D => !!D.on && (D.service === 'custom' ? /^(rtmps?|srt):\/\//i.test(String(D.server || '').trim()) : !!String(D.key || '').trim());
  // "same as the YouTube stream" = the same settings, encoded once more for this destination
  const destAdv = D => D.own ? Object.assign(REC_DEF(), D.adv || {}, { on: true }) : advSettings('live');
  rt.extras = new Map(); // destination id → { D, out, stats, state, tries, timer }
  async function startExtra(D) {
    const X = rt.extras.get(D.id) || { D, tries: 0 };
    X.D = D; X.state = 'starting'; clearTimeout(X.timer); rt.extras.set(D.id, X);
    renderHeader();
    try {
      const out = new Output('stream', D); await out.start();
      if (rt.extras.get(D.id) !== X || !rt.live) { out.stop(); return; }
      X.out = out; X.state = 'on'; X.stats = null; logEvent('STREAM', `${D.name}: started`);
    } catch (e) { X.out = null; logEvent('STREAM', `${D.name}: could not start — ${e.message}`); retryExtra(X, e.message); }
    renderHeader();
  }
  function retryExtra(X, why) {
    if (!rt.live || rt.extras.get(X.D.id) !== X) return;
    X.state = 'retry'; X.why = why || ''; X.tries++;
    if (X.tries === 1) toast(`${X.D.name}: ${why || 'the stream stopped'} — trying again…`, 'error');
    X.timer = setTimeout(() => { if (rt.live && rt.extras.get(X.D.id) === X) startExtra(X.D); }, Math.min(30000, 3000 * X.tries));
    renderHeader();
  }
  async function stopExtra(id) {
    const X = rt.extras.get(id); if (!X) return;
    rt.extras.delete(id); clearTimeout(X.timer);
    if (X.out) await X.out.stop().catch(() => {});
    logEvent('STREAM', `${X.D.name}: stopped`); renderHeader();
  }
  const stopExtras = () => Promise.all([...rt.extras.keys()].map(stopExtra));
  function extraEvent(ev) {
    const X = [...rt.extras.values()].find(x => x.out && x.out.id === ev.id);
    if (!X) return false;
    if (ev.type === 'stats') { X.stats = ev; if (X.tries && ev.frame > 30) { X.tries = 0; toast(`${X.D.name} is streaming again.`, 'ok'); } }
    else if (ev.type === 'exit') {
      logEvent('STREAM', `${X.D.name}: encoder ${ev.expected ? 'finished' : 'stopped'}${ev.error ? ` — ${ev.error}` : ''}`);
      if (!ev.expected) { X.out = null; retryExtra(X, ev.error); }
    }
    return true;
  }
  async function goLive() {
    if (!settings.youtube.key && settings.youtube.server !== 'custom') { toast('Add your YouTube stream key first.', 'error'); openSettings('youtube'); return; }
    mixer.resume();
    const btn = $('#btnLive'); btn.disabled = true; btn.textContent = 'STARTING…';
    try {
      rt.live = new Output('stream');
      await rt.live.start();
      rt.liveStart = Date.now(); rt.liveStats = null; rt.reconnects = 0; resetFrameStats();
      { const c = chCur(true); if (!c.liveAt) { c.liveAt = rt.liveStart; chSave(); } }
      S.setLive(true);
      document.body.classList.add('is-live');
      if (settings.autoRecord && !rt.rec) startRec();
      ytAfterGoLive();
      for (const D of (settings.streams || []).filter(destReady)) startExtra(D);
    } catch (e) { rt.live = null; toast(`Could not go live: ${e.message}`, 'error'); }
    btn.disabled = false; renderHeader();
  }
  async function stopLive() {
    const o = rt.live; if (!o) return;
    rt.live = null; rt.reconnecting = false;
    await Promise.all([o.stop(), stopExtras()]);
    S.setLive(!!rt.rec);
    document.body.classList.remove('is-live');
    toast(`Stream ended after ${fmt((Date.now() - rt.liveStart) / 1000)}.`, 'ok');
    renderHeader();
  }
  async function reconnect(fast) {
    const o = rt.live; if (!o) return;
    rt.reconnecting = true; renderHeader();
    await o.stopRecorder();
    const wait = fast || Math.min(15000, 2000 * (1 + (rt.reconnects || 0)));
    rt.reconnects = (rt.reconnects || 0) + 1;
    setTimeout(async () => {
      if (rt.live !== o) return;
      try { const n = new Output('stream'); await n.start(); rt.live = n; rt.reconnecting = false; rt.reconnPending = true; }
      catch (e) { reconnect(); }
      renderHeader();
    }, wait);
  }
  async function startRec() {
    if (rt.iso.size) await stopIso();
    try {
      // ISO: the recording and every camera file start on the same frame with the same timecode (native engine)
      const C = isoCfg(), iso = C.on && rt.eng && rt.eng.ready ? isoCams() : [];
      if (C.on && !rt.eng) toast('ISO recording needs the native engine — only the program is recorded.', 'error');
      const out = new Output('record');
      if (iso.length) { out.group = uid('g'); out.groupSize = iso.length + 1; out.tc = timecodeNow(settings.output.fps); }
      rt.rec = out; await out.start(); rt.recStart = Date.now(); out.startAt = rt.recStart; S.setLive(true);
      { const c = chCur(true); if (!c.recAt) { c.recAt = rt.recStart; chSave(); } }
      if (iso.length) await startIso(iso, out.group, out.groupSize, out.tc);
      if (arCfg().auto === 'rec' && !rt.arec) startRecAudio('rec');
    } catch (e) { rt.rec = null; toast(`Could not record: ${e.message}`, 'error'); }
    renderHeader();
  }
  async function stopRec() {
    const o = rt.rec; rt.rec = null;
    if (rt.arec && rt.arec.by === 'rec') stopRecAudio();
    if (o && o.id) await chToRecording(o.id, o.startAt || rt.recStart).catch(() => {});
    await Promise.all([o ? o.stop() : null, stopIso()]); S.setLive(!!rt.live); renderHeader();
  }

  /* ---------- the sound alone in its own file (WAV or MP3) — Dec 2026 ----------
     The finished program sound (what the stream hears), whichever picture engine runs, with or without the video
     recording. rt.arec = { id, at, by, end }; by: '' the button, 'rec' started with the video recording, 'service' with
     START SERVICE — what started by itself also stops by itself; what you started, you stop. */
  const AR_DEF = () => ({ format: 'wav', bits: 24, wavRate: 48000, kbps: 320, mp3Rate: 48000, channels: 2, auto: 'manual', button: true });
  const arCfg = () => Object.assign(AR_DEF(), settings.recAudio || {});
  const arText = C => `${C.format === 'mp3' ? `MP3 ${C.kbps} kbps` : `WAV ${C.bits} bit`} · ${(C.format === 'mp3' ? C.mp3Rate : C.wavRate) / 1000} kHz · ${C.channels === 1 ? 'mono' : 'stereo'}`;
  async function startRecAudio(by) {
    if (rt.arec) return;
    const A = rt.arec = { id: null, at: Date.now(), by: by || '', end: null, stop: false }, C = arCfg();
    try {
      mixer.resume();
      const q = []; // (sound from the first moment, while the encoder is still starting)
      const give = pcm => { if (A.id) S.outWrite(A.id, pcm.buffer); else q.push(pcm); };
      A.end = await mixer.recordTap(give); A.at = Date.now();
      const r = await S.outStart({ kind: 'audio', dir: settings.recordDir, name: show.showName, fileBase: recBaseNow(), inRate: mixer.ctx.sampleRate, format: C.format, bits: C.bits, kbps: C.kbps, rate: C.format === 'mp3' ? C.mp3Rate : C.wavRate, channels: C.channels });
      if (!r || r.error) throw new Error(r ? r.error : 'Encoder did not start');
      A.id = r.id; for (const p of q.splice(0)) S.outWrite(A.id, p.buffer);
      logEvent('RECORD', `sound recording started: ${arText(C)}${by ? ` (with ${by === 'rec' ? 'the video recording' : 'START SERVICE'})` : ''}`);
      if (rt.gated && !A.by) toast('Recording the sound. The holding screen (or black) keeps the program silent, so the file is silent too until a camera is on air.', '');
      if (A.stop) { rt.arec = A; await stopRecAudio(); }
    } catch (e) { if (A.end) A.end(); if (rt.arec === A) rt.arec = null; toast(`Could not record the sound: ${e.message}`, 'error'); }
    renderHeader();
  }
  async function stopRecAudio() {
    const A = rt.arec; if (!A) return;
    if (!A.id) { A.stop = true; return; } // (still starting: stopped as soon as it has started)
    rt.arec = null; renderHeader();
    await A.end();               // the last piece of sound first…
    await S.outStop(A.id);       // …then the file is closed
    logEvent('RECORD', 'sound recording stopped');
  }
  function audioRecEvent(ev) {
    if (ev.type === 'log') { logEvent('ENCODER', `sound: ${String(ev.line).slice(0, 300)}`); return; }
    if (ev.type !== 'exit') return;
    if (ev.file) toast(`Sound saved: ${ev.file}`, 'ok', S.showFile ? { label: 'Show', fn: () => S.showFile(ev.file) } : null);
    if (ev.expected) return;
    toast(`Sound recording stopped: ${ev.error || 'encoder closed'}`, 'error'); logEvent('RECORD', `sound recording stopped by itself: ${ev.error || ''}`);
    const A = rt.arec; if (A && A.id === ev.id) { rt.arec = null; if (A.end) A.end(); renderHeader(); }
  }
  // Settings → Recording → Sound recording
  function recAudioBlock() {
    const box = el('div'), F = (label, ctl) => el('div', { class: 'field' }, el('span', null, label), ctl);
    const draw = () => {
      const C = arCfg(), mp3 = C.format === 'mp3', hz = mp3 ? C.mp3Rate : C.wavRate;
      const set = (k, v) => { settings.recAudio = Object.assign(arCfg(), { [k]: v }); saveSettings(); logEvent('SETTINGS', `sound recording: ${arText(arCfg())} · ${arCfg().auto}`); draw(); renderHeader(); };
      const mbh = (mp3 ? C.kbps * 1000 / 8 : hz * C.channels * C.bits / 8) * 3600 / 1e6;
      box.replaceChildren(
        F('Format', select([['wav', 'WAV — full quality, for editing'], ['mp3', 'MP3 — small file, for sending']], C.format, v => set('format', v))),
        mp3 ? F('Bitrate', select([96, 128, 160, 192, 224, 256, 320].map(k => [k, `${k} kbps`]), C.kbps, v => set('kbps', +v)))
          : F('Bit depth', select([[16, '16 bit (as on a CD)'], [24, '24 bit (studio)'], [32, '32 bit float']], C.bits, v => set('bits', +v))),
        F('Sample rate', select((mp3 ? [32000, 44100, 48000] : [44100, 48000, 88200, 96000]).map(h => [h, `${h / 1000} kHz`]), hz, v => set(mp3 ? 'mp3Rate' : 'wavRate', +v))),
        F('Channels', select([[2, 'Stereo'], [1, 'Mono']], C.channels, v => set('channels', +v))),
        F('Start by itself', select([['manual', 'Never — only with the 🎙 SOUND button'], ['rec', 'Together with the video recording'], ['service', 'With START SERVICE (stops with END SERVICE)']], C.auto, v => set('auto', v))),
        check(' Show the 🎙 SOUND button at the top', C.button !== false, v => set('button', v)),
        el('div', { class: 'muted', style: 'font-size:.85em' }, `About ${Math.round(mbh)} MB per hour.`),
        el('div', { class: 'muted', style: 'font-size:.85em' }, 'The same sound as the stream, in its own file in the recordings folder, with or without the video recording. The program works at 48 kHz: a higher rate makes a bigger file, not a better sound. Changes are used from the next sound recording.'));
    };
    draw(); return box;
  }

  /* ---------- ISO recording: each camera in its own file as well (native engine). Every file has the program sound,
     starts on the same frame as the recording and carries the same timecode, so editors line them up by themselves. */
  /* the recording's file name from the pattern in Settings → Recording (Dec 2026: the user wanted the weekday, date and year
     on the file). Day and month names in the interface's language. The program adds “ (2)” if such a file is already there. */
  const REC_NAME_DEF = '{show} {year}-{month}-{day} {time}';
  const REC_TOKENS = [['{show}', 'Show name'], ['{weekday}', 'Weekday'], ['{d}', 'Day'], ['{day}', 'Day 01'], ['{monthname}', 'Month name'], ['{month}', 'Month 01'], ['{year}', 'Year'], ['{time}', 'Time']];
  function recFileBase(pattern, d = new Date()) {
    const loc = (window.I18N && window.I18N.lang === 'ru') ? 'ru-RU' : 'en-US';
    const p = n => String(n).padStart(2, '0');
    let wd = '', mn = '';
    try {
      wd = new Intl.DateTimeFormat(loc, { weekday: 'long' }).format(d);
      // Russian needs the month as in a date (“2 декабря”), not alone (“декабрь”)
      const part = new Intl.DateTimeFormat(loc, { day: 'numeric', month: 'long' }).formatToParts(d).find(x => x.type === 'month');
      mn = part ? part.value : '';
    } catch { /* keep them empty */ }
    const cap = t => t ? t[0].toLocaleUpperCase(loc) + t.slice(1) : t;
    const v = { show: show.showName || 'Live Studio', weekday: cap(wd), d: String(d.getDate()), day: p(d.getDate()), monthname: mn, month: p(d.getMonth() + 1),
      year: String(d.getFullYear()), time: `${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}` };
    const out = String(pattern || REC_NAME_DEF).replace(/\{(\w+)\}/g, (m, k) => k in v ? v[k] : m)
      .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '');
    return out || `${v.show} ${v.year}-${v.month}-${v.day} ${v.time}`;
  }
  const recBaseNow = () => recFileBase(settings.recordName);
  function recNameBlock() {
    const s = settings;
    const inp = el('input', { type: 'text', class: 'grow mono', value: s.recordName || REC_NAME_DEF, spellcheck: false, translate: 'no' });
    const ex = el('span', { class: 'mono', translate: 'no' });
    const show1 = () => { ex.textContent = recFileBase(inp.value) + '.mp4'; };
    const save = () => { const v = inp.value.trim(); s.recordName = v && v !== REC_NAME_DEF ? v : ''; saveSettings(); show1(); };
    inp.addEventListener('input', save);
    inp.addEventListener('change', () => logEvent('SETTINGS', `recording file name: ${inp.value.trim() || REC_NAME_DEF}`));
    const put = t => {
      const a = inp.selectionStart ?? inp.value.length, b = inp.selectionEnd ?? a, v = inp.value;
      const pre = v.slice(0, a), post = v.slice(b);
      const sp1 = pre && !/[\s\-_.(]$/.test(pre) ? ' ' : '', sp2 = post && !/^[\s\-_.)]/.test(post) ? ' ' : '';
      inp.value = pre + sp1 + t + sp2 + post; inp.focus();
      const at = (pre + sp1 + t).length; inp.setSelectionRange(at, at); save();
    };
    const presets = [
      ['{show} {year}-{month}-{day} {time}', 'Show · 2026-12-06 · time (as before)'],
      ['{weekday} {d} {monthname} {year}', 'Weekday · 6 December 2026'],
      ['{weekday} {d} {monthname} {year} {time}', 'Weekday · date · time'],
      ['{year}-{month}-{day} {weekday} {show}', '2026-12-06 · weekday · show'],
      ['{day}.{month}.{year} {weekday}', '06.12.2026 · weekday']];
    const pick = select([['', 'Ready-made…'], ...presets], '', v => { if (v) { inp.value = v; save(); logEvent('SETTINGS', `recording file name: ${v}`); } pick.value = ''; }, { style: 'width:auto;flex:none;max-width:40%' });
    show1();
    return el('div', { class: 'field' }, el('span', null, 'File name'),
      el('div', null,
        el('div', { class: 'row', style: 'gap:6px' }, inp, pick,
          el('button', { class: 'btn small', title: 'Back to: show name, date, time', onclick: () => { inp.value = REC_NAME_DEF; save(); } }, 'Reset')),
        el('div', { class: 'row wrap', style: 'gap:4px;margin-top:6px' }, el('span', { class: 'muted', style: 'font-size:.85em' }, 'Add:'),
          REC_TOKENS.map(([t, l]) => el('button', { class: 'btn small', title: t, onclick: () => put(t) }, l))),
        el('div', { class: 'muted', style: 'font-size:.85em;margin-top:6px' }, el('span', null, 'Example:'), ' ', ex),
        el('div', { class: 'muted', style: 'font-size:.85em' }, 'Weekday and month are written in the language of the interface. If a file with this name is already there, “ (2)” is added. ISO camera files get “ ISO” and the camera name at the end.')));
  }

  const ISO_DEF = () => ({ on: false, codec: 'prores-lt', q: 3 });
  const isoCfg = () => Object.assign(ISO_DEF(), settings.iso || {});
  const isoCams = () => show.cameras.filter(c => c.iso !== false);
  rt.iso = new Map(); // output id → { cam, drops, warned }
  async function startIso(cams, group, size, tc) {
    const C = isoCfg(), o = settings.output, fx = vstMs();
    for (const cam of cams) {
      const r = await S.outStart({ kind: 'iso', engine: true, src: cam.id, camName: cam.name, dir: settings.recordDir, name: show.showName, fileBase: recBaseNow(), codec: C.codec, q: C.q, timecode: tc, group, groupSize: size, width: o.width, height: o.height, fps: o.fps, videoDelayMs: (o.videoDelayMs ?? 20) + fx }).catch(e => ({ error: e.message }));
      if (!r || r.error) { toast(`ISO ${cam.name}: ${r ? r.error : 'could not start'}`, 'error'); continue; }
      rt.iso.set(r.id, { cam, drops: 0 });
    }
    logEvent('RECORD', `ISO: ${rt.iso.size} camera file(s) · ${C.codec}${C.codec === 'mjpeg' ? ` q${C.q}` : ''} · timecode ${tc}`);
  }
  async function stopIso() { rt.isoSaved = []; await Promise.all([...rt.iso.keys()].map(id => S.outStop(id).catch(() => {}))); }
  function isoEvent(ev) {
    const I = rt.iso.get(ev.id);
    if (ev.type === 'stats') { if (I) I.stats = ev; return; }
    if (ev.type !== 'exit') return;
    rt.iso.delete(ev.id);
    const name = I ? I.cam.name : 'camera';
    logEvent('RECORD', `ISO ${name}: ${ev.expected ? 'finished' : 'stopped'}${ev.file ? ` → ${ev.file}` : ''}${ev.error ? ` — ${ev.error}` : ''}`);
    if (!ev.expected) toast(`ISO recording of ${name} stopped: ${ev.error || 'the encoder closed'}`, 'error');
    if (ev.file) {
      (rt.isoSaved = rt.isoSaved || []).push(ev.file);
      if (!rt.iso.size) { const f = rt.isoSaved; toast(`ISO files saved: ${f.length}`, 'ok', S.showFile ? { label: 'Show', fn: () => S.showFile(f[0]) } : null); rt.isoSaved = []; }
    }
  }
  // an ISO encoder that cannot keep up loses frames (the engine never waits for it): said once, logged every time
  function isoCheck(st) {
    for (const [id, I] of rt.iso) {
      const d = st.outputs && st.outputs[id] ? st.outputs[id].dropped || 0 : 0;
      if (d <= I.drops) continue;
      logEvent('RECORD', `ISO ${I.cam.name}: ${d - I.drops} frames lost (the encoder is too slow)`);
      if (!I.warned) { I.warned = true; toast(`ISO ${I.cam.name}: the computer cannot encode it in time — frames are lost. Choose MJPEG or H.264 (NVIDIA) in Settings → Recording.`, 'error'); }
      I.drops = d;
    }
  }

  S.onOutEvent(ev => {
    if (rt.native && rt.native.id === ev.id) { rt.native.on(ev); return; }
    if (rt.test && rt.test.out.id === ev.id) { rt.test.on(ev); return; }
    if (ev.kind === 'iso') { isoEvent(ev); return; }
    if (ev.kind === 'audio') { audioRecEvent(ev); return; }
    if (ev.type !== 'log' && extraEvent(ev)) return;
    // FFmpeg's own messages go to the log (the first 25 of each output — enough to see what went wrong)
    if (ev.type === 'log') { rt.ffLines = rt.ffLines || {}; const n = rt.ffLines[ev.id] = (rt.ffLines[ev.id] || 0) + 1; const fin = /^(saving the recording|final MP4|could not make the final MP4)/.test(String(ev.line)); if (n <= 25 || fin) logEvent('ENCODER', `${ev.kind}: ${String(ev.line).slice(0, 300)}`); if (/^saving the recording/.test(String(ev.line))) toast('Saving the recording — do not close the program until it says “Recording saved”.'); }
    // (which outputs the engine encodes itself: engine/encoder.go)
    if (ev.type === 'engine-encoder') { logEvent('ENCODER', `${ev.kind}: encoded inside the native engine by ${ev.card} — FFmpeg only adds the sound and ${ev.kind === 'stream' ? 'sends' : 'saves'}`); rt.engEnc = rt.engEnc || {}; rt.engEnc[ev.kind] = ev.card; return; }
    if (ev.type === 'stats') {
      if (ev.kind === 'stream') { rt.liveStats = ev; if (rt.reconnPending && ev.frame > 30) { rt.reconnPending = false; rt.reconnects = 0; toast('Stream is running again.', 'ok'); } }
      else rt.recStats = ev;
      return;
    }
    if (ev.type === 'exit') {
      logEvent('ENCODER', `${ev.kind} encoder ${ev.expected ? 'finished' : 'stopped'}${ev.code !== undefined ? ` (code ${ev.code})` : ''}${ev.error ? ` — ${ev.error}` : ''}${ev.detail ? ` — ${String(ev.detail).slice(0, 400)}` : ''}`);
      if (ev.file) toast(`Recording saved: ${ev.file}`, 'ok', S.showFile ? { label: 'Show', fn: () => S.showFile(ev.file) } : null);
      if (ev.expected) return;
      // graphics-card encoder refused to start → step down by itself instead of failing over and over
      const mineOut = (ev.kind === 'stream' && rt.live && rt.live.id === ev.id) || (ev.kind === 'record' && rt.rec && rt.rec.id === ev.id);
      // (the encoder that output asked for: its own encoder settings may choose another than Video output)
      const askedEnc = (mineOut && (ev.kind === 'stream' ? rt.live : rt.rec).enc0) || settings.output.encoder;
      const hwName = { nvenc: 'NVIDIA', qsv: 'Intel', amf: 'AMD' }[askedEnc];
      if (ev.encoderFailed && hwName && mineOut) {
        const cur = rt.encFallback && rt.encFallback.for === askedEnc ? rt.encFallback.level : 0;
        if (cur < 2) {
          rt.encFallback = { for: askedEnc, level: cur + 1, detail: ev.detail };
          toast(cur === 0 ? `The ${hwName} encoder refused these settings — trying its plain settings…` : `The ${hwName} encoder will not start on this PC — using the software encoder instead. (${ev.detail || ev.error})`, 'error');
          if (ev.kind === 'stream') { rt.reconnects = 0; reconnect(300); }
          else { const o2 = rt.rec; rt.rec = null; o2.active = false; o2.stopRecorder().then(startRec); }
          renderHeader();
          return;
        }
      }
      // the encoder inside the engine went wrong: straight back on, encoded by FFmpeg as before
      if (ev.engineEncoderFailed && mineOut) {
        toast('The encoder inside the engine stopped — FFmpeg encodes from now on (see the log).', 'error');
        if (ev.kind === 'stream') { rt.reconnects = 0; reconnect(300); }
        else { const o2 = rt.rec; rt.rec = null; o2.active = false; o2.stopRecorder().then(startRec); }
        renderHeader();
        return;
      }
      if (ev.kind === 'stream' && rt.live && rt.live.id === ev.id) {
        toast(`Stream connection problem: ${ev.error || 'disconnected'}. Reconnecting…`, 'error');
        reconnect();
      } else if (ev.kind === 'record' && rt.rec && rt.rec.id === ev.id) {
        toast(`Recording stopped: ${ev.error || 'encoder closed'}`, 'error');
        const o = rt.rec; rt.rec = null; o.active = false; o.stopRecorder(); renderHeader();
      }
    }
  });

  /* ---------- test the stream key: sends ~12 s to YouTube and reports exactly what happened ---------- */
  function openStreamTest() {
    if (rt.live) { toast('You are already live — the header shows how the stream is doing.'); return; }
    if (!settings.youtube.key && settings.youtube.server !== 'custom') { toast('Paste your stream key first.', 'error'); return; }
    const body = el('div'), log = el('div', { class: 'test-log' });
    const line = (txt, cls) => { log.append(el('div', { class: cls || '' }, txt)); };
    const explain = err => {
      const e = String(err || '');
      if (/nvenc|qsv|amf|opening encoder|No capable devices/i.test(e)) return 'The graphics-card encoder will not start on this PC. In Settings → Encoder choose “Software”, or update the graphics driver. This is not a YouTube or key problem.';
      if (/resolve|getaddrinfo|No such host|Network is unreachable/i.test(e)) return 'This PC cannot find YouTube — check the internet connection.';
      if (/timed out|Connection refused|10060|10061|TLS|SSL|handshake/i.test(e)) return 'Could not reach YouTube’s server. A firewall or the network may be blocking it — try the “primary (RTMP)” server in Settings, or another network.';
      if (/Broken pipe|reset|10053|10054|Input\/output|End of file|I\/O error/i.test(e)) return 'YouTube opened the connection and then closed it. That almost always means the stream key is wrong or was replaced — copy it again from YouTube Studio → Go live → Stream.';
      return 'The stream stopped before it got going.';
    };
    let finished = false;
    const finish = () => { finished = true; const t = rt.test; rt.test = null; if (t) { clearTimeout(t.timer); t.out.active = false; t.out.stop().catch(() => {}); } stopBtn.textContent = 'Close'; };
    const stopBtn = el('button', { class: 'btn primary', onclick: () => { if (!finished) finish(); closeModal(); } }, 'Stop test');
    put(body,
      el('div', { class: 'muted', style: 'margin-bottom:10px' }, 'This sends about 12 seconds of your live picture and sound to YouTube with your real settings. If your YouTube stream is public and set to start by itself, viewers could see those seconds.'),
      log, el('div', { class: 'row', style: 'margin-top:14px' }, el('span', { class: 'grow' }), stopBtn));
    openModal('Test the stream key', body);
    (async () => {
      const o = settings.output, y = settings.youtube;
      line(`Server: ${y.server === 'custom' ? y.custom : y.server}`);
      line(`Key: ${y.key ? y.key.slice(0, 4) + '…' + y.key.slice(-4) + ` (${y.key.trim().length} characters)` : '(in the custom address)'}${/\s/.test(y.key || '') ? '  ⚠ contains a space' : ''}`);
      line(`Sending: ${o.width}×${o.height} at ${o.fps} fps, ${o.bitrate} kbps picture, ${o.audioBitrate} kbps sound, encoder: ${o.encoder}`);
      mixer.resume();
      let out, best = 0, gotData = false, t0 = Date.now(), lastShown = 0;
      const status = el('div', { class: 'big' }, 'Connecting to YouTube…'); log.append(status);
      try { out = new Output('stream'); await out.start(); }
      catch (e) { status.textContent = '✗ Could not start'; status.className = 'big status-bad'; line(e.message, 'status-bad'); finished = true; stopBtn.textContent = 'Close'; return; }
      rt.test = { out, timer: setTimeout(async () => {
        if (finished) return;
        finish();
        if (best > 60 && gotData) {
          status.textContent = '✓ YouTube accepted the stream'; status.className = 'big status-ok';
          line(`${best} frames were sent and the connection stayed open. The key and the internet connection work.`, 'status-ok');
          line('If YouTube Studio still does not show it: (1) open Studio → Go live → Stream and check the key there matches the one above; (2) a scheduled event has its own key unless you picked “default stream key”; (3) the preview in Studio can take 20–30 seconds to appear; (4) a scheduled event shows the preview but only goes public when you press GO LIVE in Studio — or connect your YouTube account here and Live Studio does that for you.');
          if (rt.yt.signedIn && rt.yt.event) { await ytPoll().catch(() => {}); const hh = rt.yt.health; line(`YouTube reports for “${rt.yt.event.title}”: ${hh ? (hh.stream === 'active' ? 'receiving the stream ✓' : 'not receiving yet (' + hh.stream + ')') + (hh.issues.length ? ' — ' + hh.issues.join(' · ') : '') : 'no status yet'}.`); }
        } else { status.textContent = '✗ Nothing reached YouTube'; status.className = 'big status-bad'; line('The encoder ran but no frames went out in 12 seconds. Check the internet connection and the key.', 'status-bad'); }
      }, 12000), on: ev => {
        if (ev.type === 'stats') { best = Math.max(best, ev.frame || 0); if (ev.bitrate > 0) gotData = true; if (Date.now() - lastShown > 900) { lastShown = Date.now(); status.textContent = `Sending… ${ev.frame || 0} frames, ${ev.bitrate ? (ev.bitrate / 1000).toFixed(1) + ' Mb/s' : 'starting'}`; } }
        else if (ev.type === 'exit' && !finished) {
          const secs = ((Date.now() - t0) / 1000).toFixed(0);
          finish();
          status.textContent = `✗ The stream stopped after ${secs} s`; status.className = 'big status-bad';
          line(explain(`${ev.detail} ${ev.error}`), 'status-bad');
          line(`Reported: ${ev.detail || ev.error || 'no details'}`, 'muted');
        }
      } };
    })();
  }

  /* ================= native engine test =================
     FFmpeg reads one capture card itself and encodes on the graphics card — the picture never goes through the
     Chrome engine. If this streams perfectly smooth, an OBS-style engine fixes the hitches. */
  /* processor share of each part (from the main process, % of the whole PC) — short names for the log, plain ones for the window */
  const CPU_PARTS = [['page', 'page', 'Picture engine (the program window)'], ['gpu', 'gpu', 'Graphics process'], ['capture', 'cam', 'Camera capture'], ['audio', 'aud', 'Sound'],
    ['overlays', 'web', 'Web graphics'], ['yt', 'yt-enc', 'YouTube encoder (FFmpeg)'], ['rec', 'rec-enc', 'Recording encoder (FFmpeg)'], ['iso', 'iso-enc', 'ISO recordings (FFmpeg)'], ['native', 'native', 'Native test (FFmpeg)'],
    ['cams', 'cams', 'Cameras (FFmpeg, native engine)'], ['video', 'video', 'Video files (FFmpeg, native engine)'], ['ffmpeg', 'ff', 'Other FFmpeg'], ['engine', 'engine', 'Native engine'], ['vst', 'vst', 'Audio plug-ins (VST3)'], ['main', 'main', 'Live Studio main process'], ['helpers', 'help', 'Other Live Studio helpers'], ['monitor', 'mon', 'PC monitor'], ['otherPrograms', 'other', 'Other programs and Windows']];
  const cpuPartsShort = P => CPU_PARTS.filter(([k]) => (P[k] || 0) >= 0.5).map(([k, n]) => `${n} ${Math.round(P[k])}`).join(' ');
  const DECODE_WORDS = { 'cuda-zc': 'graphics card — the picture stays on the card (lowest processor load)', cuda: 'graphics card (NVIDIA), copied back', d3d11va: 'graphics card (Windows D3D11)', dxva2: 'graphics card (Windows DXVA2)', none: 'processor — graphics-card decoding does not work on this PC', auto: 'automatic' };

  function openNativeTest() {
    if (rt.live || rt.rec) { toast('Stop the stream and the recording first — the test uses the capture card on its own.', 'error'); return; }
    const body = el('div');
    let dev = null, pickV = 0, pickM = 0, pickA = -1, dest = settings.youtube.key ? 'yt' : 'file', run = null, lastMsg = '';
    const o = settings.output, target = o.fps || 59.94, W = bigOut() ? 1920 : o.width || 1920, H = bigOut() ? 1080 : o.height || 1080;
    /* The card's picture formats at the output size, the output's own rate first. Only an exact 1080p 59.94 format
       makes a fair test (13:00 log: “Blackmagic WDM Capture” had none and the test silently ran at 25 fps). */
    const near = f => Math.abs(f - target) < 0.05;
    const fits = m => m.w === W && m.h === H && (near(m.maxFps) || near(m.minFps) || (target > m.minFps && target < m.maxFps));
    const FMT = ['uyvy422', 'yuyv422', 'nv12', 'yuv420p', 'v210'], fr = m => { const i = FMT.indexOf(m.fmt); return i < 0 ? 9 : i; };
    const modesOf = v => {
      const seen = new Set(), list = [];
      for (const m of (v.modes || [])) { if (m.w !== W || m.h !== H) continue; const k = `${m.kind}|${m.fmt}|${m.minFps}|${m.maxFps}`; if (!seen.has(k)) { seen.add(k); list.push(m); } }
      return list.sort((a, b) => (fits(b) - fits(a)) || (fr(a) - fr(b)) || (Math.abs(a.maxFps - target) - Math.abs(b.maxFps - target)));
    };
    const hasExact = v => modesOf(v).some(fits);
    const modeFor = v => modesOf(v)[pickM] || null;
    const modeFps = m => fits(m) ? target : +m.maxFps.toFixed(2);
    const camOf = v => { const cs = show.cameras.filter(c => c.deviceLabel === v.name); return cs.length === 1 && dev.video.filter(x => x.name === v.name).length === 1 ? cs[0] : null; };
    const sum1080 = v => { const ms = modesOf(v); if (!ms.length) return `no ${W}×${H} formats`; return `${W}×${H} at ${[...new Set(ms.map(m => +m.maxFps.toFixed(2)))].sort((a, b) => a - b).join(' / ')} fps (${[...new Set(ms.map(m => m.fmt))].join(', ')})${hasExact(v) ? '' : ` — NO ${target}`}`; };
    const vName = v => `${v.name}${dev.video.filter(x => x.name === v.name).length > 1 ? ` — card ${v.n + 1}` : ''}`;
    // the numbers are updated in place (rebuilding the window every second could swallow a click on Stop)
    const statsEl = el('div', { class: 'native-stats mono' });
    const updStats = () => { const L = run && run.last; statsEl.textContent = run ? `${L ? `${(L.fps || 0).toFixed(1)} fps · repeated ${run.dup} · dropped ${run.drop} · speed ${(L.speed || 0).toFixed(2)}× · ${((L.bitrate || 0) / 1000).toFixed(1)} Mb/s` : 'starting…'} · ${fmt((Date.now() - run.t0) / 1000)}` : (lastMsg || 'Not running'); };
    const fmtMode = m => m ? `${m.w}×${m.h} · ${modeFps(m)} fps · ${m.fmt === 'v210' ? 'v210 (10-bit)' : m.fmt}` : 'the card’s own format';
    const finish = (msg) => {
      const r = run; run = null; rt.native = null; rt.nativeTest = false;
      if (r) {
        const secs = Math.round((Date.now() - r.t0) / 1000);
        lastMsg = `${msg ? msg + ' · ' : ''}${secs} s · ${r.frames} frames · repeated ${r.dup} · dropped ${r.drop}${r.minSpeed < 9 ? ` · slowest ${r.minSpeed.toFixed(2)}×` : ''}`;
        logEvent('NATIVE', `test ended: ${lastMsg}`);
      }
      for (const c of show.cameras) openCamera(c); // Live Studio takes the cameras back
      if (body.isConnected) draw();
    };
    const start = async () => {
      const v = dev.video[pickV], a = pickA >= 0 ? dev.audio[pickA] : null, m = modeFor(v);
      if (dest === 'yt' && !settings.youtube.key && settings.youtube.server !== 'custom') { toast('Add your YouTube stream key first (Settings → YouTube).', 'error'); return; }
      rt.nativeTest = true;
      for (const c of show.cameras) closeCamera(c.id);  // a capture card can only be used by one program at a time
      await wait(900);
      if (m && !fits(m)) logEvent('NATIVE', `warning: this format is ${modeFps(m)} fps, not the output ${target} fps — not a fair test`);
      const opts = { kind: 'native', device: v.name, videoNumber: v.n, pixFmt: m && m.kind === 'pixel_format' ? m.fmt : null, vcodec: m && m.kind === 'vcodec' ? m.fmt : null,
        width: W, height: H, fps: target, captureFps: m ? modeFps(m) : target,
        encoder: o.encoder, bitrate: o.bitrate, audioBitrate: o.audioBitrate, audioDevice: a ? a.name : null, audioNumber: a ? a.n : 0,
        url: dest === 'yt' ? streamURL() : null, dir: settings.recordDir };
      const r = await S.outStart(opts);
      if (!r || r.error) { rt.nativeTest = false; toast(`Test could not start: ${r ? r.error : 'no answer'}`, 'error'); finish('could not start'); return; }
      run = { id: r.id, t0: Date.now(), frames: 0, dup: 0, drop: 0, last: null, minSpeed: 9, err: '' };
      logEvent('NATIVE', `test started: ${vName(v)} · ${fmtMode(m)} · sound ${a ? a.name : 'silence'} · ${dest === 'yt' ? 'to YouTube' : 'to a test file'} · ${o.encoder} ${o.bitrate} kbps`);
      rt.native = { id: r.id, on: ev => {
        if (!run) return;
        if (ev.type === 'stats') {
          const dd = Math.max(0, (ev.dup || 0) - run.dup), dr = Math.max(0, (ev.drop || 0) - run.drop);
          run.dup = ev.dup || 0; run.drop = ev.drop || 0; run.frames = ev.frame || run.frames; run.last = ev;
          if (ev.speed && Date.now() - run.t0 > 5000) run.minSpeed = Math.min(run.minSpeed, ev.speed);
          const pc = rt.pc;
          logEvent('NATIVE', `${(ev.fps || 0).toFixed(0)}fps repeated +${dd} dropped +${dr} x${(ev.speed || 0).toFixed(2)} ${((ev.bitrate || 0) / 1000).toFixed(1)}Mb${pc ? ` | cpu ${pc.cpu}% gpu ${pc.gpu}%` : ''}${dd || dr ? '  [!]' : ''}`);
          updStats();
        } else if (ev.type === 'log') { run.err = ev.line; logEvent('NATIVE', `ffmpeg: ${ev.line}`); }
        else if (ev.type === 'exit') {
          if (ev.file) toast(`Test file saved: ${ev.file}`, 'ok', S.showFile ? { label: 'Show', fn: () => S.showFile(ev.file) } : null);
          finish(ev.expected ? 'stopped' : `the test stopped by itself: ${ev.error || run.err || 'code ' + ev.code}`);
        }
      } };
      draw();
    };
    const stop = async () => { if (run) { const id = run.id; await S.outStop(id); } };
    const draw = () => {
      body.innerHTML = '';
      const intro = el('div', { class: 'muted', style: 'margin-bottom:10px' }, 'Streams one camera straight from the capture card through FFmpeg and the graphics card — without the Chrome engine — to see if an OBS-style engine runs perfectly smooth on this PC. Live Studio lets go of the cameras while the test runs and takes them back afterwards. Use an unlisted / private YouTube event.');
      if (!dev) { put(body, intro, el('div', null, 'Looking for capture cards…')); return; }
      if (!dev.video.length) { put(body, intro, el('div', { class: 'status-bad' }, dev.note === 'Only on Windows' ? 'This test only works on the Windows PC.' : 'No capture cards found.')); return; }
      const v = dev.video[pickV], m = modeFor(v), ms = modesOf(v);
      updStats();
      const cardLabel = x => { const c = camOf(x); return `${vName(x)}${c ? ` — your “${c.name}”` : ''}${hasExact(x) ? '' : ` — no ${target} fps`}`; };
      put(body, intro,
        el('div', { class: 'field' }, el('span', null, 'Camera card'), select(dev.video.map((x, i) => [String(i), cardLabel(x)]), String(pickV), x => { pickV = +x; pickM = 0; draw(); })),
        ms.length ? el('div', { class: 'field' }, el('span', null, 'Picture'), select(ms.map((x, i) => [String(i), fmtMode(x)]), String(pickM), x => { pickM = +x; draw(); }))
          : el('div', { class: 'muted', style: 'font-size:.85em;margin:-4px 0 8px' }, `This card lists no ${W}×${H} formats — it will use its own.`),
        m && !fits(m) ? el('div', { class: 'status-bad', style: 'font-size:.9em;margin:-2px 0 8px' }, `⚠ Not ${target} fps — this would not be a fair test. Pick another card (usually “Decklink Video Capture”).`) : null,
        el('div', { class: 'field' }, el('span', null, 'Sound'), select([['-1', 'Silence'], ...dev.audio.map((x, i) => [String(i), x.name])], String(pickA), x => { pickA = +x; })),
        el('div', { class: 'field' }, el('span', null, 'Send to'), select([['yt', 'YouTube (your stream key)'], ['file', 'A test file (recordings folder)']], dest, x => { dest = x; })),
        statsEl,
        el('div', { class: 'muted', style: 'font-size:.85em;margin-top:6px' }, '“Repeated” or “dropped” going up means the card did not deliver frames evenly. Watch the stream on YouTube for hitches. Everything is written to the log.'),
        el('div', { class: 'row', style: 'margin-top:14px;gap:8px' },
          run ? el('button', { class: 'btn danger', onclick: stop }, '■ Stop test') : el('button', { class: 'btn primary', onclick: start }, '▶ Start test'),
          el('span', { class: 'grow' }), el('button', { class: 'btn', onclick: () => { if (run) { toast('Stop the test first.'); return; } closeModal(); } }, 'Close')));
    };
    draw();
    openModal('Native engine test (OBS-style)', body);
    S.nativeDevices ? S.nativeDevices().then(r => {
      dev = r || { video: [], audio: [] };
      const ssl = dev.audio.findIndex(a => /ssl/i.test(a.name)); if (ssl >= 0) pickA = ssl;
      // start on a card that really offers 1080p 59.94 — the same kind the cameras use (Blackmagic WDM) if it does, else Decklink
      const camNames = new Set(show.cameras.map(c => c.deviceLabel));
      const score = x => (hasExact(x) ? 10 : 0) + (camNames.has(x.name) ? 2 : 0) + (/^decklink video capture/i.test(x.name) ? 1 : 0) + (camOf(x) ? 1 : 0);
      dev.video.forEach((x, i) => { if (score(x) > score(dev.video[pickV])) pickV = i; });
      for (const x of dev.video) logEvent('NATIVE', `card ${x.name} #${x.n + 1}: ${(x.modes || []).length} formats · ${sum1080(x)}`);
      draw();
    }) : (dev = { video: [], audio: [] }, draw());
  }

  /* ================= header ================= */
  let liveConfirm = 0;
  $('#btnLive').addEventListener('click', () => {
    if (!rt.live) return goLive();
    if (Date.now() - liveConfirm < 3000) { liveConfirm = 0; stopLive(); return; }
    liveConfirm = Date.now();
    renderHeader();
    setTimeout(renderHeader, 3100);
  });
  let recConfirm = 0;
  $('#btnRec').addEventListener('click', () => {
    if (!rt.rec) return startRec();
    if (Date.now() - recConfirm < 3000) { recConfirm = 0; stopRec(); return; }
    recConfirm = Date.now(); renderHeader(); setTimeout(renderHeader, 3100);
  });
  let arConfirm = 0;
  $('#btnRecAudio').addEventListener('click', () => {
    if (!rt.arec) { startRecAudio(''); renderHeader(); return; }
    if (Date.now() - arConfirm < 3000) { arConfirm = 0; stopRecAudio(); return; }
    arConfirm = Date.now(); renderHeader(); setTimeout(renderHeader, 3100);
  });
  /* ---------- frame counter & drop statistics ---------- */
  function frameDrops() {
    // (an output set to another frame rate than the program drops / repeats frames on purpose — not counted)
    const enc = (rt.live && rt.liveStats && !rt.live.conv ? (rt.liveStats.drop || 0) : 0) + (rt.rec && rt.recStats && !rt.rec.conv ? (rt.recStats.drop || 0) : 0);
    const cam = 0;
    return { engine: engine.stats.missed, enc, cam, total: engine.stats.missed + enc }; // camera skips are shown in the window only
  }
  function resetFrameStats() {
    engine.stats.frames = 0; engine.stats.missed = 0; engine.stats.recent = []; engine.stats.worst = 0; engine.stats.since = performance.now();
    engine.stats.camRepeat = 0; engine.stats.camSkip = 0;
    for (const so of engine.sources.values()) { so.late = 0; so.worstGap = 0; so.gapLog = []; }
    logEvent('COUNTERS', 'frame counters reset');
    for (const c of show.cameras) { const src = engine.sources.get(c.id); if (src) { src.skipBase = src.skipped || 0; src.pfBase = src.pf || 0; src.fpsNow = 0; src.countAt = performance.now(); } }
    rt.dropSeen = 0;
  }
  function openPerf() {
    if (S.logInfo && !rt.logFile) S.logInfo().then(i => { rt.logFile = i && i.file; }).catch(() => {});
    const body = el('div');
    const draw = () => {
      if (!body.isConnected && body.dataset.open) return clearInterval(timer);
      body.dataset.open = '1';
      const d = frameDrops(), st = engine.stats, secs = (performance.now() - st.since) / 1000;
      const row = (a, b, bad) => el('div', { class: 'key-row' }, el('span', { class: 'grow' }, a), el('b', { class: 'mono ' + (bad ? 'status-bad' : '') }, b));
      body.innerHTML = '';
      put(body,
        el('h3', null, 'Program output'),
        row('Frames made', `${st.frames.toLocaleString()}  (${fmt(secs)})`),
        row('Frame rate now / target', `${st.fps} / ${engine.fps} fps`, st.fps < engine.fps - 2),
        row('Frames missed by this computer', `${d.engine}${d.engine ? `  (${(d.engine / Math.max(1, st.frames + d.engine) * 100).toFixed(d.engine / Math.max(1, st.frames + d.engine) < 0.001 ? 3 : 2)}%)` : ''}`, d.engine / Math.max(1, st.frames + d.engine) > 0.001),
        row('…in the last minute', String((st.recent || []).filter(x => performance.now() - x[0] < 60000).reduce((a, x) => a + x[1], 0)), (st.recent || []).filter(x => performance.now() - x[0] < 60000).length > 3),
        row('Longest hiccup', st.worst ? `${Math.round(st.worst)} ms` : '—', st.worst > 100),
        (() => { const L = (rt.longTasks || []).filter(x => performance.now() - x[0] < 60000), mx = L.reduce((a, x) => Math.max(a, x[1]), 0);
          return row('Program thread busy > 50 ms (last minute)', L.length ? `${L.length}× · longest ${Math.round(mx)} ms` : 'none', L.length > 2); })(),
        row('Screen updates (meters, playbars)', rt.uiMs !== undefined ? `${rt.uiMs.toFixed(1)} ms each` : '—', rt.uiMs > 4),
        row('Time to draw one frame', `${st.renderMs.toFixed(1)} ms of ${(1000 / engine.fps).toFixed(1)} ms`, st.renderMs > 1000 / engine.fps),
        el('h3', null, 'This computer'),
        rt.pc && rt.pc.cpu !== null ? [
          row(`Processor (CPU) — ${(rt.pc.cpuName || '').trim()}`, `${rt.pc.cpu}%`, rt.pc.cpu >= 90),
          rt.pc.parts ? el('div', { class: 'muted', style: 'font-size:.85em;margin:-2px 0 6px 12px' }, CPU_PARTS.filter(([k]) => (rt.pc.parts[k] || 0) >= 0.5).map(([k, , w]) => `${w} ${Math.round(rt.pc.parts[k])}%`).join(' · ')) : null,
          rt.pc.decode && DECODE_WORDS[rt.pc.decode.mode] ? row('Encoders decode the picture on', rt.pc.decode.mode === 'cuda-zc' ? 'graphics card ✓' : rt.pc.decode.mode === 'none' ? 'processor' : DECODE_WORDS[rt.pc.decode.mode].split(' (')[0]) : null,
          row('CPU temperature', rt.pc.cpuTemp !== null ? `${rt.pc.cpuTemp} °C` : 'not reported by this PC', rt.pc.cpuTemp >= 85),
          row(`Graphics (GPU)${rt.pc.gpuName ? ' — ' + rt.pc.gpuName : ''}`, rt.pc.gpu !== null ? `${rt.pc.gpu}%` : 'not available', rt.pc.gpu >= 95),
          row('GPU temperature', rt.pc.gpuTemp !== null ? `${rt.pc.gpuTemp} °C` : 'only available for NVIDIA cards', rt.pc.gpuTemp >= 85),
          row('Memory in use', `${rt.pc.mem}%`, rt.pc.mem >= 90)] : el('div', { class: 'muted' }, 'Reading…'),
        el('h3', null, 'Camera on air'),
        row('Timing', (() => { const cs = engine._clockSrc(); return cs && cs.sync ? `frame sync — every camera frame used once (queue ${cs.q ? cs.q.length : 0})` : st.locked ? 'following the camera' : cs ? 'following the screen refresh' : 'no live camera on air'; })()),
        row('Camera picture shown twice', String(st.camRepeat || 0), (st.camRepeat || 0) > 0),
        row('Camera frames skipped', String(st.camSkip || 0), (st.camSkip || 0) > 0),
        el('h3', null, 'Cameras'),
        engine.cameraStats().map(cst => row(`${(show.cameras.find(x => x.id === cst.id) || {}).name || cst.id} — late frames (last minute) · longest gap`, `${cst.late} (${cst.lastMin}) · ${Math.round(cst.worst)} ms`, cst.lastMin > 0)),
        show.cameras.length ? show.cameras.map(c => {
          const src = engine.sources.get(c.id), now = performance.now();
          // counted from the card's own frame numbers, averaged over ~10 s, so a busy moment in this window can't fake a low reading
          if (src && (!src.countAt || src.pfBase === undefined)) { src.pfBase = src.pf || 0; src.countAt = now; }
          const secs = src ? (now - src.countAt) / 1000 : 0;
          if (src && secs >= 3) { src.fpsNow = ((src.pf || 0) - src.pfBase) / secs; if (secs > 10) { src.pfBase = src.pf || 0; src.countAt = now; } }
          const want = +c.fps || 0, got = src && src.fpsNow;
          const low = got && want && got < want - 2;
          return row(`${c.name} — frames arriving`, got ? `${got.toFixed(1)} fps${want ? ` of ${want}` : ''} ${low ? '⚠ low' : '✓'}` : 'measuring…', low);
        }) : el('div', { class: 'muted' }, 'No cameras.'),
        el('h3', null, 'YouTube stream encoder'),
        rt.live && rt.liveStats ? [row('Frames sent', (rt.liveStats.frame || 0).toLocaleString()), row('Dropped by the encoder', String(rt.liveStats.drop || 0), rt.liveStats.drop > 0 && !rt.live.conv), row('Repeated to fill gaps', String(rt.liveStats.dup || 0), rt.liveStats.dup > engine.fps && !rt.live.conv), row('Encoder speed', `${(rt.liveStats.speed || 0).toFixed(2)}×`, rt.liveStats.speed && rt.liveStats.speed < 0.97)] : el('div', { class: 'muted' }, 'Not live.'),
        rt.rec && rt.recStats ? [el('h3', null, 'Recording'), row('Frames written', (rt.recStats.frame || 0).toLocaleString()), row('Dropped', String(rt.recStats.drop || 0), rt.recStats.drop > 0 && !rt.rec.conv)] : null,
        el('div', { class: 'muted', style: 'font-size:.85em;margin-top:12px' }, d.total ? 'If frames are being missed: close other programs, use a hardware encoder (Settings → Encoder), or lower the frame rate or resolution.' : 'No dropped frames. ✓'),
        el('h3', null, 'Service log'),
        el('div', { class: 'muted', style: 'font-size:.85em' }, 'Everything is written to a log file while Live Studio runs. Press F9 when you see a glitch — it marks the moment. After the service send the log file for checking.'),
        rt.logFile ? el('div', { class: 'mono', style: 'font-size:.8em;margin:4px 0;word-break:break-all' }, rt.logFile) : null,
        el('div', { class: 'row', style: 'gap:8px;margin-top:6px' }, el('button', { class: 'btn', onclick: () => { logFlush(); S.logShow && S.logShow(); } }, '📄 Show log file'), el('button', { class: 'btn', onclick: markGlitch }, '⚑ Mark a glitch (F9)'), el('button', { class: 'btn', onclick: () => { clearInterval(timer); openNativeTest(); } }, '🧪 Native engine test')),
        el('div', { class: 'row', style: 'margin-top:14px' }, el('button', { class: 'btn', onclick: () => { resetFrameStats(); draw(); } }, 'Reset counters'), el('span', { class: 'grow' }), el('button', { class: 'btn primary', onclick: () => { clearInterval(timer); closeModal(); } }, 'Done')));
    };
    openModal('Frame counter & PC monitor', body);
    draw();
    const timer = setInterval(draw, 1000);
  }
  $('#health').addEventListener('click', openPerf);
  $('#btnSettings').addEventListener('click', () => openSettings());
  // Save button: everything also saves by itself, this writes it to disk right now and confirms it
  async function saveAll(quiet) {
    try {
      await S.saveShow(show); await S.saveSettings(settings);
      dirty.show = dirty.settings = false;
      const b = $('#btnSave');
      if (!quiet) { b.textContent = '✓ Saved'; b.classList.remove('dirty'); b.classList.add('ok'); setTimeout(() => { b.classList.remove('ok'); updateSaveBtn(); }, 1800); }
      updateSaveBtn();
      return true;
    } catch (e) { toast('Could not save: ' + e.message, 'error'); return false; }
  }
  $('#btnSave').addEventListener('click', () => saveAll());
  document.addEventListener('keydown', e => { if (e.ctrlKey && e.shiftKey && e.code === 'KeyS') { e.preventDefault(); saveAll(); } });
  // closing the window with unsaved changes: the program asks, and if you choose Save it saves here first
  if (S.onSaveRequest) S.onSaveRequest(async () => { const ok = await saveAll(true); S.saved(ok); });
  $('#btnLayout').addEventListener('click', () => setEditing(!rt.editing));
  $('#btnTimecodes').addEventListener('click', () => chOwnWindow()); // YouTube timecodes straight in their own window
  $('#btnPlan').addEventListener('click', () => { if (popOpen('plan')) { renderGrid(); refresh('media'); } }); // the service plan in its own window
  const showNameInput = $('#showName');
  showNameInput.value = show.showName;
  showNameInput.addEventListener('input', () => { show.showName = showNameInput.value; changed(); });

  function renderHeader() {
    const lb = $('#btnLive'), rb = $('#btnRec');
    const confirming = Date.now() - liveConfirm < 3000;
    lb.className = 'btn live-btn' + (rt.live ? (confirming ? ' confirm' : ' on') : '');
    lb.textContent = rt.live ? (confirming ? 'CLICK AGAIN TO END' : 'END STREAM') : 'GO LIVE';
    const rc = Date.now() - recConfirm < 3000;
    rb.className = 'btn rec-btn' + (rt.rec ? ' on' : '');
    rb.textContent = rt.rec ? (rc ? 'CLICK TO STOP' : '■ STOP REC') : '● REC';
    tickHeader();
  }
  function tickHeader() {
    const ls = $('#liveStatus'), rs = $('#recStatus'), hl = $('#health'), ab = $('#btnRecAudio');
    ab.classList.toggle('on', !!rt.arec); ab.classList.toggle('hidden', arCfg().button === false && !rt.arec); // (always there while it records)
    ab.textContent = !rt.arec ? '🎙 SOUND' : Date.now() - arConfirm < 3000 ? 'CLICK TO STOP' : `■ 🎙 ${fmt((Date.now() - rt.arec.at) / 1000)}`;
    if (rt.live) {
      ls.className = 'pill ' + (rt.reconnecting ? 'warn' : 'on');
      ls.querySelector('.txt').textContent = rt.reconnecting ? 'RECONNECTING…' : `LIVE ${fmt((Date.now() - rt.liveStart) / 1000)}`;
    } else { ls.className = 'pill off'; ls.querySelector('.txt').textContent = 'OFF AIR'; }
    if (rt.rec) { rs.className = 'pill rec on'; rs.querySelector('.txt').textContent = `REC ${fmt((Date.now() - rt.recStart) / 1000)}`; }
    else { rs.className = 'pill off'; rs.querySelector('.txt').textContent = 'NOT RECORDING'; }
    const parts = [];
    const st = rt.liveStats;
    if (rt.live && st) {
      if (st.bitrate) parts.push(`${(st.bitrate / 1000).toFixed(1)} Mb/s`);
      if (st.fps) parts.push(`${Math.round(st.fps)} fps`);
      const slow = (st.speed && st.speed < 0.97) || (st.backlog > 8e6);
      if (slow) { if (!rt.slowSince) rt.slowSince = Date.now(); } else rt.slowSince = 0;
      if (rt.slowSince && Date.now() - rt.slowSince > 5000) parts.push('<span class="bad">⚠ Computer or internet can\'t keep up — lower bitrate or use a hardware encoder</span>');
    }
    for (const X of rt.extras.values()) {
      const n = escapeHTML(X.D.name || 'Destination');
      parts.push(X.state === 'on' ? `${n} ${X.stats && X.stats.bitrate ? (X.stats.bitrate / 1000).toFixed(1) + ' Mb/s' : '●'}` : X.state === 'retry' ? `<span class="bad">${n} reconnecting…</span>` : `${n} starting…`);
    }
    const yp = $('#ytStatus');
    if (yp) {
      const [cls, txt] = rt.yt && rt.yt.event ? ytHealthText() : ['', ''];
      yp.classList.toggle('hidden', !txt || !rt.live);
      yp.querySelector('.yt-dot').className = 'yt-dot ' + cls;
      yp.querySelector('.txt').textContent = txt + (rt.yt && rt.yt.viewers ? ` · 👁 ${rt.yt.viewers}` : '');
    }
    const E = rt.eng && rt.engStats;
    if (rt.eng) {
      // native engine: its own frame rate, and how often a camera picture was shown twice / skipped (since it started)
      if (E && E !== rt.engSeen) { rt.engSeen = E; rt.engTot = rt.engTot || { rep: 0 }; rt.engTot.rep += (E.repeat || 0) + (E.skip || 0) + (E.audioUnder || 0); }
      parts.push(rt.eng.ready && E ? `native engine ${E.ticks} fps` : '<span class="bad">native engine starting…</span>');
    } else parts.push(`engine ${engine.stats.fps} fps`);
    const P = rt.pc;
    if (P && P.cpu !== null) {
      const hot = v => v !== null && v !== undefined && v >= 85, t = v => v !== null && v !== undefined ? ` ${v}°C` : '';
      parts.push(`<span class="${P.cpu >= 90 || hot(P.cpuTemp) ? 'bad' : ''}">CPU ${P.cpu}%${t(P.cpuTemp)}</span>`);
      if (P.gpu !== null) parts.push(`<span class="${P.gpu >= 95 || hot(P.gpuTemp) ? 'bad' : ''}">GPU ${P.gpu}%${t(P.gpuTemp)}</span>`);
    }
    const drops = frameDrops();
    if (rt.eng) { const n = (rt.engTot && rt.engTot.rep) || 0; parts.push(n ? `<span class="bad">⚠ ${n} hitches</span>` : '<span class="good">0 hitches</span>'); }
    else {
      parts.push(`frame ${engine.stats.frames.toLocaleString()}`);
      parts.push(drops.total ? `<span class="bad">⚠ ${drops.total} dropped</span>` : '<span class="good">0 dropped</span>');
    }
    // hidden by choice (Layout → Stats at the top): only a problem still shows (dropped frames, hitches, a hot CPU / GPU)
    hl.innerHTML = settings.ui.hideStats ? parts.filter(x => x.includes('class="bad"')).join(' · ') : parts.join(' · ');
    hl.title = 'Click for frame statistics';
    // warn once when frames start dropping while live or recording
    if (!rt.eng && (rt.live || rt.rec) && drops.total - (rt.dropSeen || 0) >= Math.max(5, engine.fps / 2) && Date.now() - (rt.dropWarnAt || 0) > 60000) { rt.dropWarnAt = Date.now(); toast(`Frames are being dropped (${drops.total} so far). Click the frame counter at the top for details.`, 'error'); }
    if (Date.now() - (rt.dropSeenAt || 0) > 10000) { rt.dropSeenAt = Date.now(); rt.dropSeen = drops.total; }
  }
  setInterval(tickHeader, 500);

  /* ================= layout ================= */
  function applyUI() {
    const r = document.documentElement.style;
    r.setProperty('--scale', settings.ui.scale);
    r.setProperty('--accent', settings.ui.accent);
    r.setProperty('--tint', settings.ui.tint || '#000000');
    r.setProperty('--tint-k', `${Math.round(clamp(+settings.ui.tintK || 0, 0, 0.6) * 100)}%`);
    document.body.style.setProperty('--card', settings.ui.card || 1);
    document.body.classList.toggle('no-stats', !!settings.ui.hideStats);
    document.body.style.setProperty('--spk', settings.ui.spk || 1);
    document.body.style.setProperty('--gfx', settings.ui.gfx || 1);
    document.body.style.setProperty('--qk', settings.ui.qk || 1); // (Translation & Logo buttons)
    document.body.classList.toggle('look-cards', settings.ui.look === 'cards'); // A · Even grid: every panel the same card
  }
  /* the size of a panel's buttons, right in its header (Shots, People, Titles & Graphics): drag to change, double-click = 100 % */
  const SIZE_KEYS = { shots: 'card', speakers: 'spk', labels: 'gfx', monitors: 'mon', media: 'svc', quick: 'qk' };
  /* Service: how wide it is (each page keeps its own). The columns it covers get this weight, the others 1 — so the
     monitors beside it get wider as it narrows. */
  const svcK = () => { const m = settings.ui.svc; return (m && m[view]) || 1; };
  function applyColSize() {
    const grid = $('#grid');
    if (!grid) return;
    grid.style.gridTemplateColumns = '';
    const k = svcK(), pan = grid.querySelector('.panel[data-id="media"]');
    if (!pan || Math.abs(k - 1) < 0.01) return;
    const cs = getComputedStyle(grid), tracks = cs.gridTemplateColumns.split(' ').map(parseFloat).filter(x => x >= 0);
    const gap = parseFloat(cs.columnGap) || 0, r = pan.getBoundingClientRect(), cols = new Set();
    let x = grid.getBoundingClientRect().left + (parseFloat(cs.paddingLeft) || 0);
    tracks.forEach((w, i) => { const mid = x + w / 2; if (mid > r.left && mid < r.right) cols.add(i); x += w + gap; });
    if (!cols.size || cols.size === tracks.length) return;
    grid.style.gridTemplateColumns = tracks.map((_, i) => `minmax(0, ${cols.has(i) ? k : 1}fr)`).join(' ');
  }
  // both, in order: the columns first (the monitors' width), then the rows (their height, which depends on it)
  function applyPanelSizes() { applyColSize(); applyMonSize(); }
  let sizeSave = null;
  /* Video: how tall the monitors' panel is against the panels under it (each page keeps its own). The rows the Video
     panel covers get this weight, the others 1 — so it grows smoothly while the panels below give way. */
  const monK = () => { const m = settings.ui.mon; return (m && typeof m === 'object' ? m[view] : m) || 1; };
  function applyMonSize() {
    const grid = $('#grid');
    if (!grid) return;
    grid.style.gridTemplateRows = '';
    const k = monK(), pan = grid.querySelector('.panel[data-id="monitors"]');
    if (!pan || Math.abs(k - 1) < 0.01) return;
    const cs = getComputedStyle(grid), tracks = cs.gridTemplateRows.split(' ').map(parseFloat).filter(x => x >= 0);
    const gap = parseFloat(cs.rowGap) || 0, r = pan.getBoundingClientRect(), rows = new Set();
    let y = grid.getBoundingClientRect().top + (parseFloat(cs.paddingTop) || 0) - grid.scrollTop;
    tracks.forEach((h, i) => { const mid = y + h / 2; if (mid > r.top && mid < r.bottom) rows.add(i); y += h + gap; });
    if (!rows.size || rows.size === tracks.length) return; // (nothing under or over it to give way)
    const put2 = w => { grid.style.gridTemplateRows = tracks.map((_, i) => `minmax(calc(62px * var(--scale)), ${rows.has(i) ? w : 1}fr)`).join(' '); };
    // taller than the pictures can use (they are as wide as the panel allows): no further — the panels below keep that room
    const scr = pan.querySelector('.monitor.program .screen');
    const spare = () => { if (!scr) return 0; const b2 = scr.getBoundingClientRect(); return b2.height - 4 - b2.width * 9 / 16; };
    let use = k;
    put2(k);
    if (k > 1 && spare() > 2) {
      let lo = 1, hi = k;
      for (let i = 0; i < 9; i++) { const mid = (lo + hi) / 2; put2(mid); if (spare() > 2) hi = mid; else lo = mid; }
      use = lo; put2(lo);
    }
    rt.monMax = use < k - 0.01 ? use : 0;
  }
  /* Video: how the width is shared between Preview and Live (each page keeps its own): 50 % = equal; more = Live bigger */
  const monSplit = () => 0.5; // (1.53.1: Preview and Live always the same size — the balance slider is gone)
  function applyMonSplit() {
    const m = document.querySelector('.monitors');
    if (!m) return;
    const sp = monSplit();
    m.style.setProperty('--pv-grow', (2 * (1 - sp)).toFixed(3));
    m.style.setProperty('--pg-grow', (2 * sp).toFixed(3));
  }
  function headMonSplit() {
    const val = el('span', { class: 'head-size-val mono' }, `${Math.round(monSplit() * 100)}%`);
    const range = el('input', { type: 'range', min: 0.3, max: 0.75, step: 0.01, value: monSplit(), title: 'Preview ↔ Live: drag right to make Live bigger and Preview smaller · double-click = equal' });
    const set = v => {
      if (!settings.ui.monSplit || typeof settings.ui.monSplit !== 'object') settings.ui.monSplit = {};
      settings.ui.monSplit[view] = Math.round(v * 100) / 100;
      val.textContent = `${Math.round(v * 100)}%`;
      applyMonSplit(); applyPanelSizes(); // (a wider Live picture can use a taller panel)
      clearTimeout(sizeSave); sizeSave = setTimeout(saveSettings, 600);
    };
    range.addEventListener('input', () => set(+range.value));
    range.addEventListener('dblclick', () => { range.value = 0.5; set(0.5); });
    const box = el('label', { class: 'head-size', title: 'Share of the width for Live · double-click = equal' }, el('span', { class: 'head-size-ico' }, '◧'), range, val);
    box.addEventListener('pointerdown', () => { rt.sizeDrag = true; });
    return box;
  }
  /* Titles & Graphics: how its buttons look — wide (picture beside the name), tiles (picture above the name, about
     square) or names only */
  function headGfxView() {
    const cur = settings.ui.gfxView || 'wide';
    const b = (v, ico, tip) => el('button', { class: 'seg-btn' + (cur === v ? ' sel' : ''), title: tip, onclick: () => { settings.ui.gfxView = v; saveSettings(); renderGrid(); } }, ico);
    return el('div', { class: 'seg head-view' },
      b('wide', '▭', 'Wide buttons: picture beside the name'),
      b('tile', '▢', 'Square tiles: picture above the name'),
      b('name', '☰', 'Names only: small buttons, no pictures'));
  }
  // "add" in the header, beside the size slider (Shots, People, Titles & Graphics) — instead of a tile at the end of the row
  function headAdd(panelId) {
    const A = {
      shots: ['+ New shot', 'Add a shot', () => addShot()],
      speakers: ['+ Add', 'Add a person (name and title for their caption)', () => editSpeaker({ id: uid('spk'), name: '', title: '', hotkey: '' }, true)],
      labels: ['+ Add', 'Add a title, picture or web page', () => addGfx()]
    }[panelId];
    if (!A) return null;
    const b = el('button', { class: 'btn small head-add', title: A[1], onclick: e => { e.stopPropagation(); A[2](); } }, A[0]);
    b.addEventListener('pointerdown', e => e.stopPropagation()); // (not a panel drag while arranging the layout)
    return b;
  }
  function headSize(panelId) {
    const k = SIZE_KEYS[panelId];
    if (!k) return null;
    const isMon = k === 'mon', isSvc = k === 'svc', get = () => isMon ? monK() : isSvc ? svcK() : (settings.ui[k] || 1);
    const val = el('span', { class: 'head-size-val mono' }, `${Math.round(get() * 100)}%`);
    const set = v => {
      v = Math.round(v * 100) / 100;
      if (isMon) {
        if (!settings.ui.mon || typeof settings.ui.mon !== 'object') settings.ui.mon = {};
        settings.ui.mon[view] = v; applyMonSize();
        // past the size the pictures can use: the slider stops there
        if (rt.monMax) { v = Math.floor(rt.monMax * 100) / 100; settings.ui.mon[view] = v; range.value = v; }
      } else if (isSvc) {
        if (!settings.ui.svc || typeof settings.ui.svc !== 'object') settings.ui.svc = {};
        settings.ui.svc[view] = v; applyPanelSizes();
      }
      else { settings.ui[k] = v; applyUI(); }
      val.textContent = `${Math.round(v * 100)}%`;
      clearTimeout(sizeSave); sizeSave = setTimeout(saveSettings, 600);
    };
    const range = el('input', { type: 'range', min: isMon ? 0.4 : isSvc ? 0.5 : 0.6, max: isMon ? 3 : isSvc ? 1.5 : 2, step: 0.05, value: get(),
      title: isMon ? 'Size of the Preview and Live monitors — drag; the panels under them give way · double-click = 100 %'
        : isSvc ? 'Width of this panel — drag left to make it narrower; the panels beside it get wider · double-click = 100 %'
          : 'Button size — drag to make them bigger or smaller · double-click = 100 %' });
    range.addEventListener('input', () => set(+range.value));
    range.addEventListener('dblclick', () => { range.value = 1; set(1); });
    const box = el('label', { class: 'head-size', title: isMon ? 'Monitor size · double-click = 100 %' : isSvc ? 'Panel width · double-click = 100 %' : 'Button size · double-click = 100 %' }, el('span', { class: 'head-size-ico' }, isMon ? '⛶' : isSvc ? '↔' : '⤡'), range, val);
    box.addEventListener('pointerdown', () => { rt.sizeDrag = true; }); // (while dragging it, the panel itself is not dragged in layout editing)
    return box;
  }
  window.addEventListener('pointerup', () => { rt.sizeDrag = false; });
  function setEditing(on) {
    rt.editing = on;
    document.body.classList.toggle('editing', on);
    $('#layoutBar').classList.toggle('hidden', !on);
    $('#uiScale').value = settings.ui.scale;
    $('#uiAccent').value = settings.ui.accent;
    themeFill();
    $('#uiStats').checked = !settings.ui.hideStats;
    renderGrid();
    if (on) requestAnimationFrame(() => { layFreeze(); renderGrid(); });
  }
  $('#layoutDone').addEventListener('click', () => setEditing(false));
  $('#uiScale').addEventListener('input', e => { settings.ui.scale = +e.target.value; applyUI(); saveSettings(); });
  $('#uiAccent').addEventListener('input', e => { settings.ui.accent = e.target.value; applyUI(); saveSettings(); });
  /* the program's own colour (Dec 2026): a colour mixed into its dark greys — ready-made ones, or any colour and how strong */
  const THEMES = [
    ['graphite', 'Graphite (standard)', '#000000', 0], ['black', 'Black', '#000000', 0.45], ['navy', 'Navy blue', '#1e3a8a', 0.28],
    ['ocean', 'Ocean blue', '#0369a1', 0.25], ['purple', 'Purple', '#6d28d9', 0.22], ['green', 'Forest green', '#166534', 0.26],
    ['wine', 'Wine red', '#7f1d1d', 0.25], ['brown', 'Warm brown', '#78350f', 0.28], ['grey', 'Lighter grey', '#6b7280', 0.22]];
  function themeFill() {
    const sel = $('#uiTheme'), t = settings.ui.tint || '#000000', k = +settings.ui.tintK || 0;
    const cur = THEMES.find(x => x[2] === t && Math.abs(x[3] - k) < 0.005);
    sel.innerHTML = '';
    sel.append(el('option', { value: '' }, cur ? `Program colour: ${T(cur[1])}` : 'Program colour: my own'), ...THEMES.map(x => el('option', { value: x[0] }, x[1])));
    sel.value = '';
    $('#uiTint').value = t; $('#uiTintK').value = k;
  }
  const themeSet = (t, k) => { settings.ui.tint = t; settings.ui.tintK = k; applyUI(); clearTimeout(rt.themeSave); rt.themeSave = setTimeout(saveSettings, 400); };
  $('#uiTheme').addEventListener('change', e => { const x = THEMES.find(q => q[0] === e.target.value); if (x) { themeSet(x[2], x[3]); logEvent('UI', `program colour: ${x[1]}`); } themeFill(); });
  $('#uiTint').addEventListener('input', e => { themeSet(e.target.value, (+settings.ui.tintK || 0) > 0.01 ? +settings.ui.tintK : 0.25); $('#uiTintK').value = settings.ui.tintK; });
  $('#uiTint').addEventListener('change', themeFill);
  $('#uiTintK').addEventListener('input', e => themeSet(settings.ui.tint || '#000000', +e.target.value));
  $('#uiTintK').addEventListener('change', themeFill);
  $('#uiStats').addEventListener('change', e => { settings.ui.hideStats = !e.target.checked; applyUI(); saveSettings(); });
  $('#layoutReset').addEventListener('click', () => { settings.ui.layouts = defaultLayouts(); saveSettings(); renderGrid(); });
  /* arrangements: the ready-made ones (Run Show page), and your own — saved with their page, the panels' places and
     sizes, the size sliders (monitors, Preview ↔ Live, Service width, buttons) and the text size */
  const myLayouts = () => { if (!Array.isArray(settings.ui.myLayouts)) settings.ui.myLayouts = []; return settings.ui.myLayouts; };
  const pageName = v => v === 'setup' ? 'Setup' : 'Run Show';
  function fillLayoutPresets() {
    const sel = $('#layoutPreset');
    sel.innerHTML = '';
    sel.append(el('option', { value: '' }, 'Arrangement…'),
      el('optgroup', { label: 'Ready-made (Run Show)' },
        el('option', { value: 'live' }, 'Big monitors (like Wirecast)'),
        el('option', { value: 'classic' }, 'Classic (monitors + side column)'),
        el('option', { value: 'grid' }, 'A · Even grid (all panels alike)')));
    if (myLayouts().length) sel.append(el('optgroup', { label: 'My arrangements' }, ...myLayouts().map(m => el('option', { value: 'my:' + m.id }, m.view === 'setup' ? `${m.name} (Setup)` : m.name))));
  }
  function snapLayout(name) {
    const v = view, pick = k => { const m = settings.ui[k]; return m && typeof m === 'object' ? m[v] : undefined; };
    return { id: uid('lay'), name, view: v, layout: JSON.parse(JSON.stringify(curLayout())),
      mon: pick('mon'), monSplit: pick('monSplit'), svc: pick('svc'),
      card: settings.ui.card || 1, spk: settings.ui.spk || 1, gfx: settings.ui.gfx || 1, qk: settings.ui.qk || 1, scale: settings.ui.scale || 1, gfxView: settings.ui.gfxView || 'wide', hideStats: !!settings.ui.hideStats, look: settings.ui.look || '' };
  }
  function applyMyLayout(m) {
    const v = m.view === 'setup' ? 'setup' : 'live', L = JSON.parse(JSON.stringify(m.layout || []));
    for (const id of Object.keys(PANEL_DEFS)) if (!PANEL_DEFS[id].popOnly && !L.find(x => x.id === id)) L.push({ id, w: 4, h: 4, hidden: true }); // (panels added since)
    settings.ui.layouts[v] = L.filter(x => PANEL_DEFS[x.id]);
    for (const k of ['mon', 'monSplit', 'svc']) {
      if (!settings.ui[k] || typeof settings.ui[k] !== 'object') settings.ui[k] = {};
      if (m[k] === undefined) delete settings.ui[k][v]; else settings.ui[k][v] = m[k];
    }
    for (const k of ['card', 'spk', 'gfx', 'qk', 'scale', 'gfxView']) if (m[k]) settings.ui[k] = m[k];
    if (m.hideStats !== undefined) { settings.ui.hideStats = m.hideStats; $('#uiStats').checked = !m.hideStats; }
    if (m.look !== undefined) settings.ui.look = m.look;
    $('#uiScale').value = settings.ui.scale;
    applyUI(); saveSettings(); setView(v);
    logEvent('LAYOUT', `arrangement “${m.name}” (${pageName(v)})`);
  }
  function openSaveLayout() {
    const name = el('input', { type: 'text', maxlength: 40, placeholder: 'e.g. Sunday morning, Youth night', style: 'flex:1' });
    const list = el('div', { class: 'my-layouts' });
    const save = () => {
      const n = name.value.trim();
      if (!n) { name.focus(); return; }
      const all = myLayouts(), old = all.findIndex(m => m.name.toLowerCase() === n.toLowerCase() && m.view === view), snap = snapLayout(n);
      if (old >= 0) { snap.id = all[old].id; all[old] = snap; } else all.push(snap);
      saveSettings(); fillLayoutPresets(); draw();
      toast(old >= 0 ? `Arrangement “${n}” updated.` : `Arrangement “${n}” saved — pick it any time under Arrangement.`, 'ok');
      logEvent('LAYOUT', `saved arrangement “${n}” (${pageName(view)})`);
      name.value = '';
    };
    name.addEventListener('keydown', e => { if (e.key === 'Enter') save(); });
    const draw = () => {
      list.innerHTML = '';
      if (!myLayouts().length) { list.append(el('div', { class: 'muted' }, 'No saved arrangements yet.')); return; }
      myLayouts().forEach((m, i) => list.append(el('div', { class: 'my-layout' },
        el('b', null, m.name), el('span', { class: 'muted' }, pageName(m.view)), el('span', { class: 'grow' }),
        el('button', { class: 'btn small', title: 'Use this arrangement now', onclick: () => { applyMyLayout(m); } }, 'Use'),
        el('button', { class: 'btn small', title: 'Replace it with the arrangement on the screen now', onclick: () => { const s2 = snapLayout(m.name); s2.id = m.id; s2.view = view; myLayouts()[i] = s2; saveSettings(); fillLayoutPresets(); draw(); toast(`Arrangement “${m.name}” updated.`, 'ok'); } }, 'Update'),
        el('button', { class: 'btn small danger', title: 'Delete this arrangement', onclick: () => { myLayouts().splice(i, 1); saveSettings(); fillLayoutPresets(); draw(); } }, '✕'))));
    };
    draw();
    openModal('Save arrangement', el('div', null,
      el('div', { class: 'muted', style: 'font-size:.88em;margin-bottom:10px' }, `Saves the ${pageName(view)} page as it is now: where every panel is and how big, the size sliders, the button looks, the stats line and the text size. Pick it again any time under Arrangement. The same name replaces the old one.`),
      el('div', { class: 'row', style: 'gap:8px' }, name, el('button', { class: 'btn primary', onclick: save }, '💾 Save')),
      el('h3', { style: 'margin-top:16px' }, 'My arrangements'), list));
    setTimeout(() => name.focus(), 0);
  }
  fillLayoutPresets();
  $('#layoutSave').addEventListener('click', openSaveLayout);
  $('#layoutPreset').addEventListener('change', e => {
    const v = e.target.value;
    e.target.value = '';
    if (!v) return;
    if (v.startsWith('my:')) { const m = myLayouts().find(x => 'my:' + x.id === v); if (m) applyMyLayout(m); return; }
    settings.ui.layouts.live = layoutFrom(v);
    settings.ui.look = v === 'grid' ? 'cards' : ''; applyUI(); // (the A look goes with its arrangement; the others have the usual one)
    logEvent('LAYOUT', `ready-made arrangement “${v}”`);
    for (const k of ['mon', 'monSplit', 'svc']) if (settings.ui[k] && typeof settings.ui[k] === 'object') delete settings.ui[k].live; // (sliders back to 100 %)
    saveSettings(); setView('live'); renderGrid();
  });
  function setView(v) {
    view = v;
    $('#viewLive').classList.toggle('sel', v === 'live');
    $('#viewSetup').classList.toggle('sel', v === 'setup');
    renderGrid();
  }
  $('#viewLive').addEventListener('click', () => setView('live'));
  $('#viewSetup').addEventListener('click', () => setView('setup'));
  $('#addPanel').addEventListener('change', e => { const p = curLayout().find(x => x.id === e.target.value); if (p) { if (curLayout().some(q => !q.hidden && q.x !== undefined)) layPlace(p); p.hidden = false; saveSettings(); renderGrid(); } });

  /* ================= panels in their own windows (Dec 2026) =================
     “⧉” in a panel's title bar opens it as a window of its own, to be dragged to another monitor, made any size or
     full screen (F11). It stays part of the app: the same buttons, the same pictures, live. Closing that window (or
     “⇱”) puts the panel back. Which panels are out, and where each window was, are kept in the settings, so they
     open there again next time; one whose monitor is gone comes back into the main window. */
  const POP = new Map(); // panel id → its Window
  const popSet = () => (settings.ui.popped && typeof settings.ui.popped === 'object') ? settings.ui.popped : (settings.ui.popped = {});
  const popBounds = () => (settings.ui.popBounds && typeof settings.ui.popBounds === 'object') ? settings.ui.popBounds : (settings.ui.popBounds = {});
  const popWins = () => { const a = []; for (const w of POP.values()) if (w && !w.closed) a.push(w); return a; };
  // look-ups by the rest of the app find the panels in those windows too
  const qs0 = document.querySelector.bind(document), qsa0 = document.querySelectorAll.bind(document);
  document.querySelector = sel => { const r = qs0(sel); if (r || !POP.size) return r; for (const w of popWins()) { const x = w.document.querySelector(sel); if (x) return x; } return null; };
  document.querySelectorAll = sel => { const r = qsa0(sel); if (!POP.size) return r; const a = [...r]; for (const w of popWins()) a.push(...w.document.querySelectorAll(sel)); return a; };
  const aeGet = Object.getOwnPropertyDescriptor(Document.prototype, 'activeElement').get;
  Object.defineProperty(document, 'activeElement', { configurable: true, get() { for (const w of popWins()) { try { if (w.document.hasFocus()) return w.document.activeElement; } catch (e) { /* */ } } return aeGet.call(document); } });
  // the window the person is working in (a dialog opens there, not on the other monitor)
  // (the last window clicked or typed in; a window that has the focus right now counts first)
  let workDoc = document;
  document.addEventListener('pointerdown', e => { if (e.isTrusted) workDoc = document; }, true);
  document.addEventListener('keydown', e => { if (e.isTrusted) workDoc = document; }, true);
  const popFocusBody = () => {
    for (const w of popWins()) { try { if (w.document.hasFocus() && !document.hasFocus()) return w.document.body; } catch (e) { /* */ } }
    if (workDoc !== document && popWins().some(w => w.document === workDoc)) return workDoc.body;
    return document.body;
  };
  const modalEl = qs0('#modal'), toastsEl = toastBox || (toastBox = qs0('#toasts'));
  popHost = popFocusBody;
  function popHome(el2) { if (el2 && el2.ownerDocument !== document) document.body.append(el2); }
  function popSyncLook(w) {
    const d = w.document;
    d.documentElement.style.cssText = document.documentElement.style.cssText;
    d.documentElement.lang = document.documentElement.lang;
    d.body.className = document.body.className + ' pop-body';
    d.body.style.cssText = document.body.style.cssText;
  }
  new MutationObserver(() => { for (const w of popWins()) popSyncLook(w); }).observe(document.documentElement, { attributes: true, subtree: false });
  new MutationObserver(() => { for (const w of popWins()) popSyncLook(w); }).observe(document.body, { attributes: true, attributeFilter: ['class', 'style'] });
  const popTitle = id => `${T(PANEL_DEFS[id].title)} — Live Studio`;
  function popOpen(id, quiet) {
    if (!PANEL_DEFS[id]) return false;
    let w = POP.get(id);
    if (w && !w.closed) { try { w.focus(); } catch (e) { /* */ } return true; }
    const b = popBounds()[id];
    const src = qs0(`.panel[data-id="${id}"]`), r = src && src.getBoundingClientRect();
    const W = b ? b.w : id === 'planmini' ? 520 : id === 'timecodes' || id === 'plan' ? 560 : Math.max(480, Math.round(r ? r.width : 900)), H = b ? b.h : id === 'planmini' ? 150 : id === 'timecodes' || id === 'plan' ? 720 : Math.max(320, Math.round(r ? r.height + 40 : 600));
    const X = b ? b.x : Math.round(window.screenX + (r ? r.left : 80) + 40), Y = b ? b.y : Math.round(window.screenY + (r ? r.top : 80) + 40);
    try { w = window.open('', 'lspop-' + id, `left=${X},top=${Y},width=${W},height=${H}`); } catch (e) { w = null; }
    if (!w) {
      delete popSet()[id]; saveSettings();
      if (!quiet) toast('Could not open a window for this panel', 'error');
      return false;
    }
    const d = w.document;
    d.title = popTitle(id);
    if (!d.head.querySelector('style[data-ls], link[data-ls]')) {
      d.head.append(el('meta', { charset: 'utf-8' }));
      // the app's own look: its rules copied in (or, if they cannot be read, the same file linked)
      for (const sh of document.styleSheets) {
        let css = null;
        try { css = [...sh.cssRules].map(r => r.cssText).join('\n'); } catch (e) { css = null; }
        if (css) { const st = d.createElement('style'); st.dataset.ls = '1'; st.textContent = css; d.head.append(st); }
        else if (sh.href) { const l = d.createElement('link'); l.rel = 'stylesheet'; l.href = sh.href; l.dataset.ls = '1'; d.head.append(l); }
      }
    }
    popSyncLook(w);
    if (window.I18N && window.I18N.watch) window.I18N.watch(d.documentElement);
    // the keyboard shortcuts work from that window too (except while typing in a box there)
    d.addEventListener('keydown', e => {
      const t = e.target, typing = t && (t.tagName === 'INPUT' && !['range', 'checkbox', 'radio', 'button'].includes(t.type) || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT');
      if (typing && !rt.capture) { if (e.key === 'Escape') t.blur(); return; }
      const ev = new KeyboardEvent('keydown', { key: e.key, code: e.code, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, altKey: e.altKey, metaKey: e.metaKey, repeat: e.repeat, bubbles: true, cancelable: true });
      if (!document.dispatchEvent(ev)) e.preventDefault();
    });
    d.addEventListener('pointerdown', () => { workDoc = d; }, true);
    d.addEventListener('keydown', () => { workDoc = d; }, true);
    d.addEventListener('mouseup', e => { const bt = e.target.closest && e.target.closest('button'); if (bt) setTimeout(() => bt.blur(), 0); });
    d.addEventListener('pointerdown', () => document.dispatchEvent(new PointerEvent('pointerdown')), true);
    w.addEventListener('pointerup', () => window.dispatchEvent(new PointerEvent('pointerup')));
    w.addEventListener('resize', () => { window.dispatchEvent(new Event('resize')); popRemember(id); });
    w.addEventListener('pagehide', () => popClosed(id));
    POP.set(id, w);
    popSet()[id] = 1; popRemember(id); saveSettings();
    logEvent('LAYOUT', `“${PANEL_DEFS[id].title}” opened in its own window`);
    return true;
  }
  // where the window is now (kept for next time; moving a window gives no event, so also looked at every 2 s)
  function popRemember(id) {
    const w = POP.get(id);
    if (!w || w.closed) return;
    const b = { x: w.screenX, y: w.screenY, w: w.innerWidth, h: w.innerHeight }, o = popBounds()[id];
    if (!b.w || !b.h) return;
    if (!o || o.x !== b.x || o.y !== b.y || o.w !== b.w || o.h !== b.h) { popBounds()[id] = b; clearTimeout(rt.popSave); rt.popSave = setTimeout(saveSettings, 800); }
  }
  setInterval(() => { for (const id of POP.keys()) popRemember(id); }, 2000);
  // that window was closed: the panel goes back (unless the whole app is closing)
  function popClosed(id) {
    if (rt.appClosing || !POP.has(id)) return;
    const w = POP.get(id);
    POP.delete(id);
    try { if (modalEl.ownerDocument === w.document) { popHome(modalEl); } if (toastsEl.ownerDocument === w.document) popHome(toastsEl); } catch (e) { /* */ }
    delete popSet()[id]; saveSettings();
    logEvent('LAYOUT', `“${PANEL_DEFS[id] ? PANEL_DEFS[id].title : id}” back in the main window`);
    renderGrid();
  }
  function popIn(id) { const w = POP.get(id); if (w && !w.closed) w.close(); else { POP.delete(id); delete popSet()[id]; saveSettings(); renderGrid(); } }
  function popOut(id) { if (popOpen(id)) renderGrid(); }
  window.addEventListener('pagehide', () => { rt.appClosing = true; });
  // the panel itself, drawn into its window (instead of the grid)
  function popRender(id) {
    const w = POP.get(id);
    if (!w || w.closed) return;
    const d = w.document;
    if (id === 'planmini') {   // the small NOW / NEXT window: no panel header, just the lines
      const body = el('div', { class: 'panel-body plmini-body' });
      rt.bodies[id] = body; d.body.replaceChildren(body); d.body.classList.add('plmini-doc'); d.title = popTitle(id); refresh(id);
      return;
    }
    const tools = el('div', { class: 'panel-tools pop-tools' },
      el('button', { class: 'btn small', title: 'Full screen (F11)', onclick: () => { try { if (d.fullscreenElement) d.exitFullscreen(); else d.documentElement.requestFullscreen(); } catch (e) { /* */ } } }, '⛶'),
      el('button', { class: 'btn small', title: 'Back into the main window', onclick: () => popIn(id) }, '⇱'));
    const head = el('div', { class: 'panel-head' }, el('h3', null, PANEL_DEFS[id].title), el('span', { class: 'head-hint' }, PANEL_DEFS[id].hint || ''), id === 'speakers' ? null : headSize(id), id === 'speakers' ? null : headAdd(id), id === 'labels' ? headMove() : null, id === 'labels' ? headGfxView() : null, id === 'speakers' ? null : tools); // (People: ⇱ among its own tools)
    const body = el('div', { class: 'panel-body' });
    const panel = el('section', { class: 'panel pop-panel', dataset: { id } }, head, body);
    rt.bodies[id] = body;
    d.body.replaceChildren(panel);
    d.title = popTitle(id);
    refresh(id);
  }
  // the panels left in the main window spread into the room the ones taken out leave (only on screen: the saved
  // arrangement stays as it was, so a panel put back gets its old place)
  function popFill(grid) {
    if (rt.editing || !Object.keys(popSet()).length) return;
    const L = curLayout().filter(p => !p.hidden && PANEL_DEFS[p.id] && !popSet()[p.id]);
    if (!L.length) return;
    let B;
    if (L.some(p => p.x === undefined)) { // panels flowing in order: where the grid put each of them
      const M = layMetrics();
      B = [];
      for (const p of L) {
        const e = grid.querySelector(`.panel[data-id="${p.id}"]`);
        if (!e) continue;
        const r = e.getBoundingClientRect(), x = M.col(r.left + 4), y = M.row(r.top + 4);
        B.push({ p, x, y, w: clamp(M.col(r.right - 4) - x + 1, 1, 12), h: Math.max(1, M.row(r.bottom - 4) - y + 1), x0: -1 });
      }
    } else B = L.map(p => ({ p, x: p.x, y: p.y, w: p.w, h: p.h }));
    for (const b of B) if (b.x0 === undefined) b.x0 = b.x; else { b.x0 = -1; }
    const rows = Math.max(...B.map(b => b.y + b.h));
    const free = (b, x, y, w, h) => x >= 0 && x + w <= 12 && y + h <= rows && !B.some(o => o !== b && x < o.x + o.w && o.x < x + w && y < o.y + o.h && o.y < y + h);
    for (let pass = 0; pass < 2; pass++) for (const b of B) {
      while (free(b, b.x, b.y, b.w + 1, b.h)) b.w++;
      while (free(b, b.x - 1, b.y, b.w + 1, b.h)) { b.x--; b.w++; }
      while (free(b, b.x, b.y, b.w, b.h + 1)) b.h++;
      while (b.y > 0 && free(b, b.x, b.y - 1, b.w, b.h + 1)) { b.y--; b.h++; }
    }
    for (const b of B) {
      if (b.x0 !== -1 && b.x === b.p.x && b.y === b.p.y && b.w === b.p.w && b.h === b.p.h) continue;
      const e = grid.querySelector(`.panel[data-id="${b.p.id}"]`);
      if (e) { e.style.gridColumn = `${b.x + 1} / span ${b.w}`; e.style.gridRow = `${b.y + 1} / span ${b.h}`; }
    }
  }
  // the windows that were open last time, back where they were — unless that monitor is not there any more
  async function popRestore() {
    const ids = Object.keys(popSet()).filter(id => PANEL_DEFS[id]);
    if (!ids.length) return;
    let screens = null;
    try { screens = window.studio && window.studio.screens ? await window.studio.screens() : null; } catch (e) { screens = null; }
    const seen = b => !screens || !b || screens.some(s => Math.min(b.x + b.w, s.x + s.width) - Math.max(b.x, s.x) >= 120 && Math.min(b.y + b.h, s.y + s.height) - Math.max(b.y, s.y) >= 60);
    let back = 0;
    for (const id of ids) {
      if (!seen(popBounds()[id])) { delete popSet()[id]; back++; continue; }
      if (!popOpen(id, true)) back++;
    }
    if (back) { saveSettings(); toast(back === 1 ? 'A panel’s window was on a monitor that is not connected now — it is back in the main window' : 'Some panels’ windows were on a monitor that is not connected now — they are back in the main window'); }
    renderGrid();
  }

  function renderGrid() {
    const grid = $('#grid');
    grid.innerHTML = '';
    rt.bodies = {};
    for (const p of curLayout()) {
      if (p.hidden || !PANEL_DEFS[p.id] || (popSet()[p.id] && POP.has(p.id))) continue;
      const tools = el('div', { class: 'panel-tools' },
        el('button', { class: 'btn small', title: 'Narrower', onclick: () => resize(p, -1, 0) }, '◂'),
        el('button', { class: 'btn small', title: 'Wider', onclick: () => resize(p, 1, 0) }, '▸'),
        el('button', { class: 'btn small', title: 'Shorter', onclick: () => resize(p, 0, -1) }, '▴'),
        el('button', { class: 'btn small', title: 'Taller', onclick: () => resize(p, 0, 1) }, '▾'),
        el('button', { class: 'btn small danger', title: 'Hide panel', onclick: () => { p.hidden = true; saveSettings(); renderGrid(); } }, '✕'));
      const head = el('div', { class: 'panel-head' }, el('h3', null, PANEL_DEFS[p.id].title), el('span', { class: 'head-hint' }, PANEL_DEFS[p.id].hint || ''), p.id === 'speakers' ? null : headSize(p.id), p.id === 'speakers' ? null : headAdd(p.id), p.id === 'labels' ? headMove() : null, p.id === 'labels' ? headGfxView() : null, p.id === 'speakers' ? null : el('button', { class: 'btn small head-pop', title: 'Open in its own window — drag it to another monitor', onclick: () => popOut(p.id) }, '⧉'), tools); // (People: among its own tools in the header row)
      const body = el('div', { class: 'panel-body' });
      const placed = p.x !== undefined && p.y !== undefined;
      const panel = el('section', { class: 'panel', style: placed ? `grid-column: ${p.x + 1} / span ${p.w}; grid-row: ${p.y + 1} / span ${p.h};` : `grid-column: span ${p.w}; grid-row: span ${p.h};`, dataset: { id: p.id } }, head, body);
      if (rt.editing) {
        // move: drag the panel by its title bar · resize: drag its right edge, bottom edge or corner (both snap to the grid)
        head.addEventListener('pointerdown', e => { if (e.button === 0 && !e.target.closest('button, input, select, label, a, .head-size')) layMove(e, p, panel); });
        for (const m of ['e', 's', 'se']) {
          const h = el('div', { class: 'lay-rs lay-rs-' + m, title: m === 'e' ? 'Drag to make it wider or narrower' : m === 's' ? 'Drag to make it taller or shorter' : 'Drag to resize' });
          h.addEventListener('pointerdown', e => { if (e.button === 0) layResize(e, p, panel, m); });
          panel.append(h);
        }
      }
      rt.bodies[p.id] = body;
      grid.append(panel);
      refresh(p.id);
    }
    for (const id of [...POP.keys()]) popRender(id);
    popFill(grid);
    const add = $('#addPanel');
    add.innerHTML = '';
    add.append(el('option', { value: '' }, '+ Show hidden panel…'));
    curLayout().filter(p => p.hidden).forEach(p => add.append(el('option', { value: p.id }, PANEL_DEFS[p.id].title)));
    requestAnimationFrame(applyPanelSizes);
  }
  function resize(p, dw, dh) {
    const w = clamp(p.w + dw, 2, 12), h = clamp(p.h + dh, 1, 12);
    if (p.x !== undefined) { // placed freely: only into empty cells
      if (p.x + w > 12 || layOverlaps(curLayout(), p, p.x, p.y, w, h)) { toast('No room there — move or shrink the panel next to it first (or drag this one somewhere else).', ''); return; }
    }
    p.w = w; p.h = h; saveSettings(); renderGrid();
  }
  /* ---------- free placement with the mouse (Layout) ----------
     Panels first flow in order; the moment you start arranging, each gets its own place on the 12-column grid (x, y) so it
     can be put anywhere — gaps allowed — and resized by its edges. A drop onto another panel swaps the two. */
  function layOverlaps(L, p, x, y, w, h, skip) {
    return L.some(q => q !== p && q !== skip && !q.hidden && q.x !== undefined && x < q.x + q.w && q.x < x + w && y < q.y + q.h && q.y < y + h);
  }
  function layMetrics() {
    const grid = $('#grid'), cs = getComputedStyle(grid), r = grid.getBoundingClientRect();
    const cols = cs.gridTemplateColumns.split(' ').map(parseFloat).filter(v => v >= 0), rows = cs.gridTemplateRows.split(' ').map(parseFloat).filter(v => v >= 0);
    const gx = parseFloat(cs.columnGap) || 0, gy = parseFloat(cs.rowGap) || 0;
    const cS = [], rS = [];
    let x = r.left + (parseFloat(cs.paddingLeft) || 0), y = r.top + (parseFloat(cs.paddingTop) || 0) - grid.scrollTop;
    for (const w of cols) { cS.push(x); x += w + gx; }
    for (const h of rows) { rS.push(y); y += h + gy; }
    const pitch = rows.length ? (y - rS[0]) / rows.length : 80;
    return { cS, rS, endY: y, pitch,
      col: v => { let i = 0; for (let k = 0; k < cS.length; k++) if (v >= cS[k]) i = k; return i; },
      row: v => { if (v >= y) return rS.length + Math.floor((v - y) / pitch); let i = 0; for (let k = 0; k < rS.length; k++) if (v >= rS[k]) i = k; return i; } };
  }
  // give every shown panel its own place, from where the flow put it
  function layFreeze() {
    const L = curLayout();
    if (L.every(p => p.hidden || p.x !== undefined)) return;
    const M = layMetrics();
    for (const p of L) {
      if (p.hidden) continue;
      const e = document.querySelector(`.panel[data-id="${p.id}"]`);
      if (!e) continue;
      const r = e.getBoundingClientRect();
      p.x = M.col(r.left + 4); p.y = M.row(r.top + 4);
      p.w = clamp(M.col(r.right - 4) - p.x + 1, 1, 12); p.h = Math.max(1, M.row(r.bottom - 4) - p.y + 1);
    }
    saveSettings();
  }
  // a free place for a panel being shown again (or it goes underneath everything)
  function layPlace(p) {
    const L = curLayout(), maxY = Math.max(0, ...L.filter(q => !q.hidden && q !== p && q.x !== undefined).map(q => q.y + q.h));
    for (let y = 0; y <= maxY; y++) for (let x = 0; x + p.w <= 12; x++) if (!layOverlaps(L, p, x, y, p.w, p.h)) { p.x = x; p.y = y; return; }
    p.x = 0; p.y = maxY; p.w = Math.min(p.w, 12);
  }
  function layGhost() { let g = $('#layGhost'); if (!g) { g = el('div', { id: 'layGhost', class: 'lay-ghost' }); $('#grid').append(g); } return g; }
  function layMove(e, p, panel) {
    layFreeze();
    if (p.x === undefined) return;
    e.preventDefault();
    const M = layMetrics(), L = curLayout(), dx = M.col(e.clientX) - p.x, dy = M.row(e.clientY) - p.y, ghost = layGhost();
    let target = null;
    panel.classList.add('lay-moving');
    const at = ev => {
      const x = clamp(M.col(ev.clientX) - dx, 0, 12 - p.w), y = Math.max(0, M.row(ev.clientY) - dy);
      let mode = 'free', swap = null;
      if (layOverlaps(L, p, x, y, p.w, p.h)) {
        // onto another panel: the two swap places (if both still fit)
        const px = M.col(ev.clientX), py = M.row(ev.clientY);
        const B = L.find(q => q !== p && !q.hidden && q.x !== undefined && px >= q.x && px < q.x + q.w && py >= q.y && py < q.y + q.h);
        mode = 'bad';
        if (B && B.x + p.w <= 12 && p.x + B.w <= 12 && !layOverlaps(L, p, B.x, B.y, p.w, p.h, B) && !layOverlaps(L, B, p.x, p.y, B.w, B.h, p)
          && !(B.x < p.x + B.w && p.x < B.x + p.w && B.y < p.y + B.h && p.y < B.y + p.h)) { mode = 'swap'; swap = B; } // (and the two not on top of each other after)
      }
      const gx = swap ? swap.x : x, gy = swap ? swap.y : y;
      ghost.style.gridColumn = `${gx + 1} / span ${p.w}`; ghost.style.gridRow = `${gy + 1} / span ${p.h}`;
      ghost.className = 'lay-ghost ' + mode;
      ghost.textContent = mode === 'swap' ? `⇄ ${PANEL_DEFS[swap.id].title}` : mode === 'bad' ? '✕' : '';
      target = mode === 'bad' ? null : { x, y, swap };
    };
    at(e);
    const mv = ev => at(ev);
    const up = () => {
      window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up);
      ghost.remove(); panel.classList.remove('lay-moving');
      if (target) {
        if (target.swap) { const B = target.swap, ox = p.x, oy = p.y; p.x = B.x; p.y = B.y; B.x = ox; B.y = oy; }
        else { p.x = target.x; p.y = target.y; }
        saveSettings();
      }
      renderGrid();
    };
    window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up);
  }
  function layResize(e, p, panel, mode) {
    layFreeze();
    if (p.x === undefined) return;
    e.preventDefault(); e.stopPropagation();
    const M = layMetrics(), L = curLayout();
    let w = p.w, h = p.h;
    panel.classList.add('lay-moving');
    const mv = ev => {
      const nw = mode === 's' ? w : clamp(M.col(ev.clientX) - p.x + 1, 2, 12 - p.x), nh = mode === 'e' ? h : clamp(M.row(ev.clientY) - p.y + 1, 1, 30);
      // grows only into empty cells: try the size asked for, then each way alone
      for (const [a, b] of [[nw, nh], [nw, h], [w, nh]]) if (!layOverlaps(L, p, p.x, p.y, a, b)) { w = a; h = b; break; }
      panel.style.gridColumn = `${p.x + 1} / span ${w}`; panel.style.gridRow = `${p.y + 1} / span ${h}`;
    };
    const up = () => {
      window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up);
      panel.classList.remove('lay-moving');
      if (w !== p.w || h !== p.h) { p.w = w; p.h = h; saveSettings(); }
      renderGrid();
    };
    window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up);
  }
  const RENDER = {};
  function refresh(id) { const b = rt.bodies[id]; if (b && RENDER[id]) RENDER[id](b); }
  function refreshAll() { Object.keys(rt.bodies).forEach(refresh); }

  /* ================= panel: monitors ================= */
  const progInfo = el('div', { class: 'media-time hidden' });
  const progBar = el('div', { class: 'media-bar hidden' }, el('i'));
  /* video playbars under the monitors: one for a video waiting in Preview, one for the video on air */
  const videoOf = id => { const s2 = getShot(id), mid = s2 ? mediaOf(s2)[0] : null, f = mid && !(s2.role === 'hold' && mid === holdVid()) && rt.files.get(mid); return f && f.el && (f.el.tagName === 'VIDEO' || f.el.tagName === 'AUDIO') && isFinite(f.el.duration) && f.el.duration > 0 ? f : null; };
  const liveVideo = () => { const f = videoOf(engine.programId); return f ? f.el : null; };
  // a video in Preview that is not also on air (the same file on air is controlled by the live bar)
  const previewVideoFile = () => { const f = videoOf(rt.previewId); return f && !mediaOf(getShot(engine.programId)).includes(f.id) ? f : null; };
  function makeVideoBar(kind, getEl, buttons) {
    const range = el('input', { type: 'range', min: 0, max: 1000, step: 1, value: 0, class: 'tl-range', title: 'Drag to jump to another part of the video' });
    const now = el('span', { class: 'mono tl-t' }, '0:00'), left = el('span', { class: 'mono tl-t' }, '−0:00');
    const playBtn = el('button', { class: 'btn small', title: 'Play / pause', onclick: () => { const v = getEl(); if (!v) return; if (v.paused) { if (kind === 'pv') markManual(true); v.play().catch(() => {}); } else v.pause(); } }, '▶');
    const skip = dt => () => { const v = getEl(); if (v) v.currentTime = clamp(v.currentTime + dt, 0, Math.max(0, v.duration - 0.5)); };
    let drag = false;
    range.addEventListener('pointerdown', () => { drag = true; });
    range.addEventListener('input', () => { const v = getEl(); if (v) { const t = range.value / 1000 * v.duration; now.textContent = fmtShort(t); left.textContent = '−' + fmtShort(v.duration - t); if (kind === 'pv') v.currentTime = t; } });
    range.addEventListener('change', () => { const v = getEl(); if (v) v.currentTime = Math.min(range.value / 1000 * v.duration, Math.max(0, v.duration - 0.5)); drag = false; range.blur(); });
    const b = (label, title, fn) => el('button', { class: 'btn small', title, onclick: fn }, label);
    const btns = {
      start: b('⏮', 'Back to the beginning', () => { const v = getEl(); if (v) v.currentTime = 0; }),
      back10: b('−10 s', 'Back 10 seconds', skip(-10)), fwd10: b('+10 s', 'Forward 10 seconds', skip(10)), fwd60: b('+1 min', 'Forward 1 minute', skip(60))
    };
    const tag = el('span', { class: 'tl-tag' }, kind === 'pv' ? '🎞 PREVIEW' : '🎞 ON AIR');
    const bar = el('div', { class: `tl-bar ${kind} hidden` }, tag, playBtn, buttons.includes('start') ? btns.start : null, btns.back10, now, range, left, btns.fwd10, buttons.includes('fwd60') ? btns.fwd60 : null);
    const update = () => {
      const v = getEl();
      if (bar.classList.contains('hidden') === !!v) bar.classList.toggle('hidden', !v);
      if (!v) return;
      if (!drag) { const rv = String(Math.round(v.currentTime / v.duration * 1000)); if (range.value !== rv) range.value = rv; setText(now, fmtShort(v.currentTime)); setText(left, '−' + fmtShort(v.duration - v.currentTime)); }
      const ic = v.paused ? '▶' : '⏸'; if (playBtn.textContent !== ic) playBtn.textContent = ic;
      const tg = T(`${v.tagName === 'AUDIO' ? '♪ MUSIC' : '🎞'} ${kind === 'pv' ? 'PREVIEW' : 'ON AIR'}`); if (tag.textContent !== tg) tag.textContent = tg;
    };
    return { bar, update };
  }
  // a Preview video you started yourself keeps playing until you take it or pick another shot
  function markManual(on) { const f = previewVideoFile(); if (f) f.pvManual = on; }
  const timelineLive = makeVideoBar('live', liveVideo, ['fwd60']);
  const timelinePv = makeVideoBar('pv', () => { const f = previewVideoFile(); return f ? f.el : null; }, ['start']);
  const timeline = el('div', { class: 'tl-row' }, el('div', { class: 'tl-slot' }, timelinePv.bar), el('div', { class: 'tl-slot' }, timelineLive.bar));
  const miniLufs = el('span', { class: 'mini-lufs mono', title: 'Loudness of the stream (YouTube aims for −14 LUFS)' }, '— LUFS');
  // slim master meter beside the program screen (like a hardware switcher)
  const monMeterMain = el('canvas', { class: 'mon-meter', width: 40, height: 300 }), monMeter = monMeterMain;
  // the same kind of meter for the Preview shot, and a button to listen to it before it goes on air
  const pvMeter = el('canvas', { class: 'mon-meter', width: 40, height: 300 });
  const pvListen = el('button', { class: 'btn small pv-listen', title: 'Listen to the Preview shot on this computer before showing it. The stream does not hear this.', onclick: () => setPvListen(!rt.pvListen) }, '🎧 Listen');
  function previewMedia() { const onAir = mediaOf(getShot(engine.programId)); return mediaOf(getShot(rt.previewId)).filter(m => !onAir.includes(m)); }
  function updatePfl() {
    const p = getShot(rt.previewId);
    const media = {};
    if (p) for (const m of mediaOf(p)) media[m] = mediaLevel(p, m);
    mixer.setPreviewMix(p ? liveLevel(p) : 0, media, show.audio.media.gain, show.audio.media.mute);
    // a video in Preview only makes sound while it plays: play it while listening, rewind it afterwards
    const cue = previewMedia();
    for (const [id, f] of rt.files) {
      if (!f.el || (f.el.tagName !== 'VIDEO' && f.el.tagName !== 'AUDIO') || mediaOf(getShot(engine.programId)).includes(id)) continue;
      if (rt.pvListen && cue.includes(id)) { if (f.el.paused) f.el.play().catch(() => {}); f.cued = true; }
      else if (f.pvManual && !cue.includes(id)) { f.pvManual = false; f.cued = false; f.el.pause(); f.el.currentTime = 0; }
      else if (f.cued && !f.pvManual) { f.cued = false; f.el.pause(); f.el.currentTime = 0; }
    }
    pvListen.classList.toggle('on', !!rt.pvListen);
    pvListen.textContent = rt.pvListen ? '🎧 Listening' : '🎧 Listen';
  }
  function setPvListen(on) { rt.pvListen = !!on; mixer.resume(); mixer.setListen(on ? 'preview' : 'program'); updatePfl(); }
  const METER_PTS = [[-60, 0], [-40, 0.1], [-30, 0.2], [-20, 0.36], [-12, 0.56], [-6, 0.75], [-3, 0.87], [0, 1]];
  function meterFrac60(db) {
    if (db <= -60) return 0; if (db >= 0) return 1;
    for (let i = 1; i < METER_PTS.length; i++) {
      const [d1, f1] = METER_PTS[i];
      if (db <= d1) { const [d0, f0] = METER_PTS[i - 1]; return f0 + (f1 - f0) * (db - d0) / (d1 - d0); }
    }
    return 1;
  }
  /* the master meters' scale and colour (Audio panel, right of the meters): the bottom of the scale is −60, −40,
     −32 or −24 dB — a shorter scale spreads the loud part over the whole height — and one of four colours */
  const METER_FLOORS = [-60, -40, -32, -24];
  const METER_COLORS = {
    green: { name: 'Green', dark: '#15803d', body: '#22c55e', mid: '#eab308' },
    blue: { name: 'Blue', dark: '#1d4ed8', body: '#3b82f6', mid: '#38bdf8' },
    white: { name: 'White', dark: '#71717a', body: '#d4d4d8', mid: '#fafafa' },
    amber: { name: 'Amber', dark: '#b45309', body: '#f59e0b', mid: '#fcd34d' }
  };
  const meterFloor = () => METER_FLOORS.includes(settings.meterFloor) ? settings.meterFloor : -60;
  const meterCol = () => METER_COLORS[settings.meterColor] || METER_COLORS.green;
  const meterThin = () => settings.meterWidth !== 'wide'; // the Live meter: thin (half the bar width) or wide
  function meterFrac(db) {
    const F = meterFloor();
    if (db <= F) return 0; if (db >= 0) return 1;
    const f0 = meterFrac60(F);
    return (meterFrac60(db) - f0) / (1 - f0);
  }
  const METER_TICKS_ALL = [0, -3, -6, -9, -12, -15, -18, -24, -30, -40, -60];
  const meterTicks = () => { const F = meterFloor(); return [...METER_TICKS_ALL.filter(d => d > F), F]; };
  function meterControls() {
    const wrap = el('div', { class: 'meter-ctl' });
    const draw = () => {
      wrap.innerHTML = '';
      put(wrap,
        select(METER_FLOORS.map(f => [f, `0 … ${String(f).replace('-', '−')} dB`]), meterFloor(), v => { settings.meterFloor = +v; saveSettings(); logEvent('SETTINGS', `meter scale down to ${v} dB`); }, { title: 'Bottom of the meter scale' }),
        select([['thin', 'Thin'], ['wide', 'Wide']], meterThin() ? 'thin' : 'wide', v => { settings.meterWidth = v; saveSettings(); logEvent('SETTINGS', `program meter ${v}`); document.querySelectorAll('.mon-meter-wrap.pgm, .master-meters').forEach(e => e.classList.toggle('thin', v === 'thin')); }, { title: 'Width of the master meters (Live, and beside the phase view)' }),
        ...Object.entries(METER_COLORS).map(([k, c]) => el('button', { class: 'meter-sw' + ((settings.meterColor || 'green') === k ? ' sel' : ''), title: c.name, style: `background:linear-gradient(to top, ${c.body} 0 62%, ${c.mid} 62% 86%, #ef4444 86%)`, onclick: () => { settings.meterColor = k; saveSettings(); logEvent('SETTINGS', `meter colour ${k}`); draw(); } })));
    };
    draw();
    return wrap;
  }
  /* level meter beside a monitor: dB scale from 0 down to −60 (green / yellow above −18 / red above −6),
     peak-hold line, and the loudest recent peak as a number underneath. scaleSide = which side the numbers go */
  function drawMonMeter(A, cv = monMeterMain, scaleSide = 'left', gr = null) {
    if (!cv.isConnected) return;
    const r = cssSize(cv), k = devicePixelRatio;
    const w = Math.max(10, Math.round(r.width * k)), h = Math.max(10, Math.round(r.height * k));
    if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
    const g = cv.getContext('2d');
    g.clearRect(0, 0, w, h);
    const fs = Math.round(10.5 * k), top = 7 * k, foot = fs * 2.7, mh = h - top - foot;
    if (mh < 20) return;
    const y = db => top + mh * (1 - meterFrac(db)), F = meterFloor(), C = meterCol();
    const labW = Math.round(fs * 2.1), gap = 4 * k;
    const bx = scaleSide === 'left' ? labW + gap : 0, bwAll = w - labW - gap;
    // with the limiter on, a third, thin bar shows how much it is turning the sound down (grows from the top)
    const bw = gr === null ? Math.max(3 * k, (bwAll - 3 * k) / 2) : Math.max(3 * k, (bwAll - 6 * k) / 2.45);
    // scale: stretched towards the top (−20 … 0 is over half the height); numbers that would overlap are left out
    g.font = `600 ${fs}px Consolas, ui-monospace, monospace`; g.textBaseline = 'middle';
    g.textAlign = scaleSide === 'left' ? 'right' : 'left';
    const tx = scaleSide === 'left' ? labW - k : bwAll + gap + k;
    let lastY = -1e9;
    for (const db of meterTicks()) {
      const yy = Math.round(y(db));
      if (yy - lastY < fs * 1.15) continue;
      lastY = yy;
      g.fillStyle = db === 0 ? '#f87171' : db >= -18 ? '#d4d4d8' : '#8b8b94';
      g.fillText(db === 0 ? '0' : String(db), tx, Math.min(Math.max(yy, fs / 2), top + mh));
      g.fillStyle = 'rgba(255,255,255,.18)';
      g.fillRect(bx, yy, bwAll, Math.max(1, k * 0.6));
    }
    const zones = [[F, -18, C.body], [-18, -6, C.mid], [-6, 0, '#ef4444']];
    [[A.peakL, A.holdL, A.clipL], [A.peakR, A.holdR, A.clipR]].forEach(([p, hd, clip], i) => {
      const x = bx + i * (bw + 3 * k);
      g.fillStyle = '#09090b'; g.fillRect(x, top, bw, mh);
      for (const [a, b2, col] of zones) {
        if (p <= a) continue;
        const y1 = y(Math.min(p, b2)), y0 = y(a);
        g.fillStyle = col; g.fillRect(x, y1, bw, y0 - y1);
      }
      if (hd > F) { g.fillStyle = '#fff'; g.fillRect(x, y(hd) - k, bw, 2 * k); }
      g.fillStyle = clip ? '#ef4444' : '#27272a'; g.fillRect(x, 0, bw, 4 * k);
    });
    if (gr !== null) {
      const x = bx + 2 * (bw + 3 * k), gw = bwAll - 2 * (bw + 3 * k);
      g.fillStyle = '#09090b'; g.fillRect(x, top, gw, mh);
      g.fillStyle = 'rgba(255,255,255,.14)'; for (const d of [3, 6, 9]) g.fillRect(x, top + mh * d / 12, gw, Math.max(1, k * 0.6));
      if (gr > 0.1) { g.fillStyle = gr > 6 ? '#ef4444' : '#f59e0b'; g.fillRect(x, top, gw, mh * Math.min(1, gr / 12)); }
      g.font = `700 ${Math.round(fs * 0.75)}px Consolas, ui-monospace, monospace`; g.textAlign = 'right';
      g.fillStyle = gr > 0.1 ? '#fbbf24' : '#71717a';
      // (on a narrow meter the word would sit on the R: then only the bar)
      if (w - k - g.measureText('LIM').width > bx + bw * 1.5 + 3 * k + fs * 0.45) g.fillText('LIM', w - k, top + mh + fs * 2.1);
    }
    // readout: loudest recent peak, and L / R under the bars
    const peak = Math.max(A.holdL, A.holdR), cx = bx + (gr === null ? bwAll : 2 * bw + 3 * k) / 2;
    g.textAlign = 'center'; g.font = `700 ${fs}px Consolas, ui-monospace, monospace`;
    g.fillStyle = A.silent || peak <= -60 ? '#71717a' : peak > -1.2 ? '#f87171' : peak > -6 ? '#facc15' : '#e4e4e7';
    g.fillText(A.silent || peak <= -60 ? '−∞' : peak.toFixed(1).replace('-', '−'), cx, top + mh + fs * 0.95);
    g.font = `600 ${Math.round(fs * 0.85)}px Consolas, ui-monospace, monospace`; g.fillStyle = '#71717a';
    g.fillText('L', bx + bw / 2, top + mh + fs * 2.1); g.fillText('R', bx + bw * 1.5 + 3 * k, top + mh + fs * 2.1);
    // phase dot (program meter only): green = fine, orange = wide, red = out of phase
    if (A.corr === undefined) return;
    g.fillStyle = A.silent ? '#52525b' : A.corr < -0.2 ? '#ef4444' : A.corr < 0.2 ? '#f59e0b' : '#22c55e';
    g.beginPath(); g.arc(scaleSide === 'left' ? labW / 2 : bwAll + gap + labW / 2, top + mh + fs * 0.95, 3.5 * k, 0, 7); g.fill();
  }
  RENDER.monitors = body => {
    body.innerHTML = '';
    const pvName = el('span', { class: 'name', id: 'pvName' });
    const pgName = el('span', { class: 'name', id: 'pgName' });
    const durSel = select([[0, 'Cut'], [300, 'Fade 0.3 s'], [600, 'Smooth 0.6 s'], [1000, 'Fade 1 s'], [2000, 'Fade 2 s']], show.transition.ms, v => { show.transition.ms = +v; changed(); }, { class: 'trans-sel' });
    // (with the Words screen: its two buttons are under it, the switching buttons under Preview and Live)
    const wm = wordsMonitor(), third = !!wm, inRow = !third && spNet();
    const awB = el('button', { class: 'btn aw-btn' + (spAuto().on ? ' on' : ''), id: 'awBtn', title: 'AUTO WORDS: when SoftProjector Pro shows a song, or a Bible verse the pastor said or is reading, the shot with its input goes on air by itself — and back to the camera when the words are gone (after SoftProjector’s Live Output timer when it goes to the translation). Not from slides, videos or the ticker. OFF: SoftProjector switches nothing here and shows no pop-ups — everything by hand.', onclick: awToggle }, el('span', { class: 'aw-dot', id: 'awDot' }), 'AUTO WORDS');
    const swB = spNet() ? el('button', { class: 'btn aw-btn sw-btn', id: 'swBtn', title: 'What SoftProjector shows now goes on the stream — press again to take it off. Lit = words are on the stream.', onclick: spnToggle }, 'SHOW WORDS NOW') : null;
    put(body, el('div', { class: 'mon-wrap' },
      el('div', { class: 'monitors' },
        wm,
        el('div', { class: 'mon-meter-wrap pv', title: 'Preview sound — what the Preview shot will sound like on air. Numbers are dB (0 = maximum); number underneath = loudest recent peak' }, pvMeter),
        el('div', { class: 'monitor preview' }, el('div', { class: 'screen' }, previewCanvas, el('div', { class: 'wd-tag' }, 'NOT ON THE STREAM')), el('div', { class: 'monitor-label' }, el('span', { class: 'ldot green' }), el('span', { class: 'tagtxt' }, 'Preview'), pvName, el('span', { class: 'grow' }), el('button', { class: 'btn small ghost hidden', id: 'pvBoxBtn', title: 'Move the presentation’s box and change its size, here on the picture', onclick: () => qmToggle('pip') }, '✥ Box'), pvListen)),
        el('div', { class: 'monitor program' }, el('div', { class: 'screen' }, engine.canvas, progInfo, progBar), el('div', { class: 'monitor-label' }, el('span', { class: 'ldot red' }), el('span', { class: 'tagtxt' }, 'Live'), pgName)),
        el('div', { class: 'mon-meter-wrap pgm' + (meterThin() ? ' thin' : ''), title: 'Program sound — what the stream hears. Numbers are dB (0 = maximum). Number underneath = loudest recent peak. Dot = phase (green good, red out of phase). LIM bar = how much the limiter is turning the sound down right now (orange; red above 6 dB)' }, monMeter)),
      timeline,
      // the switching buttons in the middle; the master meter's scale and colour on the right, under that meter
      el('div', { class: 'trans-bar' + (third ? ' with-words' : inRow ? ' words-row' : '') }, el('div', { class: 'tb-side' }, third ? awB : null, third ? swB : null), el('div', { class: 'tb-mid' },
        el('button', { class: 'btn cut-btn', onclick: () => take('cut') }, 'CUT', keyChip('cut')),
        durSel,
        el('button', { class: 'btn take-btn', onclick: () => take('auto') }, 'TAKE ➜', keyChip('take')),
        inRow ? awB : null, inRow ? swB : null,
        el('span', { class: 'trans-gap' }),
        el('button', { class: 'btn ftb-btn', id: 'ftbBtn', onclick: () => setBlack(!engine.isBlack) }, 'FADE TO BLACK', keyChip('ftb')),
        third || inRow ? null : awB, third || inRow ? null : swB,
        el('button', { class: 'btn small ghost', onclick: openShortcuts, title: 'Keyboard shortcuts' }, '⌨'),
        // with the Audio panel hidden (big-monitor layout), its buttons and the loudness sit here
        curLayout().some(x => x.id === 'audio' && !x.hidden) ? null : el('div', { class: 'mini-audio' }, ...audioButtons(), miniLufs)),
        el('div', { class: 'tb-side right' }, meterControls()))));
    applyMonSplit();
    renderTally();
  };

  /* ================= panel: shots ================= */
  function thumbFor(id) {
    let c = rt.thumbs.get(id);
    if (!c) { c = el('canvas', { width: 320, height: 180 }); rt.thumbs.set(id, c); engine.thumbs.set(id, c); }
    return c;
  }
  // opening / closing videos are run by START / END SERVICE, so they are hidden from the Shots panel unless you un-hide them
  const shotHidden = s => s.hidden === undefined ? (s.role === 'open' || s.role === 'close') : !!s.hidden;
  let shotDrag = null;
  RENDER.shots = body => {
    body.innerHTML = '';
    const wrap = el('div', { class: 'shots' });
    const hiddenN = show.shots.filter(shotHidden).length;
    show.shots.forEach(s => {
      const hid = shotHidden(s);
      if (hid && !rt.showHiddenShots) return;
      const card = el('div', { class: 'shot' + (hid ? ' is-hidden' : ''), style: `--shot-color:${s.color}`, dataset: { id: s.id }, draggable: 'true', title: 'Click = preview · double-click = on air · drag to reorder' },
        thumbFor(s.id),
        el('span', { class: 'badge' }),
        mediaOf(s).length ? el('span', { class: 'film' }, '🎞') : null,
        (() => { const f = fileById(s.main && s.main.source); return f && f.kind === 'deck' ? el('span', { class: 'deck-tile', title: 'Slide — PageUp / PageDown to step through', dataset: { deckTile: f.id, total: deckCount(f) } }, `${deckState(f).page + 1}/${deckCount(f)}`) : null; })(),
        // ◀ ▶ right on a slides shot: steps its slides without opening anything (Dec 2026)
        (() => {
          const f = fileById(s.main && s.main.source);
          if (!f || f.kind !== 'deck' || deckCount(f) < 2) return null;
          const stop = e => { e.stopPropagation(); e.preventDefault(); };
          const btn = (d, t, k) => el('button', { class: 'deck-step', title: t, onclick: e => { stop(e); deckGo(f, deckState(f).page + d); }, ondblclick: stop, onmousedown: e => e.stopPropagation() }, d < 0 ? '◀' : '▶', k ? keyChip(k) : null);
          return el('div', { class: 'deck-steps', draggable: 'false', ondragstart: stop },
            btn(-1, 'Previous slide', 'deckP:' + f.id), btn(1, 'Next slide', 'deckN:' + f.id),
            el('button', { class: 'deck-step deck-play' + (f.auto && f.auto.on ? ' on' : ''), title: f.auto && f.auto.on ? 'The slides step on by themselves — click to stop' : 'Step through the slides by themselves', onclick: e => { stop(e); deckSlideshow(f); refresh('shots'); }, ondblclick: stop }, f.auto && f.auto.on ? '■' : '⏵'));
        })(),
        el('button', { class: 'edit', title: 'Edit shot', onclick: e => { e.stopPropagation(); editShot(s.id); } }, '✎'),
        el('button', { class: 'edit hide-btn', title: hid ? 'Show this shot again' : 'Hide this shot from the list', onclick: e => { e.stopPropagation(); s.hidden = !hid; changed(); refresh('shots'); } }, hid ? '👁 Show' : '🚫'),
        el('div', { class: 'meta' }, el('span', { class: 'nm' }, s.name), hid ? el('span', { class: 'muted', style: 'font-size:.75em' }, 'hidden') : keyChip('shot:' + s.id)));
      card.addEventListener('click', () => { setPreview(s.id); editShot(s.id, true); });
      card.addEventListener('dblclick', () => takeShot(s.id, 'auto'));
      card.addEventListener('dragstart', e => { shotDrag = s.id; e.dataTransfer.effectAllowed = 'move'; });
      card.addEventListener('dragover', e => { if (shotDrag && shotDrag !== s.id) { e.preventDefault(); card.classList.add('drop'); } });
      card.addEventListener('dragleave', () => card.classList.remove('drop'));
      card.addEventListener('drop', e => {
        e.preventDefault(); card.classList.remove('drop');
        const moved = getShot(shotDrag); shotDrag = null; if (!moved) return;
        show.shots = show.shots.filter(x => x !== moved);
        show.shots.splice(show.shots.indexOf(s), 0, moved);
        changed(); refresh('shots');
      });
      wrap.append(card);
    });
    put(body, wrap, hiddenN ? el('button', { class: 'btn small ghost', style: 'margin-top:8px', onclick: () => { rt.showHiddenShots = !rt.showHiddenShots; refresh('shots'); } }, rt.showHiddenShots ? 'Done — hide them again' : `Show ${hiddenN} hidden shot${hiddenN > 1 ? 's' : ''}…`) : null);
    for (const id of [...rt.thumbs.keys()]) if (!getShot(id)) { rt.thumbs.delete(id); engine.thumbs.delete(id); }
    renderTally();
  };
  function addShot() {
    const src = show.cameras[0] ? show.cameras[0].id : 'bars';
    const s = newShot(`Shot ${show.shots.length + 1}`, src, SHOT_COLORS[show.shots.length % SHOT_COLORS.length]);
    show.shots.push(s); changed();
    refresh('shots'); editShot(s.id);
  }
  function editShot(id, quiet) {
    if (id !== rt.editingId) { engine.matteId = null; rt.pickGreen = false; }
    rt.editingId = id; rt.padTarget = 'main';
    refresh('editor');
    if (!quiet && !rt.bodies.editor) { setView('setup'); return; }
    renderTally();
  }
  function renderTally() {
    const bb = $('#pvBoxBtn'); if (bb) { bb.classList.toggle('hidden', !boxShot()); bb.classList.toggle('sel', rt.qMove === 'pip'); }
    document.querySelectorAll('.shot[data-id]').forEach(c => {
      const id = c.dataset.id;
      const pg = id === engine.programId || (engine.trans && engine.trans.to === id);
      const pv = id === rt.previewId && !pg;
      c.classList.toggle('program', pg);
      c.classList.toggle('preview', pv);
      c.classList.toggle('editing', id === rt.editingId);
      c.querySelector('.badge').textContent = pg ? 'LIVE' : pv ? 'NEXT' : '';
    });
    const pv = $('#pvName'), pg = $('#pgName');
    if (pv) pv.textContent = T(rt.armedWords ? 'SoftProjector’s words on the live shot — TAKE or SHOW WORDS NOW puts them on' : rt.wordsOver === 'on' ? T('With SoftProjector’s words:') + ' ' + ((getShot(rt.previewId) || {}).name || '') : rt.wordsOver === 'up' ? 'Words are waiting — SHOW WORDS NOW puts them on' : rt.armedSpk ? 'Caption preview on the live shot — press TAKE to show' : rt.armedTk ? 'Ticker on the live shot — press TAKE to put it on air' : ((getShot(rt.previewId) || {}).name || ''));
    if (pg) pg.textContent = (getShot(engine.trans ? engine.trans.to : engine.programId) || {}).name || '';
    const f = $('#ftbBtn'); if (f) f.classList.toggle('on', engine.isBlack);
  }

  /* ================= green screen (per shot) ================= */
  const GD = window.LiveEngine.GREEN_DEF;
  function greenCfg(s) {
    if (!s.green) s.green = { on: false, bg: '', color: GD.color, strength: GD.strength, soft: GD.soft, spill: GD.spill };
    return s.green;
  }
  const hex2 = v => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, '0');
  // the average colour of a small spot of the picture shown in the framing pad (the whole source, not cropped)
  function greenSample(x, y) {
    let d; try { d = padCanvas.getContext('2d').getImageData(Math.max(0, Math.round(x) - 3), Math.max(0, Math.round(y) - 3), 7, 7).data; } catch (e) { return null; }
    let r = 0, g = 0, b = 0, n = 0;
    for (let i = 0; i < d.length; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; n++; }
    if (!n) return null;
    r /= n; g /= n; b /= n;
    const [cb, cr] = window.LiveEngine.keyCbCr('#' + hex2(r) + hex2(g) + hex2(b));
    if (Math.hypot(cb, cr) < 0.04) return null; // grey / white / black: not a screen colour
    return '#' + hex2(r) + hex2(g) + hex2(b);
  }
  // the screen's own colour, found in the picture: the middle value of all clearly green (or, failing that, blue) pixels
  function greenAuto() {
    let d; try { d = padCanvas.getContext('2d').getImageData(0, 0, padCanvas.width, padCanvas.height).data; } catch (e) { return null; }
    for (const ch of [1, 2]) {
      const R = [], G = [], B = [];
      for (let i = 0; i < d.length; i += 4) {
        const c = [d[i], d[i + 1], d[i + 2]], o = c.filter((v, k) => k !== ch);
        if (c[ch] > 40 && c[ch] > Math.max(...o) * 1.3 + 12) { R.push(c[0]); G.push(c[1]); B.push(c[2]); }
      }
      if (R.length > d.length / 4 * 0.06) {
        const med = a => a.sort((p, q) => p - q)[a.length >> 1];
        return '#' + hex2(med(R)) + hex2(med(G)) + hex2(med(B));
      }
    }
    return null;
  }
  function greenPanel(s) {
    const g = greenCfg(s), up = () => { changed(); };
    const isColor = /^#/.test(g.bg || '');
    const bgSel = select([...sourceOptions(false).filter(o => o[0] !== s.main.source), ['#color', '🎨 A plain colour']], isColor ? '#color' : (g.bg || 'black'), v => {
      g.bg = v === '#color' ? '#1e3a5f' : v; up(); refresh('editor');
    }, { class: 'grow' });
    return el('div', { style: 'margin-top:8px' },
      el('div', { class: 'field' }, el('span', null, 'Background (shows where the green was)'),
        el('div', { class: 'row', style: 'gap:6px' }, bgSel,
          isColor ? el('input', { type: 'color', value: g.bg, oninput: e => { g.bg = e.target.value; up(); } }) : null,
          el('button', { class: 'btn small', title: 'Import a picture or video for the background', onclick: async () => { const a = await addFiles(); const f = a.find(x => x.kind === 'image' || x.kind === 'video'); if (f) { g.bg = f.id; up(); refresh('editor'); } } }, 'Import…'))),
      el('div', { class: 'field' }, el('span', null, 'Colour to remove'),
        el('div', { class: 'row wrap', style: 'gap:6px;align-items:center' },
          el('span', { class: 'key-swatch', style: `background:${g.color}`, title: g.color }),
          el('button', { class: 'btn small', title: 'Find the screen colour in the picture', onclick: () => { const c = greenAuto(); if (c) { g.color = c; up(); toast(`Found the screen colour ${c}.`, 'ok'); } else toast('No green or blue screen found in the picture — use 🎯 Pick and click on the screen.', 'error'); refresh('editor'); } }, 'Auto'),
          el('button', { class: 'btn small' + (rt.pickGreen ? ' sel' : ''), title: 'Then click on the green in the picture above', onclick: () => { rt.pickGreen = !rt.pickGreen; rt.padTarget = 'main'; pad.classList.toggle('picking', rt.pickGreen); if (rt.pickGreen) toast('Now click on the green screen in the picture above.'); refresh('editor'); } }, rt.pickGreen ? '🎯 Click the picture…' : '🎯 Pick'),
          el('button', { class: 'btn small', onclick: () => { g.color = '#00ff00'; up(); refresh('editor'); } }, 'Green'),
          el('button', { class: 'btn small', onclick: () => { g.color = '#0000ff'; up(); refresh('editor'); } }, 'Blue'))),
      slider({ label: 'Strength', min: 0.1, max: 0.95, step: 0.01, value: g.strength ?? GD.strength, reset: GD.strength, fmt: v => `${Math.round(v * 100)}%`, onInput: v => { g.strength = v; up(); } }),
      slider({ label: 'Soft edges', min: 0.02, max: 0.6, step: 0.01, value: g.soft ?? GD.soft, reset: GD.soft, fmt: v => `${Math.round(v * 100)}%`, onInput: v => { g.soft = v; up(); } }),
      slider({ label: 'Green glow', min: 0.05, max: 1, step: 0.01, value: g.spill ?? GD.spill, reset: GD.spill, fmt: v => `${Math.round(v * 100)}%`, onInput: v => { g.spill = v; up(); } }),
      el('div', { class: 'row', style: 'margin-top:6px' }, check(' Show the cut-out on Preview (white = kept, black = removed)', engine.matteId === s.id, v => { engine.matteId = v ? s.id : null; if (v && rt.previewId !== s.id) setPreview(s.id); })),
      el('div', { class: 'muted', style: 'font-size:.85em;margin-top:6px' }, 'Pick the screen colour first (Auto or 🎯), then raise Strength until the green is gone everywhere and lower it if parts of the person disappear. Soft edges smooths hair; Green glow takes the green tint off edges. Light the screen evenly, with no shadows. Double-click a slider to reset it.'));
  }

  /* ================= panel: shot framing ================= */
  const padCanvas = el('canvas', { width: 320, height: 180 });
  // the frame: drag it to move, pull a corner to zoom (the opposite corner stays put), like the small picture
  const padBox = el('div', { class: 'frame-box' }, ...['tl', 'tr', 'bl', 'br'].map(c => el('i', { class: `pip-h ${c}`, dataset: { c } })));
  const pad = el('div', { class: 'pad', title: 'Drag to move the frame · pull a corner to zoom in or out · scroll to zoom · click to centre · hold Alt to move without snapping' }, padCanvas, padBox);
  let padSl = {}; // the frame's sliders while the editor shows them (kept in step when the frame is dragged)
  function padLayer(s) { return rt.padTarget === 'pip' && s.pip.enabled ? s.pip : s.main; }
  // the main picture's shape: the whole frame, or its box when it is placed smaller
  const mainAspect = s => { const r = window.LiveEngine.mainRect(s, engine.W, engine.H); return r ? (r[2] * engine.W) / (r[3] * engine.H) : engine.W / engine.H; };
  const pipAspect = s => { const r = window.LiveEngine.pipRect(s.pip, engine.W, engine.H); return (r[2] * engine.W) / (r[3] * engine.H); };

  /* picture-in-picture: put the small picture anywhere, any size — drag it, pull its corners, or use the buttons */
  function pipPanel(s, main) { // main: the same for the main picture (shot.main.place) — its box, and what shows around it
    const p = main ? s.main.place : s.pip, W = engine.W, H = engine.H, A = (W / H) / (16 / 9), keep = () => p.keep !== false;
    const mx = 0.03, my = 0.03 * W / H; // the margin the ready-made positions keep from the edges
    const R = () => window.LiveEngine.pipRect(p, W, H);
    if (!p.rect) { const r = R(); p.rect = { x: r[0], y: r[1], w: r[2], h: r[3] }; } // older shows: corner + size → a free position, same place
    const bg = el('canvas', { width: 320, height: 180, class: 'pip-bg' }), img = el('canvas', { width: 320, height: 180 });
    const handles = ['tl', 'tr', 'bl', 'br'].map(c => el('i', { class: `pip-h ${c}`, dataset: { c } }));
    const box = el('div', { class: 'pip-box', title: 'Drag to move · pull a corner to resize · hold Alt to place freely without snapping' }, img, ...handles);
    const area = el('div', { class: 'pip-area' }, bg, box);
    engine.layerViews.set(bg, { shot: s.id, part: main ? 'bg' : 'main' });
    engine.layerViews.set(img, { shot: s.id, part: main ? 'mainbox' : 'pip' });
    let sl = {};
    const pct = v => `${Math.round(v * 100)}%`;
    function place() {
      const r = R();
      Object.assign(box.style, { left: pct(r[0]), top: pct(r[1]), width: `${r[2] * 100}%`, height: `${r[3] * 100}%` });
      for (const [k, v] of [['w', r[2]], ['h', r[3]], ['x', r[0]], ['y', r[1]]]) {
        const o = sl[k]; if (!o) continue;
        const inp = o.querySelector('input'), val = o.querySelector('.val');
        if (document.activeElement !== inp) inp.value = v;
        val.textContent = pct(v);
      }
    }
    // keeps it inside the picture; with the 16:9 shape on, the height follows the width
    function setRect(x, y, w, h, quiet) {
      w = clamp(w, 0.05, 1); h = keep() ? w * A : h;
      if (h > 1) { h = 1; if (keep()) w = h / A; }
      h = clamp(h, 0.05, 1);
      p.rect = { x: clamp(x, 0, 1 - w), y: clamp(y, 0, 1 - h), w: +w.toFixed(4), h: +h.toFixed(4) };
      p.rect.x = +p.rect.x.toFixed(4); p.rect.y = +p.rect.y.toFixed(4);
      place(); if (!quiet) changed();
    }
    const snap = (v, cands) => { for (const c of cands) if (Math.abs(v - c) < 0.015) return c; return v; };
    let drag = null;
    box.addEventListener('pointerdown', e => {
      e.preventDefault(); box.setPointerCapture(e.pointerId);
      const r = R(), a = area.getBoundingClientRect();
      drag = { c: e.target.dataset && e.target.dataset.c, px: e.clientX, py: e.clientY, r, aw: a.width, ah: a.height };
    });
    box.addEventListener('pointermove', e => {
      if (!drag) return;
      const { r, c } = drag, dx = (e.clientX - drag.px) / drag.aw, dy = (e.clientY - drag.py) / drag.ah;
      if (!c) { // move (snaps to the edges' margin and the centre lines; Alt = no snapping)
        let x = r[0] + dx, y = r[1] + dy;
        if (!e.altKey) { x = snap(x, [mx, 1 - r[2] - mx, (1 - r[2]) / 2, 0, 1 - r[2]]); y = snap(y, [my, 1 - r[3] - my, (1 - r[3]) / 2, 0, 1 - r[3]]); }
        setRect(x, y, r[2], r[3]);
        return;
      }
      // resize from a corner; the opposite corner stays where it is
      const x1 = r[0] + r[2], y1 = r[1] + r[3];
      let w = c.includes('l') ? r[2] - dx : r[2] + dx, h = c.includes('t') ? r[3] - dy : r[3] + dy;
      if (keep()) { w = Math.max(w, h / A); h = w * A; }
      w = clamp(w, 0.05, c.includes('l') ? x1 : 1 - r[0]); h = keep() ? w * A : clamp(h, 0.05, c.includes('t') ? y1 : 1 - r[1]);
      if (keep() && h > (c.includes('t') ? y1 : 1 - r[1])) { h = c.includes('t') ? y1 : 1 - r[1]; w = h / A; }
      setRect(c.includes('l') ? x1 - w : r[0], c.includes('t') ? y1 - h : r[1], w, h);
    });
    const end = () => { if (drag) { drag = null; logEvent('SHOT', `“${s.name}” ${main ? 'main picture placed' : 'small picture'} at ${JSON.stringify(p.rect)}`); } };
    box.addEventListener('pointerup', end); box.addEventListener('pointercancel', end);
    // ready-made positions (keep the size)
    const spots = [['tl', '↖'], ['tc', '↑'], ['tr', '↗'], ['ml', '←'], ['mc', '●'], ['mr', '→'], ['bl', '↙'], ['bc', '↓'], ['br', '↘']];
    const goSpot = k => { const r = R(); const x = k[1] === 'l' ? mx : k[1] === 'r' ? 1 - r[2] - mx : (1 - r[2]) / 2, y = k[0] === 't' ? my : k[0] === 'b' ? 1 - r[3] - my : (1 - r[3]) / 2; setRect(x, y, r[2], r[3]); };
    const grid = el('div', { class: 'pip-grid' }, spots.map(([k, t]) => el('button', { class: 'btn small', title: 'Move it here (keeps the size)', onclick: () => goSpot(k) }, t)));
    const sizes = el('div', { class: 'row wrap', style: 'gap:4px' }, el('span', { class: 'muted', style: 'font-size:.85em' }, 'Size'),
      [[0.25, '¼'], [1 / 3, '⅓'], [0.5, '½'], [1, 'Full']].map(([v, t]) => el('button', { class: 'btn small', onclick: () => { const r = R(); const cx = r[0] + r[2] / 2, cy = r[1] + r[3] / 2; const h = keep() ? v * A : v; setRect(cx - v / 2, cy - h / 2, v, h); } }, t)));
    const r0 = R();
    sl.w = slider({ label: 'Width', min: 0.05, max: 1, step: 0.005, value: r0[2], reset: 0.3, fmt: pct, onInput: v => { const r = R(); setRect(r[0], r[1], v, r[3]); } });
    if (!keep()) sl.h = slider({ label: 'Height', min: 0.05, max: 1, step: 0.005, value: r0[3], reset: 0.3, fmt: pct, onInput: v => { const r = R(); setRect(r[0], r[1], r[2], v); } });
    sl.x = slider({ label: 'From left', min: 0, max: 1, step: 0.005, value: r0[0], reset: mx, fmt: pct, onInput: v => { const r = R(); setRect(v, r[1], r[2], r[3]); } });
    sl.y = slider({ label: 'From top', min: 0, max: 1, step: 0.005, value: r0[1], reset: my, fmt: pct, onInput: v => { const r = R(); setRect(r[0], v, r[2], r[3]); } });
    requestAnimationFrame(place);
    return el('div', { style: 'margin-top:8px' },
      main ? el('div', { class: 'field' }, el('span', null, 'Around the picture'), select([['#000000', '⬛ Black'], ['#ffffff', '⬜ White'], ...sourceOptions(false).filter(([v]) => v !== s.main.source)], p.bg || '#000000', v => { p.bg = v; changed(); refresh('editor'); }))
        : el('div', { class: 'field' }, el('span', null, 'Small picture'), select(sourceOptions(false), p.source, v => { p.source = v; changed(); refresh('editor'); })),
      el('div', { class: 'field' }, el('span', null, 'Where it goes — drag it, pull a corner to resize'), area),
      el('div', { class: 'row wrap', style: 'gap:14px;margin:8px 0;align-items:flex-start' }, grid,
        el('div', { class: 'grow', style: 'min-width:220px' }, sizes, sl.w, sl.h || null, sl.x, sl.y)),
      el('div', { class: 'row wrap', style: 'gap:16px' },
        check(' Keep the 16:9 shape', keep(), v => { p.keep = v; const r = R(); setRect(r[0], r[1], r[2], v ? r[2] * A : r[3]); refresh('editor'); }),
        check(' White border', p.border !== false, v => { p.border = v; changed(); })),
      el('div', { class: 'muted', style: 'font-size:.85em;margin-top:6px' }, main ? 'To zoom into or move the picture inside its box, use the white frame at the top. Double-click a slider to reset it.' : 'To zoom into or move the picture inside the small box, use “Frame: small picture” at the top. Double-click a slider to reset it.'));
  }
  function padGeom(s) {
    const L = padLayer(s);
    const r = pad.getBoundingClientRect();
    const sz = engine.sourceSize(L.source) || { w: 16, h: 9 };
    const sa = sz.w / sz.h, pa = r.width / r.height || 16 / 9;
    let sr;
    if (sa > pa) { const h = r.width / sa; sr = { x: 0, y: (r.height - h) / 2, w: r.width, h }; }
    else { const w = r.height * sa; sr = { x: (r.width - w) / 2, y: 0, w, h: r.height }; }
    const aspect = rt.padTarget === 'pip' && s.pip.enabled ? pipAspect(s) : mainAspect(s);
    return { r, sr, L, uv: engine.uvFor(L.source, L.frame, aspect) };
  }
  function updatePadBox() {
    const s = getShot(rt.editingId);
    if (!s || !pad.isConnected) return;
    const g = padGeom(s);
    Object.assign(padBox.style, { left: `${g.sr.x + g.uv[0] * g.sr.w}px`, top: `${g.sr.y + g.uv[1] * g.sr.h}px`, width: `${g.uv[2] * g.sr.w}px`, height: `${g.uv[3] * g.sr.h}px` });
    padBox.classList.toggle('whole', g.L.frame.zoom <= 1.001);
    for (const [k, v] of [['size', 1 / g.L.frame.zoom], ['x', g.uv[0]], ['y', g.uv[1]]]) {
      const o = padSl[k]; if (!o || !o.isConnected) continue;
      const inp = o.querySelector('input'), val = o.querySelector('.val');
      if (document.activeElement !== inp) inp.value = v;
      val.textContent = `${Math.round(v * 100)}%`;
    }
  }
  function setFrame(s, patch) {
    const L = padLayer(s);
    Object.assign(L.frame, patch);
    L.frame.zoom = clamp(L.frame.zoom, 1, 6);
    const uv = engine.uvFor(L.source, L.frame, rt.padTarget === 'pip' && s.pip.enabled ? pipAspect(s) : mainAspect(s));
    L.frame.x = uv[0] + uv[2] / 2; L.frame.y = uv[1] + uv[3] / 2; // keep inside the picture
    updatePadBox(); changed();
    const z = $('#zoomVal'); if (z) z.textContent = `${L.frame.zoom.toFixed(2)}×`;
    const zi = $('#zoomInput'); if (zi && +zi.value !== L.frame.zoom) zi.value = L.frame.zoom;
  }
  let padDrag = null;
  pad.addEventListener('pointerdown', e => {
    const s = getShot(rt.editingId); if (!s) return;
    if (rt.pickGreen) { // green screen: this click picks the colour to remove
      const r = padCanvas.getBoundingClientRect(), x = (e.clientX - r.left) / r.width * padCanvas.width, y = (e.clientY - r.top) / r.height * padCanvas.height;
      const c = greenSample(x, y);
      rt.pickGreen = false; pad.classList.remove('picking');
      if (c) { greenCfg(s).color = c; changed(); toast(`Green screen colour ${c} picked.`, 'ok'); } else toast('Click on the green part of the picture.', 'error');
      refresh('editor'); return;
    }
    pad.setPointerCapture(e.pointerId);
    const L = padLayer(s), g = padGeom(s);
    const c = e.target.dataset && e.target.dataset.c; // a corner of the frame: zoom from it
    padDrag = { x: e.clientX, y: e.clientY, fx: L.frame.x, fy: L.frame.y, moved: !!c, c, uv: g.uv, zoom: L.frame.zoom };
  });
  pad.addEventListener('pointermove', e => {
    if (!padDrag) return;
    const s = getShot(rt.editingId); if (!s) return;
    const g = padGeom(s);
    const dx = e.clientX - padDrag.x, dy = e.clientY - padDrag.y;
    if (Math.abs(dx) + Math.abs(dy) > 3) padDrag.moved = true;
    if (!padDrag.moved) return;
    const ux = dx / g.sr.w, uy = dy / g.sr.h, c = padDrag.c;
    if (!c) { // move (snaps to the centre lines; Alt = no snapping)
      let x = padDrag.fx + ux, y = padDrag.fy + uy;
      if (!e.altKey) { if (Math.abs(x - 0.5) < 0.015) x = 0.5; if (Math.abs(y - 0.5) < 0.015) y = 0.5; }
      setFrame(s, { x, y });
      return;
    }
    // pull a corner: the frame keeps its shape, the opposite corner stays where it is
    const r = padDrag.uv, bw = r[2] * padDrag.zoom, bh = r[3] * padDrag.zoom; // the frame's size at 1×
    const x1 = c.includes('l') ? r[0] + r[2] : r[0], y1 = c.includes('t') ? r[1] + r[3] : r[1];
    const w = Math.max(c.includes('l') ? r[2] - ux : r[2] + ux, (c.includes('t') ? r[3] - uy : r[3] + uy) * bw / bh);
    const zoom = clamp(bw / Math.max(w, 0.01), 1, 6), nw = bw / zoom, nh = bh / zoom;
    setFrame(s, { zoom, x: c.includes('l') ? x1 - nw / 2 : x1 + nw / 2, y: c.includes('t') ? y1 - nh / 2 : y1 + nh / 2 });
  });
  pad.addEventListener('pointerup', e => {
    const s = getShot(rt.editingId);
    if (s && padDrag && !padDrag.moved) {
      const g = padGeom(s);
      setFrame(s, { x: (e.clientX - g.r.left - g.sr.x) / g.sr.w, y: (e.clientY - g.r.top - g.sr.y) / g.sr.h });
    }
    if (s && padDrag && padDrag.moved) { const L = padLayer(s); logEvent('SHOT', `“${s.name}” ${rt.padTarget === 'pip' ? 'small picture' : 'main picture'} framed at ${L.frame.zoom.toFixed(2)}× (${L.frame.x.toFixed(3)}, ${L.frame.y.toFixed(3)})`); }
    padDrag = null;
  });
  pad.addEventListener('wheel', e => {
    e.preventDefault();
    const s = getShot(rt.editingId); if (!s) return;
    const L = padLayer(s);
    setFrame(s, { zoom: L.frame.zoom * (e.deltaY < 0 ? 1.06 : 1 / 1.06) });
  }, { passive: false });
  new ResizeObserver(() => updatePadBox()).observe(pad);

  RENDER.editor = body => {
    body.innerHTML = '';
    const s = getShot(rt.editingId) || getShot(rt.previewId);
    if (!s) { put(body, el('div', { class: 'empty' }, 'Click a shot to edit it.')); return; }
    rt.editingId = s.id;
    if (s.role === 'hold') {
      // the holding slide is built in its own designer; framing controls here could only break it
      const pvw = el('canvas', { width: 480, height: 270, style: 'width:100%;aspect-ratio:16/9;border-radius:8px;display:block;background:#000;margin-bottom:10px' });
      paintHold(pvw.getContext('2d'), 480, 270);
      put(body, pvw,
        el('div', { class: 'muted', style: 'margin-bottom:10px' }, 'This is the holding slide (clock / welcome). Its picture, text and clock are set in the slide designer.'),
        el('button', { class: 'btn primary big', onclick: openHoldDesigner }, '🎨 Design the slide…'),
        el('div', { class: 'section' }, el('h4', null, 'Music before the service'), holdMusicPicker(), mixPanel(s)),
        el('div', { class: 'section row' }, el('button', { class: 'btn small', onclick: () => takeShot(s.id, 'auto') }, 'Take this shot')));
      return;
    }
    const L = padLayer(s);
    engine.sourceViews.set(padCanvas, L.source);
    const idx = show.shots.indexOf(s);
    const zoomIn = el('input', { type: 'range', min: 1, max: 6, step: 0.01, value: L.frame.zoom, id: 'zoomInput', class: 'grow' });
    zoomIn.addEventListener('input', () => setFrame(s, { zoom: +zoomIn.value }));
    zoomIn.addEventListener('dblclick', () => setFrame(s, { zoom: 1 }));
    // like the small picture: ready-made places, sizes and sliders for the frame
    const fUv = () => padGeom(s).uv;
    const spots = [['tl', '↖'], ['tc', '↑'], ['tr', '↗'], ['ml', '←'], ['mc', '●'], ['mr', '→'], ['bl', '↙'], ['bc', '↓'], ['br', '↘']];
    const fGrid = el('div', { class: 'pip-grid' }, spots.map(([k, t]) => el('button', { class: 'btn small', title: 'Move the frame here (keeps the zoom)', onclick: () => setFrame(s, { x: k[1] === 'l' ? 0 : k[1] === 'r' ? 1 : 0.5, y: k[0] === 't' ? 0 : k[0] === 'b' ? 1 : 0.5 }) }, t)));
    const fSizes = el('div', { class: 'row wrap', style: 'gap:4px' }, el('span', { class: 'muted', style: 'font-size:.85em' }, 'Size'),
      [[1, 'Full'], [4 / 3, '¾'], [2, '½'], [3, '⅓'], [4, '¼']].map(([z, t]) => el('button', { class: 'btn small', title: 'Show this much of the picture (keeps the centre)', onclick: () => setFrame(s, { zoom: z }) }, t)),
      el('button', { class: 'btn small', title: 'Whole picture, centred', onclick: () => setFrame(s, { zoom: 1, x: 0.5, y: 0.5 }) }, '⟲'));
    const u0 = fUv(), pctF = v => `${Math.round(v * 100)}%`;
    padSl = {
      size: slider({ label: 'Size', min: 1 / 6, max: 1, step: 0.005, value: 1 / L.frame.zoom, reset: 1, fmt: pctF, onInput: v => setFrame(s, { zoom: 1 / v }) }),
      x: slider({ label: 'From left', min: 0, max: 1, step: 0.005, value: u0[0], reset: 0.5, fmt: pctF, onInput: v => { const r = fUv(); setFrame(s, { x: v + r[2] / 2 }); } }),
      y: slider({ label: 'From top', min: 0, max: 1, step: 0.005, value: u0[1], reset: 0.5, fmt: pctF, onInput: v => { const r = fUv(); setFrame(s, { y: v + r[3] / 2 }); } })
    };

    put(body, 
      el('div', { class: 'row' },
        el('input', { type: 'text', class: 'grow', value: s.name, oninput: e => { s.name = e.target.value; changed(); const n = document.querySelector(`.shot[data-id="${s.id}"] .nm`); if (n) n.textContent = s.name; renderTally(); } }),
        el('button', { class: 'btn small', title: 'Move left', onclick: () => moveShot(s, -1) }, '◂'),
        el('button', { class: 'btn small', title: 'Move right', onclick: () => moveShot(s, 1) }, '▸')),
      el('div', { class: 'swatches', style: 'margin:8px 0' }, SHOT_COLORS.map(c => el('span', { class: 'swatch' + (c === s.color ? ' sel' : ''), style: `background:${c}`, onclick: () => { s.color = c; changed(); refresh('shots'); refresh('editor'); } }))),
      s.role === 'hold'
        ? el('div', { class: 'field' }, el('span', null, 'Background picture or video of the holding slide'),
            select([['', '— none (colours) —'], ...show.files.filter(f => f.kind === 'image' || f.kind === 'video').map(f => [f.id, (f.kind === 'video' ? '🎬 ' : '🖼 ') + f.name])], SV().hold.bgFile || '', v => { SV().hold.bgFile = v; changed(); drawHold(); refreshOnAir(getShot('shot_hold')); refresh('editor'); }),
            el('button', { class: 'btn primary', style: 'margin-top:8px', onclick: openHoldDesigner }, '🎨 Design the slide (text, clock, picture)…'))
        : el('div', { class: 'field' }, el('span', null, 'Picture source'), select(sourceOptions(false), s.main.source, v => { s.main.source = v; s.main.frame = { zoom: 1, x: 0.5, y: 0.5 }; changed(); refresh('editor'); refresh('shots'); })),
      s.pip.enabled ? el('div', { class: 'tabs' },
        el('button', { class: 'tab' + (rt.padTarget === 'main' ? ' sel' : ''), onclick: () => { rt.padTarget = 'main'; refresh('editor'); } }, 'Frame: main picture'),
        el('button', { class: 'tab' + (rt.padTarget === 'pip' ? ' sel' : ''), onclick: () => { rt.padTarget = 'pip'; refresh('editor'); } }, 'Frame: small picture')) : null,
      pad,
      el('div', { class: 'row', style: 'margin-top:8px' }, el('span', null, 'Zoom'), zoomIn, el('span', { class: 'mono muted', id: 'zoomVal' }, `${L.frame.zoom.toFixed(2)}×`)),
      el('div', { class: 'row wrap', style: 'gap:14px;margin:8px 0;align-items:flex-start' }, fGrid,
        el('div', { class: 'grow', style: 'min-width:220px' }, fSizes, padSl.size, padSl.x, padSl.y)),
      el('div', { class: 'muted', style: 'font-size:.85em' }, 'Drag the white frame to move it, pull a corner to zoom in or out. Changes to a shot that is LIVE move smoothly on air, like a camera operator. Speed is in Settings.'),

      el('div', { class: 'section' }, el('h4', null, 'Main picture: size & place'),
        check(' Make the main picture smaller and put it anywhere in the frame', !!(s.main.place && s.main.place.on), v => {
          const P = s.main.place || (s.main.place = { rect: { x: 0.05, y: 0.2, w: 0.6, h: 0.6 }, keep: true, border: false, bg: '#000000' });
          P.on = v; rt.padTarget = 'main'; changed(); refresh('editor');
          logEvent('SHOT', `“${s.name}” main picture ${v ? 'placed ' + JSON.stringify(P.rect) : 'fills the frame again'}`);
        }),
        s.main.place && s.main.place.on ? (s.green && s.green.on
          ? el('div', { class: 'muted', style: 'font-size:.85em;margin-top:4px' }, 'While the green screen is on, the picture fills the frame (the green screen sets what is behind it).')
          : pipPanel(s, true)) : null),

      el('div', { class: 'section' }, el('h4', null, 'Picture-in-picture'),
        check(' Show a second, small picture', s.pip.enabled, v => { s.pip.enabled = v; if (v && !s.pip.source) s.pip.source = (show.cameras[1] || show.cameras[0] || { id: 'bars' }).id; if (!v) rt.padTarget = 'main'; changed(); refresh('editor'); }),
        s.pip.enabled ? pipPanel(s) : null,
        !s.role ? el('div', { class: 'row', style: 'margin-top:6px' }, el('button', { class: 'btn small', title: 'A camera shot with SoftProjector’s slides (the second capture card) in a box: any size, anywhere', onclick: openBoxShot }, '🖥 Presentation in a box')) : null),

      el('div', { class: 'section' }, el('h4', null, 'Green screen'),
        check(' Replace the green behind the picture with a background', !!(s.green && s.green.on), v => {
          const g = greenCfg(s); g.on = v;
          if (v && !g.bg) { const pic = show.files.find(f => f.kind === 'image'); g.bg = pic ? pic.id : 'black'; }
          if (v && !g.picked) { const c = greenAuto(); if (c) g.color = c; g.picked = true; }
          if (!v && engine.matteId === s.id) engine.matteId = null;
          changed(); refresh('editor');
        }),
        s.green && s.green.on ? greenPanel(s) : null),

      el('div', { class: 'section' }, el('h4', null, 'Pictures & web pages on this shot'),
        show.webs.length || show.pics.length ? el('div', { class: 'row wrap', style: 'gap:14px' }, [...show.pics.map(p2 => ({ id: p2.id, name: '🖼 ' + (p2.name || 'Picture') })), ...show.webs.map(w => ({ id: w.id, name: '🌐 ' + (w.name || 'Web page') }))].map(w => check(' ' + w.name, (s.webIds || []).includes(w.id), v => { s.webIds = (s.webIds || []).filter(i => i !== w.id); if (v) s.webIds.push(w.id); changed(); refreshWebs(); })))
          : el('div', { class: 'muted', style: 'font-size:.85em' }, 'Add a logo with “+ Picture” or live translation with “+ Web page” in Titles & Graphics.'),
        show.webs.length || show.pics.length ? el('div', { class: 'muted', style: 'font-size:.85em;margin-top:4px' }, 'Ticked pages appear automatically while this shot is live.') : null,
        spVia() === 'shot' && !s.role ? check(' SoftProjector’s words on this shot (they come over the network)', !!s.spWords, v => { s.spWords = v; changed(); refresh('editor'); }) : null,
        el('div', { class: 'row', style: 'margin-top:6px' }, el('button', { class: 'btn small', onclick: () => editPic(newPic(), true) }, '+ Add picture'), el('button', { class: 'btn small', onclick: () => editWeb(newWeb(), true) }, '+ Add web page'))),

      el('div', { class: 'section' }, el('h4', null, 'Automatic label'),
        select([['', 'No label'], ...show.speakers.map(p => [p.id, `Speaker: ${p.name}${p.title ? ' — ' + p.title : ''}`]), ...show.labels.map(l => [l.id, `${l.title}${l.subtitle ? ' — ' + l.subtitle : ''}`])], s.labelId, v => { s.labelId = v; changed(); }),
        el('div', { class: 'muted', style: 'font-size:.85em;margin-top:4px' }, 'Shown when this shot goes live, hidden when you switch away.')),

      mediaOf(s).length && !s.role ? el('div', { class: 'section' }, el('h4', null, 'When the video ends'),
        select([['none', 'Hold the last frame'], ['black', 'Fade to black'], ['stop', 'Fade to black and end the stream'], ...show.shots.filter(x => x.id !== s.id).map(x => [`goto:${x.id}`, `Go to “${x.name}”`])],
          s.onEnd.action === 'goto' ? `goto:${s.onEnd.target}` : s.onEnd.action,
          v => { s.onEnd = v.startsWith('goto:') ? { action: 'goto', target: v.slice(5) } : { action: v, target: '' }; changed(); })) : null,

      !s.role ? el('div', { class: 'section' }, el('h4', null, 'Music under this shot'),
        el('div', { class: 'row' },
          select([['', '— no music —'], ...show.files.filter(f => f.kind === 'audio').map(f => [f.id, '♪ ' + f.name])], s.music || '', v => { s.music = v; changed(); refresh('editor'); }, { class: 'grow' }),
          el('button', { class: 'btn small', onclick: async () => { const a = await addFiles(); const m = a.find(f => f.kind === 'audio'); if (m) { s.music = m.id; changed(); refresh('editor'); } } }, 'Import…')),
        el('div', { class: 'muted', style: 'font-size:.85em;margin-top:4px' }, 'Plays from the start each time this shot goes live — e.g. a slide with background music. Tick “Loop” on the music file in Inputs to repeat it.')) : null,

      el('div', { class: 'section' }, el('h4', null, 'Sound while this shot is live'),
        select(SOUND_MODES, s.sound || 'auto', v => { s.sound = v; changed(); refreshOnAir(s); refresh('editor'); }),
        el('div', { class: 'muted', style: 'font-size:.85em;margin-top:4px' }, `Now: ${{ video: 'only the video / music', live: 'only the sound desk / cameras', both: 'video sound and sound desk together' }[soundMode(s)]}.`),
        mixPanel(s)),

      el('div', { class: 'section row wrap' },
        el('button', { class: 'btn small', onclick: () => { const c = clone(s); c.id = uid('shot'); c.name = s.name + ' copy'; c.role = ''; show.shots.splice(idx + 1, 0, c); changed(); refresh('shots'); editShot(c.id); } }, 'Duplicate'),
        el('button', { class: 'btn small', onclick: () => takeShot(s.id, 'auto') }, 'Take this shot'),
        el('span', { class: 'grow' }),
        el('button', { class: 'btn small danger', onclick: () => deleteShot(s) }, 'Delete shot'))
    );
    requestAnimationFrame(updatePadBox);
  };
  function moveShot(s, d) {
    const i = show.shots.indexOf(s), j = clamp(i + d, 0, show.shots.length - 1);
    if (i === j) return;
    show.shots.splice(i, 1); show.shots.splice(j, 0, s); changed(); refresh('shots');
  }
  function deleteShot(s) {
    if (s.id === engine.programId) { toast('This shot is live — switch to another shot first.', 'error'); return; }
    show.shots = show.shots.filter(x => x !== s);
    if (s.role === 'hold') { toast('The holding screen can’t be deleted.', 'error'); return; }
    if (s.role === 'open') SV().start.videoId = '';
    if (s.role === 'close') SV().end.videoId = '';
    if (rt.previewId === s.id) setPreview(show.shots[0] && show.shots[0].id);
    rt.editingId = null; changed(); refresh('shots'); refresh('editor'); refresh('media');
  }

  /* the shot's own mixer: a volume slider for each sound it uses */
  function mixPanel(s, only) {
    const m = mixOf(s), kinds = mediaOf(s).map(id => (fileById(id) || {}).kind);
    const row = (key, label) => slider({ label, min: -40, max: 10, step: 0.5, value: m[key], reset: 0,
      fmt: v => v <= -40 ? 'off' : `${v > 0 ? '+' : ''}${v.toFixed(1)} dB`,
      onInput: v => { s.mix = Object.assign(mixOf(s), { [key]: v }); changed(); refreshOnAir(s); } });
    const rows = [
      kinds.includes('audio') && videoSoundOn(s) && (!only || only === 'music') ? row('music', '♪ Music') : null,
      kinds.includes('video') && videoSoundOn(s) && !(s.role === 'hold' && !holdVidSound()) && (!only || only === 'video') ? row('video', '🎞 Video sound') : null,
      liveInputsOn(s) && !holdMuted(s) && !only ? row('live', '🎚 Sound desk') : null
    ].filter(Boolean);
    if (only) return rows[0] || null;
    return el('div', { class: 'shot-mix' },
      el('div', { class: 'shot-mix-title' }, '🎛 Volume while this shot is live'),
      rows.length ? rows : el('div', { class: 'muted', style: 'font-size:.85em' }, 'No sound for this shot.'),
      el('div', { class: 'muted', style: 'font-size:.8em;margin-top:4px' }, 'Double-click a slider to go back to 0 dB. To hear it before it goes live, put the shot in Preview and press 🎧 Listen.'));
  }
  function holdMusicPicker(after) {
    const H = SV().hold, h = getShot('shot_hold');
    const apply = () => { syncRoleShots(); changed(); refreshOnAir(getShot('shot_hold')); refresh('editor'); refresh('media'); if (after) after(); };
    return el('div', null,
      el('div', { class: 'row' },
        select([['', '— no music —'], ...show.files.filter(f => f.kind === 'audio').map(f => [f.id, '♪ ' + f.name])], H.musicId || '', v => { H.musicId = v; apply(); }, { class: 'grow' }),
        el('button', { class: 'btn small', onclick: async () => { const a = await addFiles(); const m = a.find(f => f.kind === 'audio'); if (m) { H.musicId = m.id; apply(); } else if (a.length) toast('That is not a music file (MP3, WAV, M4A).', 'error'); } }, 'Import…')),
      H.musicId ? el('div', { style: 'margin:6px 0' }, check(' Repeat the music', H.musicLoop !== false, v => { H.musicLoop = v; changed(); const f = rt.files.get(H.musicId); if (f && f.el && engine.programId === 'shot_hold') f.el.loop = v; })) : null,
      el('div', { class: 'muted', style: 'font-size:.85em' }, H.mute !== false ? 'While the holding slide is up, only this music is heard (cameras / sound desk are muted).' : 'The holding slide is set to also let the cameras / sound desk through.'));
  }

  /* ================= panel: colour ================= */
  const colorView = el('canvas', { width: 320, height: 180, style: 'width:100%;aspect-ratio:16/9;background:#000;border-radius:6px;display:block;margin-bottom:10px' });
  const COLOR_PARAMS = [
    ['exposure', 'Exposure', -3, 3, 0.05, v => `${v > 0 ? '+' : ''}${v.toFixed(2)}`],
    ['contrast', 'Contrast', 0.5, 1.8, 0.01, v => `${Math.round(v * 100)}%`],
    ['gamma', 'Mid-tones', 0.5, 2, 0.01, v => v.toFixed(2)],
    ['black', 'Black level', -0.2, 0.2, 0.005, v => `${v > 0 ? '+' : ''}${(v * 100).toFixed(1)}`],
    ['saturation', 'Saturation', 0, 2, 0.01, v => `${Math.round(v * 100)}%`],
    ['temp', 'Warmth', -1, 1, 0.01, v => `${v > 0 ? '+' : ''}${Math.round(v * 100)}`],
    ['tint', 'Tint', -1, 1, 0.01, v => `${v > 0 ? '+' : ''}${Math.round(v * 100)}`]
  ];
  RENDER.color = body => {
    body.innerHTML = '';
    const srcs = [...show.cameras.map(c => ({ id: c.id, name: c.name, obj: c })), ...show.files.filter(f => f.kind === 'video').map(f => ({ id: f.id, name: f.name, obj: f }))];
    if (!srcs.length) { put(body, el('div', { class: 'empty' }, 'Add a camera in the Inputs panel to adjust its picture.')); return; }
    if (!srcs.find(s => s.id === rt.colorSrc)) rt.colorSrc = srcs[0].id;
    const cur = srcs.find(s => s.id === rt.colorSrc);
    cur.obj.color = Object.assign(clone(NEUTRAL), cur.obj.color || {});
    const c = cur.obj.color;
    engine.sourceViews.set(colorView, cur.id);
    const apply = () => { engine.setColor(cur.id, c); changed(); };
    put(body, 
      el('div', { class: 'tabs' }, srcs.map(s => el('button', { class: 'tab' + (s.id === cur.id ? ' sel' : ''), onclick: () => { rt.colorSrc = s.id; refresh('color'); } }, s.name))),
      colorView,
      COLOR_PARAMS.map(([k, label, min, max, step, f]) => slider({ label, min, max, step, value: c[k], fmt: f, reset: NEUTRAL[k], onInput: v => { c[k] = v; apply(); } })),
      el('div', { class: 'row wrap', style: 'margin-top:10px' },
        (() => {
          const b = el('button', { class: 'btn small' }, 'Hold to compare');
          b.addEventListener('pointerdown', () => engine.bypass.add(cur.id));
          ['pointerup', 'pointerleave'].forEach(ev => b.addEventListener(ev, () => engine.bypass.delete(cur.id)));
          return b;
        })(),
        el('button', { class: 'btn small', onclick: () => { Object.assign(c, NEUTRAL); apply(); refresh('color'); } }, 'Reset'),
        show.cameras.length > 1 && camById(cur.id) ? el('button', { class: 'btn small', onclick: () => { show.cameras.forEach(cam => { cam.color = clone(c); engine.setColor(cam.id, cam.color); }); changed(); toast('Copied to all cameras.', 'ok'); } }, 'Copy to all cameras') : null,
        el('span', { class: 'grow' }),
        check(' Zebra stripes on Preview (shows over-bright areas)', settings.zebra, v => { settings.zebra = v; engine.zebra = v; saveSettings(); })),
      el('div', { class: 'muted', style: 'font-size:.82em;margin-top:8px' }, 'Zebra stripes on the Preview screen show parts that are too bright. Double-click a slider to reset it.')
    );
  };

  /* ================= web page overlays (live translation captions, scoreboards, any link) ================= */
  rt.webManual = new Set(); rt.webSuppress = new Set(); rt.webStatus = new Map(); rt.webCanvas = new Map();
  const WEB_POS = {
    bottom: ['Bottom third', [0, 0.667, 1, 0.333]],
    bottom4: ['Bottom quarter', [0, 0.75, 1, 0.25]],
    top: ['Top third', [0, 0, 1, 0.333]],
    full: ['Full screen', [0, 0, 1, 1]],
    right: ['Right third', [0.667, 0, 0.333, 1]],
    left: ['Left third', [0, 0, 0.333, 1]],
    custom: ['Custom…', null]
  };
  const newWeb = () => ({ id: uid('web'), name: 'Translation', url: '', pos: 'bottom', rect: WEB_POS.bottom[1].slice(), autoSize: true, width: 1920, height: 360, fps: 15, zoom: 1, transparent: true, key: { on: false, color: '#000000', tol: 0.15 }, opacity: 1, fadeMs: 400, css: '' });
  function webPageSize(w) {
    if (!w.autoSize) return [w.width, w.height];
    return [Math.round(1920 * w.rect[2]), Math.round(1080 * w.rect[3])];
  }
  function openWeb(w) {
    const [pw, ph] = webPageSize(w);
    // rt.webCanvas holds a small copy just for the thumbnails on screen; the full picture goes straight to the graphics card
    let c = rt.webCanvas.get(w.id);
    if (!c) { c = el('canvas', { width: 480, height: 270 }); rt.webCanvas.set(w.id, c); }
    rt.webBuf.delete(w.id);
    engine.setRawSource(w.id);
    engine.setWeb(engineWeb(w), webWanted(w.id));
    S.webOpen(w.id, { url: w.url, width: pw, height: ph, fps: w.fps, zoom: w.zoom, transparent: w.transparent, css: w.css });
  }
  function closeWeb(id) { S.webClose(id); engine.removeWeb(id); engine.removeSource(id); rt.webCanvas.delete(id); rt.webBuf.delete(id); }
  const engineWeb = w => ({ id: w.id, rect: w.rect, opacity: w.opacity, key: w.key, fadeMs: w.fadeMs });
  rt.webBuf = new Map();
  S.onWebFrame(f => {
    if (!rt.webCanvas.has(f.id)) return;
    engine.rawPatch(f.id, f);                         // to the graphics card as it is (no per-pixel work here)
    // keep the latest full-size pixels so the small on-screen thumbnail can be refreshed now and then
    let b = rt.webBuf.get(f.id);
    if (f.full || !b || b.w !== f.w || b.h !== f.h) { if (!f.full) return; b = { w: f.w, h: f.h, px: new Uint8Array(f.w * f.h * 4) }; rt.webBuf.set(f.id, b); }
    if (f.full) b.px.set(f.data);
    else { const row = f.rw * 4; for (let r = 0; r < f.rh; r++) b.px.set(f.data.subarray(r * row, r * row + row), ((f.y + r) * f.w + f.x) * 4); }
    b.dirty = true;
  });
  // thumbnails of web pages: twice a second, from a sample of the pixels (cheap)
  setInterval(() => {
    for (const [id, b] of rt.webBuf) {
      const c = rt.webCanvas.get(id);
      if (!c || !b.dirty || !b.w || !b.h || !b.px) continue;
      b.dirty = false;
      const tw = Math.min(480, b.w), th = Math.max(1, Math.round(tw * b.h / b.w));
      if (c.width !== tw || c.height !== th) { c.width = tw; c.height = th; }
      const img = new ImageData(tw, th), d = img.data, src = b.px;
      for (let y = 0; y < th; y++) {
        const sy = Math.floor(y * b.h / th) * b.w;
        for (let x = 0; x < tw; x++) {
          const si = (sy + Math.floor(x * b.w / tw)) * 4, di = (y * tw + x) * 4, a = src[si + 3];
          const k = a ? 255 / a : 0;
          d[di] = Math.min(255, src[si + 2] * k); d[di + 1] = Math.min(255, src[si + 1] * k); d[di + 2] = Math.min(255, src[si] * k); d[di + 3] = a;
        }
      }
      c.getContext('2d').putImageData(img, 0, 0);
    }
  }, 500);
  S.onWebStatus(st => {
    rt.webStatus.set(st.id, st);
    document.querySelectorAll(`[data-web-status="${st.id}"]`).forEach(n => { n.textContent = st.text; n.className = st.ok ? 'muted' : 'status-bad'; });
  });
  // (1.79) a song on the stream: our translation page goes off by itself and comes back after it — see trSongTick
  function webWanted(id) { return !(rt.trSong && trPage(show.webs.find(w => w.id === id))) && webAsked(id); }
  function webAsked(id) {
    if (rt.webManual.has(id)) return true;
    const s2 = getShot(engine.trans ? engine.trans.to : engine.programId);
    return !!(s2 && (s2.webIds || []).includes(id) && !rt.webSuppress.has(id));
  }
  function refreshWebs() { for (const w of show.webs) engine.setWeb(engineWeb(w), webWanted(w.id)); for (const p2 of show.pics) applyPic(p2); refreshWebStates(); }
  function toggleWeb(id) {
    const cfg = show.webs.find(x => x.id === id) || show.pics.find(x => x.id === id);
    if (rt.trSong && cfg && trPage(cfg)) {        // pressed during a song: what it is after the song
      if (webAsked(id)) { rt.webManual.delete(id); rt.webSuppress.add(id); toast('Translation off — also after the song.'); }
      else {
        for (const b of quickRowOf(id)) if (b.id && b.id !== id) { rt.webManual.delete(b.id); rt.webSuppress.add(b.id); }
        rt.webManual.add(id); rt.webSuppress.delete(id); toast('A song is on the stream — the translation comes on by itself after it.', 'ok');
      }
      return refreshWebs();
    }
    clearTimeout(rt.labelTimers.get(id)); rt.hideAt.delete(id);
    if (engine.webVisible(id)) { rt.webManual.delete(id); rt.webSuppress.add(id); }
    else {
      rt.webManual.add(id); rt.webSuppress.delete(id);
      for (const b of quickRowOf(id)) if (b.id && b.id !== id && (engine.webVisible(b.id) || rt.webManual.has(b.id))) { rt.webManual.delete(b.id); rt.webSuppress.add(b.id); const pp = show.pics.find(x => x.id === b.id); if (pp) pp.on = false; }
      if (cfg && cfg.autoHide > 0) {
        rt.hideAt.set(id, { at: Date.now() + cfg.autoHide * 1000, total: cfg.autoHide * 1000 });
        rt.labelTimers.set(id, setTimeout(() => { if (engine.webVisible(id)) (show.pics.some(x => x.id === id) ? togglePic : toggleWeb)(id); }, cfg.autoHide * 1000));
      }
    }
    refreshWebs();
  }
  function refreshWebStates() {
    document.querySelectorAll('.gtile[data-web], .gtile[data-pic]').forEach(t => {
      const on = engine.webVisible(t.dataset.web || t.dataset.pic);
      t.classList.toggle('on', on);
      t.querySelector('.spk-air').textContent = on ? 'ON AIR' : '';
    });
    syncQuick();
  }

  /* ---------- quick buttons: translation direction and logo style, one press each ---------- */
  // show.quick = { tr: [{label, id}], logo: [{label, id}] } — id = a web page (translation) or a picture (logo)
  // only pictures that are clearly logos go on the logo buttons by themselves (never a donation slide etc.)
  const LOGO_NAME = /logo|лого/i, XMAS_NAME = /christ|xmas|рожд/i;
  function ensureQuick() {
    if (show.quick && show.quick.tr && show.quick.logo) {
      if (show.quick.v !== 2) {
        // 1.28.0 put the first picture on “Regular” even when it was not a logo (e.g. the donation slide) — undo that
        const used = new Set();
        for (const b of show.quick.logo) { const p2 = show.pics.find(x => x.id === b.id); if (p2 && !LOGO_NAME.test(p2.name || '') && !XMAS_NAME.test(p2.name || '') && !/easter|пасх/i.test(p2.name || '')) b.id = ''; if (b.id) used.add(b.id); }
        const fill = (b, rx) => { if (b && !b.id) { const p2 = show.pics.find(x => !used.has(x.id) && rx.test(x.name || '')); if (p2) { b.id = p2.id; used.add(p2.id); } } };
        fill(show.quick.logo[1], XMAS_NAME); fill(show.quick.logo[0], LOGO_NAME);
        show.quick.v = 2;
      }
      return show.quick;
    }
    const txt = w => `${w.name || ''} ${w.url || ''}`;
    const dir = (a, b) => new RegExp(`(^|[^a-z])${a}[^a-z]{0,5}(to[^a-z]{0,3})?${b}([^a-z]|$)`, 'i');
    const ruen = show.webs.find(w => dir('ru', 'en').test(txt(w)) || /рус.*англ/i.test(txt(w)));
    const enru = show.webs.find(w => w !== ruen && (dir('en', 'ru').test(txt(w)) || /англ.*рус/i.test(txt(w))));
    const xmas = show.pics.find(p2 => XMAS_NAME.test(p2.name || ''));
    const reg = show.pics.find(p2 => p2 !== xmas && LOGO_NAME.test(p2.name || ''));
    show.quick = { v: 2,
      tr: [{ label: 'RU → EN', id: ruen ? ruen.id : '' }, { label: 'EN → RU', id: enru ? enru.id : '' }],
      logo: [{ label: 'Regular', id: reg ? reg.id : '' }, { label: 'Christmas', id: xmas ? xmas.id : '' }]
    };
    return show.quick;
  }
  const quickExists = b => !!(b && b.id && (show.webs.some(w => w.id === b.id) || show.pics.some(p2 => p2.id === b.id)));
  function quickRowOf(id) { const q = ensureQuick(); return [q.tr, q.logo].find(r => r.some(b => b.id === id)) || []; }
  const quickIds = () => { const q = ensureQuick(); return new Set([...q.tr, ...q.logo].filter(quickExists).map(b => b.id)); };
  function syncQuick() {
    document.querySelectorAll('.qbtn[data-gid]').forEach(b => {
      const id = b.dataset.gid, on = engine.webVisible(id), armed = rt.armedGfx === id;
      b.classList.toggle('on', on); b.classList.toggle('armed', armed);
      const st = b.querySelector('.q-state'); if (st) st.textContent = armed ? (on ? 'TAKE HIDES' : 'IN PREVIEW') : on ? 'ON AIR' : '';
    });
  }
  // the translation & logo panel is on the page: its buttons are there, not on top of Titles & Graphics
  const quickPanelShown = () => curLayout().some(p => p.id === 'quick' && !p.hidden);
  RENDER.quick = body => { body.innerHTML = ''; body.classList.add('quick-body'); put(body, quickStrip(true)); };
  function quickStrip(panel) {
    const q = ensureQuick();
    const btn = b => {
      if (!quickExists(b)) return el('button', { class: 'qbtn unset', title: 'Choose what this button shows', onclick: openQuickSetup }, el('span', { class: 'q-name' }, b.label || '—'), el('span', { class: 'q-state' }, 'set up'));
      const it = () => gfxItems().find(x => x.id === b.id);
      return el('button', { class: 'qbtn', dataset: { gid: b.id },
        title: 'Click = Preview, then TAKE (Ctrl+G) · double-click = on air now (or off)',
        onclick: () => armGfx(rt.armedGfx === b.id ? null : b.id),
        ondblclick: () => { armGfx(null); const x = it(); if (x) { x.toggle(); refresh('labels'); } } },
        el('span', { class: 'q-name' }, b.label || '—'), el('span', { class: 'q-state' }));
    };
    const gear = el('button', { class: 'btn small q-gear', title: 'Choose which web page / picture each button shows', onclick: openQuickSetup }, '⚙');
    const mover = () => el('button', { class: 'btn small q-gear' + (rt.qMove === 'quick' ? ' sel' : ''), title: rt.qMove === 'quick' ? 'Done moving' : 'Move the translation and the logo with the mouse on the Preview monitor', onclick: () => qmToggle('quick') }, rt.qMove === 'quick' ? '✓' : '✥');
    const strip = panel
      ? el('div', { class: 'quick quick-panel' },
        el('div', { class: 'q-group' }, el('div', { class: 'q-head' }, el('span', { class: 'q-label' }, '🌐 Translation'), mover(), gear), el('div', { class: 'q-btns' }, ...q.tr.map(btn))),
        el('div', { class: 'q-group' }, el('div', { class: 'q-head' }, el('span', { class: 'q-label' }, '🖼 Logo')), el('div', { class: 'q-btns' }, ...q.logo.map(btn))))
      : el('div', { class: 'quick' },
        el('div', { class: 'q-group' }, el('span', { class: 'q-label' }, 'Translation'), el('div', { class: 'q-btns' }, ...q.tr.map(btn))),
        el('div', { class: 'q-group' }, el('span', { class: 'q-label' }, 'Logo'), el('div', { class: 'q-btns' }, ...q.logo.map(btn))),
        el('span', { class: 'grow' }),
        mover(), gear);
    requestAnimationFrame(syncQuick);
    return strip;
  }
  /* ================= move the Translation and Logo with the mouse on the Preview monitor (Dec 2026) =================
     “✥” in the Translation & Logo panel: a dashed box for each of its pages / pictures over the Live picture (on air
     or not, so they can be placed first). Drag a box to move it, its corner to make it bigger or smaller (a picture
     keeps its shape; a page: hold Shift to keep its shape). Edges and the middle pull it in; Alt for none. */
  const qmLayer = el('div', { class: 'tk-layer qm-layer' });
  // what gets a box: the Translation & Logo buttons, every picture / web page on air or cued in Preview, and any
  // picture / page whose own window asked to be moved (“✥ Move with the mouse”)
  /* two separate modes (Dec 2026): 'quick' — the Translation & Logo buttons' ✥: only those (of each group the one on air
     or cued, else the first); 'gfx' — the Titles & Graphics header's ✥: the other pictures and pages on air or cued */
  function qmItems() {
    const ids = [], extra = rt.qmExtra || new Set();
    if (rt.qMove === 'quick') {
      const q = ensureQuick();
      for (const grp of [q.tr, q.logo]) {
        const g = grp.filter(quickExists).map(b => b.id), live = g.filter(id => engine.webVisible(id) || rt.armedGfx === id || extra.has(id));
        ids.push(...(live.length ? live : g.slice(0, 1)));
      }
    } else if (rt.qMove === 'pip') {
      const s = boxShot(); return s ? [{ kind: 'pip', o: s }] : [];
    } else if (rt.qMove) {
      const qi = quickIds();
      for (const o of [...show.pics, ...show.webs]) if (extra.has(o.id) || (!qi.has(o.id) && (engine.webVisible(o.id) || rt.armedGfx === o.id))) ids.push(o.id);
    }
    return [...new Set(ids)].map(id => show.webs.find(w => w.id === id) ? { kind: 'web', o: show.webs.find(w => w.id === id) } : show.pics.find(p2 => p2.id === id) ? { kind: 'pic', o: show.pics.find(p2 => p2.id === id) } : null).filter(Boolean);
  }
  /* the box of a presentation (1.85): a camera shot with a second picture in a box (“picture-in-picture” in its editor) —
     SoftProjector's second output over a capture card, when the slides don't come any other way. ✥ over Preview: drag it,
     pull any corner, or the buttons. The Preview shot's box, or, when that has none, the live one's (it moves on air) */
  const hasBox = s => !!(s && s.pip && s.pip.enabled && s.pip.source);
  const boxShot = () => [getShot(rt.previewId), getShot(engine.trans ? engine.trans.to : engine.programId)].find(hasBox) || null;
  const boxRect = s => window.LiveEngine.pipRect(s.pip, engine.W, engine.H);
  function boxSet(s, x, y, w, h) {
    const p = s.pip, A = (engine.W / engine.H) / (16 / 9), keep = p.keep !== false;
    w = clamp(w, 0.05, 1); h = keep ? w * A : clamp(h, 0.05, 1);
    if (h > 1) { h = 1; if (keep) w = h / A; }
    p.rect = { x: +clamp(x, 0, 1 - w).toFixed(4), y: +clamp(y, 0, 1 - h).toFixed(4), w: +w.toFixed(4), h: +h.toFixed(4) };
    qmPlace();
  }
  function makeBoxShot() {
    const old = show.shots.find(x => x.presBox && hasBox(x)); if (old) return old;
    const cam = [getShot(SV().start.cameraShot), ...show.shots].find(x => isCamShot(x, spSource()) && !x.spWords && !hasBox(x)); if (!cam) return null;
    const src = spSource() || (show.cameras.find(c2 => c2.id !== cam.main.source) || {}).id; if (!src) return null;
    const c = clone(cam); c.id = uid('shot'); c.role = ''; c.presBox = true; c.labelId = ''; c.name = T(`${cam.name} + presentation`); c.color = '#a78bfa';
    c.pip = { enabled: true, source: src, keep: true, border: true, rect: { x: 0.42, y: 0.23, w: 0.54, h: 0.54 }, frame: { zoom: 1, x: 0.5, y: 0.5 } };
    show.shots.push(c); changed(); refresh('shots');
    logEvent('SHOT', `“${c.name}” made: the presentation in a box over “${cam.name}”`);
    return c;
  }
  // made (or there already) → into Preview, with the box ready to be moved. Nothing goes on the stream
  function openBoxShot() {
    const c = makeBoxShot();
    if (!c) return toast('Needs a camera shot and the second capture card as an input (“+ Add camera”).', 'error');
    closeModal(); if (engine.programId !== c.id) setPreview(c.id);
    if (rt.qMove !== 'pip') qmToggle('pip');
    if (engine.programId === c.id) return toast('This shot is LIVE: the box moves on the stream while you drag it.');
    toast(T('In Preview:') + ` “${c.name}”. ` + T('Drag the presentation where you want it, pull a corner for the size, then TAKE.'), 'ok');
  }
  const qmBar = el('div', { class: 'qm-bar' });
  function boxBar() {
    const s = rt.qMove === 'pip' && boxShot(), scr = moveCv() && moveCv().parentElement;
    if (!s || !scr) { qmBar.remove(); qmBar.dataset.k = ''; return; }
    if (qmBar.parentElement !== scr) scr.append(qmBar);
    const r1 = boxRect(s); qmBar.classList.toggle('up', r1[1] + r1[3] > 0.84 && r1[1] > 0.16);      // (never over the corners)
    const p = s.pip, live = s.id === engine.programId, k = [s.id, p.keep, p.border, live].join();
    if (qmBar.dataset.k === k) return;
    qmBar.dataset.k = k;
    const B = (t, title, f, on) => el('button', { class: 'btn small' + (on ? ' sel' : ''), title, onclick: () => { f(); changed(); qmPlace(); if (rt.editingId === s.id) refresh('editor'); } }, t);
    const size = v => () => { const r = boxRect(s), h = p.keep !== false ? v : r[3]; boxSet(s, r[0] + (r[2] - v) / 2, r[1] + (r[3] - h) / 2, v, h); };
    const at = f => () => { const r = boxRect(s); boxSet(s, f === 0 ? 0.03 : f === 1 ? 1 - r[2] - 0.03 : (1 - r[2]) / 2, (1 - r[3]) / 2, r[2], r[3]); };
    qmBar.innerHTML = '';
    put(qmBar, live ? el('b', { class: 'qm-live' }, 'LIVE') : null,
      ...[[0.25, '¼'], [1 / 3, '⅓'], [0.5, '½'], [2 / 3, '⅔'], [1, 'Full']].map(([v, t]) => B(t, 'How wide the box is', size(v))),
      B('←', 'To the left', at(0)), B('●', 'To the middle', at(0.5)), B('→', 'To the right', at(1)),
      B('Any shape', 'On: pull the box to any shape (what does not fit is cut off). Off: the slide keeps its shape and is never cut', () => { p.keep = p.keep === false; const r = boxRect(s); boxSet(s, r[0], r[1], r[2], r[3]); }, p.keep === false),
      B('Border', 'A thin white line round the box', () => { p.border = p.border === false; }, p.border !== false),
      el('button', { class: 'btn small primary', onclick: () => qmToggle(false) }, 'Done'));
  }
  const qmRect = it => it.kind === 'pip' ? boxRect(it.o) : it.kind === 'web' ? it.o.rect.slice() : picRect(it.o);
  // the boxes go on the Preview monitor: things are placed there before they go on air (it shows them in their boxes)
  const moveCv = () => engine.previewCanvas || engine.canvas;
  function qmPlace() {
    const cv = moveCv(), scr = cv && cv.parentElement;
    boxBar();
    if (!rt.qMove || !scr) { qmLayer.remove(); return; }
    if (qmLayer.parentElement !== scr) scr.append(qmLayer);
    const cr = cv.getBoundingClientRect(), sr = scr.getBoundingClientRect();
    Object.assign(qmLayer.style, { left: `${cr.left - sr.left}px`, top: `${cr.top - sr.top}px`, width: `${cr.width}px`, height: `${cr.height}px` });
    const items = qmItems();
    if (qmLayer.childElementCount !== items.length || [...qmLayer.children].some((b, i) => b.dataset.id !== items[i].o.id)) {
      qmLayer.innerHTML = '';
      for (const it of items) qmLayer.append(qmBox(it));
    }
    items.forEach((it, i) => {
      const box = qmLayer.children[i], r = qmRect(it);
      Object.assign(box.style, { left: `${r[0] * 100}%`, top: `${r[1] * 100}%`, width: `${r[2] * 100}%`, height: `${r[3] * 100}%` });
      box.classList.toggle('on', !!engine.webVisible(it.o.id));
      if (it.kind === 'pip') { box.classList.toggle('on', it.o.id === rt.previewId); return; }      // (the engine draws it in its box; Preview's own picture has it already)
      // its picture in the box (so it can be placed while it is off air)
      const c = box.querySelector('canvas'), bw = Math.max(2, Math.round(r[2] * cr.width)), bh = Math.max(2, Math.round(r[3] * cr.height));
      if (c.width !== bw || c.height !== bh) { c.width = bw; c.height = bh; }
      const g = c.getContext('2d'); g.clearRect(0, 0, bw, bh);
      { // (the Preview monitor does not show what is on air: its picture is always drawn in its box)
        const src = it.kind === 'pic' ? (rt.files.get(it.o.fileId) || {}).el : rt.webCanvas.get(it.o.id);
        try { if (src && (src.width || src.naturalWidth)) { g.globalAlpha = 0.9; g.drawImage(src, 0, 0, bw, bh); } } catch { /* not ready */ }
      }
    });
  }
  function qmBox(it) {
    const box = el('div', { class: 'tk-box qm-box', dataset: { id: it.o.id }, title: it.kind === 'web' ? 'Drag to move · pull the corner to make it bigger or smaller · Alt: no snapping · Shift: keep its shape' : 'Drag to move · pull the corner to make it bigger or smaller · Alt: no snapping' },
      el('canvas', { class: 'tk-prev', width: 480, height: 270 }), el('span', { class: 'qm-name' }, it.kind === 'pip' ? 'Presentation' : it.o.name || (it.kind === 'web' ? 'Translation' : 'Logo')), ...(it.kind === 'pip' ? ['tl', 'tr', 'bl', 'br'].map(c => el('i', { class: `pip-h ${c}`, dataset: { s: c } })) : [el('i', { class: 'qm-h', dataset: { s: 'c' } })]));
    if (it.kind === 'pip') engine.layerViews.set(box.querySelector('canvas'), { shot: it.o.id, part: 'pip' });
    let drag = null;
    box.addEventListener('pointerdown', e => {
      e.preventDefault(); e.stopPropagation(); box.setPointerCapture(e.pointerId);
      const r = qmLayer.getBoundingClientRect();
      drag = { s: e.target.dataset && e.target.dataset.s, px: e.clientX, py: e.clientY, r0: qmRect(it), lw: r.width, lh: r.height };
    });
    box.addEventListener('pointermove', e => {
      if (!drag) return;
      const dx = (e.clientX - drag.px) / drag.lw, dy = (e.clientY - drag.py) / drag.lh, r0 = drag.r0;
      const snap = (v, c) => { if (e.altKey) return v; for (const x of c) if (Math.abs(v - x) < 0.012) return x; return v; };
      let [x, y, w, h] = r0;
      if (it.kind === 'pip' && drag.s) {      // any corner: the opposite one stays where it is
        const c = drag.s, L = c[1] === 'l', U = c[0] === 't', A = (engine.W / engine.H) / (16 / 9), x1 = x + w, y1 = y + h, mw = L ? x1 : 1 - x, mh = U ? y1 : 1 - y;
        w = L ? w - dx : w + dx; h = U ? h - dy : h + dy;
        if (it.o.pip.keep !== false) { w = clamp(Math.max(w, h / A), 0.05, Math.min(mw, mh / A)); h = w * A; } else { w = clamp(w, 0.05, mw); h = clamp(h, 0.05, mh); }
        return boxSet(it.o, L ? x1 - w : x, U ? y1 - h : y, w, h);
      }
      if (it.kind === 'pip') return boxSet(it.o, snap(x + dx, [0, 0.03, 1 - w, 1 - w - 0.03, (1 - w) / 2]), snap(y + dy, [0, 0.03 * engine.W / engine.H, 1 - h, 1 - h - 0.03 * engine.W / engine.H, (1 - h) / 2]), w, h);
      if (drag.s !== 'c') {
        x = snap(clamp(r0[0] + dx, -w * 0.5, 1 - w * 0.5), [0, 0.03, 1 - w, 1 - w - 0.03, (1 - w) / 2]);
        y = snap(clamp(r0[1] + dy, -h * 0.5, 1 - h * 0.5), [0, 0.03 * engine.W / engine.H, 1 - h, 1 - h - 0.03 * engine.W / engine.H, (1 - h) / 2]);
      } else if (it.kind === 'pic') {
        w = clamp(r0[2] + dx, 0.02, 1); h = r0[3] * w / r0[2];
      } else {
        w = clamp(r0[2] + dx, 0.05, 1); h = e.shiftKey ? r0[3] * w / r0[2] : clamp(r0[3] + dy, 0.03, 1);
        w = snap(x + w, [1]) - x; h = snap(y + h, [1]) - y;
      }
      if (it.kind === 'web') { it.o.rect = [x, y, w, h].map(v => +v.toFixed(4)); it.o.pos = 'custom'; engine.setWeb(engineWeb(it.o)); }
      else { Object.assign(it.o, { pos: 'free', x: +x.toFixed(4), y: +y.toFixed(4), size: +w.toFixed(4) }); applyPic(it.o); }
      qmPlace();
    });
    const end = () => {
      if (!drag) return;
      const resized = drag.s === 'c'; drag = null; changed();
      if (it.kind === 'pip' && rt.editingId === it.o.id) refresh('editor');
      if (it.kind === 'web' && resized && it.o.autoSize) openWeb(it.o); // a page drawn at its new size
      logEvent('GRAPHIC', `${it.o.name || it.kind} moved to ${qmRect(it).map(v => Math.round(v * 100) + '%').join(' ')}`);
    };
    box.addEventListener('pointerup', end); box.addEventListener('pointercancel', end);
    return box;
  }
  window.addEventListener('resize', () => { if (rt.qMove) qmPlace(); });
  setInterval(() => { if (rt.qMove) qmPlace(); }, 500); // (pages redraw, panels change size, things go on and off air)
  // mode: 'quick' | 'gfx'; pressing the lit one again (or false) = done
  function qmToggle(mode) {
    rt.qMove = mode === false ? false : rt.qMove === mode ? false : mode;
    if (rt.qMove && rt.tkMove) { rt.tkMove = false; tkDragPlace(); refresh('ticker'); } // (one at a time: graphics or the ticker)
    if (!rt.qMove) rt.qmExtra = null;
    qmPlace(); refresh('quick'); refresh('labels');
    document.querySelectorAll('.head-move').forEach(b => { const on = rt.qMove === 'gfx'; b.classList.toggle('sel', on); b.textContent = on ? '✓' : '✥'; b.title = on ? 'Done moving' : 'Move pictures and web pages with the mouse on the Preview monitor'; });
    renderTally();
    if (rt.qMove && !qmItems().length) toast(rt.qMove === 'pip' ? 'No shot with a second picture in Preview or live' : rt.qMove === 'quick' ? 'Set up a Translation or Logo button first' : 'Put a picture or web page on air (or in Preview) to move it with the mouse');
  }
  // from a picture's / page's own window: close it and put a box round just that one on the Preview monitor
  function qmFocus(id) { const m = quickIds().has(id) ? 'quick' : 'gfx'; rt.qmExtra = new Set([id]); closeModal(); rt.qMove = false; qmToggle(m); }
  function headMove() {
    const on = rt.qMove === 'gfx';
    return el('button', { class: 'btn small q-gear head-move' + (on ? ' sel' : ''), title: on ? 'Done moving' : 'Move pictures and web pages with the mouse on the Preview monitor', onclick: () => qmToggle('gfx') }, on ? '✓' : '✥');
  }

  /* ================= ticker (бегущая строка, Dec 2026) =================
     Paste the text, press ON AIR. Each line is a message of its own; a separator between them. Speed, where it runs
     (ready-made places or dragged with the mouse on the Live monitor), size, style, colours, label, how many rounds.
     Kept in the show. The moving is done by the engine (see natTicker / engine/scroll.go). */
  const TK_FONTS = ['Segoe UI', 'Arial', 'Calibri', 'Verdana', 'Tahoma', 'Trebuchet MS', 'Bahnschrift', 'Georgia', 'Times New Roman', 'Impact'];
  const tkLabelDef = () => (window.I18N && window.I18N.lang === 'ru') ? 'ОБЪЯВЛЕНИЯ' : 'ANNOUNCEMENTS';
  function ensureTicker() {
    const T = show.ticker || (show.ticker = {});
    const def = { text: '', messages: [], style: 'A', size: 'M', speed: 4, pos: 'bottom', rect: null, label: tkLabelDef(), labelOn: true, colors: null, alpha: null,
      sep: '●', repeat: 'loop', times: 3, minutes: 2, font: 'Segoe UI', weight: 600, fadeMs: 400 };
    for (const [k, v] of Object.entries(def)) if (T[k] === undefined) T[k] = v;
    if (!T.rect) T.rect = { x: 0, y: tkPresetY(T, T.pos || 'bottom'), w: 1 };
    return T;
  }
  // the top of the bar for the ready-made places (a share of the picture's height)
  function tkPresetY(T, pos) {
    const h = (window.LiveEngine.TICKER_SIZES[T.size] || 56) / 1080;
    return +(pos === 'top' ? 0.03 : pos === 'above' ? 0.62 : 1 - h - 0.035).toFixed(4);
  }
  // what the engine draws (the show's settings without the saved messages)
  function tkData() { const T = ensureTicker(); const { messages, pos, ...d } = T; return JSON.parse(JSON.stringify(d)); }
  // something changed: the engine gets it at once (on air too — the text keeps its place)
  function tkUpdate() { engine.setTicker(tkData()); changed(); tkDragPlace(); }
  function tickerAir(on) {
    const T = ensureTicker();
    if (on && !window.LiveEngine.tickerText(T)) { toast('Write the ticker text first.', 'error'); return; }
    if (on && rt.armedTk) armTicker(false);
    rt.tkOn = !!on;
    engine.setTicker(tkData(), rt.tkOn, rt.tkOn);
    clearTimeout(rt.tkTimer);
    if (on && T.repeat === 'time') rt.tkTimer = setTimeout(() => { if (rt.tkOn) { logEvent('TICKER', `taken off after ${T.minutes} min`); tickerAir(false); } }, Math.max(0.1, +T.minutes || 2) * 60000);
    const how = T.repeat === 'once' ? 'once' : T.repeat === 'times' ? `${T.times} times` : T.repeat === 'time' ? `for ${T.minutes} min` : 'until taken off';
    logEvent('TICKER', on ? `on air · “${window.LiveEngine.tickerText(T).slice(0, 90)}” · style ${T.style} · size ${T.size} · speed ${T.speed} · ${how}` : 'off');
    refresh('ticker');
  }
  /* through Preview (the usual way, Dec 2026): the ticker is cued on the Preview monitor — running over the live shot,
     just as viewers will get it — and TAKE / Ctrl+G puts it on air. The option is the operator's (settings). */
  const tkViaPv = () => settings.tickerViaPreview !== false;
  function armTicker(on) {
    const T = ensureTicker();
    if (on && !window.LiveEngine.tickerText(T)) { toast('Write the ticker text first.', 'error'); return; }
    if (on && rt.tkOn) return;
    if (on) { if (rt.armedGfx) armGfx(null); if (rt.armedSpk) armSpeaker(null); }
    const was = !!rt.armedTk;
    if (on && rt.armedWords) armWords(false);
    rt.armedTk = !!on;
    if (on) { engine.setTicker(tkData()); engine.setPreviewCue({ ticker: true }); }
    else if (was && !rt.armedGfx) engine.setPreviewCue(null);
    if (on !== was) logEvent('TICKER', on ? 'cued in Preview (TAKE puts it on air)' : 'out of Preview');
    const tb = document.querySelector('.take-btn'); if (tb) tb.classList.toggle('armed', !!(rt.armedSpk || rt.armedGfx || rt.armedTk || rt.armedWords));
    renderTally(); refresh('ticker');
  }
  // the ticker button / shortcut: through Preview (pressed again while cued = TAKE) or straight on air
  function tickerGo() {
    if (rt.tkOn) return tickerAir(false);
    if (!tkViaPv()) return tickerAir(true);
    if (rt.armedTk) take('auto'); else armTicker(true);
  }
  // its last round has gone by (the engine says so): off
  function tickerDone() {
    if (!rt.tkOn) return;
    rt.tkOn = false; clearTimeout(rt.tkTimer);
    engine.setTicker(tkData(), false);
    logEvent('TICKER', 'finished its rounds');
    refresh('ticker');
  }
  engine.onTickerDone = tickerDone;
  function tickerReset() { if (rt.armedTk) armTicker(false); rt.tkOn = false; clearTimeout(rt.tkTimer); engine.setTicker(null, false); rt.tkMove = false; tkDragPlace(); }

  /* the panel */
  RENDER.ticker = body => {
    const T = ensureTicker(), LE = window.LiveEngine;
    body.innerHTML = ''; body.classList.add('tk-body');
    const chip = (label, sel, fn, title) => el('button', { class: 'btn small tk-chip' + (sel ? ' sel' : ''), title: title || '', onclick: fn }, label);
    const txt = el('textarea', { class: 'tk-text', rows: 3, placeholder: 'The ticker text. Each line is a message of its own.', spellcheck: false });
    txt.value = T.text;
    let tmr = 0;
    txt.addEventListener('input', () => { T.text = txt.value; clearTimeout(tmr); tmr = setTimeout(tkUpdate, 250); });
    const air = rt.tkOn ? el('button', { class: 'btn tk-off', onclick: () => tickerAir(false) }, '■ Take off')
      : rt.armedTk ? [
        el('button', { class: 'btn small', title: 'Take it out of Preview', onclick: () => armTicker(false) }, '✕'),
        el('button', { class: 'btn danger tk-on', title: 'Put the ticker that is in Preview on air (or press TAKE / Ctrl+G)', onclick: () => take('auto') }, el('span', null, '▶ TAKE'), keyChip('take'))]
      : tkViaPv() ? [
        el('button', { class: 'btn small', title: 'Straight on air, without Preview', onclick: () => tickerAir(true) }, '▶ On air now'),
        el('button', { class: 'btn primary tk-on', title: 'Show it on the Preview monitor first; TAKE (Ctrl+G) then puts it on air', onclick: () => armTicker(true) }, '⏵ To Preview')]
      : el('button', { class: 'btn danger tk-on', onclick: () => tickerAir(true) }, '▶ On air');
    const head = el('div', { class: 'row', style: 'gap:6px;align-items:center' },
      el('span', { class: 'tk-state' + (rt.tkOn ? ' on' : rt.armedTk ? ' pv' : '') }, rt.tkOn ? 'ON AIR' : rt.armedTk ? 'IN PREVIEW' : 'off'), el('span', { class: 'grow' }),
      el('button', { class: 'btn small' + (rt.tkMove ? ' sel' : ''), title: 'Show the ticker’s box on the Preview monitor: drag it anywhere, pull its sides to make it shorter or longer', onclick: () => { rt.tkMove = !rt.tkMove; if (rt.tkMove && rt.qMove) qmToggle(false); refresh('ticker'); tkDragPlace(); } }, rt.tkMove ? '✥ Done moving' : '✥ Move with the mouse'),
      air);
    // saved messages: click = put it in the text box (on air: it changes at once)
    const msgs = el('div', { class: 'row wrap tk-msgs' }, el('span', { class: 'muted' }, 'Messages:'),
      T.messages.map(m => el('span', { class: 'tk-msg' + (m.text === T.text ? ' sel' : '') },
        el('button', { class: 'btn small', title: m.text, onclick: () => { T.text = m.text; tkUpdate(); refresh('ticker'); } }, m.name),
        el('button', { class: 'btn small tk-x', title: 'Delete this message', onclick: () => { T.messages = T.messages.filter(x => x !== m); changed(); refresh('ticker'); } }, '✕'))),
      el('button', { class: 'btn small', title: 'Keep the text above as a message, to put it back with one click', onclick: () => {
        const t = T.text.trim(); if (!t) return toast('Write the ticker text first.', 'error');
        if (T.messages.some(m => m.text === t)) return toast('This message is saved already.');
        const name = t.split('\n')[0].slice(0, 22) + (t.length > 22 ? '…' : '');
        T.messages.push({ id: uid('tkm'), name, text: t }); changed(); refresh('ticker');
      } }, '+ Save'));
    const spName = v => v <= 2 ? 'slow' : v <= 4 ? 'medium' : v <= 7 ? 'fast' : 'very fast';
    const posNow = T.pos;
    const rows = el('div', { class: 'tk-rows' },
      slider({ label: 'Speed', min: 1, max: 10, step: 1, value: T.speed, reset: 4, fmt: v => { const tr = x => (window.I18N ? window.I18N.tr(x) : x); return `${v} · ${tr(spName(v))}${Number.isInteger(window.LiveEngine.tickerStep({ speed: v }, engine.H || 1080)) ? ` · ${tr('smoothest')}` : ''}`; }, onInput: v => { T.speed = v; tkUpdate(); } }),
      el('div', { class: 'row wrap tk-line' }, el('span', { class: 'tk-k' }, 'Where'),
        [['bottom', 'Bottom'], ['top', 'Top'], ['above', 'Above the captions']].map(([k, l]) => chip(l, posNow === k, () => { T.pos = k; T.rect = { x: 0, y: tkPresetY(T, k), w: 1 }; tkUpdate(); refresh('ticker'); })),
        posNow === 'free' ? el('span', { class: 'muted' }, 'moved with the mouse') : null),
      el('div', { class: 'row wrap tk-line' }, el('span', { class: 'tk-k' }, 'Size'),
        ['S', 'M', 'L'].map(k => chip(k, T.size === k, () => { T.size = k; if (T.pos !== 'free') T.rect.y = tkPresetY(T, T.pos); tkUpdate(); refresh('ticker'); })),
        el('span', { class: 'tk-k', style: 'margin-left:12px' }, 'Style'),
        [['A', 'A · bar with a label'], ['B', 'B · thin, see-through'], ['C', 'C · light']].map(([k, l]) => chip(k, T.style === k, () => { T.style = k; T.colors = null; T.alpha = null; T.labelOn = LE.TICKER_STYLES[k].label; tkUpdate(); refresh('ticker'); }, l))),
      el('div', { class: 'row wrap tk-line' }, el('span', { class: 'tk-k' }, 'How long'),
        select([['loop', 'Until I take it off'], ['once', 'Once'], ['times', 'A number of times'], ['time', 'For a number of minutes']], T.repeat, v => { T.repeat = v; tkUpdate(); refresh('ticker'); }),
        T.repeat === 'times' ? el('input', { type: 'number', min: 1, max: 99, value: T.times, style: 'width:64px', oninput: e => { T.times = Math.max(1, +e.target.value || 1); tkUpdate(); } }) : null,
        T.repeat === 'times' ? el('span', { class: 'muted' }, 'times') : null,
        T.repeat === 'time' ? el('input', { type: 'number', min: 0.5, max: 600, step: 0.5, value: T.minutes, style: 'width:64px', oninput: e => { T.minutes = Math.max(0.5, +e.target.value || 2); changed(); } }) : null,
        T.repeat === 'time' ? el('span', { class: 'muted' }, 'min') : null),
      el('div', { class: 'row wrap tk-line' }, check(' Label', T.labelOn, v => { T.labelOn = v; tkUpdate(); }),
        el('input', { type: 'text', value: T.label, style: 'width:160px', placeholder: 'ANNOUNCEMENTS', oninput: e => { T.label = e.target.value; tkUpdate(); } })),
      el('div', { class: 'row wrap tk-line' }, check(' Through Preview: first on the Preview monitor, TAKE puts it on air', tkViaPv(), v => { settings.tickerViaPreview = v; saveSettings(); if (!v && rt.armedTk) armTicker(false); refresh('ticker'); })));
    // more: colours, see-through, font, separator
    const look = LE.tickerGeom(1920, 1080, T).look;
    const colorIn = (label, key, val) => el('label', { class: 'inline' }, el('input', { type: 'color', value: val, oninput: e => { T.colors = Object.assign({}, T.colors, { [key]: e.target.value }); tkUpdate(); } }), label);
    const more = el('details', { class: 'tk-more', open: !!rt.tkMore, ontoggle: e => { rt.tkMore = e.target.open; } }, el('summary', null, 'More: colours, font, separator'),
      el('div', { class: 'row wrap', style: 'gap:12px;margin:6px 0' }, colorIn('Background', 'bg', look.bg), colorIn('Text', 'fg', look.fg), colorIn('Label', 'lbg', look.lbg), colorIn('Label text', 'lfg', look.lfg),
        el('button', { class: 'btn small', onclick: () => { T.colors = null; T.alpha = null; tkUpdate(); refresh('ticker'); } }, 'Style colours')),
      slider({ label: 'Background see-through', min: 0, max: 1, step: 0.05, value: look.alpha, reset: LE.TICKER_STYLES[T.style].alpha, fmt: v => `${Math.round(v * 100)}%`, onInput: v => { T.alpha = v; tkUpdate(); } }),
      el('div', { class: 'row wrap', style: 'gap:8px;margin-top:6px' },
        select(TK_FONTS.map(f => [f, 'Font: ' + f]), T.font, v => { T.font = v; tkUpdate(); }),
        select([[400, 'Regular'], [600, 'Semi-bold'], [700, 'Bold']], T.weight, v => { T.weight = +v; tkUpdate(); }),
        select([['●', 'Between messages: ●'], ['✦', 'Between messages: ✦'], ['•', 'Between messages: •'], ['—', 'Between messages: —'], ['|', 'Between messages: |'], ['', 'Between messages: space']], T.sep, v => { T.sep = v; tkUpdate(); })));
    put(body, head, txt, msgs, rows, more);
  };

  /* drag it on the Preview monitor (Dec 2026: was the Live one — placed before it goes on air): a box over the picture
     where the ticker is, with the bar drawn in it */
  const tkBox = el('div', { class: 'tk-box', title: 'Drag to move · pull the left or right side · hold Alt for no snapping' },
    el('canvas', { class: 'tk-prev' }), el('i', { class: 'tk-h l', dataset: { s: 'l' } }), el('i', { class: 'tk-h r', dataset: { s: 'r' } }));
  const tkLayer = el('div', { class: 'tk-layer' }, tkBox);
  function tkDragPlace() {
    const cv = moveCv(), scr = cv && cv.parentElement;
    if (!rt.tkMove || !scr) { tkLayer.remove(); return; }
    if (tkLayer.parentElement !== scr) scr.append(tkLayer);
    const cr = cv.getBoundingClientRect(), sr = scr.getBoundingClientRect();
    Object.assign(tkLayer.style, { left: `${cr.left - sr.left}px`, top: `${cr.top - sr.top}px`, width: `${cr.width}px`, height: `${cr.height}px` });
    const T = ensureTicker(), g = window.LiveEngine.tickerGeom(1920, 1080, T);
    Object.assign(tkBox.style, { left: `${g.x / 19.2}%`, top: `${g.y / 10.8}%`, width: `${g.w / 19.2}%`, height: `${g.h / 10.8}%` });
    // a picture of the bar in the box (so it can be placed before it goes on air)
    const c = tkBox.querySelector('canvas');
    if (c.width !== g.w || c.height !== g.h) { c.width = g.w; c.height = g.h; }
    const ctx = c.getContext('2d'); window.LiveEngine.drawTickerBar(ctx, g, T);
    ctx.save(); ctx.beginPath(); ctx.rect(g.tx0 - g.x, 0, g.tx1 - g.tx0, g.h); ctx.clip();
    ctx.font = g.font; ctx.fillStyle = g.look.fg; ctx.textBaseline = 'middle'; ctx.fillText(window.LiveEngine.tickerText(T) || '…', g.tx0 - g.x, g.h / 2 + 2); ctx.restore();
  }
  window.addEventListener('resize', () => { if (rt.tkMove) tkDragPlace(); });
  setInterval(() => { if (rt.tkMove) tkDragPlace(); }, 1000); // (the panels can change size)
  {
    let drag = null;
    tkBox.addEventListener('pointerdown', e => {
      e.preventDefault(); e.stopPropagation(); tkBox.setPointerCapture(e.pointerId);
      const T = ensureTicker(), r = tkLayer.getBoundingClientRect();
      drag = { s: e.target.dataset && e.target.dataset.s, px: e.clientX, py: e.clientY, r0: Object.assign({}, T.rect), lw: r.width, lh: r.height };
    });
    tkBox.addEventListener('pointermove', e => {
      if (!drag) return;
      const T = ensureTicker(), dx = (e.clientX - drag.px) / drag.lw, dy = (e.clientY - drag.py) / drag.lh, r0 = drag.r0;
      const hFr = (window.LiveEngine.TICKER_SIZES[T.size] || 56) / 1080, snap = (v, c) => { if (e.altKey) return v; for (const x of c) if (Math.abs(v - x) < 0.012) return x; return v; };
      let { x, y, w } = r0;
      if (!drag.s) { x = snap(clamp(r0.x + dx, 0, 1 - w), [0, 1 - w, (1 - w) / 2]); y = snap(clamp(r0.y + dy, 0, 1 - hFr), [0.03, 1 - hFr - 0.035, 0.62, 0, 1 - hFr]); }
      else if (drag.s === 'l') { const x1 = r0.x + r0.w; x = snap(clamp(r0.x + dx, 0, x1 - 0.1), [0]); w = x1 - x; }
      else { w = clamp(r0.w + dx, 0.1, 1 - r0.x); w = snap(r0.x + w, [1]) - r0.x; }
      T.rect = { x: +x.toFixed(4), y: +y.toFixed(4), w: +w.toFixed(4) }; T.pos = 'free';
      engine.setTicker(tkData()); tkDragPlace();
    });
    const end = () => { if (!drag) return; drag = null; changed(); refresh('ticker'); logEvent('TICKER', `moved to ${JSON.stringify(ensureTicker().rect)}`); };
    tkBox.addEventListener('pointerup', end); tkBox.addEventListener('pointercancel', end);
  }
  engine.setTicker(tkData(), false);

  function openQuickSetup() {
    const q = ensureQuick(), body = el('div');
    const row = (b, kind, list, removable) => el('div', { class: 'q-setrow' },
      el('input', { type: 'text', class: 'q-lbl', value: b.label, placeholder: 'Button name', oninput: e => { b.label = e.target.value; changed(); refresh('labels'); } }),
      select([['', kind === 'web' ? '— choose the translation page —' : '— choose the logo picture —'], ...list.map(x => [x.id, x.name || (kind === 'web' ? 'Web page' : 'Picture')])], quickExists(b) ? b.id : '', v => { b.id = v; changed(); refresh('labels'); draw(); }, { class: 'grow' }),
      quickExists(b) ? el('button', { class: 'btn small', title: 'Edit', onclick: () => (kind === 'web' ? editWeb(show.webs.find(w => w.id === b.id)) : editPic(show.pics.find(p2 => p2.id === b.id))) }, '✎ Edit') : null,
      el('button', { class: 'btn small', onclick: () => { if (kind === 'web') { const w = newWeb(); w.name = `Translation ${b.label}`; b.id = w.id; changed(); editWeb(w, true); } else { const p2 = newPic(); p2.name = `Logo — ${b.label}`; b.id = p2.id; changed(); editPic(p2, true); } } }, '+ New'),
      removable ? el('button', { class: 'btn small danger', title: 'Remove this button', onclick: () => { q.logo = q.logo.filter(x => x !== b); changed(); refresh('labels'); draw(); } }, '✕') : null);
    const draw = () => {
      body.innerHTML = '';
      put(body,
        el('h3', null, '🌐 Translation'),
        el('div', { class: 'muted', style: 'font-size:.85em;margin-bottom:6px' }, 'Each button shows one web page (the live translation captions). Only one is on at a time — pressing the other switches over.'),
        q.tr.map(b => row(b, 'web', show.webs, false)),
        el('h3', null, '🖼 Logo'),
        el('div', { class: 'muted', style: 'font-size:.85em;margin-bottom:6px' }, 'Each button shows one logo picture — e.g. the regular logo and a Christmas one. Only one is on at a time.'),
        q.logo.map((b, i) => row(b, 'pic', show.pics, i >= 2)),
        q.logo.length < 3 ? el('button', { class: 'btn small', onclick: () => { q.logo.push({ label: 'Easter', id: '' }); changed(); refresh('labels'); draw(); } }, '+ Add a third logo button') : null,
        el('div', { class: 'row', style: 'margin-top:16px' }, el('span', { class: 'grow' }), el('button', { class: 'btn primary', onclick: () => { closeModal(); refresh('labels'); } }, 'Done')));
    };
    draw();
    openModal('Quick buttons — translation & logo', body);
  }
  function editWeb(w, isNew) {
    const body = el('div');
    const view = el('canvas', { width: 480, height: 270, style: 'width:100%;aspect-ratio:16/9;border-radius:8px;display:block;background:repeating-conic-gradient(#2a2a2e 0% 25%, #1c1c1f 0% 50%) 50% / 24px 24px' });
    const reopen = debounce(() => { if (show.webs.includes(w)) openWeb(w); }, 700);
    const live = () => { engine.setWeb(engineWeb(w)); changed(); };
    let raf = 0;
    const paint = () => { if (!view.isConnected) return; const c = rt.webCanvas.get(w.id), g = view.getContext('2d'); g.clearRect(0, 0, 480, 270); g.fillStyle = 'rgba(37,99,235,.25)'; const r = w.rect; g.fillRect(r[0] * 480, r[1] * 270, r[2] * 480, r[3] * 270); if (c && c.width && c.height) g.drawImage(c, r[0] * 480, r[1] * 270, r[2] * 480, r[3] * 270); raf = requestAnimationFrame(paint); };
    const draw = () => {
      body.innerHTML = '';
      const st = rt.webStatus.get(w.id) || { ok: false, text: w.url ? '' : 'Enter the web address of the page' };
      const custom = w.pos === 'custom';
      const rs = (label, i) => slider({ label, min: 0, max: 1, step: 0.005, value: w.rect[i], reset: (WEB_POS.bottom[1])[i], fmt: v => `${Math.round(v * 100)}%`, onInput: v => { w.rect[i] = v; live(); if (w.autoSize) reopen(); } });
      put(body,
        el('div', { class: 'field' }, el('span', null, 'Name'), el('input', { type: 'text', value: w.name, oninput: e => { w.name = e.target.value; changed(); } })),
        el('div', { class: 'field' }, el('span', null, 'Web address (link)'), el('div', { class: 'row' },
          el('input', { type: 'text', class: 'grow', value: w.url, placeholder: 'https://… (the page that shows the live translation)', oninput: e => { w.url = e.target.value.trim(); changed(); reopen(); } }),
          el('button', { class: 'btn small', onclick: () => S.webReload(w.id) }, '↻ Reload'))),
        el('div', { style: 'font-size:.85em;margin:-4px 0 10px' }, el('span', { class: st.ok ? 'muted' : 'status-bad', dataset: { webStatus: w.id } }, st.text)),
        view,
        el('div', { class: 'grid2', style: 'margin-top:12px' },
          el('div', null,
            el('div', { class: 'field' }, el('span', null, 'Position on screen'), select(Object.entries(WEB_POS).map(([k, v]) => [k, v[0]]), w.pos, v => { w.pos = v; if (WEB_POS[v][1]) w.rect = WEB_POS[v][1].slice(); live(); if (w.autoSize) reopen(); draw(); })),
            custom ? el('div', null, rs('Left', 0), rs('Top', 1), rs('Width', 2), rs('Height', 3)) : null,
            slider({ label: 'Text size', min: 0.5, max: 3, step: 0.05, value: w.zoom, reset: 1, fmt: v => `${Math.round(v * 100)}%`, onInput: v => { w.zoom = v; changed(); reopen(); } }),
            slider({ label: 'Opacity', min: 0.1, max: 1, step: 0.01, value: w.opacity, reset: 1, fmt: v => `${Math.round(v * 100)}%`, onInput: v => { w.opacity = v; live(); } })),
          el('div', null,
            el('div', { style: 'margin-bottom:8px' }, check(' See-through page background', w.transparent, v => { w.transparent = v; changed(); reopen(); })),
            el('div', { class: 'row wrap' }, check(' Remove a colour', w.key.on, v => { w.key.on = v; live(); }),
              el('input', { type: 'color', value: w.key.color, title: 'Colour to remove (e.g. the page’s black or green background)', oninput: e => { w.key.color = e.target.value; live(); } })),
            slider({ label: 'Removal strength', min: 0.02, max: 0.6, step: 0.01, value: w.key.tol, reset: 0.15, fmt: v => `${Math.round(v * 100)}`, onInput: v => { w.key.tol = v; live(); } }),
            el('div', { class: 'field' }, el('span', null, 'Fade in / out'), select([[0, 'Instant'], [200, 'Fast'], [400, 'Normal'], [800, 'Smooth'], [1500, 'Slow']], w.fadeMs, v => { w.fadeMs = +v; live(); })),
            el('div', { class: 'field' }, el('span', null, 'Auto hide'), select([[0, 'Stay on until hidden'], [5, 'Hide after 5 s'], [10, 'Hide after 10 s'], [15, 'Hide after 15 s'], [30, 'Hide after 30 s'], [60, 'Hide after 1 min'], [120, 'Hide after 2 min'], [300, 'Hide after 5 min']], w.autoHide || 0, v => { w.autoHide = +v; changed(); })),
            el('div', { class: 'field' }, el('span', null, 'Updates per second'), select([[5, '5 (very light)'], [15, '15 (captions)'], [30, '30 (animations)']], w.fps, v => { w.fps = +v; changed(); reopen(); })))),
        el('details', { style: 'margin-top:8px' }, el('summary', { class: 'muted', style: 'cursor:pointer' }, 'Advanced'),
          el('div', { class: 'row wrap', style: 'margin:8px 0' }, check(' Page size follows position', w.autoSize, v => { w.autoSize = v; changed(); reopen(); draw(); }),
            !w.autoSize ? el('label', { class: 'inline' }, 'Width', el('input', { type: 'number', value: w.width, style: 'width:90px', onchange: e => { w.width = +e.target.value || 1920; changed(); reopen(); } })) : null,
            !w.autoSize ? el('label', { class: 'inline' }, 'Height', el('input', { type: 'number', value: w.height, style: 'width:90px', onchange: e => { w.height = +e.target.value || 1080; changed(); reopen(); } })) : null),
          el('div', { class: 'field' }, el('span', null, 'Custom CSS (to restyle the page)'), el('textarea', { rows: 3, style: 'font-family:Consolas,monospace', placeholder: 'e.g.  body { font-size: 48px; color: white; }', oninput: e => { w.css = e.target.value; changed(); reopen(); } }, w.css || ''))),
        el('div', { class: 'row', style: 'margin-top:14px' },
          isNew ? null : el('button', { class: 'btn danger', onclick: () => { closeWeb(w.id); show.webs = show.webs.filter(x => x !== w); show.shots.forEach(sh => { if (sh.webIds) sh.webIds = sh.webIds.filter(i => i !== w.id); }); delete settings.hotkeys['web:' + w.id]; saveSettings(); changed(); closeModal(); refresh('labels'); refresh('editor'); } }, 'Delete'),
          el('span', { class: 'grow' }),
          el('button', { class: 'btn', title: 'Drag it on the Preview monitor; pull its corner to change the size', onclick: () => qmFocus(w.id) }, '✥ Move with the mouse'),
          el('button', { class: 'btn', onclick: () => toggleWeb(w.id) }, 'Show / hide on air'),
          el('button', { class: 'btn primary', onclick: () => { closeModal(); refresh('labels'); refresh('editor'); } }, 'Done')));
      cancelAnimationFrame(raf); paint();
    };
    if (isNew) { show.webs.push(w); changed(); openWeb(w); }
    draw();
    openModal(isNew ? 'Add web page overlay' : `Web page — ${w.name}`, body);
    cancelAnimationFrame(raf); raf = requestAnimationFrame(paint);
  }

  /* ================= picture graphics: logo, seasonal decor, frames (PNG with transparency works best) ================= */
  const PIC_POS = { tl: 'Top left', tr: 'Top right', bl: 'Bottom left', br: 'Bottom right', tc: 'Top centre', bc: 'Bottom centre', center: 'Centre', full: 'Full screen (frame / border)', free: 'Moved with the mouse' };
  const newPic = () => ({ id: uid('pic'), name: 'Logo', fileId: '', pos: 'tr', size: 0.12, margin: 0.03, opacity: 1, fadeMs: 500 });
  function picRect(p2) {
    const f = rt.files.get(p2.fileId), img = f && f.el;
    if (p2.pos === 'full') return [0, 0, 1, 1];
    const iw = (img && (img.naturalWidth || img.videoWidth)) || 1, ih = (img && (img.naturalHeight || img.videoHeight)) || 1;
    const w = p2.size, h = w * (engine.W / engine.H) * (ih / iw);
    if (p2.pos === 'free') return [p2.x ?? 0.85, p2.y ?? 0.05, w, h]; // moved with the mouse
    const mx = p2.margin, my = p2.margin * engine.W / engine.H;
    const x = p2.pos.endsWith('l') ? mx : p2.pos.endsWith('r') ? 1 - w - mx : (1 - w) / 2;
    const y = p2.pos.startsWith('t') ? my : p2.pos.startsWith('b') ? 1 - h - my : (1 - h) / 2;
    return [x, y, w, h];
  }
  const applyPic = p2 => engine.setWeb({ id: p2.id, src: p2.fileId, rect: picRect(p2), opacity: p2.opacity, fadeMs: p2.fadeMs, key: {} }, !!p2.fileId && webWanted(p2.id));
  // pictures remember whether they were on air, so a logo stays up after restarting Live Studio
  function togglePic(id) { toggleWeb(id); const p2 = show.pics.find(x => x.id === id); if (p2) p2.on = rt.webManual.has(id); } // showing / hiding during the service is not an edit
  function editPic(p2, isNew) {
    const body = el('div');
    const view = el('canvas', { width: 480, height: 270, style: 'width:100%;aspect-ratio:16/9;border-radius:8px;display:block;background:#000' });
    let raf = 0;
    const paint = () => {
      if (!view.isConnected) return;
      const g = view.getContext('2d');
      g.drawImage(engine.canvas, 0, 0, 480, 270);
      const f = rt.files.get(p2.fileId), r = picRect(p2);
      if (f && f.el && !engine.webVisible(p2.id)) { g.globalAlpha = p2.opacity * 0.85; g.drawImage(f.el, r[0] * 480, r[1] * 270, r[2] * 480, r[3] * 270); g.globalAlpha = 1; }
      g.strokeStyle = '#38bdf8'; g.setLineDash([6, 4]); g.lineWidth = 2; g.strokeRect(r[0] * 480, r[1] * 270, r[2] * 480, r[3] * 270); g.setLineDash([]);
      raf = requestAnimationFrame(paint);
    };
    const upd = () => { applyPic(p2); changed(); };
    const draw = () => {
      body.innerHTML = '';
      const imgs = show.files.filter(f => f.kind === 'image');
      put(body,
        el('div', { class: 'field' }, el('span', null, 'Name'), el('input', { type: 'text', value: p2.name, oninput: e => { p2.name = e.target.value; changed(); } })),
        el('div', { class: 'field' }, el('span', null, 'Picture'), el('div', { class: 'row' },
          select([['', imgs.length ? '— choose a picture —' : '— no pictures yet —'], ...imgs.map(f => [f.id, f.name])], p2.fileId, v => { p2.fileId = v; upd(); }, { class: 'grow' }),
          el('button', { class: 'btn small primary', onclick: async () => { const a2 = await addFiles(); const i = a2.find(f => f.kind === 'image'); if (i) { p2.fileId = i.id; if (p2.name === 'Logo' || !p2.name) p2.name = i.name; upd(); draw(); } } }, 'Import picture…'))),
        el('div', { class: 'muted', style: 'font-size:.82em;margin:-4px 0 10px' }, 'Use a PNG with a transparent background for logos and decorations. The dashed box shows where it goes on the live picture.'),
        view,
        el('div', { class: 'grid2', style: 'margin-top:12px' },
          el('div', null,
            el('div', { class: 'field' }, el('span', null, 'Position'), select(Object.entries(PIC_POS), p2.pos, v => { p2.pos = v; upd(); draw(); })),
            p2.pos !== 'full' ? slider({ label: 'Size', min: 0.04, max: 0.6, step: 0.005, value: p2.size, reset: 0.12, fmt: v => `${Math.round(v * 100)}%`, onInput: v => { p2.size = v; upd(); } }) : null,
            p2.pos !== 'full' && p2.pos !== 'free' ? slider({ label: 'From edge', min: 0, max: 0.12, step: 0.002, value: p2.margin, reset: 0.03, fmt: v => `${Math.round(v * 100)}%`, onInput: v => { p2.margin = v; upd(); } }) : null),
          el('div', null,
            slider({ label: 'Opacity', min: 0.1, max: 1, step: 0.01, value: p2.opacity, reset: 1, fmt: v => `${Math.round(v * 100)}%`, onInput: v => { p2.opacity = v; upd(); } }),
            el('div', { class: 'field' }, el('span', null, 'Fade in / out'), select([[0, 'Instant'], [300, 'Fast'], [500, 'Normal'], [1000, 'Smooth'], [2000, 'Slow']], p2.fadeMs, v => { p2.fadeMs = +v; upd(); })),
            el('div', { class: 'field' }, el('span', null, 'Auto hide'), select([[0, 'Stay on until hidden'], [5, 'Hide after 5 s'], [10, 'Hide after 10 s'], [15, 'Hide after 15 s'], [30, 'Hide after 30 s'], [60, 'Hide after 1 min'], [120, 'Hide after 2 min'], [300, 'Hide after 5 min']], p2.autoHide || 0, v => { p2.autoHide = +v; changed(); })))),
        el('div', { class: 'row', style: 'margin-top:14px' },
          isNew ? null : el('button', { class: 'btn danger', onclick: () => { engine.removeWeb(p2.id); show.pics = show.pics.filter(x => x !== p2); show.shots.forEach(sh => { if (sh.webIds) sh.webIds = sh.webIds.filter(i => i !== p2.id); }); delete settings.hotkeys['pic:' + p2.id]; saveSettings(); changed(); closeModal(); refresh('labels'); refresh('editor'); } }, 'Delete'),
          el('span', { class: 'grow' }),
          p2.fileId ? el('button', { class: 'btn', title: 'Drag it on the Preview monitor; pull its corner to change the size', onclick: () => qmFocus(p2.id) }, '✥ Move with the mouse') : null,
          el('button', { class: 'btn', onclick: () => togglePic(p2.id) }, 'Show / hide on air'),
          el('button', { class: 'btn primary', onclick: () => { closeModal(); refresh('labels'); refresh('editor'); } }, 'Done')));
      cancelAnimationFrame(raf); raf = requestAnimationFrame(paint);
    };
    if (isNew) { show.pics.push(p2); changed(); }
    draw();
    openModal(isNew ? 'Add picture (logo / decoration)' : `Picture — ${p2.name}`, body);
  }

  /* ================= label designer: build how a label looks ================= */
  function restyleSpeaker() {
    if (rt.speakerId && engine.labelVisible(SPK)) { const p = show.speakers.find(x => x.id === rt.speakerId); if (p) { rt.speakerObj = speakerLabel(p); engine.setLabel(rt.speakerObj); } }
    changed();
  }
  function openDesigner(holder, sample, onChange) {
    const pv = el('canvas', { width: 960, height: 540, class: 'design-preview' });
    const off = el('canvas', { width: 960, height: 540 }), toff = el('canvas', { width: 320, height: 180 });
    const pctx = pv.getContext('2d'), octx = off.getContext('2d');
    let prog = 1, goingOut = false, playId = 0;
    const D = () => labelDesign(holder);
    const base = key => labelDesign({ style: holder.style })[key];
    const sampleOf = (style, design) => ({ title: sample.title || 'John Smith', subtitle: sample.subtitle === undefined ? 'Senior Pastor' : sample.subtitle, style, color: holder.color, design });
    const backdrop = (g, w, h) => {
      const gr = g.createLinearGradient(0, 0, w, h);
      gr.addColorStop(0, '#3b4a63'); gr.addColorStop(0.5, '#7b6a58'); gr.addColorStop(1, '#1f2937');
      g.globalAlpha = 1; g.fillStyle = gr; g.fillRect(0, 0, w, h);
      g.fillStyle = 'rgba(255,255,255,.10)'; g.beginPath(); g.arc(w / 2, h * 0.46, h * 0.2, 0, 7); g.fill(); g.fillRect(w * 0.344, h * 0.685, w * 0.312, h * 0.315);
    };
    const paint = () => { backdrop(pctx, 960, 540); drawLabel(octx, 960, 540, sampleOf(holder.style, holder.design), prog, goingOut); pctx.drawImage(off, 0, 0); };
    // one animation run: progress goes 0 → 1 (coming in) or 1 → 0 (going out)
    const run = (id, ms, out, frame, done) => {
      const t0 = performance.now();
      const step = () => {
        if (id() || !pv.isConnected) return;
        const t = ms ? Math.min(1, (performance.now() - t0) / ms) : 1;
        frame(out ? 1 - t : t, out);
        if (t < 1) requestAnimationFrame(step); else if (done) done();
      };
      step();
    };
    // ▶ Test: comes in, stays a moment, goes out, then shows again
    const play = () => {
      const id = ++playId, stale = () => id !== playId, d = sampleOf(holder.style, holder.design);
      const frame = (pp, out) => { prog = pp; goingOut = out; paint(); };
      frame(0, false);
      setTimeout(() => !stale() && run(stale, labelAnimMs(d, false), false, frame, () =>
        setTimeout(() => !stale() && run(stale, labelAnimMs(d, true), true, frame, () =>
          setTimeout(() => { if (!stale()) frame(1, false); }, 450)), 1300)), 200);
    };
    const thumbs = [];
    const drawThumb = (c, key, pp = 1) => {
      const g = c.getContext('2d');
      backdrop(g, c.width, c.height);
      // drawn larger than real so the design can be seen at thumbnail size
      const dz = key === holder.style ? holder.design : keepLogo(holder.design), z0 = labelDesign({ style: key, design: dz });
      drawLabel(toff.getContext('2d'), 320, 180, sampleOf(key, Object.assign({}, dz, { size: z0.size * Math.min(1.9, 2.3 / z0.size), margin: Math.min(z0.margin, 0.06) })), pp);
      g.drawImage(toff, 0, 0, c.width, c.height);
    };
    const redrawThumbs = () => thumbs.forEach(([c, key]) => drawThumb(c, key));
    const hoverPlay = (c, key) => {
      const id = (c._pid = (c._pid || 0) + 1), stale = () => id !== c._pid || !c.isConnected;
      run(stale, labelAnimMs(sampleOf(key, {}), false), false, pp => drawThumb(c, key, pp));
    };
    const set = (k, v) => { holder.design = Object.assign({}, holder.design, { [k]: v }); onChange(); paint(); };
    // the logo stays when another look is picked or the design is reset (it is yours, not part of the look)
    const keepLogo = dz => { const o = {}; for (const k2 of ['logo', 'logoPos', 'logoSize', 'logoGap']) if (dz && dz[k2] !== undefined) o[k2] = dz[k2]; return o; };
    const body = el('div');
    /* drag the label in the preview to put it anywhere (design.at, engine.js labelLayout). Where it ends up also picks
       the nearest square of the grid, which sets how the text lines up and which way a longer name grows. Snaps to the
       middle of the picture. */
    {
      const PW = 960, PH = 540, LE = window.LiveEngine;
      const toPic = e => { const r = pv.getBoundingClientRect(); return { x: (e.clientX - r.left) / r.width * PW, y: (e.clientY - r.top) / r.height * PH }; };
      const lay = () => LE.labelLayout(octx, PW, PH, sampleOf(holder.style, holder.design));
      const inBlock = (p, L2) => L2 && p.x >= L2.block.x && p.x <= L2.block.x + L2.block.w && p.y >= L2.block.y && p.y <= L2.block.y + L2.block.h;
      const markGrid = pos => body.querySelectorAll('.pos-grid .btn').forEach(b => { const on = b.title === pos; b.classList.toggle('sel', on); b.textContent = on ? '●' : ''; });
      let drag = null;
      pv.addEventListener('pointerdown', e => {
        const L2 = lay(), p = toPic(e); if (!inBlock(p, L2)) return;
        const pad = 40 * L2.k, bw = L2.block.w - 2 * pad, bh = L2.block.h - 2 * pad;
        drag = { p, x0: L2.block.x + pad, y0: L2.block.y + pad, bw, bh, full: bw >= PW - 1, col: L2.align };
        playId++; prog = 1; goingOut = false; // (stops ▶ Test)
        pv.setPointerCapture(e.pointerId); pv.style.cursor = 'grabbing'; e.preventDefault();
      });
      pv.addEventListener('pointermove', e => {
        const p = toPic(e);
        if (!drag) { pv.style.cursor = inBlock(p, lay()) ? 'grab' : ''; return; }
        const { bw, bh } = drag;
        let x = Math.max(0, Math.min(PW - bw, drag.x0 + p.x - drag.p.x)), y = Math.max(0, Math.min(PH - bh, drag.y0 + p.y - drag.p.y));
        if (Math.abs(x + bw / 2 - PW / 2) < 10) x = PW / 2 - bw / 2;
        if (Math.abs(y + bh / 2 - PH / 2) < 10) y = PH / 2 - bh / 2;
        const cx = x + bw / 2, cy = y + bh / 2;
        const col = drag.full ? drag.col : cx < PW / 3 ? 'l' : cx > PW * 2 / 3 ? 'r' : 'c', row = cy < PH / 3 ? 't' : cy > PH * 2 / 3 ? 'b' : 'm';
        const ax = col === 'l' ? x : col === 'r' ? x + bw : x + bw / 2, ay = row === 't' ? y : row === 'b' ? y + bh : y + bh / 2;
        holder.design = Object.assign({}, holder.design, { position: row + col, at: { x: Math.round(ax / PW * 1e4) / 1e4, y: Math.round(ay / PH * 1e4) / 1e4 } });
        onChange(); paint(); markGrid(row + col);
      });
      const end = () => { if (!drag) return; drag = null; pv.style.cursor = ''; draw(); paint(); redrawThumbs(); };
      pv.addEventListener('pointerup', end); pv.addEventListener('pointercancel', end);
    }
    // your logo in the title: one of the show's pictures (or a new one), beside or above the text
    const logoBox = d => {
      const imgs = show.files.filter(f => f.kind === 'image');
      const whenLoaded = id => new Promise(res => { const t0 = performance.now(); const w = () => { const f = rt.files.get(id); if ((f && f.ok) || performance.now() - t0 > 4000) res(); else setTimeout(w, 100); }; w(); });
      return el('div', { class: 'logo-box' },
        el('h4', { style: 'margin:14px 0 4px' }, 'Logo'),
        el('div', { class: 'field' }, el('span', null, 'Picture'), el('div', { class: 'row' },
          select([['', 'No logo'], ...imgs.map(f => [f.id, f.name])], d.logo || '', v => { set('logo', v); draw(); paint(); redrawThumbs(); }, { class: 'grow' }),
          el('button', { class: 'btn small', title: 'Add a picture from your computer (a PNG with a transparent background looks best)', onclick: async () => {
            const a2 = await addFiles(); const i = a2.find(f => f.kind === 'image'); if (!i) return;
            await whenLoaded(i.id); set('logo', i.id); draw(); paint(); redrawThumbs();
          } }, 'Import…'))),
        d.logo ? el('div', { class: 'field' }, el('span', null, 'Where'), select([['before', 'Before the text'], ['after', 'After the text'], ['above', 'Above the text']], d.logoPos || 'before', v => { set('logoPos', v); redrawThumbs(); })) : null,
        d.logo ? slider({ label: 'Logo size', min: 0.4, max: 2.5, step: 0.05, value: d.logoSize ?? 1, reset: 1, fmt: v => `${Math.round(v * 100)}%`, onInput: v => set('logoSize', v) }) : null,
        d.logo ? slider({ label: 'Space to the text', min: 0, max: 3, step: 0.1, value: d.logoGap ?? 1, reset: 1, fmt: v => v ? `${Math.round(v * 100)}%` : 'none', onInput: v => set('logoGap', v) }) : null,
        el('div', { class: 'muted', style: 'font-size:.82em;margin-top:2px' }, d.logo ? 'Kept when you pick another design. “Use this look for all…” puts it on every title and speaker name.' : 'Choose a picture of the show or import one — a PNG with a transparent background looks best.'));
    };
    const draw = () => {
      const d = D();
      body.innerHTML = ''; thumbs.length = 0;
      const color = (label, value, fn) => el('label', { class: 'inline' }, el('input', { type: 'color', value, oninput: e => fn(e.target.value) }), label);
      const looks = el('div', { class: 'look-grid' }, LABEL_STYLES.map(([key, name]) => {
        const c = el('canvas', { width: 320, height: 180 });
        thumbs.push([c, key]);
        return el('button', { class: 'look' + (holder.style === key ? ' sel' : ''), title: 'Use the “' + name + '” design (point at it to see it animate)',
          onmouseenter: () => hoverPlay(c, key),
          onclick: () => { holder.style = key; holder.design = keepLogo(holder.design); onChange(); draw(); paint(); play(); } }, c, el('span', null, name));
      }));
      const anims = el('div', { class: 'anim-grid' }, LABEL_ANIMS.map(([key, name, hint]) =>
        el('button', { class: 'btn small' + (d.anim === key ? ' sel' : ''), title: hint, onclick: e => {
          set('anim', key);
          anims.querySelectorAll('.btn').forEach(b => b.classList.remove('sel')); e.currentTarget.classList.add('sel');
          play();
        } }, name)));
      const layout = d.layout || 'stack';
      put(body,
        pv,
        el('div', { class: 'row wrap', style: 'margin:10px 0 6px' },
          el('h3', { style: 'margin:0' }, 'Design'), el('span', { class: 'muted', style: 'font-size:.85em' }, 'point at one to see it animate, click to use it'),
          el('span', { class: 'grow' }),
          el('button', { class: 'btn small primary', onclick: play }, '▶ Test in & out')),
        looks,
        el('h3', null, 'How it comes in'),
        anims,
        el('div', { class: 'grid2', style: 'margin-top:8px' },
          el('div', { class: 'field' }, el('span', null, 'Speed'), select([[0, 'Instant — no animation'], [150, 'Fast'], [300, 'Normal'], [450, 'Relaxed'], [600, 'Smooth'], [1000, 'Slow'], [2000, 'Very slow']], d.fadeMs, v => { set('fadeMs', +v); play(); })),
          el('div', { class: 'field' }, el('span', null, 'How it leaves'), select([['reverse', 'The same way, backwards'], ['fade', 'Just fade out']], d.animOut, v => { set('animOut', v); play(); }))),
        el('div', { class: 'grid2', style: 'margin-top:6px' },
          el('div', null,
            el('h3', null, 'Text'),
            el('div', { class: 'field' }, el('span', null, 'Font'), select(['Segoe UI', 'Arial', 'Calibri', 'Verdana', 'Trebuchet MS', 'Bahnschrift', 'Georgia', 'Times New Roman', 'Impact', 'Consolas'].map(f => [f, f]), d.font, v => set('font', v))),
            slider({ label: 'Size', min: 0.5, max: 2.5, step: 0.05, value: d.size, reset: base('size'), fmt: v => `${Math.round(v * 100)}%`, onInput: v => set('size', v) }),
            el('div', { class: 'row wrap', style: 'gap:16px;margin:8px 0' },
              check(' Bold', d.bold, v => set('bold', v)), check(' Italic', d.italic, v => set('italic', v)), check(' ALL CAPS', d.upper, v => set('upper', v)), check(' Shadow', d.shadow, v => set('shadow', v))),
            el('div', { class: 'row wrap', style: 'gap:16px' },
              color('Main text', d.textColor, v => set('textColor', v)), color('Second line', d.subColor, v => set('subColor', v))),
            el('h4', { style: 'margin:12px 0 4px' }, 'Second line'),
            slider({ label: 'Size', min: 0.6, max: 1.5, step: 0.02, value: d.subSize, reset: base('subSize'), fmt: v => `${Math.round(v * 100)}%`, onInput: v => set('subSize', v) }),
            slider({ label: 'Letter spacing', min: 0, max: 10, step: 0.5, value: d.subSpacing, reset: base('subSpacing'), fmt: v => v ? `${v}` : 'normal', onInput: v => set('subSpacing', v) }),
            el('div', { class: 'row wrap', style: 'gap:16px;margin:6px 0' },
              check(' CAPS', d.subUpper, v => set('subUpper', v)), check(' In accent colour', d.subAccent, v => set('subAccent', v))),
            logoBox(d)),
          el('div', null,
            el('h3', null, 'Shape'),
            el('div', { class: 'field' }, el('span', null, 'Layout'), select([['stack', 'A box for each line'], ['panel', 'One panel'], ['tag', 'Small tag above the name'], ['split', 'Side by side, one line'], ['band', 'Full-width band']], layout, v => { set('layout', v); draw(); paint(); })),
            layout === 'stack' ? el('div', { class: 'field' }, el('span', null, 'Second line box'), select([['auto', 'Automatic'], ['accent', 'Accent colour'], ['box', 'Same as the name box'], ['none', 'No box']], d.subBox, v => set('subBox', v))) : null,
            layout === 'panel' ? el('div', { style: 'margin:4px 0 8px' }, check(' Fade the panel out to the side', d.fadeEdge, v => set('fadeEdge', v))) : null,
            el('div', { class: 'row wrap', style: 'gap:16px;margin:6px 0 8px' },
              color('Box colour', d.bgColor, v => set('bgColor', v)),
              color('Accent colour', holder.color || '#2563eb', v => { holder.color = v; onChange(); paint(); redrawThumbs(); })),
            slider({ label: 'Box opacity', min: 0, max: 1, step: 0.02, value: d.bgOpacity, reset: base('bgOpacity'), fmt: v => v < 0.02 ? 'no box' : `${Math.round(v * 100)}%`, onInput: v => set('bgOpacity', v) }),
            slider({ label: 'Round corners', min: 0, max: 60, step: 1, value: d.radius, reset: base('radius'), fmt: v => v >= 60 ? 'full' : `${v}`, onInput: v => set('radius', v) }),
            slider({ label: 'Slant', min: 0, max: 20, step: 1, value: d.skew, reset: base('skew'), fmt: v => v ? `${v}°` : 'none', onInput: v => set('skew', v) }),
            el('div', { class: 'field' }, el('span', null, 'Accent'), select([['left', layout === 'split' ? 'Dot at the start' : 'Bar on the side'], ['under', 'Line underneath'], ['top', 'Line on top'], ['none', 'None']], d.bar, v => set('bar', v))),
            slider({ label: 'Accent thickness', min: 2, max: 30, step: 1, value: d.barWidth, reset: base('barWidth'), fmt: v => `${v}`, onInput: v => set('barWidth', v) }),
            el('h3', null, 'Position on screen'),
            el('div', { class: 'pos-grid' }, ['tl', 'tc', 'tr', 'ml', 'mc', 'mr', 'bl', 'bc', 'br'].map(p => el('button', { class: 'btn' + (d.position === p ? ' sel' : ''), title: p, onclick: () => {
              const dz = Object.assign({}, holder.design, { position: p }); delete dz.at; holder.design = dz; onChange(); draw(); paint(); // (back on the grid)
            } }, d.position === p ? '●' : ''))),
            el('div', { class: 'muted', style: 'font-size:.82em;margin:6px 0' }, d.at ? 'Placed with the mouse. Click a square to put it back on the grid.' : 'Or drag the title in the picture above to put it anywhere.'),
            d.at ? null : slider({ label: 'From edge', min: 0.02, max: 0.25, step: 0.005, value: d.margin, reset: base('margin'), fmt: v => `${Math.round(v * 100)}%`, onInput: v => set('margin', v) }))),
        el('div', { class: 'row', style: 'margin-top:14px' },
          el('button', { class: 'btn small', onclick: () => { holder.design = keepLogo(holder.design); onChange(); draw(); paint(); } }, 'Reset this design'),
          el('button', { class: 'btn small', onclick: () => {
            const look = { style: holder.style, color: holder.color, design: clone(holder.design || {}) };
            show.labels.forEach(L => { Object.assign(L, clone(look)); engine.setLabel(L); });
            Object.assign(show.speakerStyle, clone(look)); restyleSpeaker();
            toast('This look is now used for all labels and speaker names.', 'ok');
          } }, 'Use this look for all labels and speakers'),
          el('span', { class: 'grow' }),
          el('button', { class: 'btn primary', onclick: () => { closeModal(); refresh('labels'); refresh('speakers'); } }, 'Done')));
      redrawThumbs();
    };
    draw(); paint();
    openModal('Design the label look', body);
  }

  /* ================= panel: labels ================= */
  // Titles & Graphics: every item (title, picture, web page) is a tile with a preview; drag tiles to reorder them
  function gfxItems() {
    const items = [
      ...show.labels.map(L => ({ id: L.id, kind: 'label', o: L, name: L.title || '(empty)', toggle: () => toggleLabel(L.id), edit: () => editLabel(L), on: () => engine.labelVisible(L.id), key: 'lbl:' + L.id })),
      ...show.pics.map(p2 => ({ id: p2.id, kind: 'pic', o: p2, name: p2.name || 'Picture', toggle: () => togglePic(p2.id), edit: () => editPic(p2), on: () => engine.webVisible(p2.id), key: 'pic:' + p2.id })),
      ...show.webs.map(w => ({ id: w.id, kind: 'web', o: w, name: w.name || 'Web page', toggle: () => toggleWeb(w.id), edit: () => editWeb(w), on: () => engine.webVisible(w.id), key: 'web:' + w.id }))
    ];
    const ord = show.gfxOrder || [];
    const KIND = { pic: 0, web: 1, label: 2 }; // slides / pictures first: they are what is put up mid-service
    const rank = it => { const i = ord.indexOf(it.id); return i < 0 ? 1e6 + KIND[it.kind] * 1e4 : i; };
    return items.map((it, i) => [rank(it), i, it]).sort((x, y) => x[0] - y[0] || x[1] - y[1]).map(x => x[2]);
  }
  function drawGfxThumb(c, it) {
    const g = c.getContext('2d'), W = c.width, H = c.height;
    const gr = g.createLinearGradient(0, 0, W, H); gr.addColorStop(0, '#39465c'); gr.addColorStop(1, '#1f2632');
    g.fillStyle = gr; g.fillRect(0, 0, W, H);
    if (it.kind === 'label') { const t = rt.gfxTmp || (rt.gfxTmp = el('canvas', { width: 640, height: 360 })); drawLabel(t.getContext('2d'), 640, 360, it.o); g.drawImage(t, 0, 0, W, H); }
    else if (it.kind === 'pic') { const f = rt.files.get(it.o.fileId), r = picRect(it.o); if (f && f.ok && f.el) g.drawImage(f.el, r[0] * W, r[1] * H, r[2] * W, r[3] * H); }
    else { const wc = rt.webCanvas.get(it.id), r = it.o.rect; if (wc && wc.width) g.drawImage(wc, r[0] * W, r[1] * H, r[2] * W, r[3] * H); }
  }
  let gfxDrag = null;
  function addGfx() {
    const newTitle = () => {
      const last = show.labels[show.labels.length - 1] || show.speakerStyle;
      const L = { id: uid('lbl'), title: 'New title', subtitle: '', style: last.style || 'lower', color: last.color || settings.ui.accent, design: clone(last.design || {}), autoHide: 0 };
      show.labels.push(L); engine.setLabel(L, false); changed(); refresh('labels'); editLabel(L);
    };
    openModal('Add to Titles & Graphics', el('div', { class: 'add-choices' },
      el('button', { class: 'btn big', onclick: () => { closeModal(); newTitle(); } }, 'T  Title / caption'),
      el('button', { class: 'btn big', onclick: () => { closeModal(); editPic(newPic(), true); } }, '🖼  Picture (logo)'),
      el('button', { class: 'btn big', onclick: () => { closeModal(); editWeb(newWeb(), true); } }, '🌐  Web page (translation…)'),
      el('button', { class: 'btn big', onclick: () => { closeModal(); openQuickSetup(); } }, '⚙  Quick buttons (translation & logo)')));
  }
  RENDER.labels = body => {
    body.innerHTML = '';
    body.classList.add('gfx-body');
    const gv = settings.ui.gfxView || 'wide';
    body.classList.toggle('v-tile', gv === 'tile'); body.classList.toggle('v-name', gv === 'name');
    const row = el('div', { class: 'tile-row' });
    const inQuick = quickIds();
    const items = gfxItems().filter(it => !inQuick.has(it.id)); // translation & logos are on the quick buttons
    for (const it of items) {
      const on = it.on();
      const ds = { gid: it.id }; ds[it.kind === 'label' ? 'label' : it.kind] = it.id;
      // a button with a small picture of the graphic and its name (the Preview shows it full size when cued)
      const thumb = el('canvas', { width: 192, height: 108, class: 'chip-thumb' });
      drawGfxThumb(thumb, it);
      const tile = el('div', { class: `gtile chip ${it.kind}` + (on ? ' on' : '') + (rt.armedGfx === it.id ? ' armed' : ''), dataset: ds, draggable: 'true',
        title: on ? 'On air · click to cue hiding it, then TAKE (Ctrl+G) · double-click to hide right away · drag to reorder' : 'Click to put it in Preview, then TAKE (Ctrl+G) · double-click to show right away · drag to reorder',
        onclick: () => armGfx(rt.armedGfx === it.id ? null : it.id),
        ondblclick: () => { armGfx(null); it.toggle(); refresh('labels'); } },
        el('div', { class: 'g-cap' }, thumb, el('span', { class: 'g-title' }, it.name), keyChip(it.key)),
        el('span', { class: 'spk-air' }, on ? 'ON AIR' : ''),
        el('button', { class: 'edit', title: 'Edit', onclick: e => { e.stopPropagation(); it.edit(); } }, '✎'));
      tile._gfx = it;
      tile.addEventListener('dragstart', e => { gfxDrag = it.id; e.dataTransfer.effectAllowed = 'move'; });
      tile.addEventListener('dragover', e => { if (gfxDrag && gfxDrag !== it.id) { e.preventDefault(); tile.classList.add('drop'); } });
      tile.addEventListener('dragleave', () => tile.classList.remove('drop'));
      tile.addEventListener('drop', e => {
        e.preventDefault(); tile.classList.remove('drop');
        const ids = items.map(x => x.id).filter(x => x !== gfxDrag);
        ids.splice(ids.indexOf(it.id), 0, gfxDrag);
        show.gfxOrder = ids; gfxDrag = null; changed(); refresh('labels');
      });
      row.append(tile);
    }
    // mouse wheel scrolls the row sideways when it is longer than the panel
    row.addEventListener('wheel', e => { if (row.scrollWidth > row.clientWidth && Math.abs(e.deltaY) > Math.abs(e.deltaX)) { row.scrollLeft += e.deltaY; e.preventDefault(); } }, { passive: false });
    put(body, quickPanelShown() ? null : quickStrip(), row);
    if (rt.bodies && rt.bodies.quick) refresh('quick'); // (everything that redraws Titles & Graphics redraws the buttons too)
  };
  setInterval(() => { document.querySelectorAll('.gtile.web, .gtile.pic').forEach(t => { const c = t.querySelector('canvas'); if (t._gfx && c && c.isConnected) drawGfxThumb(c, t._gfx); }); }, 2000);
  function editLabel(L) {
    const upd = () => { engine.setLabel(L); changed(); };
    openModal('Edit title / graphic', el('div', null,
      el('div', { class: 'field' }, el('span', null, 'Main text'), el('input', { type: 'text', value: L.title, oninput: e => { L.title = e.target.value; upd(); } })),
      el('div', { class: 'field' }, el('span', null, 'Second line (optional)'), el('input', { type: 'text', value: L.subtitle, oninput: e => { L.subtitle = e.target.value; upd(); } })),
      el('div', { class: 'row wrap', style: 'gap:10px' },
        el('button', { class: 'btn', onclick: () => openDesigner(L, { title: L.title, subtitle: L.subtitle }, upd) }, '🎨 Design look…'),
        el('label', { class: 'inline' }, 'Auto hide', select([[0, 'Stay on until hidden'], [5, 'Hide after 5 s'], [10, 'Hide after 10 s'], [15, 'Hide after 15 s'], [30, 'Hide after 30 s'], [60, 'Hide after 1 min'], [120, 'Hide after 2 min'], [300, 'Hide after 5 min']], L.autoHide, v => { L.autoHide = +v; changed(); }))),
      el('div', { class: 'row', style: 'margin-top:16px' },
        el('button', { class: 'btn danger', onclick: () => { engine.removeLabel(L.id); show.labels = show.labels.filter(x => x !== L); delete settings.hotkeys['lbl:' + L.id]; saveSettings(); changed(); closeModal(); refresh('labels'); } }, 'Delete'),
        el('span', { class: 'grow' }),
        el('button', { class: 'btn primary', onclick: () => { closeModal(); refresh('labels'); } }, 'Done'))));
  }
  function refreshLabelStates() {
    document.querySelectorAll('.gtile[data-label]').forEach(card => {
      const on = engine.labelVisible(card.dataset.label);
      card.classList.toggle('on', on);
      card.querySelector('.spk-air').textContent = on ? 'ON AIR' : '';
    });
  }

  /* ================= panel: before service & ending ================= */
  function radio(name, options, value, onchange) {
    return el('div', { class: 'radios' }, options.map(([v, label]) => {
      const i = el('input', { type: 'radio', name, value: v, checked: String(v) === String(value) });
      i.addEventListener('change', () => { if (i.checked) onchange(v); });
      return el('label', { class: 'check' }, i, label);
    }));
  }
  async function convertFile(f) {
    if (!S.convertMedia) { toast('Converting needs the installed app.', 'error'); return; }
    const what = f.kind === 'audio' ? 'Converting the sound' : f.kind === 'image' ? 'Opening the picture' : 'Converting to MP4';
    rt.files.set(f.id, { ok: false, text: `${what}… 0%` }); refresh('inputs'); refresh('media');
    const r = await S.convertMedia(f.path, pct => {
      rt.files.set(f.id, { ok: false, text: `${what}… ${pct}%` });
      document.querySelectorAll(`[data-file-status="${f.id}"]`).forEach(n => { n.textContent = T(`${what}… ${pct}%`); });
    }, f.kind);
    if (r && r.path) { if (!f.orig) f.orig = f.path; f.path = r.path; changed(); logEvent('FILES', `${f.name}: ${r.reused ? 'using the copy made before' : 'converted'} → ${r.path}`); if (!r.reused && f.kind !== 'image') toast(`Converted “${f.name}”.`, 'ok'); await loadFile(f); }
    else { rt.files.set(f.id, { ok: false, text: `Could not convert: ${(r && r.error) || 'unknown error'}` }); refresh('inputs'); refresh('media'); }
  }
  function fileStatus(id) {
    const f = rt.files.get(id), file = fileById(id);
    if (!f || !file) return null;
    return el('div', { style: 'font-size:.85em;margin-top:4px' },
      el('span', { class: f.ok ? 'muted' : 'status-bad', dataset: { fileStatus: id } }, f.text),
      f.unsupported ? el('button', { class: 'btn small', style: 'margin-left:8px', onclick: () => convertFile(file) }, 'Convert to MP4') : null,
      f.gone ? el('button', { class: 'btn small primary', style: 'margin-left:8px', onclick: () => findFile(file) }, 'Find the file…') : null);
  }
  const STATE_TEXT = {
    hold: ['WAITING', 'Holding screen'],
    opening: ['OPENING VIDEO', 'then fades to the camera'],
    running: ['IN SERVICE', ''],
    closing: ['CLOSING VIDEO', ''],
    ended: ['ENDED', '']
  };
  function serviceSummary() {
    const st = SV().start, en = SV().end;
    const vid = id => (fileById(id) || {}).name;
    const cam = (getShot(st.cameraShot) || {}).name || 'camera';
    const a = [st.goLive ? 'go live' : null, st.record ? 'start recording' : null, st.videoId ? `play “${vid(st.videoId)}”` : null, `fade to ${cam}`].filter(Boolean);
    const b = [en.mode === 'slide' ? (en.slideImg ? `show “${vid(en.slideImg)}”${en.musicId ? ` with “${vid(en.musicId)}”` : ''}` : null) : en.videoId ? `play “${vid(en.videoId)}”` : null, en.then === 'hold' ? 'back to holding screen' : 'fade to black', en.stopRec ? 'stop recording' : null, en.endStream ? `end stream after ${en.endAfter} s` : null].filter(Boolean);
    return [a.join(' → '), b.join(' → ')];
  }
  RENDER.media = body => {
    body.innerHTML = '';
    const [sumA, sumB] = serviceSummary();
    put(body,
      el('div', { class: 'svc-state', id: 'svcState' }),
      ytEventLine(),
      el('div', { class: 'svc-btns' },
        el('button', { class: 'btn svc-start', onclick: startService }, el('div', { class: 'svc-big' }, '▶ START SERVICE'), el('div', { class: 'svc-sum' }, sumA), keyChip('startService')),
        el('button', { class: 'btn svc-end', onclick: endService }, el('div', { class: 'svc-big' }, '■ END SERVICE'), el('div', { class: 'svc-sum' }, sumB), keyChip('endService'))),
      plShownApart() || plView() !== 'panel' ? null : plStrip(),
      schedBox(),
      chShownApart() || tcView() !== 'service' ? null : chBox(),
      el('div', { class: 'row wrap', style: 'margin-top:8px;gap:8px' }, // (wraps when the panel is made narrow)
        el('button', { class: 'btn small', onclick: showHold }, '🕘 Holding screen', keyChip('hold')),
        el('button', { class: 'btn small', onclick: openHoldDesigner }, '🎨 Design slide'),
        el('span', { class: 'grow' }),
        el('button', { class: 'btn small primary', onclick: openServiceEdit }, '⚙ Edit')));
    refreshServiceState(); chPaint();
  };
  function refreshServiceState() {
    const n = $('#svcState'); if (!n) return;
    const [tag, text] = STATE_TEXT[rt.service] || STATE_TEXT.hold;
    let extra = '';
    if (rt.endAt) extra = ` Stream ends in ${Math.max(0, Math.ceil((rt.endAt - Date.now()) / 1000))} s.`;
    n.innerHTML = '';
    n.append(el('span', { class: 'svc-tag ' + (rt.service || 'hold') }, tag), el('span', null, text + extra));
    if (rt.endAt) n.append(el('button', { class: 'btn small', onclick: clearEndTimer }, 'Keep streaming'));
    const o = roleShot('open'), f = o && rt.files.get(o.main.source);
    if (rt.service === 'opening' && f && f.el) n.append(el('span', { class: 'mono muted' }, ` −${fmtShort(f.el.duration - f.el.currentTime)}`));
    if (rt.service === 'closing') {
      const c = roleShot('close'), m = c && mediaOf(c)[0] && rt.files.get(mediaOf(c)[0]);
      n.firstChild.textContent = SV().end.mode === 'slide' ? 'CLOSING SLIDE' : 'CLOSING VIDEO';
      const left = rt.closeEndAt ? (rt.closeEndAt - Date.now()) / 1000 : m && m.el && !m.el.loop ? m.el.duration - m.el.currentTime : null;
      if (left !== null) n.append(el('span', { class: 'mono muted' }, ` −${fmtShort(Math.max(0, left))}`));
      n.append(el('span', { class: 'muted', style: 'font-size:.85em' }, ' · press END SERVICE again to finish now'));
    }
  }
  setInterval(() => { if (rt.service === 'opening' || rt.service === 'closing') refreshServiceState(); }, 500);
  // SoftProjector Pro (the projection program) follows the service: it shows LIVE IN … / LIVE ON AIR on its stage
  // display by itself. Twice a second the service state and the opening video's time left go to the desktop app,
  // which tells the local network (UDP 47390).
  setInterval(() => svcTell(), 500);
  function svcTell() {
    if (!S.serviceStatus) return;
    const o = roleShot('open'), f = o && rt.files.get(o.main.source), v = f && f.el;
    const left = rt.service === 'opening' && v && isFinite(v.duration) ? Math.max(0, v.duration - v.currentTime) : null;
    S.serviceStatus({ phase: rt.service || 'hold', left, paused: !!(left != null && v.paused), live: !!rt.live, rec: !!rt.rec, words: spOnStream(), tr: trOnAir(), keep: SPN.keep || undefined });
  }

  /* ---- SoftProjector Pro's words: it tells us when it shows words (songs, Bible, text). Its picture comes in on one of
     the inputs (capture card / NDI); when that input is not in the live shot while it shows words and we stream or
     record, a small pop-up says so, with a button that takes a shot that has it. */
  const spCfg = () => (show.softprojector = Object.assign({ popup: true, source: '', videoPop: true, videoBack: true }, show.softprojector || {}));
  function spSource() {
    const c = spCfg();
    if (c.source && show.cameras.some(x => x.id === c.source)) return c.source;
    const g = show.cameras.find(x => /soft\s*projector|projector|lyrics|words|слова|проектор/i.test(`${x.name || ''} ${(x.net && x.net.name) || ''} ${x.deviceLabel || ''}`));
    return g ? g.id : '';
  }
  // (the presentation in a box is a camera shot, not SoftProjector's: AUTO WORDS and its video's end leave it alone)
  const shotHas = (sh, src) => !!(sh && src && !sh.presBox && (sh.main.source === src || (sh.pip && sh.pip.enabled && sh.pip.source === src)));
  /* Our own translation page on the stream (1.78): SoftProjector 3.4.7+ hears it and puts its words (the ones that come
     over the network) beside the pastor above the translation; without it they are at the bottom. Which page is one: on a
     translation button, or named like one, or lying across the bottom of the picture. sp = how high it goes, in %; the
     languages from its name (“RU → EN”). null = none */
  const TR_LANG = t => (/^(ru|рус)/i.test(t) ? 'ru' : /^(en|англ)/i.test(t) ? 'en' : /^(ua|uk|укр)/i.test(t) ? 'uk' : '');
  function trPage(w) {
    if (!w) return null;
    const b = ((show.quick && show.quick.tr) || []).find(x => x.id === w.id), name = [b && b.label, w.name].filter(Boolean).join(' | '), r = Array.isArray(w.rect) ? w.rect : [0, 0, 1, 1];
    const low = r[1] >= 0.4 && r[2] >= 0.5 && r[1] + r[3] > 0.75;
    if (!b && !low && !/translat|перевод|переклад|subtitle|субтитр/i.test(`${name} ${w.url || ''}`)) return null;
    const d = /(ru|рус|en|англ|ua|uk|укр)[а-яёіїє a-z]{0,12}(?:→|->|–|—|-|>|to|на)\s*(ru|рус|en|англ|ua|uk|укр)/i.exec(name);
    return { sp: r[1] >= 0.4 ? Math.round((1 - r[1]) * 100) : 34, from: d ? TR_LANG(d[1]) : '', to: d ? TR_LANG(d[2]) : '', button: !!b };
  }
  function trOnAir() {
    let out = null;
    for (const w of show.webs) {
      const t = engine.webVisible(w.id) && trPage(w);
      if (t) { out = { sp: t.sp, from: t.from, to: t.to }; if (t.button) break; }
    }
    return out;
  }
  // a song and the translation are never on the stream together: while a song's words are on it the translation page is
  // off, and it comes back by itself 3 s after them (a blank slide between two verses does not bring it back), or at once
  // when a shot without the words or a Bible verse comes
  function trSongTick() {
    const w = spWords(), now = Date.now(), prog = getShot(engine.trans ? engine.trans.to : engine.programId);
    const on = !engine.isBlack && (spNet() ? SPN.vis : hasWords(prog, spSource()));
    if (on && w && w.kind !== 'bible') { rt.trSongAt = now; if (!rt.trSong) { rt.trSong = true; if (trOnAir()) logEvent('TRANSLATION', 'off by itself while the song is on the stream'); refreshWebs(); } }
    else if (rt.trSong && (!on || w || now - rt.trSongAt > 3000)) { rt.trSong = false; refreshWebs(); if (trOnAir()) logEvent('TRANSLATION', 'back after the song'); }
  }
  setInterval(() => { try { trSongTick(); } catch (e) { /* */ } }, 200);
  // is SoftProjector's picture in the live shot? (null: no input chosen for it)
  function spOnStream() {
    if (spNet() && SPN.vis) return true;
    const src = spSource(); if (!src) return spNet() ? false : spShot() ? !engine.isBlack && hasWords(getShot(engine.trans ? engine.trans.to : engine.programId), '') : null;
    return !engine.isBlack && hasWords(getShot(engine.trans ? engine.trans.to : engine.programId), src);
  }
  const SPW = { at: 0, host: '', words: null, key: '', since: 0, dismissed: '', box: null };
  /* AUTO WORDS: while a camera shot is live (not during the opening / closing video), Live Studio takes the shot with SoftProjector's input by
     itself when it shows a song, or a Bible verse its listener confirmed (the pastor said it or is reading it), and goes
     back to that camera 3 s after the words are gone. Never from a slide, video or picture shot or while the ticker
     runs (e.g. the offering script), never while black; a shot the operator takes while the words are up is kept
     until the next song / Bible chapter. Announcements, presentations and pictures: by hand. */
  const spAuto = () => { const c = spCfg(); c.auto = Object.assign({ on: true, songs: true, bible: true, back: true }, c.auto || {}); if (typeof settings.autoWordsOn === 'boolean') c.auto.on = settings.autoWordsOn; return c.auto; };
  // on / off is remembered at once, on this computer: it stays as you left it after a restart or another show, saved or not.
  // OFF = SoftProjector does nothing here: no switching to or from its input, no fade when its video ends, no words pop-ups (the time left of its video is shown).
  function awSet(on) {
    settings.autoWordsOn = !!on; spAuto(); awPaint();
    // written to disk by itself (only this one setting: other unsaved changes stay unsaved until SAVE)
    S.saveOne('autoWordsOn', settings.autoWordsOn).catch(() => saveSettings());
    if (!on) { SPA.to = ''; SPA.goneAt = 0; if (SPW.box) { SPW.box.remove(); SPW.box = null; } if (SPV.box) { SPV.box.remove(); SPV.box = null; } }
    logEvent('AUTO WORDS', on ? 'turned on' : 'turned off: SoftProjector switches nothing here, everything by hand');
  }
  const isCamShot = (sh, src) => !!(sh && !sh.role && !(sh.spWords && spShot()) && sh.main.source !== src && show.cameras.some(c2 => c2.id === sh.main.source));
  const SPA = { from: '', to: '', off: '', goneAt: 0, prog: null, expect: '', lastCam: '' };
  // SoftProjector's video: what plays, when we heard it; the last one that ended (to fade back once)
  const SPV = { v: null, at: 0, key: '', dismissed: false, gone: '', goneAt: 0, done: '', box: null };
  const spVideoLeft = () => { const v = SPV.v; if (!v || Date.now() - SPV.at > 6000) return null; return Math.max(0, +v.left - (v.paused ? 0 : (Date.now() - SPV.at) / 1000)); };
  // take a shot by itself: with the usual transition (not a caption or title cued in Preview), and what was cued in
  // Preview stays cued
  function autoTake(id) {
    const pv = rt.previewId;
    SPA.expect = id;
    takeShot(id, 'auto', show.transition.ms || 0);
    if (pv && pv !== id && getShot(pv) && pv !== rt.previewId) setPreview(pv);
  }
  function spAutoWants(w) { const a = spAuto(); return !!(a.on && w && ((w.kind === 'song' && a.songs && !spShot()) || (w.kind === 'bible' && a.bible && w.confirmed))); }
  function spAutoTick() {
    const a = spAuto(), now = Date.now(), src = spSource();
    const w = now - SPW.at < 6000 ? SPW.words : null, grp = w ? (w.group || `${w.kind}|${w.title}`) : '';
    const wordsShot = spShot() ? wordsShots()[0] : src ? show.shots.find(x => !x.role && x.main.source === src) : null;
    const progId = engine.trans ? engine.trans.to : engine.programId, prog = getShot(progId);
    if (SPA.prog === null) SPA.prog = progId;
    if (isCamShot(prog, src)) SPA.lastCam = progId;
    if (progId !== SPA.prog) {                       // the live shot changed
      const before = SPA.prog, ours = progId === SPA.expect;
      SPA.prog = progId; SPA.expect = '';
      if (!ours) {
        SPA.goneAt = 0;
        // the operator took the words by hand: they also go back by themselves; another shot while the words are
        // up: that stays (until the next song / chapter)
        if (hasWords(prog, src)) { SPA.to = progId; SPA.from = isCamShot(getShot(before), src) ? before : ''; }
        else { if (grp) SPA.off = grp; SPA.to = ''; }
      }
    }
    // the words come over the network (1.77): they are laid over the camera (spnTick), no shot is switched
    if (spNet()) { SPA.to = ''; SPA.goneAt = 0; if (!w) SPA.off = ''; return; }
    // AUTO WORDS off: the operator puts the words on the stream and takes them off, nothing here does — also when
    // SoftProjector clears its words or goes to the translation. (What was going back is forgotten, so turning it on
    // again does not pull the words away either.)
    if (!a.on) { SPA.to = ''; SPA.goneAt = 0; if (!w) SPA.off = ''; return; }
    // why AUTO WORDS did not switch — said once per song / chapter (toast + log), so the operator knows what to change
    const why = msg => {
      const k = grp + '|' + msg;
      if (SPA.said === k) return;
      SPA.said = k; logEvent('AUTO WORDS', 'not switched: ' + msg); toast(T('AUTO WORDS did not switch:') + ' ' + T(msg), 'warn');
    };
    if (!wordsShot) {
      if (spAutoWants(w)) why(spShot() ? 'no shot has SoftProjector’s words on it — make one in Settings → SoftProjector Pro.' : !src ? 'choose SoftProjector’s input in Settings → SoftProjector Pro.' : `no shot has SoftProjector’s input “${(show.cameras.find(c2 => c2.id === src) || {}).name || src}” as its main picture — make one.`);
      return;
    }
    if (spAutoWants(w)) {
      SPA.goneAt = 0; if (spShot()) { SPA.seenOn = progId; SPA.seen = true; }
      // (turned on while the words are already on the stream: from here on they also go back by themselves)
      if (hasWords(prog, src) && !SPA.to) { SPA.to = progId; if (!getShot(SPA.from)) SPA.from = SPA.lastCam; }
      if (SPA.off === grp || hasWords(prog, src)) return;
      // (before START SERVICE too, as long as a camera is live: the holding screen is not a camera shot anyway)
      if (rt.service === 'opening' || rt.service === 'closing') return why('the opening or closing video is playing.');
      if (engine.isBlack) return why('the picture is black.');
      if (rt.tkOn || engine.tickerOn()) return why('the ticker is running.');
      if (!isCamShot(prog, src)) return why(`the live shot “${(prog && prog.name) || '—'}” is not a camera shot (slide, video or picture).`);
      SPA.from = progId; SPA.to = wordsShot.id;
      logEvent('AUTO WORDS', `${w.kind === 'bible' ? `${w.title} (the pastor ${w.how === 'read' ? 'is reading it' : 'said it'})` : `“${w.title}”`} → ${wordsShot.name}`);
      autoTake(wordsShot.id);
      return;
    }
    if (!w && SPA.off) SPA.off = '';
    // the words are gone (blank slide, cleared): back to the camera it came from after 3 s
    // (the shot with the words on it, taken before there are any: it stays, the words come onto it — back only after some were on)
    if (spShot()) { if (progId !== SPA.seenOn) { SPA.seenOn = progId; SPA.seen = false; } if (w) SPA.seen = true; }
    if (SPA.to && progId === SPA.to && a.back && !(spShot() && !SPA.seen) && !(w && (w.kind === 'song' || w.kind === 'bible')) && spVideoLeft() == null) {
      if (!SPA.goneAt) { SPA.goneAt = now; return; }
      if (now - SPA.goneAt < (SPW.afterLinger ? 300 : 3000) || engine.trans) return;
      const back = getShot(SPA.from) ? SPA.from : SV().start.cameraShot;
      SPA.to = ''; SPA.goneAt = 0;
      if (getShot(back)) { logEvent('AUTO WORDS', `words gone → back to ${getShot(back).name}`); autoTake(back); }
    } else SPA.goneAt = 0;
  }
  const awPaint = () => { const b = $('#awBtn'); if (b) b.classList.toggle('on', !!spAuto().on); };
  // the dot on the AUTO WORDS button: green = SoftProjector Pro heard on the network, grey = not heard
  setInterval(() => {
    const d = $('#awDot'); if (!d) return;
    const heard = Date.now() - SPW.at < 6000;
    d.classList.toggle('ok', heard);
    d.title = heard ? T(`SoftProjector Pro found on ${SPW.host || '?'}`) : T('SoftProjector Pro not heard — it needs 3.0.92 or newer with “Work together with Live Studio” on, and Live Studio allowed in Windows Firewall.');
  }, 1000);
  function awToggle() { const a = spAuto(); if (a.on && SPN.vis && !SPN.show) SPN.show = SPN.grp; awSet(!a.on); spnPaint(); toast(a.on && spNet() ? 'AUTO on: Bible verses the pastor says or reads go on the stream by themselves. Songs pop up.' : a.on ? 'AUTO WORDS on: songs and confirmed Bible verses go on the stream by themselves.' : 'AUTO WORDS off: SoftProjector switches nothing here. You do everything by hand.', a.on ? 'ok' : ''); }
  // messages to and from the projector PC and the MP3 PC (1.84; chat-box.js)
  if (S.onChat && window.ChatBox) {
    const chat = window.__chat = ChatBox({ me: 'live-studio', send: (...a) => S.chatSend(...a), seen: (id, n) => S.chatSeen(id, n), lang: () => (window.I18N && I18N.lang) || 'en', above: ['.sp-video-pop', '.sp-words-pop', '.wd-keep'] });
    $('.top-actions').prepend(chat.button);
    S.onChat(m => { chat.on(m.e, m.d); if (m.e === 'msg') logEvent('MESSAGE', `from ${m.d.from}: ${m.d.text}`); });
    S.chatWho().then(l => l && chat.on('who', l)).catch(() => {});
  }
  if (S.onSoftProjector) S.onSoftProjector(m => {
    SPW.at = Date.now(); SPW.host = m.host || m.from || '';
    SPW.net = m.net && +m.net.port > 0 && +m.net.port < 65536 ? { port: +m.net.port } : null;
    // (on the same computer it is heard from two addresses: the first one is kept while it is heard)
    if (m.from && (m.from === SPN.from || SPW.at - SPN.fromAt > 10000)) { SPN.from = m.from; SPN.fromAt = SPW.at; }
    const w = m.words && typeof m.words === 'object' ? m.words : null, key = w ? `${w.kind}|${w.title}` : '';
    // the words went after SoftProjector's Live Output kept them its few seconds (F4 / Shift+F4 to the translation):
    // back to the camera at once, not 3 s later
    if (w) SPW.afterLinger = false; else if (m.lingered) SPW.afterLinger = true;
    // a video playing in SoftProjector (with sound, not a looping background): its time left
    const v = m.video && typeof m.video === 'object' && !m.video.loop && +m.video.dur > 0 ? m.video : null;
    if (v) { const vk = `${v.title}|${v.dur}`; if (vk !== SPV.key) { SPV.key = vk; SPV.dismissed = false; logEvent('SOFTPROJECTOR', `video: ${v.title || 'video'} (${fmtShort(+v.dur)})`); } SPV.v = v; SPV.at = Date.now(); }
    else if (SPV.v) { SPV.gone = SPV.key; SPV.goneAt = Date.now(); SPV.v = null; }
    if (key !== SPW.key) {
      SPW.key = key; SPW.since = Date.now(); if (w) logEvent('SOFTPROJECTOR', `words on its screen: ${w.title || w.kind}`);
      // a song or a Bible passage during the service: a YouTube chapter
      if (w && (w.kind === 'song' || w.kind === 'bible') && ['opening', 'running'].includes(rt.service)) chAdd(w.kind, w.title);
    }
    SPW.words = w;
    if (!w || !w.lingering) SPN.keep = false;
    SPW.until = w && +w.left > 0 ? Date.now() + Math.min(60000, +w.left) : 0;      // (SoftProjector took them off its screens and keeps them here a little longer)
  });
  /* ================= SoftProjector's words over the network (1.77) =================
     SoftProjector Pro 3.4.2+ with “Send the words over the network” on says in its message where its words page is. We
     open it (see-through, full screen, like a translation page, but not one of the show's own pages) and lay it over the
     live picture — no video input, no shot to switch to. The Words panel has two toggles:
       AUTO            (the same as AUTO WORDS) a Bible verse the pastor said or is reading goes on by itself, and off
                       when it is cleared or has been up long enough; songs pop up and wait
       SHOW WORDS NOW  lit = words are on the stream. Press: what SoftProjector shows now goes on / comes off. It turns
                       itself off with the next song, so the next one waits again */
  const SPN_ID = 'sp-words';
  const SPN = { url: '', from: '', fromAt: 0, openAt: 0, show: '', hide: '', auto: false, verse: '', verseAt: 0, goneAt: 0, vis: false, keep: false, block: '', pend: false, grp: '', views: [],
    part: { shade: { page: SPN_ID + ':s', ids: [SPN_ID + ':s1', SPN_ID + ':s2'], css: '.sp-slot { visibility: hidden !important; }', turn: { out: 300, wait: 0, in: 300 }, cur: '' },
      words: { page: SPN_ID, ids: [SPN_ID + ':w1', SPN_ID + ':w2'], css: '.sp-lower-strip { visibility: hidden !important; }', turn: null, cur: '' } } };
  /* How the words that come over the network are shown (1.79):
       'shot'  (default) a shot of its own: the camera with the words on it (shot.spWords). The operators take it like the
               shot with SoftProjector's input before; on any other shot there are no words. Nothing else changes on the
               dashboard, and AUTO WORDS, the pop-up and “back to the camera” work with that shot.
       'over'  over any camera shot, with SHOW WORDS NOW, the Words screen … (1.77)
       'cable' never: only the video input */
  const spVia = () => { const v = spCfg().via; return v === 'cable' || v === 'over' ? v : 'shot'; };
  const spNet = () => !!SPW.net && spVia() === 'over';
  const spShot = () => !!SPW.net && spVia() === 'shot';
  const wordsShots = () => (spShot() ? show.shots.filter(x => !x.role && x.spWords) : []);
  // the words are in this shot: its picture has SoftProjector's input, or it is the shot with the words on it
  const hasWords = (sh, src) => shotHas(sh, src) || !!(sh && sh.spWords && spShot());
  // the camera with the words on it: a copy of the camera shot, at the end of the row (the keys of the others stay)
  function makeWordsShot() {
    const cam = [getShot(SV().start.cameraShot), ...show.shots].find(x => isCamShot(x, spSource()) && !x.spWords);
    if (!cam) return null;
    const c = clone(cam); c.id = uid('shot'); c.role = ''; c.spWords = true; c.labelId = ''; c.name = T(`${cam.name} + words`); c.color = '#eab308';
    show.shots.push(c); changed(); refresh('shots');
    logEvent('SHOT', `“${c.name}” made: SoftProjector's words over “${cam.name}”`);
    return c;
  }
  const spWords = () => (Date.now() - SPW.at < 6000 ? SPW.words : null);
  const spGrp = w => (w ? w.group || `${w.kind}|${w.title}` : '');
  const spnWeb = () => Object.assign(spnPic(SPN_ID, 400), { parts: spnParts() });
  function spnOpen(url) {
    SPN.url = url; SPN.openAt = Date.now();
    // two pages (1.85): the shade behind the words, and the words; each gives finished pictures, two taking turns
    SPN.part.words.turn = SPN_TURNS[spnTurn()];
    for (const p of Object.values(SPN.part)) {
      p.cur = '';
      for (const id of p.ids) {
        if (!rt.webCanvas.has(id)) rt.webCanvas.set(id, el('canvas', { width: 480, height: 270 }));
        rt.webBuf.delete(id); engine.setRawSource(id); engine.setWeb(spnPic(id, 400), false);
      }
      rt.webStatus.delete(p.page);
      S.webOpen(p.page, { url, width: 1920, height: 1080, fps: 60, zoom: 1, transparent: true, still: p.ids, turn: p.turn, css: p.css });
    }
    engine.setWeb(spnWeb(), false);
  }
  /* from one verse to the next (1.85; Settings → SoftProjector Pro): never an empty moment in between.
       glide     the old words go up a line and fade while the new ones come up into their place
       dissolve  one melts into the other where they are */
  const SPN_TURNS = { glide: { out: 450, wait: 40, in: 420, up: 0.065, move: 550, off: 300 }, dissolve: { out: 500, wait: 0, in: 500, off: 300 } };
  const spnTurn = () => (spCfg().turn === 'dissolve' ? 'dissolve' : 'glide');
  const spnPic = (id, fadeMs, waitMs) => ({ id, name: 'SoftProjector words', rect: [0, 0, 1, 1], opacity: 1, key: {}, fadeMs, waitMs: waitMs || 0, air: SPN.vis });
  const spnParts = () => [SPN.part.shade.cur, SPN.part.words.cur].filter(Boolean);
  const spnStatus = () => { const a = Object.values(SPN.part).map(p => rt.webStatus.get(p.page)); return a.find(s => s && !s.ok) || (a.every(Boolean) ? a[0] : undefined); };
  // on the stream or off it: the pictures that are up now
  function spnVis(vis) { SPN.vis = vis; engine.setWeb(spnWeb(), vis); for (const p of Object.values(SPN.part)) for (const id of p.ids) engine.setWeb(spnPic(id, 400), vis && id === p.cur); }
  // the next verse: main.js does it in the native engine; here the same for this window's own picture
  if (S.onWebStill) S.onWebStill(m => {
    const p = Object.values(SPN.part).find(x => x.page === m.id); if (!p || !SPN.url) return;
    if (p.cur) engine.setWeb(spnPic(p.cur, m.out), false, m.up ? [0, -m.up, m.move] : null);
    p.cur = m.to;
    if (m.to) engine.setWeb(spnPic(m.to, m.in, SPN.vis ? m.waitMs : 0), SPN.vis, m.up ? [m.up, 0, m.move] : null);
    engine.setWeb(spnWeb(), SPN.vis);
  });
  function spnClose() { engine.wordsLayer = ''; if (!SPN.url) return; SPN.url = ''; SPN.vis = false; engine.removeWeb(SPN_ID); for (const p of Object.values(SPN.part)) { p.cur = ''; S.webClose(p.page); p.ids.forEach(closeWeb); } }
  /* What the words must not cover: while one of these is on the stream they wait, and come (back) by themselves when it is
     gone — a slide, video or picture shot (e.g. the donation slide before a song), the ticker, a name or title at the
     bottom, a picture over the bottom of the image. '' = nothing in the way */
  const labelInWay = L => { const d = L && L.data; if (!d || !(L.target > 0 || L.alpha > 0.08)) return false; const D = window.LiveEngine.labelDesign(d); return !/^t/.test(D.position || ''); };
  function spnBlock(prog, src) {
    if (engine.isBlack) return 'black';
    if (shotHas(prog, src)) return 'cable';                       // its video input is on air: the words are in that picture already
    if (!isCamShot(prog, src) && !(prog && prog.spWords && spShot())) return 'slide';
    if (rt.tkOn || engine.tickerOn()) return 'ticker';
    for (const p2 of show.pics) if (engine.webVisible(p2.id)) {
      const q = picRect(p2), ox = Math.min(q[0] + q[2], 0.96) - Math.max(q[0], 0.04), oy = Math.min(q[1] + q[3], 0.96) - Math.max(q[1], 0.7);
      if (ox > 0 && oy > 0 && ox * oy > 0.2 * 0.92 * 0.26) return 'picture';      // (a logo in a corner is not in the way)
    }
    for (const L of engine.labels.values()) if (labelInWay(L)) return 'name';
    return '';
  }
  // SHOW WORDS NOW takes a name or title that is in the way off
  function spnNamesOff() {
    if (rt.speakerId && engine.labelVisible(SPK)) hideSpeaker();
    for (const L of show.labels) if (engine.labelVisible(L.id) && labelInWay(engine.labels.get(L.id))) setLabelVisible(L.id, false);
  }
  // a shot of its own: the words are on the stream while that shot is, unless something at the bottom is in the way
  function spnShotTick() {
    if (!spCfg().made && show.shots.length) { spCfg().made = true; if (!wordsShots().length) { const c = makeWordsShot(); if (c) toast(T('New shot at the end of the row:') + ` “${c.name}”. ` + T('Take it when SoftProjector’s words should be on the stream.'), 'ok'); } }
    const url = `http://${SPN.from}:${SPW.net.port}/words`, st = spnStatus(), now = Date.now();
    if (!wordsShots().length) return spnClose();
    if (url !== SPN.url || (st && !st.ok && now - SPN.openAt > 6000 && now - SPW.at < 6000)) spnOpen(url);
    const prog = getShot(engine.trans ? engine.trans.to : engine.programId), on = !!(prog && prog.spWords);
    engine.wordsLayer = SPN_ID;
    SPN.block = on ? spnBlock(prog, spSource()) : '';
    const vis = on && !SPN.block;
    if (vis !== SPN.vis) spnVis(vis);
  }
  function spnTick() {
    if (spShot()) return spnShotTick();
    if (!spNet()) { spnClose(); return; }
    const now = Date.now(), url = `http://${SPN.from}:${SPW.net.port}/words`, st = spnStatus();
    if (url !== SPN.url) spnOpen(url);
    else if (st && !st.ok && now - SPN.openAt > 6000 && now - SPW.at < 6000) spnOpen(url);      // did not load: again while SoftProjector is heard
    const a = spAuto(), w = spWords(), grp = spGrp(w), src = spSource(), prog = getShot(engine.trans ? engine.trans.to : engine.programId);
    if (w) {
      SPN.goneAt = 0;
      if (SPN.grp !== grp) {                         // another song / chapter: what was chosen for the one before is over
        if (SPN.show && SPN.show !== grp) SPN.show = '';
        SPN.hide = ''; SPN.auto = false; SPN.grp = grp;      // (a verse of another chapter has to be heard again)
      }
      const verse = w.kind === 'bible' ? `${w.title}|${w.text}` : '';
      if (verse !== SPN.verse) { if (SPN.over) SPN.auto = false; SPN.verse = verse; SPN.verseAt = 0; }
      if (!verse) SPN.auto = false;
      else if (a.on && a.bible && w.confirmed && !SPN.auto && SPN.hide !== grp) { SPN.auto = true; logEvent('WORDS', `${w.title} on by itself (the pastor ${w.how === 'read' ? 'is reading it' : 'said it'})`); }
    } else {
      if (!SPN.goneAt) SPN.goneAt = now;
      // cleared, or a blank slide between two verses of a song: over after 3 s (cleared in SoftProjector: at once)
      if (now - SPN.goneAt >= (SPW.afterLinger ? 300 : 3000)) { SPN.show = ''; SPN.hide = ''; SPN.auto = false; SPN.grp = ''; SPN.verse = ''; }
    }
    // a verse that went on by itself comes off again when it has been up long enough (operators forget Esc)
    const max = a.verseMax != null ? +a.verseMax : 60, over = !!(SPN.auto && max > 0 && SPN.verseAt && now - SPN.verseAt > max * 1000);
    const block = SPN.block = spnBlock(prog, src);
    const wantsMan = !!(SPN.show && (!w || SPN.show === grp)), wantsAuto = !!(SPN.auto && a.on && !over && SPN.hide !== (grp || SPN.grp) && rt.service !== 'opening' && rt.service !== 'closing');
    const vis = !block && (wantsMan || wantsAuto);
    SPN.pend = !!(w && block && (wantsMan || wantsAuto));      // chosen, waits until the way is free
    if (vis && w && !SPN.verseAt) SPN.verseAt = now;
    if (vis !== SPN.vis) {
      spnVis(vis);
      if (over && !vis) logEvent('WORDS', `${(w && w.title) || 'verse'} off by itself after ${max} s`);
    }
    SPN.over = over;
  }
  function spnShow(on) {
    const w = spWords(), grp = spGrp(w);
    if (on) {
      if (!w) return toast('SoftProjector shows no words right now.');
      SPN.show = grp; SPN.grp = grp; SPN.hide = ''; spnNamesOff();
      const b = spnBlock(getShot(engine.trans ? engine.trans.to : engine.programId), spSource());
      if (b === 'slide' || b === 'cable') toast('The words go on by themselves when a camera is live.', 'ok'); else if (b === 'ticker' || b === 'picture') toast('The words go on by themselves when the ticker or picture is gone.', 'ok');
    } else { SPN.show = ''; SPN.auto = false; SPN.hide = grp || SPN.grp; }
    logEvent('WORDS', `${on ? 'on' : 'off'} by hand${w ? `: ${w.title || w.kind}` : ''}`);
    spnTick(); spnPaint();
  }
  // (with a shot of its own the key or MIDI button takes that shot, and the camera again)
  const spnShotToggle = () => { const p2 = getShot(engine.trans ? engine.trans.to : engine.programId), s2 = wordsShots()[0]; if (p2 && p2.spWords) { const b = [SPA.from, SPA.lastCam, SV().start.cameraShot].find(id => isCamShot(getShot(id), spSource())); if (b) takeShot(b, 'auto'); } else if (s2) takeShot(s2.id, 'auto'); };
  const spnToggle = () => { if (spShot()) return spnShotToggle(); if (!spNet()) return toast('The words do not come over the network yet: in SoftProjector, Settings → Live Studio → “Send the words over the network”.', 'warn'); spnShow(!(SPN.vis || (SPN.show && SPN.show === spGrp(spWords())))); };
  // the panel
  RENDER.words = body => {
    body.innerHTML = '';
    const n = {
      cv: el('canvas', { width: 480, height: 270 }), tag: el('div', { class: 'wd-tag' }), title: el('b', { translate: 'no' }), sub: el('span'), warn: el('div', { class: 'wd-warn hidden' }),
      auto: el('button', { class: 'btn wd-btn', onclick: awToggle, title: 'AUTO: a Bible verse goes on the stream by itself when the pastor says or reads it, and comes off by itself. Songs pop up and wait for you.' }, el('span', { class: 'wd-led' }), 'AUTO'),
      now: el('button', { class: 'btn wd-btn', onclick: spnToggle, title: 'What SoftProjector shows now goes on the stream — press again to take it off. Lit = words are on the stream.' }, el('span', { class: 'wd-led' }), 'SHOW WORDS NOW')
    };
    n.pv = el('div', { class: 'wd-pv' }, n.cv, n.tag);
    SPN.views.push(n);
    put(body, n.root = el('div', { class: 'wd' }, n.pv, el('div', { class: 'wd-side' }, n.auto, n.now, el('div', { class: 'wd-now' }, n.title, n.sub), n.warn)));
    spnPaint();
  };
  // the third screen, left of Preview: the live picture with the words on it — also while they are not on the stream
  function wordsMonitor() {
    if (wdCfg().view !== 'screen' || !spNet()) return null;
    const n = { third: true, cv: el('canvas', { width: 640, height: 360 }), tag: el('div', { class: 'wd-tag' }), title: el('span', { class: 'name', translate: 'no' }), sub: el('span', { class: 'wm-sub' }) };
    n.pv = el('div', { class: 'screen', title: 'SoftProjector’s words over the live picture. Double-click = on the stream / off (the same as SHOW WORDS NOW)', ondblclick: spnToggle }, n.cv, n.tag);
    n.root = el('div', { class: 'monitor words' }, n.pv, el('div', { class: 'monitor-label' }, el('span', { class: 'ldot amber' }), el('span', { class: 'tagtxt' }, 'Words'), n.title, n.sub));
    SPN.views.push(n);
    return n.root;
  }
  function spnPaint() {
    SPN.views = SPN.views.filter(n => n.pv.isConnected || Date.now() - (n.made || (n.made = Date.now())) < 1000);
    for (const n of SPN.views) if (n.pv.isConnected) try { spnPaint1(n); } catch (e) { /* */ }
  }
  function spnPaint1(n) {
    const w = spWords(), net = spNet(), heard = Date.now() - SPW.at < 6000, st = spnStatus();
    const set = (e, t) => { if (e.textContent !== t) e.textContent = t; };
    n.pv.className = (n.third ? 'screen ' : 'wd-pv ') + (SPN.vis && w ? 'live' : w ? 'wait' : '');
    set(n.tag, T(SPN.vis && w ? 'ON THE STREAM' : w ? 'NOT ON THE STREAM' : 'NO WORDS'));
    if (n.auto) { n.auto.classList.toggle('on', !!spAuto().on); n.now.classList.toggle('on', !!SPN.vis); n.now.disabled = !net; }
    set(n.title, w ? `${w.kind === 'bible' ? '📖' : '🎵'} ${w.title || w.text || ''}` : '');
    set(n.sub, T(!w ? (spAuto().on ? 'Verses go on by themselves. Songs wait for you.' : 'AUTO is off: everything by hand.')
      : SPN.vis ? (SPN.show ? 'You put it on.' : 'Went on by itself.')
      : SPN.pend ? (SPN.block === 'name' ? 'Goes on when the name is gone.' : SPN.block === 'slide' || SPN.block === 'cable' ? 'Goes on when a camera is live.' : 'Goes on when the way is free.')
      : w.kind !== 'bible' ? 'The projector is showing it. It waits for you.'
      : SPN.over ? 'Came off by itself: it was up long enough.'
      : SPN.hide ? 'You took it off.'
      : !spAuto().on ? 'AUTO is off: everything by hand.' : w.confirmed ? 'Waits for a camera shot.' : 'Waits until the pastor says or reads it.'));
    const why = !heard ? 'SoftProjector Pro is not heard on the network.' : !net ? (spCfg().via === 'cable' ? 'The words come over the video input (Settings → SoftProjector Pro).' : 'In SoftProjector: Settings → Live Studio → “Send the words over the network”.') : st && !st.ok && !/^Loading/.test(st.text) ? 'The words page does not open: allow SoftProjector Pro in Windows Firewall on the projector computer.' : '';
    if (n.warn) { set(n.warn, T(why)); n.warn.classList.toggle('hidden', !why); } else if (why) set(n.sub, T(why));
    // the live picture with the words on it — also while they are not on the stream
    // (in an animation frame, right after the engine drew: between two frames the picture is gone from the graphics card)
    if (n.raf) return;
    n.raf = requestAnimationFrame(() => {
      n.raf = 0;
      const g = n.cv.getContext('2d');
      try { g.drawImage(engine.canvas, 0, 0, n.cv.width, n.cv.height); if (spNet() && spWords() && !SPN.vis) for (const id of spnParts()) { const c = rt.webCanvas.get(id); if (c && c.width) g.drawImage(c, 0, 0, n.cv.width, n.cv.height); } } catch (e) { /* not drawn yet */ }
    });
  }
  setInterval(() => { try { spnTick(); } catch (e) { /* */ } }, 200);
  setInterval(() => { try { spnPaint(); } catch (e) { /* */ } }, 100);
  /* the Words window: a small window floating over the dashboard (the layout is not touched). Drag it by its title, pull
     its corner for the size, – makes it a small bar, ⧉ puts it in a window of its own (another monitor). It flashes while
     SoftProjector shows words that are not on the stream. (Whoever wants it in the layout: Arrange → add panel “Words”.) */
  // where the words are seen before they go on: 'preview' = in Preview, while they wait (default) · 'screen' = a third
  // screen beside Preview and Live · 'window' = the small window · 'off'
  const WD_DEF = { view: 'preview', x: null, y: null, w: 430, small: false };
  function wdCfg() { const c = settings.ui.wordsBox || (settings.ui.wordsBox = {}); for (const k in WD_DEF) if (c[k] === undefined) c[k] = WD_DEF[k]; return c; }
  const wdSave = debounce(() => saveSettings(), 400);
  let wdBox = null;
  function wdPlace() {
    if (!wdBox) return;
    const c = wdCfg(), W = window.innerWidth, H = window.innerHeight, r = wdBox.getBoundingClientRect();
    const x = c.x == null ? 16 : c.x * W, y = c.y == null ? H - r.height - 16 : c.y * H;      // (kept as a part of the screen: another monitor size)
    wdBox.style.left = Math.round(Math.max(0, Math.min(W - Math.min(r.width, W), x))) + 'px';
    wdBox.style.top = Math.round(Math.max(0, Math.min(H - Math.min(r.height, H), y))) + 'px';
  }
  function wdMake() {
    const c = wdCfg(), body = el('div', { class: 'wdw-body' }), st = el('span', { class: 'wdw-st' });
    const bar = el('div', { class: 'wdw-bar', title: 'Drag to move' }, el('b', null, 'Words'), st, el('span', { class: 'grow' }),
      el('button', { class: 'btn small ghost', title: 'Open in a window of its own — for another monitor', onclick: () => popOut('words') }, '⧉'),
      el('button', { class: 'btn small ghost', title: 'Small / big', onclick: () => { c.small = !c.small; wdBox.classList.toggle('small', c.small); wdPlace(); wdSave(); } }, '–'));
    wdBox = el('div', { class: 'wdw' + (c.small ? ' small' : ''), id: 'wordsWin' }, bar, body);
    wdBox.style.width = c.w + 'px'; wdBox.__st = st;
    bar.addEventListener('pointerdown', e => {
      if (e.target.closest('button')) return;
      const r = wdBox.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top;
      bar.setPointerCapture(e.pointerId);
      const mv = ev => { c.x = (ev.clientX - dx) / window.innerWidth; c.y = (ev.clientY - dy) / window.innerHeight; wdPlace(); };
      const up = () => {
        bar.removeEventListener('pointermove', mv); bar.removeEventListener('pointerup', up);
        const q = wdBox.getBoundingClientRect(); if (c.x != null) { c.x = q.left / window.innerWidth; c.y = q.top / window.innerHeight; wdSave(); }
      };
      bar.addEventListener('pointermove', mv); bar.addEventListener('pointerup', up);
    });
    document.body.append(wdBox);
    RENDER.words(body);
    new ResizeObserver(() => { if (!wdBox || c.small) return; const w = Math.round(wdBox.getBoundingClientRect().width); if (w >= 260 && Math.abs(w - c.w) > 2) { c.w = w; wdSave(); } }).observe(wdBox);
    wdPlace();
  }
  /* the words wait in Preview, over the live shot, like a title cued there: TAKE or SHOW WORDS NOW puts them on. They come
     into Preview by themselves (AUTO on, a camera shot live), but never over something the operator put there: a shot
     picked by hand stays until it is taken (or a minute has gone by), a cued title / person / ticker stays too. */
  function armWords(on) {
    if (!!rt.armedWords === !!on) return;
    rt.armedWords = !!on;
    if (on) { engine.setPreviewLabel(null); engine.setPreviewCue({ webId: SPN_ID }); } else if (!rt.armedGfx && !rt.armedTk) engine.setPreviewCue(null);
    const tb = document.querySelector('.take-btn'); if (tb) tb.classList.toggle('armed', !!(rt.armedSpk || rt.armedGfx || rt.armedTk || rt.armedWords));
    renderTally();
  }
  function wordsToPreview() {
    const w = spWords(), src = spSource();
    return !!(wdCfg().view === 'preview' && spNet() && spAuto().on && w && !SPN.vis && SPW.dismissed !== SPW.key && SPN.hide !== spGrp(w) && !SPN.over && !SPN.show && !SPN.auto && !SPN.block
      && !rt.armedSpk && !rt.armedGfx && !rt.armedTk && !rt.tkOn && !engine.isBlack && !engine.trans
      && isCamShot(getShot(engine.programId), src) && Date.now() - (rt.pvPickAt || 0) > (rt.previewId === engine.programId ? 0 : 60000) && Date.now() - (rt.pvTookAt || 0) > 3000);
  }
  /* While SHOW WORDS NOW flashes, Preview always has the words (1.85.1; before, only its edge flashed when a shot had been
     picked a moment ago or a name was cued). 'on' = over the camera picked for Preview, and TAKE takes that shot with the
     words; 'up' = higher, only to see them: a name, title, slide … is waiting there and TAKE is for that */
  function wordsOverPreview() {
    if (rt.armedWords || wdCfg().view !== 'preview' || !spnWaiting()) return '';
    if (rt.armedSpk || rt.armedGfx || rt.armedTk || !isCamShot(getShot(rt.previewId), spSource())) return 'up';
    return 'on';
  }
  // words are up and wait for the operator (not taken off by hand, not “Not now”, not a verse that had its time)
  function spnWaiting() {
    const w = spWords();
    return !!(spNet() && spAuto().on && w && !SPN.vis && Date.now() - SPW.since > 2500 && SPW.dismissed !== SPW.key && SPN.hide !== spGrp(w) && !SPN.over
      && !SPN.show && !SPN.auto && (!SPN.block || SPN.block === 'name'));      // (a slide, the ticker … is on: shown on purpose, no flashing)
  }
  // the words are off SoftProjector's screens and stay here some seconds longer (SoftProjector 3.5.1: Esc on a verse): a
  // line on SHOW WORDS NOW runs down to show how long
  const wdLeft = () => (SPN.vis && spWords() && SPW.until && !SPN.keep ? Math.max(0, SPW.until - Date.now()) : 0);
  // … and a small pop-up with KEEP: SoftProjector is told and keeps sending them, until SHOW WORDS NOW is pressed, a second
  // Esc there, or new words
  let wdKeepBox = null;
  function wdKeepTick() {
    if (!wdLeft()) { if (wdKeepBox) { wdKeepBox.remove(); wdKeepBox = null; } return; }
    if (!wdKeepBox) {
      const bar = el('div', { class: 'wd-keep-line' });
      wdKeepBox = el('div', { class: 'wd-keep' }, el('div', { class: 'wd-keep-t' }, 'The words are about to go off the stream'), bar,
        el('button', { class: 'btn primary', onclick: wdKeep }, 'KEEP THE WORDS ON'));
      wdKeepBox.__bar = bar; popHost().append(wdKeepBox); wdLeave(bar);
    }
    wdKeepBox.style.bottom = (SPV.box ? 16 + SPV.box.offsetHeight + 10 : 16) + 'px';
  }
  function wdKeep() {
    const w = spWords(), grp = spGrp(w); if (!w) return;
    SPN.keep = true; SPN.show = grp; SPN.grp = grp; SPN.hide = '';
    logEvent('WORDS', `kept on by hand: ${w.title || w.kind}`);
    svcTell(); wdTick();
  }
  function wdLeave(b) {
    if (!b) return;
    const ms = wdLeft();
    if (ms <= 0) { if (b.__leave) { b.__leave.remove(); b.__leave = null; } return; }
    if (b.__leave && b.__leave.isConnected) return;
    const l = b.__leave = el('i', { class: 'wd-leave' }); b.append(l);
    l.animate([{ transform: 'scaleX(1)' }, { transform: 'scaleX(0)' }], { duration: ms, fill: 'forwards', easing: 'linear' });
  }
  function wdTick() {
    const apart = POP.has('words') || curLayout().some(p => p.id === 'words' && !p.hidden), view = wdCfg().view, want = view === 'window' && spNet() && !apart;
    // the third screen comes or goes (the rest of the Video panel stays as it is)
    const third = view === 'screen' && spNet(); if (rt.bodies && rt.bodies.monitors && third !== !!document.querySelector('.monitor.words')) refresh('monitors');
    if (want && !wdBox) wdMake(); else if (!want && wdBox) { wdBox.remove(); wdBox = null; }
    armWords(wordsToPreview());
    const mp = document.querySelector('.monitor.preview'), inPv = view === 'preview' && spnWaiting();
    const over = wordsOverPreview(); if (over !== (rt.wordsOver || '')) { rt.wordsOver = over; engine.wordsOver = over ? { id: SPN_ID, up: over === 'up' ? 0.3 : 0 } : null; renderTally(); }
    if (mp) { mp.classList.toggle('flash', inPv); mp.classList.toggle('words-in', !!(rt.armedWords || over)); }
    // the two buttons under Preview are there while the words come over the network
    if (rt.bodies && rt.bodies.monitors && spNet() !== !!$('#swBtn')) refresh('monitors');
    const flash = spnWaiting(); for (const n of SPN.views) n.root.classList.toggle('flash', flash);
    const sb = $('#swBtn'); if (sb) { sb.classList.toggle('flash', flash); sb.classList.toggle('on', !!SPN.vis); sb.classList.toggle('pend', !!SPN.pend); if (!SPN.pend) sb.style.minWidth = ''; else if (!sb.style.minWidth) sb.style.minWidth = sb.offsetWidth + 'px'; setText(sb, SPN.pend ? 'WORDS WAIT…' : 'SHOW WORDS NOW'); wdLeave(sb); }
    for (const n of SPN.views) wdLeave(n.now);
    wdKeepTick();
    if (wdBox) {
      wdBox.classList.toggle('flash', flash); wdBox.classList.toggle('live', !!(SPN.vis && spWords()));
      const t = T(SPN.vis && spWords() ? 'ON THE STREAM' : spWords() ? 'NOT ON THE STREAM' : ''); if (wdBox.__st.textContent !== t) wdBox.__st.textContent = t;
    }
  }
  window.addEventListener('resize', () => { try { wdPlace(); } catch (e) { /* */ } });
  setInterval(() => { try { wdTick(); } catch (e) { /* */ } }, 250);

  // SoftProjector's video on the stream: when it ends, fade back to the camera that was on before
  function spVideoTick() {
    const c = spCfg(), src = spSource(), now = Date.now();
    const progId = engine.trans ? engine.trans.to : engine.programId, prog = getShot(progId);
    const left = spVideoLeft(), onAir = shotHas(prog, src) && !engine.isBlack;
    let ended = '';
    if (SPV.v && left != null && left <= 0.35 && !SPV.v.paused) ended = SPV.key;              // its last moment
    else if (!SPV.v && SPV.gone && now - SPV.goneAt < 3000) ended = SPV.gone;                  // stopped / finished
    if (ended && !spAuto().on) SPV.done = ended;   // (AUTO WORDS off: by hand — also not later, when it is turned on)
    if (!ended || SPV.done === ended || c.videoBack === false || !onAir || engine.trans) return;
    const w = now - SPW.at < 6000 ? SPW.words : null;
    if (w && (w.kind === 'song' || w.kind === 'bible')) return;               // the words come next: stay
    SPV.done = ended;
    const back = [SPA.from, SPA.lastCam, SV().start.cameraShot].find(id => id && isCamShot(getShot(id), src));
    if (!back) return;
    SPA.to = ''; SPA.goneAt = 0;
    logEvent('SOFTPROJECTOR', `video ended → fade to ${getShot(back).name}`);
    autoTake(back);
  }
  function spVideoBox() {
    const c = spCfg(), left = spVideoLeft(), v = SPV.v;
    // (AUTO WORDS off: the time is still shown, 1.84 — nothing is switched)
    const auto = spAuto().on;
    if (c.videoPop === false || left == null || !v || SPV.dismissed || (left <= 0.3 && !v.paused)) { if (SPV.box) { SPV.box.remove(); SPV.box = null; } if (SPW.box) SPW.box.style.bottom = '16px'; return; }
    const src = spSource(), progId = engine.trans ? engine.trans.to : engine.programId, onAir = shotHas(getShot(progId), src) && !engine.isBlack;
    const shot = src ? (show.shots.find(x => !x.role && x.main.source === src) || show.shots.find(x => !x.role && shotHas(x, src))) : null;
    const back = [SPA.from, SPA.lastCam, SV().start.cameraShot].find(id => id && isCamShot(getShot(id), src));
    const sig = `${SPV.key}|${auto}|${onAir}|${shot ? shot.id : ''}|${back || ''}|${c.videoBack !== false}`;
    if (!SPV.box || SPV.box.__sig !== sig) {
      if (SPV.box) SPV.box.remove();
      // small and calm: the name, the time left, a line that runs down, and one quiet line of where it is seen
      SPV.box = el('div', { class: 'sp-video-pop' },
        el('div', { class: 'svp-top' },
          el('span', { class: 'svp-name', translate: 'no', title: v.title || '' }, v.title || T('Video')),
          el('button', { class: 'svp-x', title: 'Hide until the next video', onclick: () => { SPV.dismissed = true; spVideoBox(); } }, '✕')),
        el('div', { class: 'svp-time' }, el('b', { class: 'sp-vleft', translate: 'no' }, ''), el('span', { class: 'sp-vnote' }, '')),
        el('div', { class: 'svp-bar' }, el('i')),
        el('div', { class: 'svp-foot' + (onAir ? ' on' : '') }, el('span', { class: 'svp-st' }, onAir ? (auto && c.videoBack !== false && back ? `On stream · then ${getShot(back).name}` : 'On stream') : 'Not on stream'),
          !onAir && shot ? el('button', { class: 'btn small primary', title: `Show it: take “${shot.name}”`, onclick: () => takeShot(shot.id, 'auto', show.transition.ms || 0) }, 'Put on stream') : null));
      SPV.box.__sig = sig;
    }
    if (SPV.box.parentNode !== popHost()) popHost().append(SPV.box);
    const t = SPV.box.querySelector('.sp-vleft'), n = SPV.box.querySelector('.sp-vnote');
    setText(t, fmtShort(Math.ceil(left)));
    const nt = T(v.paused ? 'paused' : 'left'); if (n.textContent !== nt) n.textContent = nt;
    SPV.box.classList.toggle('soon', !v.paused && left <= 30); SPV.box.classList.toggle('end', !v.paused && left <= 10); SPV.box.classList.toggle('paused', !!v.paused);
    SPV.box.querySelector('.svp-bar i').style.width = `${clamp(+v.dur > 0 ? left / v.dur * 100 : 0, 0, 100)}%`;
    // the words reminder moves up while the countdown is there
    if (SPW.box) SPW.box.style.bottom = (16 + SPV.box.offsetHeight + 10) + 'px';
  }
  setInterval(() => {
    try { spVideoTick(); } catch (e) { /* */ }
    try { spVideoBox(); } catch (e) { /* */ }
  }, 250);
  setInterval(() => {
    try { spAutoTick(); } catch (e) { /* */ }
    const c = spCfg(), now = Date.now();
    const progNow = getShot(engine.trans ? engine.trans.to : engine.programId);
    // a slide, video or picture on air, or the ticker (offering script): shown on purpose — no reminder
    const onPurpose = !rt.tkOn && !engine.tickerOn() && (isCamShot(progNow, spSource()) || !progNow);
    const grpNow = SPW.words ? (SPW.words.group || `${SPW.words.kind}|${SPW.words.title}`) : '';
    // (nor when the operator took the camera back from the words by hand: kept until the next song / chapter)
    const want = spAuto().on && c.popup !== false && now - SPW.at < 6000 && SPW.words && (rt.live || rt.rec) && now - SPW.since > 2500 && SPW.dismissed !== SPW.key && spOnStream() !== true && onPurpose && SPA.off !== grpNow && !(spNet() && (SPN.hide === grpNow || SPN.over || SPN.show || SPN.auto || SPN.block === 'picture'));
    if (!want) { if (SPW.box) { SPW.box.remove(); SPW.box = null; } return; }
    const src = spSource(), shot = spShot() ? wordsShots()[0] : src ? (show.shots.find(x => !x.role && x.main.source === src) || show.shots.find(x => !x.role && shotHas(x, src))) : null;
    const net = spNet(), sig = net + SPW.key + '|' + (shot ? shot.id : '') + '|' + !!src + '|' + !!(SPW.words && SPW.words.confirmed);
    if (SPW.box && SPW.box.__sig === sig) { if (SPW.box.parentNode !== popHost()) popHost().append(SPW.box); return; }
    if (SPW.box) SPW.box.remove();
    const w = SPW.words;
    SPW.box = el('div', { class: 'sp-words-pop', style: 'position:fixed;right:16px;bottom:16px;z-index:9000;background:#1f1a0e;box-shadow:0 10px 40px rgba(0,0,0,.65)' },
      el('div', { class: 'swp-head' }, w.kind === 'bible' ? '📖 SoftProjector is showing a Bible verse — not on the stream' : '🎵 SoftProjector is showing words — not on the stream'),
      el('div', { class: 'swp-text' }, w.title ? el('b', null, w.title) : null, w.text || ''),
      w.kind === 'bible' && spAuto().on && spAuto().bible && !w.confirmed ? el('div', { class: 'swp-why' }, 'Not switched by itself: the listener has not heard the pastor say or read this verse.') : null,
      el('div', { class: 'row', style: 'gap:8px' },
        net ? el('button', { class: 'btn primary', onclick: () => { spnShow(true); SPW.box && SPW.box.remove(); SPW.box = null; } }, 'SHOW WORDS NOW')
        : shot ? el('button', { class: 'btn primary', onclick: () => { takeShot(shot.id, 'auto'); SPW.box && SPW.box.remove(); SPW.box = null; } }, `Show them: take “${shot.name}”`)
          : spShot() ? el('button', { class: 'btn primary', onclick: () => { const c2 = makeWordsShot(); if (c2) takeShot(c2.id, 'auto'); } }, 'Make the shot with the words and take it')
          : el('button', { class: 'btn', onclick: () => openSettings('softprojector') }, src ? 'No shot has SoftProjector’s input — make one' : 'Choose SoftProjector’s input…'),
        el('button', { class: 'btn', onclick: () => { SPW.dismissed = SPW.key; SPW.box && SPW.box.remove(); SPW.box = null; } }, 'Not now')));
    SPW.box.__sig = sig;
    popHost().append(SPW.box);
  }, 500);

  /* ================= schedule: START SERVICE by itself at the set times =================
     Each service: name, days of the week, time. With "video ends on time" the opening video's length is taken off, so the
     camera is on screen exactly at the service time (10:00 → START SERVICE at 9:58:42 for a 1:18 video). If START SERVICE
     also goes live, the stream is started 30 s earlier with the holding screen, so the video starts on the second.
     10 s before, a countdown with Cancel; "Cancel today" and "+5 min" per service; the computer is kept awake. */
  const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const PRE_LIVE = 30;
  function sched() {
    const s = SV();
    if (!s.schedule) s.schedule = { on: false, videoEnds: true, items: [
      { id: uid('svc'), name: 'Утреннее', days: [0], time: '10:00', on: true },
      { id: uid('svc'), name: 'Вечернее', days: [0], time: '17:00', on: true }] };
    if (!s.schedule.skip) s.schedule.skip = {};
    return s.schedule;
  }
  const dayKey = d => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
  // the opening video's length (s), if START SERVICE plays one
  function openVideoSecs() {
    const st = SV().start, f = st.videoId && rt.files.get(st.videoId);
    return f && f.ok && isFinite(f.duration) && f.duration > 0 ? f.duration : 0;
  }
  // the next time this service happens (Date of the service itself, e.g. 10:00), skipping a cancelled day
  function nextOccurrence(it, from = new Date()) {
    const [h, m] = String(it.time || '10:00').split(':').map(n => parseInt(n, 10) || 0);
    for (let add = 0; add <= 7; add++) {
      const d = new Date(from.getFullYear(), from.getMonth(), from.getDate() + add, h, m, 0, 0);
      if (!(it.days || []).includes(d.getDay())) continue;
      if (sched().skip[it.id] === dayKey(d)) continue;
      const startAt = d.getTime() - leadSecs() * 1000 + (rt.schedPostpone[it.id + '@' + dayKey(d)] || 0);
      if (startAt + 1000 < from.getTime() && rt.schedDone.has(it.id + '@' + dayKey(d))) continue;
      if (startAt + 60000 < from.getTime()) continue;   // over a minute late: that one has passed
      return { at: d, startAt, key: it.id + '@' + dayKey(d) };
    }
    return null;
  }
  const leadSecs = () => sched().videoEnds ? openVideoSecs() : 0;
  rt.schedPostpone = {}; rt.schedDone = new Set();
  function nextService() {
    const S = sched(); if (!S.on) return null;
    let best = null;
    for (const it of S.items) { if (!it.on) continue; const o = nextOccurrence(it); if (o && (!best || o.startAt < best.o.startAt)) best = { it, o }; }
    return best;
  }
  const fmtLong = s => { s = Math.max(0, Math.ceil(s)); const d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60), x = s % 60; return d ? `${d} ${T('d')} ${h} ${T('h')}` : h ? `${h}:${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}` : `${m}:${String(x).padStart(2, '0')}`; };
  const hhmmss = t => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
  function schedBox() {
    const S = sched();
    const box = el('div', { class: 'sched', id: 'schedBox' });
    const head = el('div', { class: 'sched-head' },
      el('b', null, 'SCHEDULE'),
      el('label', { class: 'sched-auto', title: 'START SERVICE by itself at these times' }, (() => { const c = el('input', { type: 'checkbox' }); c.checked = !!S.on; c.onchange = () => { S.on = c.checked; changed(); keepAwake(); logEvent('SERVICE', `automatic start ${S.on ? 'on' : 'off'}`); refresh('media'); }; return c; })(), el('span', null, 'Automatic start')),
      el('span', { class: 'grow' }),
      el('button', { class: 'btn small', onclick: openSchedEdit }, '⚙ Schedule…'));
    box.append(head);
    const nx = nextService();
    for (const it of S.items) {
      const o = it.on && S.on ? nextOccurrence(it) : null;
      const isNext = nx && nx.it === it;
      const days = (it.days || []).slice().sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map(d => T(DAYS[d])).join(', ');
      const row = el('div', { class: 'sched-row' + (isNext ? ' next' : '') + (it.on ? '' : ' off'), dataset: { sched: it.id } },
        el('span', { class: 'sched-name' }, it.name || '—'),
        el('span', { class: 'sched-when' }, `${days} ${it.time}`),
        el('span', { class: 'sched-left', dataset: { left: it.id } }, ''),
        el('span', { class: 'grow' }),
        o ? el('button', { class: 'btn small', title: 'Start 5 minutes later', onclick: () => { rt.schedPostpone[o.key] = (rt.schedPostpone[o.key] || 0) + 300000; logEvent('SERVICE', `“${it.name}” postponed 5 min`); refresh('media'); } }, '+5 min') : null,
        o ? el('button', { class: 'btn small', title: 'No automatic start for this service today (or on its next day)', onclick: () => { S.skip[it.id] = dayKey(o.at); changed(); logEvent('SERVICE', `“${it.name}” automatic start cancelled for ${dayKey(o.at)}`); refresh('media'); } }, 'Cancel') : null,
        !o && S.skip[it.id] ? el('button', { class: 'btn small', onclick: () => { delete S.skip[it.id]; changed(); refresh('media'); } }, 'Restore') : null);
      box.append(row);
    }
    if (!S.items.length) box.append(el('div', { class: 'muted', style: 'font-size:.85em' }, 'No services yet: ⚙ Schedule… → + Add service.'));
    box.append(el('div', { class: 'sched-foot muted', id: 'schedFoot' }));
    setTimeout(schedTick, 0);
    return box;
  }
  // every 250 ms: countdowns, the 10 s warning, going live early, START SERVICE on time
  function schedTick() {
    const S = sched(), now = Date.now(), nx = nextService();
    for (const it of S.items) {
      const n = document.querySelector(`[data-left="${it.id}"]`); if (!n) continue;
      const o = it.on && S.on ? nextOccurrence(it) : null;
      let t = '';
      if (!S.on || !it.on) t = '';
      else if (!o) t = S.skip[it.id] ? T('cancelled') : '';
      else if (rt.schedDone.has(o.key)) t = T('started');
      else t = `${T('in')} ${fmtLong((o.startAt - now) / 1000)}`;
      if (n.textContent !== t) n.textContent = t;
      n.classList.toggle('soon', !!(o && o.startAt - now < 60000 && !rt.schedDone.has(o.key)));
    }
    const foot = document.querySelector('#schedFoot');
    if (foot) {
      const lead = leadSecs(), st = SV().start;
      let t = '';
      if (S.on && nx) {
        t = `${T('Next')}: “${nx.it.name}” ${nx.o.at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })} → ${T('START SERVICE')} ${hhmmss(nx.o.startAt)}`;
        if (lead) t += ` (${T('video')} ${fmtShort(lead)} ${T('ends on time')})`;
        if (st.goLive && !rt.live) t += ` · ${T('on air at')} ${hhmmss(nx.o.startAt - PRE_LIVE * 1000)}`;
      } else if (S.on) t = T('No service in the next 7 days.');
      else t = T('Automatic start is off.');
      if (foot.textContent !== t) foot.textContent = t;
    }
    if (!S.on || !nx) { hideSchedCountdown(); return; }
    const { it, o } = nx, left = (o.startAt - now) / 1000;
    if (rt.schedDone.has(o.key)) return;
    // already in service (started by hand): nothing to do for this one
    if ((rt.service === 'opening' || rt.service === 'running' || rt.service === 'closing') && left < 600) { rt.schedDone.add(o.key); logEvent('SERVICE', `“${it.name}”: service already running — no automatic start`); hideSchedCountdown(); return; }
    if (SV().start.goLive && !rt.live && left <= PRE_LIVE && left > 0 && !rt.schedPreLive) {
      rt.schedPreLive = o.key; logEvent('SERVICE', `“${it.name}”: going live ${Math.round(left)} s before START SERVICE (holding screen)`);
      goLive(true);
    }
    if (left <= 10 && left > 0) showSchedCountdown(it, o, left);
    if (left <= 0) {
      rt.schedDone.add(o.key); hideSchedCountdown();
      logEvent('SERVICE', `automatic START SERVICE for “${it.name}” (${o.at.toLocaleTimeString()}) at ${hhmmss(Date.now())}`);
      startService();
    }
  }
  setInterval(schedTick, 250);
  function showSchedCountdown(it, o, left) {
    let b = document.querySelector('#schedCount');
    if (!b) {
      b = el('div', { id: 'schedCount', class: 'sched-count' },
        el('div', { class: 'sched-count-t' }), el('div', { class: 'sched-count-n mono' }),
        el('div', { class: 'row', style: 'gap:10px;justify-content:center' },
          el('button', { class: 'btn', onclick: () => { const S = sched(); rt.schedDone.add(o.key); S.skip[it.id] = dayKey(o.at); changed(); logEvent('SERVICE', `automatic start of “${it.name}” cancelled in the last seconds`); toast(T('Automatic start cancelled. START SERVICE by hand when ready.')); hideSchedCountdown(); refresh('media'); } }, 'Cancel'),
          el('button', { class: 'btn primary', onclick: () => { rt.schedDone.add(o.key); hideSchedCountdown(); logEvent('SERVICE', `“${it.name}”: started early by hand from the countdown`); startService(); } }, '▶ Start now')));
      popHost().append(b);
    }
    b.querySelector('.sched-count-t').textContent = `“${it.name}” — ${T('START SERVICE in')}`;
    const s = String(Math.ceil(left));
    if (b.querySelector('.sched-count-n').textContent !== s) b.querySelector('.sched-count-n').textContent = s;
  }
  function hideSchedCountdown() { const b = document.querySelector('#schedCount'); if (b) b.remove(); }
  function keepAwake() { const S = sched(); if (S$.keepAwake) S$.keepAwake(!!(S.on && S.items.some(i => i.on))); }
  const S$ = window.studio || {};
  setTimeout(keepAwake, 2000);
  /* ================= YouTube timecodes (chapters) — Dec 2026 =================
     While the service runs, Live Studio notes where each part starts: the service itself, every song and Bible
     passage SoftProjector Pro shows (verses in a row become one chapter: “Луки 19:1–10”), each speaker's name
     caption, the closing — and a mark wherever the operator presses Space (or the key / Stream Deck button set for
     it). After END SERVICE a window shows the list ready for the YouTube description: times from the start of the
     stream (the YouTube video) or of the recording file, a shift, names to edit, rows to delete, Copy.
     Kept in this computer's storage: the last 10 services. */
  const CH = (() => { let a = []; try { a = JSON.parse(localStorage.getItem('ls.chapters') || '[]'); } catch (e) { a = []; } return { list: Array.isArray(a) ? a : [] }; })();
  const chSave = () => { try { CH.list = CH.list.slice(-10); localStorage.setItem('ls.chapters', JSON.stringify(CH.list)); } catch (e) { /* storage full: keep in memory */ } chPaint(); };
  const chLast = () => CH.list[CH.list.length - 1] || null;
  // the list being written: a new one when the last is closed (service over, nothing live or recording)
  function chCur(create) {
    const c = chLast();
    if (c && !c.closed) return c;
    if (!create) return null;
    const n = { id: Date.now(), name: new Date().toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }), liveAt: rt.live ? rt.liveStart || 0 : 0, recAt: rt.rec ? rt.recStart || 0 : 0, items: [], closed: false };
    CH.list.push(n); return n;
  }
  const BIBLE_REF = /^(.*?)\s+(\d+):(\d+)(?:\s*[-–]\s*(\d+))?\s*$/;
  // the names Live Studio gives (start, closing, marks) are shown in the interface's language until you rename them
  const chName = i => i.title || (i.kind === 'service' ? T('Start of the service') : i.kind === 'end' ? T('Closing') : i.kind === 'mark' ? `${T('Mark')} ${i.n || ''}`.trim() : '');
  function chAdd(kind, title, at = Date.now(), extra) {
    title = String(title || '').replace(/[\s,.;:—-]+$/, '').trim();
    const auto = kind === 'service' || kind === 'end' || kind === 'mark';
    if (!title && !auto) return;
    const c = chCur(true), prev = c.items[c.items.length - 1];
    if (auto) { const it = Object.assign({ at, kind, title: '' }, extra); c.items.push(it); logEvent('TIMECODE', chName(it)); return chSave(); }
    // Bible verses in a row from the same chapter: one chapter "Book 19:1–10"
    if (kind === 'bible') {
      const m = title.match(BIBLE_REF);
      if (m && prev && prev.kind === 'bible' && prev.book === `${m[1]} ${m[2]}`) {
        const v = +m[4] || +m[3];
        prev.v2 = Math.max(prev.v2 || prev.v1, v); prev.title = `${prev.book}:${prev.v1}${prev.v2 > prev.v1 ? '–' + prev.v2 : ''}`;
        return chSave();
      }
      if (m) { const it = { at, kind, book: `${m[1]} ${m[2]}`, v1: +m[3], v2: +m[4] || +m[3] }; it.title = `${it.book}:${it.v1}${it.v2 > it.v1 ? '–' + it.v2 : ''}`; c.items.push(it); logEvent('TIMECODE', it.title); return chSave(); }
    }
    // the same song shown again straight after (cleared and put back): still one chapter
    if (prev && prev.title === title && at - prev.at < 10 * 60000) return;
    c.items.push({ at, kind, title });
    logEvent('TIMECODE', title);
    chSave();
  }
  // Space (by default): a mark here; named later in the window
  function chMark() {
    const c = chCur(true), n = c.items.filter(i => i.kind === 'mark').length + 1;
    chAdd('mark', '', Date.now(), { n });
    const it = c.items[c.items.length - 1];
    const base = c.liveAt || c.recAt || (c.items[0] && c.items[0].at);
    // the name: picked from the imported service program or typed (the time is already taken: now)
    if (settings.chAsk !== false && $('#modal').classList.contains('hidden')) { openMarkName(c, it, base); return; }
    toast(`⏱ ${T('Mark')} ${n}${base ? ' · ' + chFmt(Math.round((Date.now() - base) / 1000)) : ''}`, 'ok');
  }
  const chFmt = t => { t = Math.max(0, Math.round(t)); const h = Math.floor(t / 3600), m = Math.floor(t % 3600 / 60), x = String(t % 60).padStart(2, '0'); return h ? `${h}:${String(m).padStart(2, '0')}:${x}` : `${m}:${x}`; };
  // the rows as YouTube wants them: the first at 0:00, ascending, each at least 10 s long, no name twice in a row
  function chRows(c, mode, shift) {
    const base = mode === 'rec' ? c.recAt : c.liveAt;
    if (!base) return [];
    let rows = c.items.map(i => ({ t: Math.round((i.at - base) / 1000) + shift, title: chName(i), item: i })).sort((a, b) => a.t - b.t);
    // what happened before the start counts from 0:00 (only the latest such row)
    const before = rows.filter(r => r.t <= 0); rows = rows.filter(r => r.t > 0);
    if (before.length) rows.unshift(Object.assign(before[before.length - 1], { t: 0 }));
    if (!rows.length || rows[0].t > 0) rows.unshift({ t: 0, title: mode === 'rec' ? T('Start') : T('Before the service'), item: null });
    const out = [];
    for (const r of rows) {
      const last = out[out.length - 1];
      if (last && r.title === last.title) continue;
      if (last && r.t - last.t < 10) { if (out.length === 1) { last.title = r.title; last.item = r.item; } else out[out.length - 1] = r; continue; }
      out.push(r);
    }
    return out;
  }
  const chText = rows => rows.map(r => `${chFmt(r.t)} ${r.title}`).join('\n');
  function chPaint() { chFill(); }
  /* ---- the service program (Dec 2026): a photo of the paper program, a PDF or a Word file → its lines, offered as
     the names of the marks. Kept in the settings until another one is imported. ---- */
  const progLines = () => (settings.program && Array.isArray(settings.program.lines) ? settings.program.lines : []);
  function openProgram(after) {
    const body = el('div', { class: 'prog-win' });
    const ta = el('textarea', { class: 'prog-text', rows: '16', spellcheck: 'false', translate: 'no', placeholder: T('One part of the service per line — or import a photo, PDF or Word file of the program.') });
    ta.value = progLines().join('\n');
    const note = el('div', { class: 'muted prog-note' }, settings.program && settings.program.name ? `${T('Imported')}: ${settings.program.name}` : '');
    const busy = el('span', { class: 'muted' });
    const imp = el('button', { class: 'btn primary', onclick: async () => {
      if (!S.programImport) { toast(T('Importing works in the Live Studio program (not in a browser).'), 'error'); return; }
      imp.disabled = true; busy.textContent = T('Reading…');
      if (S.onProgramProgress && !rt.progHooked) { rt.progHooked = true; S.onProgramProgress(p2 => { const b = $('.prog-win .prog-busy'); if (b) b.textContent = `${T('Reading…')} ${p2}%`; }); }
      try {
        const r = await S.programImport();
        if (r && r.canceled) return;
        if (r && r.error) { toast(r.error, 'error'); return; }
        if (r && r.lines) {
          ta.value = r.lines.join('\n');
          note.textContent = (r.lines.length ? T('Check the lines (a photo can be read with mistakes), fix them, then Save.') : T('No text found.')) + (r.notes && r.notes.length ? ' · ' + r.notes.join(' · ') : '');
          rt.progName = r.files ? r.files.join(', ') : '';
        }
      } finally { imp.disabled = false; busy.textContent = ''; }
    } }, `📷 ${T('Photo / PDF / Word…')}`);
    busy.classList.add('prog-busy');
    put(body,
      el('div', { class: 'row wrap', style: 'gap:8px;align-items:center;margin-bottom:6px' }, imp, busy),
      el('div', { class: 'muted', style: 'font-size:.85em;margin-bottom:6px' }, T('Take a photo of the paper program (or use its PDF / Word file). Each line becomes a name you can pick when you press Space for a mark.')),
      ta, note,
      el('div', { class: 'row', style: 'gap:8px;margin-top:10px' },
        el('button', { class: 'btn primary', onclick: () => {
          const lines = ta.value.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
          settings.program = { name: new Date().toLocaleDateString(), lines, at: Date.now() }; saveSettings();
          logEvent('TIMECODE', `service program: ${lines.length} lines`); toast(`${T('Program saved')}: ${lines.length}`, 'ok');
          plShareProgram(lines, rt.progName || '');
          closeModal(); chPaint(); if (after) after();
        } }, T('Save')),
        el('button', { class: 'btn', onclick: () => { ta.value = ''; } }, T('Clear')),
        el('span', { class: 'grow' }),
        el('button', { class: 'btn', onclick: () => { closeModal(); if (after) after(); } }, T('Close'))));
    openModal(T('Service program'), body);
    setTimeout(() => ta.focus(), 50);
  }
  /* ---- the service plan (Dec 2026): one plan for SoftProjector (projector), Live Studio and Church Cameras on the
     network (service-plan.js in the main process). The program saved here is shared as the plan; a plan read in on
     another computer becomes the program here; NOW and the ticks are the same everywhere (the last change wins). ---- */
  const PL = { info: { doc: { plan: null, state: null }, peers: [], share: true } };
  const PL_IC = { song: '♪', sermon: '🎤', prayer: '🙏', reading: '📖', video: '🎬', news: '📢', offering: '🧺', communion: '🍷', part: '👥', other: '•' };
  const PL_APP = { softprojector: 'SoftProjector', livestudio: 'Live Studio', cameras: 'Church Cameras' };
  const plPlan = () => { const p = PL.info.doc && PL.info.doc.plan; return p && !p.cleared && p.items && p.items.length ? p : null; };
  const plState = () => (PL.info.doc && PL.info.doc.state) || { done: [] };
  const plDone = id => (plState().done || []).includes(id);
  const plNow = () => plState().now || null;
  const plLabel = it => it.title ? it.title + (it.who ? ' — ' + it.who : '') : it.text;
  const plShownApart = () => POP.has('plan') || curLayout().some(p => p.id === 'plan' && !p.hidden);
  function plDate(d) {
    const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(d || ''); if (!m) return d || '';
    try { return new Date(+m[1], +m[2] - 1, +m[3]).toLocaleDateString(document.documentElement.lang === 'ru' ? 'ru-RU' : undefined, { weekday: 'short', day: 'numeric', month: 'long' }); } catch (e) { return d; }
  }
  function plNext(id) {
    const p = plPlan(); if (!p) return null;
    const i = id ? p.items.findIndex(x => x.id === id) : -1;
    for (let j = i + 1; j < p.items.length; j++) if (!plDone(p.items[j].id)) return p.items[j];
    return null;
  }
  function plRefresh() { refresh('plan'); refresh('planmini'); const st = $('#planStrip'); if (st) plStripFill(st); }
  /* where the plan is shown (Settings → Service plan): 'panel' — the NOW / NEXT strip in the Service panel;
     'window' (the default) — only in a window of its own (📋 Plan at the top; closed stays closed); 'mini' — a small
     NOW / NEXT window to put anywhere, on top of the other windows if wanted; 'off' — nowhere (the plan is still
     shared in the background, so mark names and timecodes keep working) */
  const plView = () => ['panel', 'window', 'mini', 'off'].includes(settings.planView) ? settings.planView : 'window';
  function plApplyView() {
    const v = plView(), b = $('#btnPlan');
    if (b) b.classList.toggle('hidden', v === 'off');
    if (v === 'off') { popIn('plan'); popIn('planmini'); }
    if (v !== 'mini' && POP.has('planmini')) popIn('planmini');
    if (v === 'mini') { if (S.planMiniTop) S.planMiniTop(settings.planMiniTop !== false); if (!POP.has('planmini') && popOpen('planmini', true)) renderGrid(); }
    refresh('media');
  }
  RENDER.planmini = body => {
    body.innerHTML = '';
    const p = plPlan(), now = p && p.items.find(x => x.id === plNow()), nx = p && plNext(plNow());
    if (!p) { put(body, el('div', { class: 'plmini-empty muted' }, T('No service plan yet'))); return; }
    put(body,
      el('div', { class: 'plmini-line now', title: 'Double-click: the whole plan', ondblclick: () => popOut('plan') },
        el('span', { class: 'pl-tag now' }, 'NOW'), el('span', { class: 'plmini-txt', translate: 'no' }, now ? `${PL_IC[now.kind] || '•'} ${plLabel(now)}` : '—')),
      el('div', { class: 'plmini-line', title: 'Double-click: the whole plan', ondblclick: () => popOut('plan') },
        el('span', { class: 'pl-tag' }, 'NEXT'), el('span', { class: 'plmini-txt muted', translate: 'no' }, nx ? `${PL_IC[nx.kind] || '•'} ${plLabel(nx)}` : '—')),
      el('div', { class: 'plmini-tools' },
        el('span', { class: 'muted', translate: 'no' }, `${p.items.filter(x => plDone(x.id)).length} / ${p.items.length}`),
        el('span', { class: 'grow' }),
        el('button', { class: 'btn small', title: 'Tick off NOW and move on to NEXT (on all computers)', onclick: plStep }, `✓ ${T('Next part')}`),
        el('button', { class: 'btn small', title: 'The whole plan', onclick: () => popOut('plan') }, '📋'),
        el('button', { class: 'btn small' + (settings.planMiniTop !== false ? ' on' : ''), title: 'On top of the other windows', onclick: () => { settings.planMiniTop = settings.planMiniTop === false; saveSettings(); if (S.planMiniTop) S.planMiniTop(settings.planMiniTop !== false); refresh('planmini'); } }, '📌')));
  };
  async function plSetNow(id, check) { if (!S.planNow) return; PL.info = await S.planNow(id, check); plRefresh(); }
  async function plSetDone(id, on) { if (!S.planDone) return; PL.info = await S.planDone(id, on); plRefresh(); }
  async function plStep() {
    const n = plNext(plNow());
    if (n) await plSetNow(n.id, true);
    else if (plNow()) { await plSetDone(plNow(), true); await plSetNow(null); }
  }
  async function plShareProgram(lines, name) {
    if (!S.planParse || !lines.length) return;
    try {
      const parsed = await S.planParse(lines);
      if (parsed && parsed.items && parsed.items.length) {
        PL.info = await S.planSet(parsed, name);
        const p = plPlan(); if (p && settings.program) { settings.program.planId = p.id; saveSettings(); }
        logEvent('PLAN', `shared: ${parsed.items.length} parts`); plRefresh();
      }
    } catch (e) { console.warn('plan', e); }
  }
  // a plan from another computer becomes the program here (the names offered for the marks)
  function plToProgram(p, from) {
    if (!p || (settings.program && settings.program.planId === p.id)) return;
    settings.program = { name: [p.date, p.title].filter(Boolean).join(' ') || T('Service plan'), lines: p.items.map(i => i.text), at: Date.now(), planId: p.id };
    saveSettings(); chPaint();
    logEvent('PLAN', `from ${from ? from.app + ' ' + (from.host || '') : '?'}: ${p.items.length} parts`);
    toast(`📋 ${T('Service plan from')} ${from ? (PL_APP[from.app] || from.app) + (from.host ? ' (' + from.host + ')' : '') : '?'}: ${p.title || p.items.length}`, 'ok');
  }
  // a mark named with a part of the plan: that part has started (NOW), the one before it is ticked off
  function plFromMark(name) {
    const p = plPlan(); if (!p || !name) return;
    const it = p.items.find(i => i.text === name && !plDone(i.id)) || p.items.find(i => i.text === name);
    if (it && it.id !== plNow()) plSetNow(it.id, true);
  }
  function plStrip() {
    const box = el('div', { class: 'sched plan-strip', id: 'planStrip' });
    plStripFill(box);
    return box;
  }
  function plStripFill(box) {
    const p = plPlan();
    box.innerHTML = ''; box.classList.toggle('hidden', !p);
    if (!p) return;
    const now = p.items.find(x => x.id === plNow()), nx = plNext(plNow());
    put(box,
      el('div', { class: 'sched-head' }, el('b', null, 'PLAN'), el('span', { class: 'muted', translate: 'no' }, `${p.items.filter(x => plDone(x.id)).length} / ${p.items.length}`), el('span', { class: 'grow' }),
        el('button', { class: 'btn small', title: 'Tick off NOW and move on to NEXT (on all computers)', onclick: plStep }, `✓ ${T('Next part')}`),
        el('button', { class: 'btn small', title: 'The whole plan in a window of its own', onclick: () => { if (popOpen('plan')) { renderGrid(); refresh('media'); } } }, '⧉')),
      el('div', { class: 'pl-line' }, el('span', { class: 'pl-tag now' }, 'NOW'), el('span', { class: 'pl-txt', translate: 'no' }, now ? `${PL_IC[now.kind] || '•'} ${plLabel(now)}` : '—')),
      el('div', { class: 'pl-line' }, el('span', { class: 'pl-tag' }, 'NEXT'), el('span', { class: 'pl-txt muted', translate: 'no' }, nx ? `${PL_IC[nx.kind] || '•'} ${plLabel(nx)}` : '—')));
  }
  RENDER.plan = body => {
    body.innerHTML = '';
    const p = plPlan(), now = plNow(), nx = plNext(now);
    const peers = PL.info.peers || [];
    put(body, el('div', { class: 'pl-head' },
      p ? el('b', { translate: 'no' }, p.title || '') : el('b', null, T('No service plan yet')),
      p && p.date ? el('span', { class: 'muted', translate: 'no' }, plDate(p.date)) : null,
      p && p.verse ? el('span', { class: 'muted pl-verse', translate: 'no', title: p.verseText || '' }, '📖 ' + p.verse) : null,
      el('span', { class: 'grow' }),
      p ? el('button', { class: 'btn small', title: 'Tick off NOW and move on to NEXT (on all computers)', onclick: plStep }, `✓ ${T('Next part')}`) : null,
      el('button', { class: 'btn small', title: 'Import or type the service program — it goes to SoftProjector and the cameras too', onclick: () => openProgram() }, `📄 ${T('Program…')}`),
      S.slogOpen ? el('button', { class: 'btn small', title: "Today's service log: the stream's picture, SoftProjector's words and videos, every ATEM switch — opens in the browser", onclick: () => S.slogOpen() }, `📜 ${T('Log')}`) : null));
    if (!p) { put(body, el('div', { class: 'muted pl-empty' }, T('Read the plan in on any computer (SoftProjector: Plan → Read a plan; here: 📄 Program…) — all of them get it.'))); }
    else {
      const list = el('div', { class: 'pl-list' });
      p.items.forEach((it, i) => {
        const done = plDone(it.id);
        const tick = el('button', { class: 'pl-tick' + (done ? ' on' : ''), title: done ? 'Done — click to undo' : 'Tick off as done' }, done ? '✓' : '');
        tick.onclick = e => { e.stopPropagation(); plSetDone(it.id, !done); };
        list.append(el('div', { class: 'pl-row' + (it.id === now ? ' now' : '') + (nx && it.id === nx.id ? ' next' : '') + (done ? ' done' : ''), title: 'Click: NOW (on all computers)', onclick: () => plSetNow(it.id, false) },
          tick, el('span', { class: 'pl-time mono', translate: 'no' }, it.time || String(i + 1)), el('span', { class: 'pl-ic' }, PL_IC[it.kind] || '•'),
          el('span', { class: 'pl-txt', translate: 'no' }, it.title ? el('b', null, it.title) : it.text, it.title && it.who ? el('span', { class: 'muted' }, ' — ' + it.who) : null),
          it.id === now ? el('span', { class: 'pl-tag now' }, 'NOW') : nx && it.id === nx.id ? el('span', { class: 'pl-tag' }, 'NEXT') : null));
      });
      put(body, list);
    }
    put(body, el('div', { class: 'muted pl-peers' + (peers.length ? ' ok' : '') },
      !PL.info.share ? T('Not shared with the other computers') : peers.length ? `${T('Shared with')}: ${peers.map(x => (PL_APP[x.app] || x.app) + (x.host ? ' (' + x.host + ')' : '')).join(', ')}` : T('Shared on the network — no other computer seen yet')));
  };
  function plInit() {
    if (!S.planInfo) return;
    const load = () => S.planInfo().then(i => { const before = JSON.stringify([PL.info.peers, PL.info.share]); PL.info = i; if (JSON.stringify([i.peers, i.share]) !== before) plRefresh(); }).catch(() => {});
    S.planInfo().then(i => { PL.info = i; if (settings.planShare === false) S.planShare(false).then(j => { PL.info = j; plRefresh(); }); plRefresh(); }).catch(() => {});
    S.onPlan(m => {
      if (!m || !m.doc) return;
      PL.info.doc = m.doc;
      if (m.why === 'plan' && m.from) plToProgram(plPlan(), m.from);
      plRefresh();
    });
    setInterval(load, 5000);
  }
  // Space: the mark's name — the next part of the program is ready (Enter takes it), or pick another, or type
  function openMarkName(c, it, base) {
    const lines = progLines();
    const used = new Set(c.items.map(i => chName(i)));
    { const p = plPlan(); if (p) for (const x of p.items) if (plDone(x.id)) used.add(x.text); } // (ticked off on any computer)
    // the next part: after the last program line already used in this service
    let lastUsed = -1; lines.forEach((l, i) => { if (used.has(l)) lastUsed = i; });
    let sel = lines.findIndex((l, i) => i > lastUsed && !used.has(l));
    const body = el('div', { class: 'mark-win' });
    const inp = el('input', { type: 'text', class: 'mark-inp', placeholder: lines.length ? T('Type a name, or pick from the program (↑ ↓, Enter)') : T('Type a name (Enter)'), translate: 'no' });
    const list = el('div', { class: 'mark-list' });
    let shown = [];
    const done = name => { it.title = String(name || '').trim(); chSave(); closeModal(); plFromMark(it.title); toast(`⏱ ${chName(it)}${base ? ' · ' + chFmt(Math.round((it.at - base) / 1000)) : ''}`, 'ok'); };
    const draw = () => {
      const q = inp.value.trim().toLowerCase();
      shown = lines.map((l, i) => ({ l, i })).filter(x => !q || x.l.toLowerCase().includes(q));
      if (q) sel = shown.length ? shown[0].i : -1;
      list.innerHTML = '';
      for (const x of shown) list.append(el('div', { class: 'mark-item' + (x.i === sel ? ' on' : '') + (used.has(x.l) ? ' used' : ''), onclick: () => done(x.l) },
        el('span', { class: 'mark-tick' }, used.has(x.l) ? '✓' : ''), x.l));
      const on = list.querySelector('.mark-item.on'); if (on) on.scrollIntoView({ block: 'nearest' });
    };
    inp.oninput = draw;
    inp.onkeydown = e => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault(); const k = shown.findIndex(x => x.i === sel), n2 = Math.max(0, Math.min(shown.length - 1, k + (e.key === 'ArrowDown' ? 1 : -1)));
        if (shown[n2]) sel = shown[n2].i; draw();
      } else if (e.key === 'Enter') { e.preventDefault(); const typed = inp.value.trim(); done(sel >= 0 && (!typed || shown.some(x => x.i === sel)) ? lines[sel] : typed); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(''); }
    };
    put(body,
      el('div', { class: 'muted', style: 'margin-bottom:6px' }, `${T('Mark')} ${it.n || ''}${base ? ' · ' + chFmt(Math.round((it.at - base) / 1000)) : ''} — ${T('the time is already noted; the name can wait.')}`),
      inp,
      lines.length ? list : el('div', { class: 'muted', style: 'font-size:.85em;margin-top:6px' }, T('No service program yet: import a photo of it to pick names from a list.')),
      el('div', { class: 'row', style: 'gap:8px;margin-top:10px;align-items:center' },
        el('button', { class: 'btn', onclick: () => done('') }, `${T('Keep')} “${T('Mark')} ${it.n || ''}” (Esc)`),
        el('button', { class: 'btn', onclick: () => openProgram(() => openMarkName(c, it, base)) }, `📄 ${T('Program…')}`),
        el('span', { class: 'grow' }),
        el('label', { class: 'row', style: 'gap:6px;align-items:center;font-size:.85em' }, (() => { const x = el('input', { type: 'checkbox' }); x.checked = settings.chAsk !== false; x.onchange = () => { settings.chAsk = x.checked; saveSettings(); }; return x; })(), el('span', null, T('Ask for the name at each mark')))));
    draw();
    openModal(T('Name of the mark'), body);
    setTimeout(() => inp.focus(), 30);
  }
  // the chapters go with the recording: into its final MP4 (players and YouTube show them) and a .txt beside it
  async function chToRecording(id, recAt) {
    const c = chLast();
    if (!c || !c.items.length || !recAt || !S.outChapters) return;
    const rows = chRows(Object.assign({}, c, { recAt }), 'rec', 0);
    const live = c.liveAt ? chRows(c, 'live', 0) : [];
    const txt = (live.length ? `${T('YouTube — the stream video')}:\n${chText(live)}\n\n` : '') + `${T('This recording file')}:\n${chText(rows)}\n`;
    await S.outChapters(id, { list: rows.map(r => ({ ms: r.t * 1000, title: r.title })), endMs: Date.now() - recAt, txt });
  }
  // the timecodes during the service, in the Service panel: the latest ones, names to type straight away
  // the timecodes can be a panel of their own — in a window of their own (⧉, or ⏱ at the top): then not in Service
  const chShownApart = () => POP.has('timecodes') || curLayout().some(p => p.id === 'timecodes' && !p.hidden);
  function chOwnWindow() { if (popOpen('timecodes')) { renderGrid(); refresh('media'); } }
  /* where the timecodes show (Settings → Timecodes): 'grid' (the default) — a panel of its own in the program's
     window, like Cameras or Graphics: put it anywhere in the layout, resize it, hide it (✕); 'window' — only in a
     window of its own (⏱ at the top); 'service' — the box in the Service panel; 'off' — nowhere (no box, no ⏱:
     Space still marks, the chapters still go into the MP4 and the .txt beside it, the list after END SERVICE) */
  const tcView = () => ['grid', 'window', 'service', 'off'].includes(settings.tcView) ? settings.tcView : 'grid';
  function tcSetView(v, quiet) {
    settings.tcView = v;
    const hideAll = () => { for (const k of Object.keys(settings.ui.layouts)) for (const p of settings.ui.layouts[k] || []) if (p.id === 'timecodes') p.hidden = true; };
    if (v === 'grid') {
      popIn('timecodes');
      const p = curLayout().find(x => x.id === 'timecodes');
      if (p && p.hidden) { if (curLayout().some(q => !q.hidden && q.x !== undefined)) layPlace(p); p.hidden = false; }
    } else {
      hideAll();
      if (v === 'window' && !quiet) popOpen('timecodes'); else if (v !== 'window') popIn('timecodes');
    }
    saveSettings(); tcApplyButton(); renderGrid(); refresh('media');
  }
  function tcApplyButton() { const b = $('#btnTimecodes'); if (b) b.classList.toggle('hidden', tcView() === 'off'); }
  RENDER.timecodes = body => { body.innerHTML = ''; put(body, chBox(true)); };
  function chBox(full) {
    const box = el('div', { class: 'sched ch-box' + (full ? ' ch-full' : ''), id: 'chBox' });
    if (full) box.dataset.full = '1';
    chFill(box);
    return box;
  }
  function chFill(box) {
    box = box || $('#chBox'); if (!box) return;
    if (box.contains(document.activeElement) && document.activeElement.tagName === 'INPUT') { box.dataset.stale = '1'; return; } // not while a name is being typed
    box.dataset.stale = '';
    const c = chLast(), live = c && !c.closed ? c : null;
    const base = live && (live.liveAt || live.recAt || (live.items[0] && live.items[0].at)); // (not live nor recording: from the start of the service)
    box.innerHTML = '';
    box.append(el('div', { class: 'sched-head' },
      el('b', null, 'TIMECODES'), el('span', { class: 'muted' }, live && live.items.length ? String(live.items.length) : ''),
      el('span', { class: 'grow' }),
      el('button', { class: 'btn small', title: 'A YouTube chapter here (Space)', onclick: chMark }, `+ ${T('Mark')}`, keyChip('chapterMark')),
      el('button', { class: 'btn small', title: 'Import the service program (a photo, PDF or Word file): its lines name the marks', onclick: () => openProgram() }, `📄 ${T('Program')}${progLines().length ? ` ${progLines().length}` : ''}`),
      el('button', { class: 'btn small', onclick: () => openChapters() }, T('All…')),
      box.dataset.full ? null : el('button', { class: 'btn small', title: 'Open the timecodes in a window of their own — drag it to another monitor', onclick: chOwnWindow }, '⧉')));
    if (!live || !live.items.length) { box.append(el('div', { class: 'muted ch-empty' }, T('Songs, verses, name captions and your marks (Space) appear here during the service.'))); return; }
    for (const it of box.dataset.full ? live.items : live.items.slice(-5)) {
      const name = el('input', { type: 'text', value: chName(it), translate: 'no' });
      name.onchange = () => { it.title = name.value.trim() || (['service', 'end', 'mark'].includes(it.kind) ? '' : it.title); chSave(); };
      name.onkeydown = e => { if (e.key === 'Enter') name.blur(); };
      name.onblur = () => { if (box.dataset.stale) setTimeout(() => chFill(box), 0); };
      box.append(el('div', { class: 'ch-row' }, el('span', { class: 'ch-t mono' }, base ? chFmt((it.at - base) / 1000) : '—'), name,
        el('button', { class: 'btn small', title: 'Delete', onclick: () => { live.items = live.items.filter(x => x !== it); chSave(); } }, '✕')));
    }
  }
  function openChapters(c) {
    c = c || chLast();
    if (!c) { toast(T('No timecodes yet: they are made during the service (START SERVICE, songs and verses from SoftProjector, name captions, Space).')); return; }
    let mode = c.liveAt ? 'live' : 'rec', shift = 0;
    const body = el('div', { class: 'ch-win' });
    const draw = () => {
      body.innerHTML = '';
      // which service (the last 10)
      const pick = el('select', null, CH.list.slice().reverse().map(x => { const o = el('option', { value: String(x.id) }, `${x.name} · ${x.items.length}`); if (x === c) o.selected = true; return o; }));
      pick.onchange = () => { c = CH.list.find(x => String(x.id) === pick.value) || c; mode = c.liveAt ? 'live' : 'rec'; shift = 0; draw(); };
      const modeBtn = (m, label, ok) => el('button', { class: 'btn small' + (mode === m ? ' on' : ''), disabled: !ok, onclick: () => { mode = m; draw(); } }, label);
      const sh = el('input', { type: 'number', value: String(shift), step: '1', style: 'width:70px' }); sh.onchange = () => { shift = Math.round(+sh.value || 0); draw(); };
      const rows = chRows(c, mode, shift), text = chText(rows);
      const list = el('div', { class: 'ch-list' }, rows.map((r, i) => {
        const name = el('input', { type: 'text', value: r.title, translate: 'no' });
        name.onchange = () => { if (r.item) r.item.title = name.value.trim() || (['service', 'end', 'mark'].includes(r.item.kind) ? '' : r.item.title); else if (i === 0) { c.items.unshift({ at: (mode === 'rec' ? c.recAt : c.liveAt) - shift * 1000, kind: 'start', title: name.value.trim() }); } chSave(); draw(); };
        return el('div', { class: 'ch-row' }, el('span', { class: 'ch-t mono' }, chFmt(r.t)), name,
          r.item ? el('button', { class: 'btn small', title: 'Delete', onclick: () => { c.items = c.items.filter(x => x !== r.item); chSave(); draw(); } }, '✕') : el('span', { class: 'ch-x' }));
      }));
      const warn = rows.length < 3 ? el('div', { class: 'ch-warn' }, T('YouTube shows chapters only with at least 3 of them (and each at least 10 seconds long).')) : null;
      const copy = el('button', { class: 'btn primary', onclick: async () => {
        try { await navigator.clipboard.writeText(text); } catch (e) { const ta = el('textarea'); ta.value = text; document.body.append(ta); ta.select(); document.execCommand('copy'); ta.remove(); }
        toast(T('Timecodes copied: paste them into the video’s description on YouTube.'), 'ok');
      } }, `📋 ${T('Copy')}`);
      put(body,
        el('div', { class: 'row wrap', style: 'gap:8px;align-items:center' }, pick, el('span', { class: 'grow' }),
          modeBtn('live', T('For the stream video'), !!c.liveAt), modeBtn('rec', T('For the recording file'), !!c.recAt)),
        el('div', { class: 'muted', style: 'font-size:.85em;margin:6px 0' }, mode === 'rec' ? T('Times from the start of the recording file.') : T('Times from the start of the stream — the YouTube video starts there. If the chapters are a little early or late, shift them.')),
        el('div', { class: 'row', style: 'gap:6px;align-items:center;margin-bottom:6px' }, el('span', null, T('Shift (seconds)')),
          el('button', { class: 'btn small', onclick: () => { shift -= 5; draw(); } }, '−5'), sh, el('button', { class: 'btn small', onclick: () => { shift += 5; draw(); } }, '+5')),
        list, warn,
        el('div', { class: 'muted', style: 'font-size:.85em;margin-top:6px' }, T('Press Space during the service to add a mark (next press, next mark); name the marks here.')),
        el('div', { class: 'row', style: 'gap:8px;margin-top:10px;align-items:center' }, copy, el('span', { class: 'grow' }),
          el('label', { class: 'row', style: 'gap:6px;align-items:center;font-size:.85em' }, (() => { const x = el('input', { type: 'checkbox' }); x.checked = settings.chaptersAfter !== false; x.onchange = () => { settings.chaptersAfter = x.checked; saveSettings(); }; return x; })(), el('span', null, T('Open after END SERVICE'))),
          el('button', { class: 'btn', onclick: closeModal }, T('Close'))));
    };
    draw();
    openModal(T('YouTube timecodes'), body);
  }
  // the list closes when the service is over and nothing is live or recording; after END SERVICE the window opens
  setInterval(() => {
    const c = chLast();
    if (c && !c.closed && !rt.live && !rt.rec && !['opening', 'running', 'closing'].includes(rt.service)) { c.closed = true; chSave(); }
  }, 2000);
  function openSchedEdit() {
    const S = sched(), body = el('div');
    const draw = () => {
      body.innerHTML = '';
      const list = el('div', { class: 'sched-edit' });
      for (const it of S.items) {
        const name = el('input', { type: 'text', value: it.name, placeholder: 'Name', translate: 'no' }); name.oninput = () => { it.name = name.value; changed(); };
        const time = el('input', { type: 'time', value: it.time }); time.onchange = () => { it.time = time.value || '10:00'; changed(); };
        const on = el('input', { type: 'checkbox' }); on.checked = !!it.on; on.onchange = () => { it.on = on.checked; changed(); };
        const days = el('div', { class: 'sched-days' }, [1, 2, 3, 4, 5, 6, 0].map(d => el('button', { class: 'btn small' + ((it.days || []).includes(d) ? ' on' : ''), onclick: () => { it.days = (it.days || []).includes(d) ? it.days.filter(x => x !== d) : [...(it.days || []), d]; changed(); draw(); } }, T(DAYS[d]))));
        list.append(el('div', { class: 'sched-edit-row' }, on, name, days, time,
          el('button', { class: 'btn small', title: 'Delete', onclick: () => { S.items = S.items.filter(x => x !== it); changed(); draw(); } }, '✕')));
      }
      const lead = openVideoSecs();
      put(body,
        check(' Automatic start (START SERVICE by itself at these times)', !!S.on, v => { S.on = v; changed(); keepAwake(); }),
        el('h4', null, 'Services'), list,
        el('button', { class: 'btn small', onclick: () => { S.items.push({ id: uid('svc'), name: '', days: [3], time: '19:00', on: true }); changed(); draw(); } }, '+ Add service'),
        el('h4', null, 'The opening video'),
        el('div', { class: 'row wrap sched-ab', style: 'gap:8px' },
          el('button', { class: 'btn' + (S.videoEnds ? ' on' : ''), onclick: () => { S.videoEnds = true; changed(); draw(); } }, 'Video ends on time (camera at 10:00)'),
          el('button', { class: 'btn' + (!S.videoEnds ? ' on' : ''), onclick: () => { S.videoEnds = false; changed(); draw(); } }, 'Video starts on time')),
        el('div', { class: 'muted', style: 'font-size:.85em;margin-top:6px;line-height:1.5' },
          lead ? `${T('The opening video is')} ${fmtShort(lead)}: ${S.videoEnds ? `${T('START SERVICE runs')} ${fmtShort(lead)} ${T('before the service time, so the camera is on screen on time.')}` : T('START SERVICE runs at the service time; the camera follows after the video.')}` : T('START SERVICE plays no opening video: it runs at the service time.'),
          SV().start.goLive ? ' ' + T('The stream goes live 30 s before, with the holding screen, so the video starts on the second.') : ''),
        el('div', { class: 'muted', style: 'font-size:.85em;margin-top:10px;line-height:1.5' }, 'Before each automatic start a 10-second countdown with Cancel appears. While automatic start is on, the computer is kept from going to sleep. Every automatic step is written in the log.'));
    };
    draw();
    openModal('Schedule', body);
    const close = () => { refresh('media'); keepAwake(); };
    setTimeout(() => { const x = $('#modalClose'); if (x) x.addEventListener('click', close, { once: true }); }, 0);
  }


  function openServiceEdit() {
    const H = SV().hold, st = SV().start, en = SV().end;
    const vids = () => show.files.filter(f => f.kind === 'video');
    const imgs = () => show.files.filter(f => f.kind === 'image');
    const body = el('div');
    const holdPrev = el('canvas', { width: 480, height: 270, class: 'hold-prev' });
    const paintPrev = () => { drawHold(); paintHold(holdPrev.getContext('2d'), 480, 270); };
    const done = () => { syncRoleShots(); changed(); refresh('media'); refresh('shots'); paintPrev(); };
    const auds = () => show.files.filter(f => f.kind === 'audio');
    const filePick = (cfg, key, kind, none) => el('div', { class: 'row' },
      select([['', none], ...(kind === 'image' ? imgs() : auds()).map(f => [f.id, (kind === 'image' ? '🖼 ' : '♪ ') + f.name])], cfg[key], v => { cfg[key] = v; done(); draw(); }, { class: 'grow' }),
      el('button', { class: 'btn small', onclick: async () => { const a = await addFiles(); const v = a.find(f => f.kind === kind); if (v) { cfg[key] = v.id; done(); draw(); } else if (a.length) toast(kind === 'image' ? 'That is not a picture.' : 'That is not a music file (MP3, WAV, M4A).', 'error'); } }, 'Import…'));
    const videoPick = (cfg, key) => el('div', { class: 'row' },
      select([['', '— no video —'], ...vids().map(f => [f.id, f.name])], cfg[key], v => { cfg[key] = v; done(); }, { class: 'grow' }),
      el('button', { class: 'btn small', onclick: async () => { const a = await addFiles(); const v = a.find(f => f.kind === 'video'); if (v) { cfg[key] = v.id; done(); draw(); } } }, 'Import…'));
    const draw = () => {
      body.innerHTML = '';
      const camShots = show.shots.filter(x => !x.role).map(x => [x.id, x.name]);
      put(body,
        el('h3', null, '🕘 Holding slide (shown before the service)'),
        el('div', { class: 'grid2' }, el('div', null, holdPrev),
          el('div', null, el('div', { class: 'muted', style: 'margin-bottom:10px' }, 'Background picture, every line of text, the clock, colours and positions.'),
            el('button', { class: 'btn primary big', onclick: openHoldDesigner }, '🎨 Design the slide…'))),

        el('h4', { style: 'margin:12px 0 4px' }, '♪ Music before the service (while the holding slide is up)'),
        holdMusicPicker(() => draw()),
        H.musicId ? mixPanel(getShot('shot_hold'), 'music') : null,

        el('h3', null, '▶ When I press START SERVICE'),
        el('div', { class: 'row wrap', style: 'gap:18px;margin-bottom:10px' },
          check(' Go live on YouTube (if not live yet)', st.goLive, v => { st.goLive = v; done(); }),
          check(' Start recording', st.record, v => { st.record = v; done(); })),
        el('div', { class: 'field' }, el('span', null, 'Play this video first'), videoPick(st, 'videoId'), st.videoId ? fileStatus(st.videoId) : null),
        roleShot('open') ? mixPanel(roleShot('open'), 'video') : null,
        el('div', { class: 'grid2' },
          el('div', { class: 'field' }, el('span', null, st.videoId ? 'Then fade into' : 'Fade into'), select(camShots.length ? camShots : [['', '— add a camera —']], st.cameraShot, v => { st.cameraShot = v; done(); })),
          el('div', { class: 'field' }, el('span', null, 'Fade length'), select([[500, '0.5 second'], [1000, '1 second'], [2000, '2 seconds'], [3000, '3 seconds'], [5000, '5 seconds']], st.fadeMs, v => { st.fadeMs = +v; done(); }))),
        check(' Start the YouTube event automatically once YouTube is receiving the stream', st.ytLive, v => { st.ytLive = v; done(); }),

        el('h3', null, '■ When I press END SERVICE'),
        el('div', { class: 'field' }, el('span', null, 'First show'), select([['video', 'A closing video'], ['slide', 'A slide with music']], en.mode || 'video', v => { en.mode = v; done(); draw(); })),
        (en.mode || 'video') === 'video'
          ? el('div', null, el('div', { class: 'field' }, el('span', null, 'Play this video'), videoPick(en, 'videoId'), en.videoId ? fileStatus(en.videoId) : null),
            roleShot('close') ? mixPanel(roleShot('close'), 'video') : null)
          : el('div', null,
            el('div', { class: 'grid2' },
              el('div', { class: 'field' }, el('span', null, 'Slide (a picture)'), filePick(en, 'slideImg', 'image', '— choose a picture —'), en.slideImg ? fileStatus(en.slideImg) : null),
              el('div', { class: 'field' }, el('span', null, 'Music'), filePick(en, 'musicId', 'audio', '— no music —'), en.musicId ? fileStatus(en.musicId) : null)),
            en.musicId && roleShot('close') ? mixPanel(roleShot('close'), 'music') : null,
            en.musicId
              ? el('div', { class: 'row wrap', style: 'gap:18px;margin-bottom:8px' }, check(' Keep the music going (repeat) until I press END SERVICE again', en.musicLoop, v => { en.musicLoop = v; done(); }))
              : null,
            !en.musicId || en.musicLoop
              ? el('div', { class: 'field' }, el('span', null, en.musicLoop ? 'Or finish by itself after' : 'Show the slide for'), select([[30, '30 seconds'], [60, '1 minute'], [120, '2 minutes'], [300, '5 minutes'], [600, '10 minutes'], [1800, '30 minutes'], [36000, 'Until I press END SERVICE again']], en.slideSecs || 60, v => { en.slideSecs = +v; done(); }))
              : el('div', { class: 'muted', style: 'font-size:.85em;margin-bottom:8px' }, 'The slide stays up while the music plays, then the service finishes. Press END SERVICE again to finish sooner.')),
        el('div', { class: 'grid2' },
          el('div', { class: 'field' }, el('span', null, 'Then show'), select([['hold', 'The holding screen'], ['black', 'Black']], en.then, v => { en.then = v; done(); })),
          el('div', { class: 'field' }, el('span', null, 'Fade length'), select([[500, '0.5 second'], [1500, '1.5 seconds'], [3000, '3 seconds']], en.fadeMs, v => { en.fadeMs = +v; done(); }))),
        el('div', { class: 'row wrap', style: 'gap:18px' },
          check(' Stop recording', en.stopRec, v => { en.stopRec = v; done(); }),
          check(' End the stream', en.endStream, v => { en.endStream = v; done(); draw(); }),
          en.endStream ? el('label', { class: 'inline' }, 'after', select([[5, '5 s'], [15, '15 s'], [30, '30 s'], [60, '1 min'], [120, '2 min'], [300, '5 min']], en.endAfter, v => { en.endAfter = +v; done(); })) : null,
          check(' End the YouTube event too', en.ytComplete, v => { en.ytComplete = v; done(); })),
        el('div', { class: 'row', style: 'margin-top:16px' }, el('span', { class: 'grow' }), el('button', { class: 'btn primary', onclick: () => closeModal() }, 'Done')));
      paintPrev();
    };
    draw();
    openModal('Edit service — what Start and End do', body);
  }

  /* ================= YouTube: account, upcoming events, stream health ================= */
  rt.yt = { signedIn: false, configured: false, channel: null, events: [], event: null, health: null, viewers: null, busy: false };
  const Y = (method, endpoint, query, body) => S.yt.api(method, endpoint, query, body).then(r => { if (r.error) throw new Error(r.error); return r.data; });
  async function ytInit() {
    const st = await S.yt.status();
    Object.assign(rt.yt, { signedIn: st.signedIn, configured: st.configured, channel: st.channel });
    if (rt.yt.signedIn) {
      await ytLoadEvents().catch(e => toast('YouTube: ' + e.message, 'error'));
      if (show.ytEventId) { const ev = rt.yt.events.find(x => x.id === show.ytEventId); if (ev) await ytSelect(ev, true).catch(() => {}); }
    }
    refresh('media'); renderHeader();
  }
  const mapEvent = b => ({
    id: b.id, title: b.snippet.title, start: b.snippet.scheduledStartTime || b.snippet.actualStartTime, thumb: ((b.snippet.thumbnails || {}).medium || (b.snippet.thumbnails || {}).default || {}).url,
    streamId: b.contentDetails.boundStreamId, autoStart: b.contentDetails.enableAutoStart, autoStop: b.contentDetails.enableAutoStop,
    monitor: b.contentDetails.monitorStream && b.contentDetails.monitorStream.enableMonitorStream, life: b.status.lifeCycleStatus, privacy: b.status.privacyStatus
  });
  async function ytLoadEvents() {
    const part = 'snippet,contentDetails,status';
    const [up, act] = await Promise.all([
      Y('GET', 'liveBroadcasts', { part, broadcastStatus: 'upcoming', broadcastType: 'all', maxResults: 25 }),
      Y('GET', 'liveBroadcasts', { part, broadcastStatus: 'active', broadcastType: 'all', maxResults: 5 })
    ]);
    rt.yt.events = [...(act.items || []), ...(up.items || [])].map(mapEvent).sort((a, b) => new Date(a.start || 0) - new Date(b.start || 0));
    return rt.yt.events;
  }
  async function ytSelect(ev, quiet) {
    rt.yt.busy = true;
    try {
      let streamId = ev.streamId;
      let stream = null;
      if (streamId) { const r = await Y('GET', 'liveStreams', { part: 'cdn,status', id: streamId }); stream = r.items && r.items[0]; }
      if (!stream) {
        // the event has no stream key yet: reuse the one already in Live Studio, or make one, and attach it
        const mine = await Y('GET', 'liveStreams', { part: 'cdn,status', mine: 'true', maxResults: 50 });
        stream = (mine.items || []).find(x => x.cdn.ingestionInfo.streamName === settings.youtube.key) || (mine.items || [])[0];
        if (!stream) stream = await Y('POST', 'liveStreams', { part: 'snippet,cdn,contentDetails,status' }, { snippet: { title: 'Live Studio' }, cdn: { ingestionType: 'rtmp', resolution: 'variable', frameRate: 'variable' }, contentDetails: { isReusable: true } });
        await Y('POST', 'liveBroadcasts/bind', { id: ev.id, part: 'id,contentDetails', streamId: stream.id });
        ev.streamId = stream.id;
      }
      settings.youtube.key = stream.cdn.ingestionInfo.streamName;
      if (settings.youtube.server === 'custom') settings.youtube.server = 'rtmps://a.rtmps.youtube.com:443/live2';
      if (!quiet) saveSettings(); // re-selecting the saved event when the program starts is not a change
      rt.yt.event = ev; show.ytEventId = ev.id; if (!quiet) changed();
      ytApplyStream(stream);
      if (!quiet) toast(`YouTube event “${ev.title}” selected — stream key filled in.`, 'ok');
      ytStartPolling();
    } finally { rt.yt.busy = false; refresh('media'); }
  }
  function ytApplyStream(stream) {
    const st = stream.status || {}, h = st.healthStatus || {};
    rt.yt.health = { stream: st.streamStatus, status: h.status || 'noData', issues: (h.configurationIssues || []).filter(i => i.severity !== 'info').map(i => i.description || i.reason) };
  }
  let ytTimer = null;
  function ytStartPolling() {
    clearInterval(ytTimer);
    ytTimer = setInterval(ytPoll, rt.live ? 10000 : 30000);
    ytPoll();
  }
  async function ytPoll() {
    const ev = rt.yt.event;
    if (!rt.yt.signedIn || !ev || !ev.streamId) return;
    try {
      const [st, b] = await Promise.all([
        Y('GET', 'liveStreams', { part: 'status', id: ev.streamId }),
        Y('GET', 'liveBroadcasts', { part: 'status,contentDetails,snippet', id: ev.id })
      ]);
      if (st.items && st.items[0]) ytApplyStream(st.items[0]);
      if (b.items && b.items[0]) Object.assign(ev, mapEvent(b.items[0]));
      if (ev.life === 'live') {
        const v = await Y('GET', 'videos', { part: 'liveStreamingDetails', id: ev.id });
        const d = v.items && v.items[0] && v.items[0].liveStreamingDetails;
        rt.yt.viewers = d && d.concurrentViewers !== undefined ? +d.concurrentViewers : null;
      }
      rt.yt.error = null;
    } catch (e) { rt.yt.error = e.message; }
    refreshYtLine(); tickHeader();
  }
  function ytAfterGoLive() { if (rt.yt.event) ytStartPolling(); }
  // YouTube only shows the event once it is "live"; do that for events that don't start themselves
  async function ytGoLiveWhenReady() {
    const ev = rt.yt.event;
    if (!ev || !rt.yt.signedIn || ev.autoStart || ev.life === 'live') return;
    if (rt.yt.starting) return;
    rt.yt.starting = true;
    toast('Waiting for YouTube to receive the stream, then starting the event…');
    try {
      for (let i = 0; i < 40; i++) {
        await ytPoll();
        if (!rt.live) return;
        if (rt.yt.health && rt.yt.health.stream === 'active') break;
        await new Promise(r => setTimeout(r, 5000));
      }
      if (ev.life !== 'testing' && ev.monitor) { await Y('POST', 'liveBroadcasts/transition', { broadcastStatus: 'testing', id: ev.id, part: 'status' }).catch(() => {}); await new Promise(r => setTimeout(r, 6000)); }
      await Y('POST', 'liveBroadcasts/transition', { broadcastStatus: 'live', id: ev.id, part: 'status' });
      toast('YouTube event is live ✓', 'ok');
      ytPoll();
    } catch (e) { toast('YouTube could not start the event: ' + e.message + ' — you can start it in YouTube Studio.', 'error'); }
    finally { rt.yt.starting = false; }
  }
  async function ytComplete() {
    const ev = rt.yt.event;
    if (!ev || !rt.yt.signedIn || ev.life !== 'live' || ev.autoStop) return;
    try { await Y('POST', 'liveBroadcasts/transition', { broadcastStatus: 'complete', id: ev.id, part: 'status' }); toast('YouTube event ended.', 'ok'); } catch (e) { toast('YouTube: ' + e.message, 'error'); }
  }
  const fmtWhen = iso => { if (!iso) return ''; const d = new Date(iso); return d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }) + ' · ' + d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); };
  const HEALTH = { good: ['good', 'YouTube: receiving — good'], ok: ['ok', 'YouTube: receiving — OK'], bad: ['bad', 'YouTube: receiving — poor'], noData: ['wait', 'YouTube: not receiving yet'] };
  function ytHealthText() {
    const h = rt.yt.health;
    if (!h) return ['', ''];
    if (h.stream !== 'active') return [rt.live ? 'wait' : '', rt.live ? 'YouTube: waiting for your stream…' : 'YouTube: ready'];
    return HEALTH[h.status] || HEALTH.noData;
  }
  function ytEventLine() { const n = el('div', { class: 'yt-line', id: 'ytLine' }); fillYtLine(n); return n; }
  function refreshYtLine() { const n = $('#ytLine'); if (n) fillYtLine(n); }
  function fillYtLine(n) {
    n.innerHTML = '';
    // not connected and the user said “don't show it”: hidden (comes back by itself once YouTube is connected)
    n.style.display = !rt.yt.signedIn && settings.ui.ytLineHide ? 'none' : '';
    n.append(el('span', { class: 'yt-logo' }, '▶ YouTube'));
    if (!rt.yt.signedIn) {
      n.append(el('span', { class: 'muted grow' }, 'Not connected — stream key only'), el('button', { class: 'btn small', onclick: openYouTube }, 'Connect…'),
        el('button', { class: 'btn small ghost', title: 'Hide this line (to show it again: Settings → YouTube)', onclick: () => { settings.ui.ytLineHide = true; saveSettings(); refreshYtLine(); toast('YouTube line hidden. To show it again: Settings → YouTube.', 'ok'); } }, '✕'));
      return;
    }
    const ev = rt.yt.event;
    if (!ev) { n.append(el('span', { class: 'muted grow' }, `${rt.yt.events.length} upcoming event${rt.yt.events.length === 1 ? '' : 's'}`), el('button', { class: 'btn small primary', onclick: openYouTube }, 'Choose event…')); return; }
    const [cls, txt] = ytHealthText();
    n.append(el('span', { class: 'grow', style: 'min-width:0' }, el('b', null, ev.title), el('span', { class: 'muted' }, ' · ' + fmtWhen(ev.start) + (ev.life === 'live' ? ' · LIVE' : ''))),
      cls ? el('span', { class: 'yt-dot ' + cls, title: txt }) : null, el('span', { class: 'muted' }, txt.replace('YouTube: ', '')),
      rt.yt.viewers !== null && ev.life === 'live' ? el('span', null, `👁 ${rt.yt.viewers}`) : null,
      el('button', { class: 'btn small', onclick: openYouTube }, 'Change'));
    if (rt.yt.health && rt.yt.health.issues.length && rt.live) n.append(el('div', { class: 'status-bad', style: 'width:100%;font-size:.85em' }, '⚠ ' + rt.yt.health.issues.slice(0, 2).join(' · ')));
  }
  async function openYouTube() {
    const y = settings.youtube;
    const body = el('div');
    const draw = async () => {
      body.innerHTML = '';
      const st = await S.yt.status();
      Object.assign(rt.yt, { signedIn: st.signedIn, configured: st.configured, channel: st.channel });
      if (st.browser) { put(body, el('div', { class: 'empty' }, 'YouTube connection works in the installed app.')); return; }
      const signInBtn = big => el('button', { class: 'btn primary' + (big ? ' big' : ''), onclick: async e => {
        e.target.disabled = true; e.target.textContent = 'Finish signing in in your browser…';
        await S.saveSettings(settings);
        const r = await S.yt.signIn();
        if (r.error) toast('YouTube sign-in: ' + r.error, 'error'); else { toast(`Connected to ${r.channel ? r.channel.title : 'YouTube'} ✓`, 'ok'); await ytInit(); }
        draw();
      } }, big ? '▶ Sign in with YouTube' : 'Sign in with Google');
      const lineChk = () => el('div', { style: 'margin-top:14px' }, check(' Show the “Not connected” YouTube line in the Service panel', !settings.ui.ytLineHide, v => { settings.ui.ytLineHide = !v; saveSettings(); refreshYtLine(); }));
      if (!st.signedIn && st.builtin) { // the app is built in: one button, like Wirecast
        put(body,
          el('div', { class: 'muted', style: 'margin-bottom:12px;line-height:1.55' },
            'Connecting lets Live Studio show your upcoming YouTube events, fill in the stream key for you, start and end the event, and check that YouTube is receiving your stream well.'),
          el('ol', { class: 'yt-steps' },
            el('li', null, 'Click ', el('b', null, 'Sign in with YouTube'), ' — your web browser opens.'),
            el('li', null, 'Choose the Google account, then the ', el('b', null, 'channel'), ' (for a brand account, the church channel).'),
            el('li', null, 'Click ', el('b', null, 'Allow'), '. Come back here: your scheduled events are listed.')),
          el('div', { class: 'row', style: 'margin-top:10px' }, el('span', { class: 'grow' }), signInBtn(true)), lineChk());
        return;
      }
      if (!st.signedIn) {
        put(body,
          el('div', { class: 'muted', style: 'margin-bottom:12px;line-height:1.55' },
            'Connecting lets Live Studio show your upcoming YouTube events, fill in the stream key for you, start and end the event, and check that YouTube is receiving your stream well.'),
          el('h3', null, 'One-time setup (about 10 minutes)'),
          el('ol', { class: 'yt-steps' },
            el('li', null, 'Go to ', el('b', null, 'console.cloud.google.com'), ', sign in with the Google account that owns your YouTube channel, and create a project named “Live Studio”.'),
            el('li', null, 'Open ', el('b', null, 'APIs & Services → Library'), ', search for ', el('b', null, 'YouTube Data API v3'), ' and click ', el('b', null, 'Enable'), '.'),
            el('li', null, 'Open ', el('b', null, 'OAuth consent screen'), ': choose ', el('b', null, 'External'), ', fill in the app name and your email, then under ', el('b', null, 'Audience'), ' click ', el('b', null, 'Publish app'), ' (so the sign-in doesn’t expire every 7 days).'),
            el('li', null, 'Open ', el('b', null, 'Credentials → Create credentials → OAuth client ID'), ', choose ', el('b', null, 'Desktop app'), ', and create it.'),
            el('li', null, 'Copy the ', el('b', null, 'Client ID'), ' and ', el('b', null, 'Client secret'), ' into the boxes below, then click ', el('b', null, 'Sign in with Google'), '. Google will say the app isn’t verified — click ', el('b', null, 'Advanced → Go to Live Studio'), '. That is expected for your own private app.')),
          el('div', { class: 'field' }, el('span', null, 'Client ID'), el('input', { type: 'text', value: y.clientId || '', placeholder: '…apps.googleusercontent.com', oninput: e => { y.clientId = e.target.value.trim(); saveSettingsNow(); } })),
          el('div', { class: 'field' }, el('span', null, 'Client secret'), el('input', { type: 'password', value: y.clientSecret || '', oninput: e => { y.clientSecret = e.target.value.trim(); saveSettingsNow(); } })),
          el('div', { class: 'row' }, el('span', { class: 'grow' }), signInBtn(false)), lineChk());
        return;
      }
      const list = el('div', { class: 'yt-list' }, el('div', { class: 'muted' }, 'Loading events…'));
      const ev = rt.yt.event;
      const [cls, txt] = ytHealthText();
      put(body,
        el('div', { class: 'row', style: 'margin-bottom:12px' },
          st.channel && st.channel.thumb ? el('img', { src: st.channel.thumb, style: 'width:36px;height:36px;border-radius:50%' }) : null,
          el('div', { class: 'grow' }, el('b', null, st.channel ? st.channel.title : 'YouTube account'), el('div', { class: 'muted', style: 'font-size:.85em' }, 'Connected')),
          el('button', { class: 'btn small', onclick: async () => { await ytLoadEvents().catch(e => toast(e.message, 'error')); draw(); } }, '↻ Refresh'),
          el('button', { class: 'btn small danger', onclick: async () => { await S.yt.signOut(); rt.yt.signedIn = false; rt.yt.event = null; show.ytEventId = ''; changed(); clearInterval(ytTimer); refresh('media'); draw(); } }, 'Disconnect')),
        el('h3', null, 'Checklist'),
        el('div', { class: 'yt-checks' },
          el('div', null, '✅ Connected to YouTube'),
          el('div', null, ev ? `✅ Event: ${ev.title}` : '⬜ Choose the event for this service below'),
          el('div', null, settings.youtube.key ? '✅ Stream key filled in' : '⬜ Stream key'),
          el('div', null, ev ? (cls === 'good' || cls === 'ok' ? '✅ ' : cls === 'bad' ? '⚠️ ' : '⬜ ') + txt.replace('YouTube: ', 'YouTube is ') : '⬜ YouTube receiving the stream'),
          ev ? el('div', { class: 'muted' }, ev.autoStart ? 'This event starts by itself when YouTube receives your stream.' : 'Live Studio will start this event on YouTube after you press START SERVICE.') : null),
        el('h3', null, 'Upcoming events'),
        list,
        el('div', { class: 'muted', style: 'font-size:.85em;margin-top:8px' }, 'Schedule events in YouTube Studio → Create → Go live → Manage → Schedule stream. They show up here.'));
      const events = rt.yt.events.length ? rt.yt.events : await ytLoadEvents().catch(e => { toast(e.message, 'error'); return []; });
      list.innerHTML = '';
      if (!events.length) list.append(el('div', { class: 'empty' }, 'No upcoming events. Schedule one in YouTube Studio, then click Refresh.'));
      for (const e2 of events) list.append(el('div', { class: 'yt-item' + (ev && ev.id === e2.id ? ' sel' : ''), onclick: async () => { list.style.opacity = .5; await ytSelect(e2).catch(er => toast('YouTube: ' + er.message, 'error')); draw(); } },
        e2.thumb ? el('img', { src: e2.thumb }) : null,
        el('div', { class: 'grow' }, el('b', null, e2.title), el('div', { class: 'muted', style: 'font-size:.85em' }, `${fmtWhen(e2.start)} · ${e2.privacy}${e2.life === 'live' ? ' · LIVE NOW' : ''}`)),
        ev && ev.id === e2.id ? el('span', { class: 'svc-tag running' }, 'SELECTED') : el('button', { class: 'btn small' }, 'Use this')));
    };
    openModal('YouTube', body);
    draw();
  }

  /* ================= panel: speakers ================= */
  RENDER.speakers = body => {
    body.innerHTML = '';
    const st = show.speakerStyle;
    const row = el('div', { class: 'tile-row' });
    show.speakers.forEach(p => {
      row.append(el('div', { class: 'spk' + (speakerOnAir(p.id) ? ' on' : '') + (rt.armedSpk === p.id ? ' armed' : ''), dataset: { spk: p.id }, title: 'Click to preview, then TAKE (Ctrl+G) · double-click to show / hide right away', onclick: () => armSpeaker(rt.armedSpk === p.id ? null : p.id), ondblclick: () => { armSpeaker(null); toggleSpeaker(p.id); } },
        el('div', { class: 'spk-name' }, p.name || '(no name)'),
        el('div', { class: 'spk-title' }, p.title || ''),
        el('div', { class: 'spk-foot' }, el('span', { class: 'spk-air' }, speakerOnAir(p.id) ? 'ON AIR' : ''), keyChip('spk:' + p.id)),
        el('button', { class: 'edit', title: 'Edit', onclick: e => { e.stopPropagation(); editSpeaker(p); } }, '✎')));
    });
    put(body,
      el('div', { class: 'spk-tools' }, headSize('speakers'), headAdd('speakers'),
        POP.has('speakers') ? el('button', { class: 'btn small', title: 'Back into the main window', onclick: () => popIn('speakers') }, '⇱') : el('button', { class: 'btn small head-pop', title: 'Open in its own window — drag it to another monitor', onclick: () => popOut('speakers') }, '⧉'),
        el('button', { class: 'btn small', onclick: () => { const p = show.speakers[0] || { name: 'John Smith', title: 'Senior Pastor' }; openDesigner(st, { title: p.name, subtitle: p.title }, restyleSpeaker); } }, '🎨 Look'),
        select([[0, 'Stay on'], [5, 'Hide after 5 s'], [8, 'Hide after 8 s'], [10, 'Hide after 10 s'], [15, 'Hide after 15 s']], st.autoHide, v => { st.autoHide = +v; changed(); }),
        el('button', { class: 'btn small danger', id: 'spkHide', onclick: hideSpeaker }, el('span', null, 'Hide'), keyChip('hideAll'))),
      row);
  };
  // click a person = cue their caption on the Preview screen; TAKE (Ctrl+G) then puts it on air
  function armSpeaker(id) {
    const p = id && show.speakers.find(x => x.id === id);
    if (p && rt.armedWords) armWords(false);
    if (p && rt.armedGfx) armGfx(null);
    if (p && rt.armedTk) armTicker(false);
    rt.armedSpk = p ? id : null;
    engine.setPreviewLabel(p ? speakerLabel(p) : null);
    document.querySelectorAll('.spk[data-spk]').forEach(t => t.classList.toggle('armed', t.dataset.spk === rt.armedSpk));
    const tb = document.querySelector('.take-btn'); if (tb) tb.classList.toggle('armed', !!(rt.armedSpk || rt.armedGfx || rt.armedTk || rt.armedWords));
    renderTally();
  }
  /* titles & graphics: click = into Preview (shown over the live shot), TAKE / Ctrl+G = on air, double-click = now */
  function armGfx(id) {
    const it = id && gfxItems().find(x => x.id === id);
    if (it && rt.armedWords) armWords(false);
    if (it && rt.armedSpk) armSpeaker(null);
    if (it && rt.armedTk) armTicker(false);
    rt.armedGfx = it ? id : null;
    if (!it) { if (!rt.armedTk && !rt.armedWords) engine.setPreviewCue(null); if (!rt.armedSpk) engine.setPreviewLabel(null); }
    else {
      const on = it.on();
      // already on air → Preview shows the live shot without it (TAKE hides it)
      if (it.kind === 'label') { engine.setPreviewCue(on ? { hide: id } : null); engine.setPreviewLabel(on ? null : it.o); }
      else { engine.setPreviewLabel(null); engine.setPreviewCue(on ? { hide: id } : { webId: id }); }
    }
    document.querySelectorAll('.gtile[data-gid]').forEach(t => t.classList.toggle('armed', t.dataset.gid === rt.armedGfx));
    syncQuick();
    const tb = document.querySelector('.take-btn'); if (tb) tb.classList.toggle('armed', !!(rt.armedSpk || rt.armedGfx || rt.armedTk || rt.armedWords));
    renderTally();
  }
  function spkHint(t) {
    t.classList.add('hint'); clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('hint'), 1200);
  }
  function refreshSpeakerStates() {
    document.querySelectorAll('.spk[data-spk]').forEach(c => {
      const on = speakerOnAir(c.dataset.spk) || (rt.speakerId === c.dataset.spk);
      c.classList.toggle('on', on);
      c.querySelector('.spk-air').textContent = on ? 'ON AIR' : '';
    });
  }
  function editSpeaker(p, isNew) {
    const d = { name: p.name, title: p.title };
    openModal(isNew ? 'Add person' : 'Edit person', el('div', null,
      el('div', { class: 'field' }, el('span', null, 'Name'), el('input', { type: 'text', value: d.name, oninput: e => { d.name = e.target.value; } })),
      el('div', { class: 'field' }, el('span', null, 'Title / role'), el('input', { type: 'text', value: d.title, oninput: e => { d.title = e.target.value; } })),
      el('div', { class: 'row' },
        el('button', { class: 'btn danger', onclick: () => { if (rt.speakerId === p.id) hideSpeaker(); show.speakers = show.speakers.filter(x => x !== p); delete settings.hotkeys['spk:' + p.id]; saveSettings(); changed(); closeModal(); refresh('speakers'); } }, 'Delete'),
        el('button', { class: 'btn small', onclick: () => { const i = show.speakers.indexOf(p); if (i > 0) { show.speakers.splice(i, 1); show.speakers.splice(i - 1, 0, p); changed(); refresh('speakers'); } } }, '◂ Move'),
        el('button', { class: 'btn small', onclick: () => { const i = show.speakers.indexOf(p); if (i < show.speakers.length - 1) { show.speakers.splice(i, 1); show.speakers.splice(i + 1, 0, p); changed(); refresh('speakers'); } } }, 'Move ▸'),
        el('span', { class: 'grow' }),
        el('button', { class: 'btn primary', onclick: () => { if (isNew) { if (!d.name.trim()) return; show.speakers.push(p); } p.name = d.name; p.title = d.title; if (rt.speakerId === p.id && engine.labelVisible(SPK)) { rt.speakerObj = speakerLabel(p); engine.setLabel(rt.speakerObj); } changed(); closeModal(); refresh('speakers'); refresh('editor'); } }, 'Save'))));
  }

  /* ================= panel: audio — compact: master meters on top, one slim row per input ================= */
  const dbText = v => v <= -60 ? '-∞' : `${v > 0 ? '+' : ''}${v.toFixed(1)}`;
  // a fader with the level meter drawn inside its track
  function chFader(id, cfg, min, onGain) {
    const fill = el('i', { class: 'ch-level' });
    const range = el('input', { type: 'range', min, max: 12, step: 0.5, value: cfg.gain, title: 'Volume — double-click for 0 dB' });
    const db = el('span', { class: 'ch-db mono' }, dbText(cfg.gain));
    const set = v => { cfg.gain = v; db.textContent = dbText(v); onGain(); changed(); };
    range.addEventListener('input', () => set(+range.value));
    range.addEventListener('dblclick', () => { range.value = 0; set(0); });
    const wrap = el('div', { class: 'ch-fader' + (cfg.mute ? ' muted' : '') }, el('div', { class: 'ch-track' }, fill), range);
    if (id) rt.meters.set(id, { i: fill, m: wrap });
    return [wrap, db];
  }
  // an input's row: mute, name, fader, then which recording tracks it goes to, its plug-ins (FX) and its settings
  function chRow({ id, name, sub, cfg, extra, onChange }) {
    const upd = onChange || (() => mixer.update(id, cfg));
    const [fader, db] = chFader(id, cfg, -60, upd);
    const mute = el('button', { class: 'ch-mute' + (cfg.mute ? ' on' : ''), title: 'Mute', onclick: () => { cfg.mute = !cfg.mute; upd(); changed(); mute.classList.toggle('on', cfg.mute); fader.classList.toggle('muted', cfg.mute); mute.textContent = cfg.mute ? '🔇' : '🔊'; } }, cfg.mute ? '🔇' : '🔊');
    const chain = id && !String(id).startsWith('tr:') ? 'ch:' + id : id;
    const sends = id && !String(id).startsWith('tr:') ? tracksOn().map(t => {
      const b = el('button', { class: 'ch-send' + ((cfg.tracks || []).includes(t.n) ? ' on' : ''), title: `Send to recording track ${t.n} — ${trackName(t)}`, onclick: () => {
        const on = new Set(cfg.tracks || []);
        if (on.has(t.n)) on.delete(t.n); else on.add(t.n);
        cfg.tracks = [...on].sort((x, y) => x - y);
        mixer.update(id, cfg); changed(); b.classList.toggle('on', on.has(t.n));
      } }, String(t.n));
      return b;
    }) : [];
    const fx = chain && S.vstStart ? el('button', { class: 'ch-fx' + (vstOnCount(chain) ? ' on' : ''), dataset: { chain }, title: String(id).startsWith('tr:') ? 'Plug-ins (VST3) on this track' : 'Plug-ins (VST3) on this input', onclick: () => { rt.insBack = openMixer; openInserts(chain); } }, vstBtnText(chain)) : null;
    return el('div', { class: 'ch' }, mute,
      el('div', { class: 'ch-name', title: sub || '' }, name, sub ? el('small', null, sub) : null),
      fader, db, el('div', { class: 'ch-x' }, sends.length ? el('span', { class: 'ch-sends' }, ...sends) : null, fx, extra || null));
  }
  const masterCanvas = el('canvas', { class: 'master-meters', width: 150, height: 300 });
  const gonio = el('canvas', { class: 'gonio', width: 160, height: 160 });
  const corrCanvas = el('canvas', { class: 'corr', width: 300, height: 26 });
  const lufsBox = el('div', { class: 'lufs mono', title: 'Click for the AUTO level settings', style: 'cursor:pointer', onclick: () => openDynamics('auto') });
  /* the audio buttons: in the Audio panel, and (when that panel is hidden) under the monitors */
  function audioButtons() {
    const m = show.audio.master;
    const tog = (label, key, title, fn) => { const b = el('button', { class: 'tbtn' + (m[key] ? ' on' : ''), dataset: { akey: key }, title, onclick: () => { m[key] = !m[key]; fn(); changed(); syncAudioButtons(); } }, label); return b; };
    const names = show.audio.inputs.map(a => a.name).join(', ');
    return [
      tog('🎧', 'monitor', 'Listen on this computer (headphones / speakers)', () => mixer.setMaster(m)),
      tog('MONO', 'mono', 'Listen in mono to check phase — only your headphones, not the stream', () => mixer.setMono(!!m.mono)),
      tog('LIMIT', 'limiter', 'YouTube-safe limiter: keeps peaks at or below the Out ceiling (set in DYN). Turns orange and shows how many dB it is turning the sound down while it works (red above 6 dB = too much — lower the level)', () => mixer.setMaster(m)),
      el('button', { class: 'tbtn' + (dynCfg().comp.on ? ' on' : ''), dataset: { akey: 'dyn' }, title: 'Compressor & limiter: threshold, ratio, attack, release, knee, out gain, ceiling', onclick: () => openDynamics() }, 'DYN'),
      el('button', { class: 'tbtn' + (vstOnCount() ? ' on' : ''), dataset: { akey: 'fx' }, title: 'Plug-ins (VST3, e.g. Waves) on the master — inserts before the compressor and limiter', onclick: () => openDynamics('fx') }, vstBtnText()),
      (() => { const b = tog(autoLabel(), 'auto', 'Auto level: slowly turns the overall volume up or down to sit at the target loudness (YouTube: −14 LUFS). Right-click for its settings — target, speed, range…', () => {}); b.addEventListener('contextmenu', e => { e.preventDefault(); openDynamics('auto'); }); return b; })(),
      el('button', { class: 'tbtn', title: 'Sound card, volumes, mute, sync test, output', onclick: openMixer }, names ? '🎚 Mixer' : '🔌 Connect sound card')];
  }
  function syncAudioButtons() {
    const m = show.audio.master;
    document.querySelectorAll('.tbtn[data-akey]').forEach(b => b.classList.toggle('on', b.dataset.akey === 'dyn' ? !!dynCfg().comp.on : b.dataset.akey === 'fx' ? vstOnCount() > 0 : !!m[b.dataset.akey]));
    document.querySelectorAll('.tbtn[data-akey="auto"]').forEach(b => { const t = T(autoLabel()); if (b.textContent !== t) b.textContent = t; });
    document.querySelectorAll('.tbtn[data-akey="fx"]').forEach(b => { const t = T(vstBtnText()); if (b.textContent !== t) b.textContent = t; b.classList.toggle('bad', [...VSTR.slots.values()].some(v => v.broken || v.err)); });
  }
  RENDER.audio = body => {
    body.innerHTML = '';
    const m = show.audio.master;
    masterCanvas.classList.toggle('thin', meterThin());
    const [bMon, bMono, bLim, bDyn, bFx, bAuto, bMix] = audioButtons();
    put(body, el('div', { class: 'aud2' },
      el('div', { class: 'master-top' },
        masterCanvas,
        el('div', { class: 'master-side' },
          el('div', { class: 'aud-view' },
            ...[['phase', 'Stereo / phase'], ['rta', 'RTA']].map(([v, t]) => el('button', { class: 'aseg' + ((settings.ui.audView || 'phase') === v ? ' on' : ''), onclick: () => { settings.ui.audView = v; saveSettings(); refresh('audio'); } }, t)),
            fbBadge, el('span', { class: 'grow' }), settings.ui.audView === 'rta' ? rtaTools() : null),
          ...(settings.ui.audView === 'rta'
            ? [rtaCanvas, fbBox, lufsBox]
            : [corrCanvas, el('div', { class: 'corr-scale' }, el('span', null, '−1 out of phase'), el('span', null, '0'), el('span', null, '+1 mono')), gonio, lufsBox]))),
      el('div', { class: 'aud-tools' }, bMon, bMono, bLim, bDyn, bFx, bAuto, el('span', { class: 'grow' }), bMix)));
    mixer.setMono(!!m.mono);
    fillFbList();
  };
  /* volumes and sound-card connections live in this pop-up so the main screen stays clean */
  function openMixer() {
    const body = el('div');
    rt.meters.clear();
    const m = show.audio.master;
    const [mFader, mDb] = chFader(null, m, -60, () => mixer.setMaster(m));
    mFader.dataset.masterFader = '1';
    const rows = el('div', { class: 'ch-list' });
    for (const a of show.audio.inputs) {
      const dev = rt.devices.audio.find(d => d.id === a.deviceId);
      rows.append(chRow({ id: a.id, name: a.name, cfg: a,
        sub: `${dev ? dev.label.replace(/\s*\(.*?\)\s*$/, '') + (rt.audFail.has(a.id) ? ' — reconnecting…' : '') : (a.deviceLabel ? a.deviceLabel.replace(/\s*\(.*?\)\s*$/, '') + ' — not found, waiting for it…' : 'device missing — click ⚙')} · ${a.channel === 'stereo' ? 'stereo' : a.channel === 'mix' ? 'mono' : 'in ' + a.channel}${a.delay ? ` · ${a.delay} ms` : ''}`,
        extra: el('button', { class: 'ch-set', title: 'Choose sound card / input, delay', onclick: () => inputSettings(a) }, '⚙') }));
    }
    rows.append(chRow({ id: 'media', name: 'Videos', sub: 'opening / closing videos', cfg: show.audio.media }));
    // recording tracks 2…6: switched on here; the numbered buttons on each input send it to them
    const trRows = el('div', { class: 'ch-list tr-list' });
    for (const t of tracksCfg()) {
      const on = el('input', { type: 'checkbox', checked: !!t.on, title: t.on ? 'Recorded — click to stop recording this track' : 'Click to record this track too', onchange: () => {
        t.on = on.checked; changed(); applyTracks(); vstSync();
        logEvent('AUDIO', `recording track ${t.n} (${trackName(t)}) ${t.on ? 'on' : 'off'} · tracks on: ${tracksOn().map(x => x.n).join(', ') || 'none'}`);
        if (rt.rec) toast('Recording now: the file keeps the tracks it started with — the change is in the next recording.', '');
        openMixer();
      } });
      const name = el('input', { type: 'text', class: 'tr-name', value: t.name || '', placeholder: `Track ${t.n}`, maxlength: 40, oninput: () => { t.name = name.value; changed(); } });
      const head = el('label', { class: 'tr-head' }, on, el('b', { class: 'mono' }, String(t.n)), name);
      if (!t.on) { trRows.append(el('div', { class: 'ch tr-off' }, el('span'), head)); continue; }
      const row = chRow({ id: 'tr:' + t.n, name: head, cfg: t, onChange: () => applyTracks() });
      trRows.append(row);
    }
    put(body,
      el('h3', null, 'Sound cards & inputs'),
      show.audio.inputs.length ? null : el('div', { class: 'status-bad', style: 'margin-bottom:8px' }, 'No sound card connected yet. Click “+ Connect sound card”.'),
      tracksOn().length ? el('div', { class: 'muted', style: 'font-size:.82em;margin:-2px 0 4px' }, 'Numbered buttons: which recording tracks the input also goes to (after its fader). Every input always goes to the program (track 1).') : null,
      rows,
      el('div', { class: 'row wrap', style: 'gap:8px;margin:10px 0 4px' },
        el('button', { class: 'btn primary', onclick: () => inputSettings(null) }, '+ Connect sound card / input'),
        el('button', { class: 'btn', onclick: async () => { await refreshDevices(); toast(`Found ${rt.devices.audio.length} audio devices.`); openMixer(); } }, '↻ Rescan devices'),
        el('button', { class: 'btn', onclick: openSyncTest }, '⏱ Sync test')),
      el('div', { class: 'muted', style: 'font-size:.85em' }, 'Click ⚙ on an input to pick which sound card and which channels it uses (capture card, SSL, etc.). FX: VST3 plug-ins on that input.'),
      el('h3', null, 'Recording tracks'),
      el('div', { class: 'muted', style: 'font-size:.85em;margin-bottom:6px' }, `Track 1 is the program — the stream and the recording's first track. Tick tracks 2–6 to record more sound tracks into the same MP4 file (like OBS): for example the pulpit alone, or the room. Name them, send inputs to them with the numbered buttons above, and give each its own plug-ins (FX) — these change only that track, never the stream.${rt.eng ? '' : ' Extra tracks are recorded with the native engine (Settings → Video output).'}`),
      trRows,
      el('h3', null, 'Program playback (e.g. SSL 2 → TC Electronic meter)'),
      el('div', { class: 'field' }, el('span', null, 'Play the program on'),
        select([['', 'Off'], ...outChoices()],
          settings.playbackOut && settings.playbackOut.label ? settings.playbackOut.label + '|' + (settings.playbackOut.idx || 0) : '',
          async v => { if (!v) settings.playbackOut = null; else { const i = v.lastIndexOf('|'); settings.playbackOut = { label: v.slice(0, i), idx: +v.slice(i + 1) }; } saveSettings(); await applyPlayback(); openMixer(); })),
      rt.playNote ? el('div', { class: 'status-bad', style: 'font-size:.85em;margin-bottom:6px' }, rt.playNote) : null,
      slider({ label: 'Playback level', min: -40, max: 6, step: 0.5, value: settings.playbackGain ?? 0, reset: 0, fmt: v => `${v.toFixed(1)} dB`, onInput: v => { settings.playbackGain = v; mixer.setPlaybackLevel(v); saveSettings(); } }),
      el('div', { class: 'muted', style: 'font-size:.85em' }, 'Like Wirecast’s “Audio Playback”: the finished program sound (after the limiter) plays here all the time, whatever you do with 🎧 or Listen. Keep it at 0 dB so the meter reads the same as YouTube. The stream and the recording are not affected.'),
      el('h3', null, 'Headphones / monitor output'),
      el('div', { class: 'field' }, el('span', null, 'Send the sound to'),
        select([['', 'Windows default output'], ...outChoices()],
          settings.monitorOut && settings.monitorOut.label ? settings.monitorOut.label + '|' + (settings.monitorOut.idx || 0) : '',
          async v => { if (!v) settings.monitorOut = null; else { const i = v.lastIndexOf('|'); settings.monitorOut = { label: v.slice(0, i), idx: +v.slice(i + 1) }; } saveSettings(); await applyOutput(); openMixer(); })),
      rt.outNote ? el('div', { class: 'status-bad', style: 'font-size:.85em;margin-bottom:6px' }, rt.outNote) : null,
      el('div', { class: 'row wrap', style: 'gap:16px;margin:4px 0' },
        check(' Send the program sound there all the time (same as 🎧)', !!show.audio.master.monitor, v => { show.audio.master.monitor = v; mixer.setMaster(show.audio.master); changed(); refresh('audio'); })),
      slider({ label: 'Output level', min: -40, max: 0, step: 0.5, value: show.audio.master.monitorGain ?? -6, reset: -6, fmt: v => `${v.toFixed(1)} dB`, onInput: v => { show.audio.master.monitorGain = v; mixer.setMaster(show.audio.master); changed(); } }),
      el('div', { class: 'muted', style: 'font-size:.85em' }, 'Your headphones. 🎧 (program) and Listen (Preview) go here. Pick a different device than Program playback, so listening to the Preview never reaches the meter.'),
      settings.playbackOut && settings.monitorOut && settings.playbackOut.label === settings.monitorOut.label && (settings.playbackOut.idx || 0) === (settings.monitorOut.idx || 0)
        ? el('div', { class: 'status-bad', style: 'font-size:.85em;margin-top:4px' }, 'Headphones and Program playback are the same device — choose your headphones here.') : null,
      el('h3', null, 'Master volume'),
      el('div', { class: 'ch master-ch' }, el('span', { class: 'ch-mute ghost' }, ''), el('div', { class: 'ch-name' }, 'MASTER'), mFader, mDb, el('span')),
      el('div', { class: 'muted', style: 'font-size:.85em;margin-top:8px' }, 'Normally leave these at 0 and mix on your sound desk. LIMIT keeps peaks under the Out ceiling (DYN); AUTO holds the overall loudness at the target (right-click AUTO for its settings).'),
      el('div', { class: 'row', style: 'margin-top:14px' }, el('span', { class: 'grow' }), el('button', { class: 'btn primary', onclick: () => closeModal() }, 'Done')));
    openModal('Audio mixer & sound card', body);
  }
  /* ---------- VST3 plug-ins (inserts) on the master, on every input and on every recording track ----------
     They run in their own program (ls-vst), one chain each: '' the master, 'ch:<input id>' an input ('ch:media' the
     videos), 'tr:<n>' recording track n. Each insert stage runs a fixed time behind (50 ms + its plug-ins' own delay),
     so a late answer never makes a gap; a crashed plug-in host means the sound simply goes on untouched.
     Timing: all inputs share one delay (the longest input chain) and the master and the tracks share another, so every
     input, the program and every track stay lined up; the picture waits for the two together. */
  const VSTR = { started: false, ready: false, missing: false, slots: new Map(), stats: null, cstats: new Map(), portOK: new Set(), list: null, scanning: null, prog: null, redraw: null, lateAt: 0, editT: new Map(), loggedDry: 0 };
  const VST_BASE_MS = 50;
  const vstIns = () => { const m = show.audio.master; if (!Array.isArray(m.inserts)) m.inserts = []; return m.inserts; };
  /* recording tracks 2…6 (OBS-style): track 1 is the program (the stream); the others go into the recording only */
  const TRACK_NS = [2, 3, 4, 5, 6];
  function tracksCfg() {
    const A = show.audio;
    if (!Array.isArray(A.tracks)) A.tracks = [];
    for (const n of TRACK_NS) if (!A.tracks.find(t => t.n === n)) A.tracks.push({ n, on: false, name: '', gain: 0, mute: false, inserts: [] });
    A.tracks = A.tracks.filter(t => TRACK_NS.includes(t.n)).sort((x, y) => x.n - y.n);
    return A.tracks;
  }
  const tracksOn = () => tracksCfg().filter(t => t.on);
  const trackName = t => String(t.name || '').trim() || `Track ${t.n}`;
  function applyTracks() { mixer.setTracks(tracksOn().map(t => ({ n: t.n, gain: t.gain || 0, mute: !!t.mute }))); }
  // the settings object of a chain's place in the mixer (null: it is not there any more)
  function chainCfg(chain) {
    if (!chain) return show.audio.master;
    if (chain === 'ch:media') return show.audio.media;
    if (chain.startsWith('ch:')) return show.audio.inputs.find(a => a.id === chain.slice(3)) || null;
    if (chain.startsWith('tr:')) return tracksCfg().find(t => t.n === +chain.slice(3)) || null;
    return null;
  }
  function chainIns(chain) {
    const c = chainCfg(chain);
    if (!c) return [];
    if (!Array.isArray(c.inserts)) c.inserts = [];
    return c.inserts;
  }
  const chainName = chain => !chain ? 'Master' : chain === 'ch:media' ? 'Videos' : chain.startsWith('tr:') ? trackName(chainCfg(chain) || { n: +chain.slice(3) }) : ((chainCfg(chain) || {}).name || 'Input');
  // every chain that runs: the master, every input (and the videos), the tracks that are on
  const stripChains = () => [...show.audio.inputs.map(a => 'ch:' + a.id), 'ch:media'];
  const busChains = () => ['', ...tracksOn().map(t => 'tr:' + t.n)];
  const allChains = () => [...busChains(), ...stripChains()];
  const allIns = () => allChains().flatMap(c => chainIns(c).map(x => ({ x, chain: c })));
  function findIns(id) { for (const c of allChains()) { const x = chainIns(c).find(i => i.id === id); if (x) return { x, chain: c }; } return { x: null, chain: null }; }
  const vstActive = () => allIns().length > 0 && !VSTR.missing;
  const vstOnCount = (chain = '') => chainIns(chain).filter(x => !x.bypass).length;
  const vstBtnText = (chain = '') => { const n = chainIns(chain).length, on = vstOnCount(chain); return n ? `FX ${on}${on !== n ? '/' + n : ''}` : 'FX'; };
  const b64of = u8 => { let s2 = ''; for (let i = 0; i < u8.length; i += 0x8000) s2 += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s2); };
  const bytesOf = b => { const s2 = atob(b); const u = new Uint8Array(s2.length); for (let i = 0; i < s2.length; i++) u[i] = s2.charCodeAt(i); return u; };
  // a chain's own plug-in delay: every loaded plug-in's (bypassed ones too, so bypass never moves the timing)
  function chainLat(chain) { let lat = 0; for (const x of chainIns(chain)) { const st = VSTR.slots.get(x.id); if (st && st.ok) lat += st.lat || 0; } return lat; }
  // a stage's delay (samples): 50 ms for the round trip + its longest chain; 0 when none of its chains has plug-ins
  function stageD(chains) {
    const used = chains.filter(c => chainIns(c).length);
    if (!used.length || VSTR.missing) return 0;
    return Math.round(mixer.ctx.sampleRate * VST_BASE_MS / 1000) + Math.max(0, ...used.map(chainLat));
  }
  const vstD = () => stageD(busChains());
  const vstMs = () => mixer.insertD ? Math.round(mixer.insertD / mixer.ctx.sampleRate * 1000) : 0;
  function vstApplyD() {
    const before = mixer.insertD || 0, Ds = stageD(stripChains()), Db = stageD(busChains());
    // inputs: all delayed alike once any of them has plug-ins (the ones without just wait)
    for (const c of stripChains()) mixer.setChainInsert(c, !!Ds && chainIns(c).length > 0, Ds);
    for (const c of busChains()) mixer.setChainInsert(c, !!Db && chainIns(c).length > 0, Db);
    for (const t of tracksCfg()) if (!t.on) mixer.setChainInsert('tr:' + t.n, false, 0);
    if (!Db) mixer.setInserts(false, 0);
    mixer.insertD = Ds + Db; mixer.insertDs = Ds; mixer.insertDb = Db;
    mixer.setDelayComp(rt.eng ? 0 : vstMs()); // classic engine: the inputs' sound delay is shortened instead
    if ((mixer.insertD || 0) !== before) {
      logEvent('PLUGINS', `sound delay ${vstMs()} ms${Ds && Db ? ` (inputs ${Math.round(Ds / mixer.ctx.sampleRate * 1000)} + master ${Math.round(Db / mixer.ctx.sampleRate * 1000)})` : ''}`);
      if (rt.eng && ((rt.live && rt.live.viaEngine) || (rt.rec && rt.rec.viaEngine))) toast('The plug-in delay changed — sound/picture sync is corrected the next time you go live or record.', '');
    }
  }
  function vstLoad(x, chain) {
    VSTR.slots.set(x.id, { loading: true, ok: false, lat: (VSTR.slots.get(x.id) || {}).lat || 0, chain });
    S.vstCmd(['load', x.id, x.path, x.cid, chain], x.state ? bytesOf(x.state) : null);
    if (x.bypass) S.vstCmd(['bypass', x.id, '1']);
  }
  const vstOrder = chain => S.vstCmd(['order-chain', chain, ...chainIns(chain).map(x => x.id)]);
  const vstOrderAll = () => { for (const c of allChains()) if (chainIns(c).length) vstOrder(c); };
  async function vstSync() {
    if (!S.vstStart) return;
    const ins = allIns();
    if (!ins.length) {
      if (VSTR.started) { VSTR.started = false; VSTR.ready = false; VSTR.slots.clear(); await S.vstStop(); logEvent('PLUGINS', 'no plug-ins anywhere — plug-in host stopped'); }
      vstApplyD(); vstRedraw(); return;
    }
    if (!VSTR.started) {
      VSTR.started = true;
      const r = await S.vstStart({ rate: mixer.ctx.sampleRate });
      if (!r || r.error) { VSTR.started = false; VSTR.missing = true; toast(`Plug-ins: ${r ? r.error : 'no answer'}`, 'error'); vstApplyD(); vstRedraw(); return; }
      VSTR.missing = false;
      await vstAudioPath();
      if (r.ready) { VSTR.ready = true; for (const i of allIns()) vstLoad(i.x, i.chain); vstOrderAll(); }
      logEvent('PLUGINS', `plug-in host started · ${allChains().filter(c => chainIns(c).length).map(c => `${chainName(c)}: ${chainIns(c).map(x => x.name).join(' → ')}`).join(' · ')}`);
    } else if (VSTR.ready) {
      // load what is new, unload what is gone (or whose input / track went away), then the order
      const want = new Set(ins.map(i => i.x.id));
      for (const id of [...VSTR.slots.keys()]) if (!want.has(id)) { S.vstCmd(['close-edit', id]); S.vstCmd(['unload', id]); VSTR.slots.delete(id); }
      for (const i of ins) if (!VSTR.slots.has(i.x.id)) vstLoad(i.x, i.chain);
      vstOrderAll();
    }
    vstApplyD(); vstRedraw();
  }
  // the sound thread ↔ plug-in host lines, one per chain (straight to the main process; through the window if that does not answer)
  function vstPortFor(chain) {
    if (!S.isApp && !S.vstPortSink) return;
    const ch = new MessageChannel();
    if (S.isApp) window.postMessage({ t: 'ls-vst-port', chain }, '*', [ch.port2]); else S.vstPortSink(ch.port2, chain); // (the browser stand-in for tests)
    mixer.insertPort(ch.port1, chain);
    VSTR.portOK.delete(chain);
    setTimeout(() => { if (!VSTR.portOK.has(chain) && mixer.insNode(chain)) { mixer.insertPort(null, chain); logEvent('PLUGINS', `${chainName(chain)}: sound goes to the plug-ins through the window (the direct line did not answer)`); } }, 3000);
  }
  async function vstAudioPath() {
    await mixer.enableInserts((d, chain) => {
      chain = chain || '';
      if (d.pcm !== undefined) { S.vstAudio(d.seq, d.pcm, chain); return; } // relayed through the window
      if (d.portOk) { if (!VSTR.portOK.size) logEvent('PLUGINS', 'sound goes straight from the sound thread to the plug-ins'); VSTR.portOK.add(chain); return; }
      if (d.stats) vstStats(d.stats, chain);
    }, chain => vstPortFor(chain));
  }
  function vstStats(st, chain) {
    VSTR.cstats.set(chain, st);
    if (!chain) VSTR.stats = st;
    // untouched sound played while the plug-ins were running = they answered too late (or went away)
    const dryMs = Math.round(st.dry / mixer.ctx.sampleRate * 1000);
    if (VSTR.ready && dryMs > 20) VSTR.loggedDry += dryMs;
    const now = performance.now();
    if (VSTR.loggedDry && now - VSTR.lateAt > 10000) { VSTR.lateAt = now; logEvent('PLUGINS', `plug-ins answered late: ${VSTR.loggedDry} ms played without them (the sound did not stop)`); VSTR.loggedDry = 0; }
    if (VSTR.redrawStatus) VSTR.redrawStatus();
  }
  function vstRedraw() { if (VSTR.redraw) VSTR.redraw(); syncAudioButtons(); syncFxButtons(); }
  // the small FX buttons on the mixer's inputs and tracks
  function syncFxButtons() {
    document.querySelectorAll('.ch-fx[data-chain]').forEach(b => {
      const c = b.dataset.chain, t = vstBtnText(c);
      if (b.textContent !== t) b.textContent = t;
      b.classList.toggle('on', vstOnCount(c) > 0);
      b.classList.toggle('bad', chainIns(c).some(x => { const st = VSTR.slots.get(x.id); return st && (st.broken || st.err); }));
    });
  }
  // a plug-in's settings are kept in the show (fetched 2 s after you stop turning its knobs, and when its window closes)
  function vstWantState(id) {
    clearTimeout(VSTR.editT.get(id));
    VSTR.editT.set(id, setTimeout(() => { VSTR.editT.delete(id); S.vstCmd(['get-state', id]); }, 2000));
  }
  if (S.onVst) S.onVst((f, payload) => {
    const { x, chain } = findIns(f[1]), st = VSTR.slots.get(f[1]), where = x && chain ? ` (${chainName(chain)})` : '';
    switch (f[0]) {
      case 'ready':
        VSTR.ready = true; VSTR.slots.clear();
        logEvent('PLUGINS', `plug-in host ready (${f[1] || ''})`);
        for (const i of allIns()) vstLoad(i.x, i.chain);
        vstOrderAll(); vstApplyD();
        break;
      case 'loaded':
        if (!x) break;
        if (f[2] === '1') {
          VSTR.slots.set(x.id, { ok: true, lat: +f[3] || 0, name: f[4], nIn: +f[5], nOut: +f[6], chain });
          if (f[4] && f[4] !== x.name) x.name = f[4];
          logEvent('PLUGINS', `loaded ${x.name}${where}${+f[3] ? ` · own delay ${(+f[3] / mixer.ctx.sampleRate * 1000).toFixed(1)} ms` : ''}${+f[5] === 1 ? ' · mono' : ''}`);
        } else {
          VSTR.slots.set(x.id, { ok: false, err: f[3] || 'could not be loaded', lat: 0, chain });
          logEvent('PLUGINS', `${x.name}${where} could not be loaded: ${f[3]}`);
          toast(`Plug-in “${x.name}”${where} could not be loaded: ${f[3]}`, 'error');
        }
        vstApplyD(); vstRedraw();
        break;
      case 'latency':
        if (f[1] !== '*' && st) { st.lat = +f[2] || 0; vstApplyD(); vstRedraw(); }
        break;
      case 'state':
        if (x && payload) { const b = b64of(payload); if (b !== x.state) { x.state = b; changed(); } }
        break;
      case 'edited':
        if (x) vstWantState(x.id);
        break;
      case 'editor':
        if (st) st.editor = f[2] === 'open';
        if (f[2] === 'none' && x) toast(`“${x.name}” has no window of its own.`, '');
        vstRedraw();
        break;
      case 'broken':
        if (st) st.broken = true;
        if (x) { logEvent('PLUGINS', `${x.name}${where} crashed while processing — it is skipped now (the sound goes on)`); toast(`Plug-in “${x.name}”${where} crashed and is skipped now — the sound goes on without it. Remove it or reload the show.`, 'error'); }
        vstRedraw();
        break;
      case 'log': logEvent('PLUGINS', f.slice(1).join(' ')); break;
      case 'host-exit':
        VSTR.ready = false;
        for (const v of VSTR.slots.values()) { v.ok = false; v.loading = true; }
        if (VSTR.started) { logEvent('PLUGINS', `plug-in host stopped (code ${f[1]}) — restarting; the sound goes on without the plug-ins meanwhile`); toast('The plug-in host stopped — restarting it. The sound goes on meanwhile.', 'error'); }
        vstRedraw();
        break;
    }
  });
  if (S.onVstAudio) S.onVstAudio(d => mixer.insertReply(d));
  if (S.onVstScan) S.onVstScan(p => { VSTR.prog = p; if (VSTR.redrawStatus) VSTR.redrawStatus(); });
  async function vstScan(force) {
    if (!S.vstScan) return null;
    if (!VSTR.scanning) VSTR.scanning = S.vstScan(force, settings.vstFolders || []).then(r => {
      VSTR.prog = null;
      if (r && !r.error) { VSTR.list = r; logEvent('PLUGINS', `found ${r.plugins.length} plug-ins in ${r.modules} files${r.problems.length ? ` · ${r.problems.length} could not be opened: ${r.problems.slice(0, 5).join('; ')}` : ''}`); }
      else toast(`Plug-in scan: ${r ? r.error : 'no answer'}`, 'error');
      return r;
    }).finally(() => { VSTR.scanning = null; });
    return VSTR.scanning;
  }
  // effects only (instruments are hidden), sorted by maker then name
  const vstEffects = () => (VSTR.list ? VSTR.list.plugins : []).filter(p2 => !/Instrument/i.test(p2.sub) || /Fx/i.test(p2.sub))
    .sort((a, b) => (a.vendor || '').localeCompare(b.vendor || '') || a.name.localeCompare(b.name));
  // the plug-in list of one chain ('' = the master)
  function vstPage(chain = '') {
    const wrap = el('div', { class: 'vst-page' });
    const status = el('div', { class: 'vst-status' }), slotsBox = el('div', { class: 'vst-slots' }), pickBox = el('div');
    const isMaster = !chain, isTrack = chain.startsWith('tr:');
    let picking = false, q = '';
    const drawStatus = () => {
      status.innerHTML = '';
      const st = VSTR.cstats.get(chain), ins = chainIns(chain), sr = mixer.ctx.sampleRate;
      const myD = isMaster || isTrack ? mixer.insertDb || 0 : mixer.insertDs || 0, myMs = Math.round(myD / sr * 1000);
      let line;
      if (!S.vstStart) line = el('span', { class: 'muted' }, 'Plug-ins work in the Live Studio app on Windows.');
      else if (VSTR.missing) line = el('span', { class: 'status-bad' }, 'The plug-in host is missing from this installation — update Live Studio.');
      else if (!ins.length) line = el('span', { class: 'muted' }, myD ? (isMaster || isTrack ? `No plug-ins here. The sound waits ${myMs} ms anyway, to stay in step with the tracks that have plug-ins.` : `No plug-ins here. The sound waits ${myMs} ms anyway, to stay in step with the inputs that have plug-ins.`)
        : isMaster ? 'No plug-ins on the master. The sound goes straight through, with no delay.' : 'No plug-ins here. The sound goes straight through, with no delay.');
      else if (!VSTR.ready) line = el('span', { class: 'status-bad' }, 'Plug-in host starting… (the sound goes on untouched meanwhile)');
      else {
        const dry = st ? Math.round(st.dry / sr * 1000) : 0, own = Math.round(chainLat(chain) / sr * 1000);
        line = el('span', { class: dry > 20 ? 'status-bad' : 'status-ok' },
          isMaster ? `● Running · program sound ${myMs} ms behind${own ? ` (${own} ms of it from these plug-ins)` : ''} · total ${vstMs()} ms · ${rt.eng ? 'picture delayed to match' : 'inputs’ sound delay shortened to match'}`
            : `● Running · this sound ${myMs} ms behind${own ? ` (${own} ms of it from these plug-ins)` : ''} · total ${vstMs()} ms · ${rt.eng ? 'picture delayed to match' : 'inputs’ sound delay shortened to match'}`,
          dry > 20 ? ` · ${dry} ms late in the last second` : '');
      }
      put(status, line, VSTR.prog ? el('div', { class: 'muted' }, `Looking for plug-ins… ${VSTR.prog.i}/${VSTR.prog.n} ${VSTR.prog.module}`) : null);
    };
    const drawSlots = () => {
      slotsBox.innerHTML = '';
      const ins = chainIns(chain);
      ins.forEach((x, i) => {
        const st = VSTR.slots.get(x.id) || {};
        const state = st.broken ? el('span', { class: 'status-bad' }, 'crashed — skipped') : st.err ? el('span', { class: 'status-bad' }, st.err) : st.loading || (!st.ok && VSTR.started) ? el('span', { class: 'muted' }, 'loading…') : st.lat ? el('span', { class: 'muted' }, `delay ${(st.lat / mixer.ctx.sampleRate * 1000).toFixed(1)} ms`) : null;
        put(slotsBox, el('div', { class: 'vst-slot' + (x.bypass ? ' off' : '') + (st.broken || st.err ? ' bad' : '') },
          el('span', { class: 'vst-num mono' }, String(i + 1)),
          el('button', { class: 'btn vst-pwr' + (x.bypass ? '' : ' on'), title: x.bypass ? 'Bypassed — click to turn it on' : 'On — click to bypass', onclick: () => { x.bypass = !x.bypass; S.vstCmd(['bypass', x.id, x.bypass ? '1' : '0']); changed(); logEvent('PLUGINS', `${x.name} (${chainName(chain)}) ${x.bypass ? 'bypassed' : 'on'}`); drawSlots(); syncAudioButtons(); syncFxButtons(); } }, '⏻'),
          el('div', { class: 'vst-name' }, el('b', null, x.name), el('small', null, x.vendor || ''), state),
          el('button', { class: 'btn', disabled: !st.ok, title: 'Open the plug-in’s own window', onclick: () => S.vstCmd(['edit', x.id]) }, st.editor ? 'Window open' : 'Edit…'),
          el('button', { class: 'btn small', disabled: i === 0, title: 'Move up (earlier in the chain)', onclick: () => { ins.splice(i - 1, 0, ins.splice(i, 1)[0]); vstOrder(chain); changed(); drawSlots(); } }, '▲'),
          el('button', { class: 'btn small', disabled: i === ins.length - 1, title: 'Move down (later in the chain)', onclick: () => { ins.splice(i + 1, 0, ins.splice(i, 1)[0]); vstOrder(chain); changed(); drawSlots(); } }, '▼'),
          el('button', { class: 'btn small danger', title: isMaster ? 'Remove from the master' : 'Remove', onclick: () => { S.vstCmd(['close-edit', x.id]); ins.splice(i, 1); changed(); logEvent('PLUGINS', `removed ${x.name} (${chainName(chain)})`); vstSync(); } }, '✕')));
      });
      if (isMaster) document.querySelectorAll('.fx-dot').forEach(d2 => d2.classList.toggle('on', vstOnCount() > 0));
      if (ins.length < 8) put(slotsBox, el('button', { class: 'btn primary vst-add', onclick: () => { picking = !picking; drawPick(); if (picking && !VSTR.list) vstScan(false).then(drawPick); } }, picking ? 'Close the list' : '+ Add plug-in…'));
      drawStatus();
    };
    const drawPick = () => {
      pickBox.innerHTML = '';
      if (!picking) return;
      const search = el('input', { type: 'text', placeholder: 'Search (name or maker, e.g. L2, Waves, EQ)', value: q, style: 'flex:1' });
      const list = el('div', { class: 'vst-list' });
      const fill = () => {
        list.innerHTML = '';
        const words = q.toLowerCase().split(/\s+/).filter(Boolean);
        const all = vstEffects(), found = all.filter(p2 => words.every(w => `${p2.name} ${p2.vendor} ${p2.sub}`.toLowerCase().includes(w)));
        if (VSTR.scanning && !VSTR.list) { put(list, el('div', { class: 'muted' }, 'Looking for plug-ins… (the first time can take a minute — Waves especially)')); return; }
        if (!all.length) { put(list, el('div', { class: 'muted' }, 'No VST3 plug-ins found. They live in C:\\Program Files\\Common Files\\VST3 — install them there (Waves: through Waves Central) and click “Look again”.')); return; }
        for (const p2 of found.slice(0, 300)) put(list, el('button', { class: 'vst-item', onclick: () => {
          if (!chainCfg(chain)) return;
          const x = { id: uid('fx'), path: p2.path, cid: p2.cid, name: p2.name, vendor: p2.vendor, bypass: false, state: null };
          chainIns(chain).push(x); changed(); picking = false; q = '';
          logEvent('PLUGINS', `added ${p2.name} (${p2.vendor}) on ${chainName(chain)}`);
          vstSync(); drawPick(); drawSlots();
        } }, el('b', null, p2.name), el('small', null, `${p2.vendor}${p2.sub ? ' · ' + p2.sub.replace(/\|/g, ', ') : ''}`)));
        if (!found.length) put(list, el('div', { class: 'muted' }, 'Nothing matches.'));
      };
      search.addEventListener('input', () => { q = search.value; fill(); });
      put(pickBox, el('div', { class: 'vst-pick' },
        el('div', { class: 'row', style: 'gap:8px;margin-bottom:8px' }, search,
          el('button', { class: 'btn', disabled: !!VSTR.scanning, onclick: () => { vstScan(true).then(drawPick); drawPick(); } }, VSTR.scanning ? 'Looking…' : '↻ Look again'),
          el('button', { class: 'btn', title: 'Add a folder with VST3 plug-ins (besides the standard one)', onclick: async () => { const d = await S.vstPickFolder(); if (!d) return; settings.vstFolders = [...new Set([...(settings.vstFolders || []), d])]; saveSettings(); vstScan(false).then(drawPick); drawPick(); } }, '+ Folder…')),
        list,
        VSTR.list && VSTR.list.problems.length ? el('div', { class: 'muted', style: 'font-size:.82em;margin-top:6px' }, `${VSTR.list.problems.length} file(s) could not be opened: ${VSTR.list.problems.slice(0, 3).join('; ')}`) : null));
      fill();
      setTimeout(() => search.focus(), 0);
    };
    VSTR.redraw = () => { if (wrap.isConnected) drawSlots(); else VSTR.redraw = null; };
    VSTR.redrawStatus = () => { if (wrap.isConnected) drawStatus(); else VSTR.redrawStatus = null; };
    drawSlots();
    const about = isMaster
      ? 'VST3 plug-ins (e.g. Waves) on the program sound, top to bottom: after the master fader, before Live Studio’s compressor and limiter (keep LIMITER on as the last safety). They run in a separate program — if one crashes, the stream goes on without it. With plug-ins the sound runs about 50 ms behind; the picture is delayed to match. Settings made in a plug-in’s window are saved with the show.'
      : isTrack
        ? 'Plug-ins on this recording track only, top to bottom: after the inputs sent to it are mixed, before the track’s fader. The stream and the other tracks are not affected. Settings made in a plug-in’s window are saved with the show.'
        : 'Plug-ins on this input, top to bottom: after its low cut and voice compressor, before its fader — so they reach the program and every recording track it is sent to. They run in a separate program — if one crashes, the sound goes on without it. Settings made in a plug-in’s window are saved with the show.';
    return put(wrap, status, slotsBox, pickBox, el('div', { class: 'muted', style: 'font-size:.82em;margin-top:12px' }, about));
  }
  // plug-ins of an input or a recording track, in a window of their own (the master's are under DYN → PLUG-INS)
  function openInserts(chain) {
    const back = rt.insBack;
    rt.insBack = null;
    openModal(`Plug-ins — ${chainName(chain)}`, el('div', null, vstPage(chain),
      el('div', { class: 'row', style: 'margin-top:12px' }, el('span', { class: 'grow' }),
        el('button', { class: 'btn primary', onclick: () => {
          closeModal();
          if (VSTR.ready) for (const x of chainIns(chain)) if ((VSTR.slots.get(x.id) || {}).ok) S.vstCmd(['get-state', x.id]);
          if (back) back();
        } }, 'Done'))));
  }
  /* ---------- master dynamics: compressor + limiter (like a console's DYN screen) ---------- */
  const COMP_PRESETS = [
    ['Speech — gentle', { threshold: -24, ratio: 2.5, attack: 10, release: 150, knee: 6, makeup: 3 }],
    ['Worship / music — light', { threshold: -20, ratio: 2, attack: 20, release: 250, knee: 8, makeup: 2 }],
    ['Even it out — stronger', { threshold: -28, ratio: 4, attack: 5, release: 120, knee: 4, makeup: 6 }],
    ['Console style (−26 dB, 3:1)', { threshold: -26, ratio: 3, attack: 1, release: 144, knee: 2, makeup: 4 }]];
  const RATIOS = [1, 1.1, 1.3, 1.5, 1.7, 2, 2.5, 3, 3.5, 4, 5, 6, 8, 10, 20];
  /* AUTO (auto level): its settings live with the show (Audio → right-click AUTO, or DYN → AUTO LEVEL) */
  const AUTO_DEF = { target: -14, window: 'S', reaction: 8, up: 0.8, down: 0.8, maxUp: 12, maxDown: 12, dead: 0, gate: -45 };
  const AUTO_BEHAVIOUR = [
    ['Gentle (default)', { window: 'S', reaction: 8, up: 0.8, down: 0.8, dead: 0 }],
    ['Music — slow, keeps the dynamics', { window: 'L', reaction: 20, up: 0.4, down: 0.6, dead: 1 }],
    ['Speech — quicker between speakers', { window: 'S', reaction: 3, up: 1.5, down: 3, dead: 0.5 }]
  ];
  function autoCfg() {
    const m = show.audio.master, c = m.autoCfg || (m.autoCfg = {});
    for (const k in AUTO_DEF) if (typeof c[k] !== typeof AUTO_DEF[k]) c[k] = AUTO_DEF[k];
    return c;
  }
  const minus = v => (v < 0 ? '−' : '') + Math.abs(v);
  const autoLabel = () => `AUTO ${minus(autoCfg().target)}`;
  function dynCfg() {
    const m = show.audio.master;
    // fill in missing values on the SAME objects (an open DYN window keeps editing them)
    const fill = (o, def) => { for (const k in def) if (o[k] === undefined) o[k] = def[k]; return o; };
    m.dyn = m.dyn || {};
    m.dyn.comp = fill(m.dyn.comp || {}, { on: false, threshold: -24, ratio: 3, attack: 10, release: 150, knee: 2, makeup: 0 });
    m.dyn.lim = fill(m.dyn.lim || {}, { ceiling: -1, release: 100, arc: true, bits: 24, dither: 'type1', shaping: 'normal' });
    if (m.dyn.lim.threshold === undefined) m.dyn.lim.threshold = m.dyn.lim.ceiling;
    return m.dyn;
  }
  function openDynamics(tab0) {
    if (tab0) rt.dynTab = tab0;
    const d = dynCfg(), c = d.comp, l = d.lim, m = show.audio.master;
    const apply = () => { mixer.setMaster(m); changed(); };
    const graph = el('canvas', { width: 600, height: 600, class: 'dyn-graph' });
    const meters = el('canvas', { width: 240, height: 600, class: 'dyn-meters' });
    const body = el('div');
    const L2H = 380, L2P = 12; // fader / meter height and padding (css px) — the faders and meters share one scale
    const mk = w => { const cv = el('canvas', { class: 'l2-meter', style: `width:${w}px;height:${L2H + 2 * L2P}px` }); cv.width = Math.round(w * devicePixelRatio); cv.height = Math.round((L2H + 2 * L2P) * devicePixelRatio); return cv; };
    const L2 = { cIn: mk(92), cOut: mk(92), cAtt: mk(66), hold: { inL: -90, inR: -90, outL: -90, outR: -90, att: 0 }, lv: { inL: -90, inR: -90, outL: -90, outR: -90, att: 0 } };
    let picked = null; // the saved preset last loaded (so it can be updated or deleted)
    const mine = () => settings.dynPresets || (settings.dynPresets = []);
    const draw = () => {
      body.innerHTML = '';
      const nameIn = el('input', { type: 'text', placeholder: 'Name for a new preset (e.g. Sunday sermon)', value: picked !== null && mine()[picked] ? mine()[picked].name : '', style: 'flex:1;min-width:120px' });
      const presetRow = el('div', { class: 'row wrap', style: 'gap:6px;margin:-2px 0 10px' }, nameIn,
        el('button', { class: 'btn small', onclick: () => {
          const n = nameIn.value.trim(); if (!n) { toast('Type a name for the preset first.', 'error'); return; }
          const L = mine(), i = L.findIndex(x => x.name === n), pr = { name: n, comp: clone(c), lim: clone(l), limiter: !!m.limiter };
          if (i >= 0) L[i] = pr; else L.push(pr);
          picked = i >= 0 ? i : L.length - 1; saveSettings(); toast(`Preset “${n}” saved.`, 'ok'); draw();
        } }, '★ Save as preset'),
        picked !== null && mine()[picked] ? el('button', { class: 'btn small danger', onclick: () => { const n = mine()[picked].name; settings.dynPresets.splice(picked, 1); picked = null; saveSettings(); toast(`Preset “${n}” deleted.`); draw(); } }, 'Delete “' + mine()[picked].name + '”') : null);
      const btnOn = (on, label, fn) => el('button', { class: 'btn dyn-on' + (on ? ' on' : ''), onclick: fn }, on ? `${label} ON` : `${label} OFF`);
      const ri = Math.max(0, RATIOS.findIndex(r => r >= c.ratio - 1e-6));
      const tab = rt.dynTab || 'comp';
      const presetSel = select([['', 'Presets…'], ...mine().map((p2, i) => ['u' + i, '★ ' + p2.name]), ...COMP_PRESETS.map((p2, i) => ['b' + i, p2[0]])], '', v => {
        if (!v) return;
        if (v[0] === 'u') { const pr = mine()[+v.slice(1)]; Object.assign(c, clone(pr.comp)); Object.assign(l, clone(pr.lim)); m.limiter = pr.limiter !== false; picked = +v.slice(1); }
        else { Object.assign(c, COMP_PRESETS[+v.slice(1)][1], { on: true }); picked = null; }
        apply(); draw(); syncAudioButtons();
      });
      const tabs = el('div', { class: 'dyn-tabs' },
        el('button', { class: 'btn dyn-tab' + (tab === 'comp' ? ' sel' : ''), onclick: () => { rt.dynTab = 'comp'; draw(); } }, 'COMPRESSOR', el('span', { class: 'dot' + (c.on ? ' on' : '') })),
        el('button', { class: 'btn dyn-tab' + (tab === 'lim' ? ' sel' : ''), onclick: () => { rt.dynTab = 'lim'; draw(); } }, 'LIMITER', el('span', { class: 'dot' + (m.limiter ? ' on' : '') })),
        el('button', { class: 'btn dyn-tab' + (tab === 'fx' ? ' sel' : ''), title: 'VST3 plug-ins on the master (inserts)', onclick: () => { rt.dynTab = 'fx'; draw(); } }, 'PLUG-INS', el('span', { class: 'dot fx-dot' + (vstOnCount() ? ' on' : '') })),
        el('button', { class: 'btn dyn-tab' + (tab === 'auto' ? ' sel' : ''), title: 'AUTO: automatic level toward the target loudness', onclick: () => { rt.dynTab = 'auto'; draw(); } }, 'AUTO LEVEL', el('span', { class: 'dot' + (m.auto ? ' on' : '') })),
        el('span', { class: 'grow' }), tab === 'fx' || tab === 'auto' ? null : presetSel);
      // AUTO LEVEL: target, how it measures, how fast and how far it may move — and a graph of the last minute
      const autoPage = () => {
        const C = autoCfg();
        const set = (k, v) => { C[k] = v; if (k === 'maxUp' || k === 'maxDown') { rt.autoDb = clamp(rt.autoDb || 0, -C.maxDown, C.maxUp); mixer.setAuto(rt.autoDb); } changed(); syncAudioButtons(); drawAutoGraph(rt.autoGraph); };
        const seg = (opts, cur, fn) => el('div', { class: 'seg' }, opts.map(([v, t, tip]) => el('button', { class: 'btn small' + (cur === v ? ' sel' : ''), title: tip || null, onclick: () => fn(v) }, t)));
        const lrow = (label, ctl) => el('div', { class: 'row', style: 'gap:10px;align-items:center;margin:6px 0' }, el('span', { class: 'lbl', style: 'width:calc(165px * var(--scale));flex:none;font-weight:600' }, label), ctl);
        const cv = el('canvas', { class: 'auto-graph', width: 1400, height: 330 }); rt.autoGraph = cv;
        // (the words in their own spans, so the interface language can change while this is open)
        const iNow = el('span'), iAuto = el('span'), iSt = el('span');
        const info = el('div', { class: 'auto-info mono' }, el('span', null, 'Now'), ': ', iNow, ' LUFS · ', el('span', null, 'auto'), ' ', iAuto, ' dB · ', iSt);
        rt.autoInfo = () => {
          const st = { off: 'off', frozen: 'frozen — holding its level', quiet: 'quiet — holding (below the gate)', ok: 'on target — holding', up: 'turning up', down: 'turning down' }[rt.autoState || 'off'];
          const l = rt.autoNow;
          setText(iNow, l === undefined || l <= -60 ? '—' : l.toFixed(1)); setText(iAuto, `${(rt.autoDb || 0) >= 0 ? '+' : ''}${(rt.autoDb || 0).toFixed(1)}`); setText(iSt, st);
        };
        rt.autoInfo();
        setTimeout(() => drawAutoGraph(cv), 0);
        const beh = AUTO_BEHAVIOUR.findIndex(([, b]) => Object.keys(b).every(k => C[k] === b[k]));
        return el('div', { class: 'auto-page' },
          el('div', { class: 'row wrap', style: 'gap:8px;margin-bottom:8px;align-items:center' },
            btnOn(!!m.auto, 'AUTO', () => { m.auto = !m.auto; changed(); draw(); refresh('audio'); syncAudioButtons(); }),
            el('button', { class: 'btn' + (rt.autoHold ? ' on dyn-on' : ''), title: 'Hold the level where it is now (e.g. during a quiet prayer) — press again to let AUTO work', onclick: () => { rt.autoHold = !rt.autoHold; logEvent('AUDIO', `auto level ${rt.autoHold ? 'frozen' : 'released'}`); draw(); } }, rt.autoHold ? '❄ FROZEN' : '❄ Freeze'),
            el('button', { class: 'btn', title: 'Back to 0 dB now', onclick: () => { rt.autoDb = 0; mixer.setAuto(0); rt.autoInfo(); } }, 'Reset to 0 dB'),
            el('span', { class: 'grow' }),
            select([...(beh < 0 ? [['', 'Behaviour: custom']] : []), ...AUTO_BEHAVIOUR.map(([n], i) => [i, n])], beh < 0 ? '' : beh, v => { if (v === '') return; Object.assign(C, AUTO_BEHAVIOUR[+v][1]); changed(); draw(); })),
          info, cv,
          el('div', { class: 'auto-legend' }, el('span', { style: 'color:#4ade80' }, '━ loudness'), el('span', { style: 'color:#60a5fa' }, '┅ target'), el('span', { style: 'color:#71717a' }, '┅ gate'), el('span', { style: 'color:#f59e0b' }, '━ AUTO gain (right scale)')),
          el('div', { class: 'dyn-wrap' },
            el('div', { class: 'dyn-col' },
              el('div', { class: 'auto-h' }, 'Target & measuring'),
              slider({ label: 'Target loudness', min: -30, max: -9, step: 0.5, value: C.target, reset: -14, fmt: v => `${minus(v)} LUFS`, onInput: v => set('target', v) }),
              lrow('Quick targets', seg([[-14, 'YouTube −14', 'YouTube, Spotify'], [-16, 'Apple −16', 'Apple Music / Podcasts'], [-23, 'Broadcast −23', 'EBU R128 television / radio']], C.target, v => { set('target', v); draw(); })),
              lrow('Measure over', seg([['M', 'Momentary 0.4 s', 'Reacts to every word — can pump'], ['S', 'Short 3 s', 'Like the Loudness meter (default)'], ['L', 'Long 10 s', 'The last 10 s, pauses left out — steadiest']], C.window, v => { set('window', v); draw(); })),
              slider({ label: 'Leave alone within', min: 0, max: 4, step: 0.5, value: C.dead, reset: 0, fmt: v => `±${v.toFixed(1)} LU`, onInput: v => set('dead', v) }),
              slider({ label: 'Ignore sound quieter than', min: -70, max: -20, step: 1, value: C.gate, reset: -45, fmt: v => `${minus(v)} LUFS`, onInput: v => set('gate', v) })),
            el('div', { class: 'dyn-col' },
              el('div', { class: 'auto-h' }, 'Speed & range'),
              slider({ label: 'Reaction time', min: 1, max: 60, step: 1, value: C.reaction, reset: 8, fmt: v => `${v} s`, onInput: v => set('reaction', v) }),
              slider({ label: 'Fastest turn up', min: 0.1, max: 6, step: 0.1, value: C.up, reset: 0.8, fmt: v => `${v.toFixed(1)} dB/s`, onInput: v => set('up', v) }),
              slider({ label: 'Fastest turn down', min: 0.1, max: 6, step: 0.1, value: C.down, reset: 0.8, fmt: v => `${v.toFixed(1)} dB/s`, onInput: v => set('down', v) }),
              slider({ label: 'Most it may boost', min: 0, max: 24, step: 0.5, value: C.maxUp, reset: 12, fmt: v => `+${v.toFixed(1)} dB`, onInput: v => set('maxUp', v) }),
              slider({ label: 'Most it may cut', min: 0, max: 24, step: 0.5, value: C.maxDown, reset: 12, fmt: v => `−${v.toFixed(1)} dB`, onInput: v => set('maxDown', v) }))),
          el('div', { class: 'muted', style: 'font-size:.82em;margin-top:8px' }, 'AUTO moves the whole mix slowly toward the target. Reaction time = how long it takes to fix most of a difference; the dB/s limits stop sudden jumps (a faster turn down than up catches loud moments without pumping quiet ones). “Leave alone within” stops it from chasing small changes; below “Ignore sound quieter than” (pauses, silence) it holds its level. It sits before the plug-ins, compressor and limiter. Right-click AUTO or click the Loudness box to open this page. Double-click a slider to reset it.'));
      };
      const compPage = () => el('div', { class: 'dyn-col' },
        el('div', { class: 'row', style: 'gap:8px;margin-bottom:10px' }, btnOn(c.on, 'COMPRESSOR', () => { c.on = !c.on; apply(); draw(); syncAudioButtons(); })),
        slider({ label: 'Threshold', min: -60, max: 0, step: 0.5, value: c.threshold, reset: -24, fmt: v => `${v.toFixed(1)} dB`, onInput: v => { c.threshold = v; apply(); } }),
        slider({ label: 'Ratio', min: 0, max: RATIOS.length - 1, step: 1, value: ri, reset: RATIOS.indexOf(3), fmt: v => `${RATIOS[v]}:1`, onInput: v => { c.ratio = RATIOS[v]; apply(); } }),
        slider({ label: 'Attack', min: 0, max: 120, step: 1, value: c.attack, reset: 10, fmt: v => `${v} ms`, onInput: v => { c.attack = v; apply(); } }),
        slider({ label: 'Release', min: 10, max: 1000, step: 1, value: c.release, reset: 150, fmt: v => `${v} ms`, onInput: v => { c.release = v; apply(); } }),
        slider({ label: 'Out gain', min: 0, max: 18, step: 0.5, value: c.makeup, reset: 0, fmt: v => `${v.toFixed(1)} dB`, onInput: v => { c.makeup = v; apply(); } }),
        el('div', { class: 'row', style: 'gap:10px;align-items:center;margin:6px 0' }, el('span', { class: 'lbl', style: 'width:calc(110px * var(--scale));font-weight:600' }, 'Knee'),
          el('div', { class: 'seg' }, [['HARD', 0], ['1', 2], ['2', 4], ['3', 6], ['4', 8], ['5', 10]].map(([t, k]) => el('button', { class: 'btn small' + (c.knee === k ? ' sel' : ''), onclick: () => { c.knee = k; apply(); draw(); } }, t)))),
        el('div', { class: 'muted', style: 'font-size:.82em;margin-top:10px' }, 'The compressor evens out the level before the limiter. It works on what the stream and recording hear, after the mixer. Double-click a slider to reset it.'));
      // the limiter page, laid out like an L2: input meters + Threshold, Out Ceiling + output meters, Atten, Release + ARC
      const limPage = () => {
        const thr = vfader({ min: -30, max: 0, value: l.threshold, reset: l.ceiling, fmt: v => v.toFixed(1), onInput: v => { l.threshold = v; apply(); } });
        const ceil = vfader({ min: -30, max: 0, value: l.ceiling, reset: -1, fmt: v => v.toFixed(1), onInput: v => { l.ceiling = v; apply(); } });
        const rel = vfader({ min: 0.01, max: 1000, log: true, value: l.release, reset: 100, round: v => v < 10 ? Math.round(v * 100) / 100 : v < 100 ? Math.round(v * 10) / 10 : Math.round(v), fmt: v => v.toFixed(v < 10 ? 2 : v < 100 ? 1 : 0), onInput: v => { l.release = v; apply(); } });
        const pk = k => el('button', { class: 'l2-pk mono', 'data-pk': k, title: 'Highest level — click to reset', onclick: () => { L2.hold[k] = k === 'att' ? 0 : -90; } }, '—');
        const sec = (name, peaks, row, foot) => el('div', { class: 'l2-sec' }, el('div', { class: 'l2-name' }, name), el('div', { class: 'l2-peaks' }, ...peaks), el('div', { class: 'l2-row' }, ...row), el('div', { class: 'l2-foot' }, ...foot));
        return el('div', { class: 'l2' + (m.limiter ? '' : ' off') },
          el('div', { class: 'l2-head' },
            btnOn(!!m.limiter, 'LIMITER', () => { m.limiter = !m.limiter; apply(); draw(); refresh('audio'); syncAudioButtons(); }),
            el('span', { class: 'l2-title' }, 'Peak limiter'), el('span', { class: 'grow' }),
            el('span', { class: 'l2-gain mono', title: 'How much the level is pushed up (ceiling − threshold)' }, `+${Math.max(0, l.ceiling - l.threshold).toFixed(1)} dB`)),
          el('div', { class: 'l2-body' },
            sec('Threshold', [pk('inL'), pk('inR')], [L2.cIn, thr.track], [thr.box, el('span', { class: 'l2-unit' }, 'dB')]),
            sec('Out Ceiling', [pk('outL'), pk('outR')], [ceil.track, L2.cOut], [ceil.box, el('span', { class: 'l2-unit' }, 'dB')]),
            sec('Atten', [pk('att')], [L2.cAtt], [el('span', { class: 'l2-unit' }, 'dB')]),
            sec('Release', [], [rel.track], [rel.box, el('span', { class: 'l2-unit' }, 'ms'),
              el('button', { class: 'btn l2-arc' + (l.arc ? ' on' : ''), title: 'ARC — automatic release: follows the music, longer when the limiter works all the time so it does not pump', onclick: () => { l.arc = !l.arc; apply(); draw(); } }, 'ARC')]),
            el('div', { class: 'l2-idr' },
              el('div', { class: 'l2-name' }, 'IDR'),
              el('div', { class: 'l2-idr-cols' },
                ...[['Quantize', 'bits', [[24, '24 bit'], [22, '22'], [20, '20'], [16, '16'], [12, '12'], [8, '8']]],
                  ['Dither', 'dither', [['none', 'None'], ['type1', 'Type 1'], ['type2', 'Type 2']]],
                  ['Shaping', 'shaping', [['none', 'None'], ['moderate', 'Moderate'], ['normal', 'Normal'], ['ultra', 'Ultra']]]].map(([name, key, opts]) =>
                  el('div', { class: 'l2-idr-col' }, el('div', { class: 'l2-sub' }, name),
                    ...opts.map(([v, t]) => el('button', { class: 'btn small l2-opt' + (l[key] === v ? ' sel' : ''), onclick: () => { l[key] = v; apply(); draw(); } }, t))))))),
          el('div', { class: 'l2-help' }, 'Works like an L2: lower the Threshold to make it louder — the level goes up by (ceiling − threshold) and a look-ahead brickwall stops every peak at the Out Ceiling. ARC makes the release follow the music. IDR rounds the output to the bits you choose (for YouTube 24 bit is right). Drag a fader (Shift = fine), mouse wheel, double-click to reset, or type in the box.'));
      };
      put(body,
        tabs,
        tab === 'fx' || tab === 'auto' ? null : presetRow,
        tab === 'auto' ? autoPage() : tab === 'fx' ? vstPage() : tab === 'lim' ? limPage() : el('div', { class: 'dyn-wrap' }, compPage(), el('div', { class: 'dyn-col dyn-vis' }, graph, meters)),
        el('div', { class: 'row', style: 'margin-top:12px' }, el('span', { class: 'grow' }), el('button', { class: 'btn primary', onclick: () => { closeModal(); refresh('audio'); if (VSTR.ready) for (const x of vstIns()) if ((VSTR.slots.get(x.id) || {}).ok) S.vstCmd(['get-state', x.id]); } }, 'Done')));
    };
    // live picture: the curve, where the sound is on it right now, and In / GR / Out meters
    const hist = { in: -90, comp: 0, lim: 0, out: -90 };
    const tick = () => {
      if (!body.isConnected) return;
      requestAnimationFrame(tick);
      if (!graph.isConnected) return; // limiter page open
      const now = performance.now(); if (now - (tick.at || 0) < 33) return; tick.at = now;
      const M = mixer.dynMeters(), A = rt.MA || { peakL: -90, peakR: -90 };
      hist.in = Math.max(M.in, hist.in - 1.5); hist.comp = Math.min(M.comp, hist.comp + 0.6); hist.lim = Math.min(M.lim, hist.lim + 0.6); hist.out = Math.max(Math.max(A.peakL, A.peakR), hist.out - 1.5);
      const g = graph.getContext('2d'), W = graph.width, H = graph.height, pad = 46, S = W - pad - 14;
      const X = db => pad + (db + 60) / 60 * S, Y = db => 14 + (1 - (db + 60) / 60) * S;
      g.clearRect(0, 0, W, H); g.fillStyle = '#0a0a0c'; g.fillRect(pad, 14, S, S);
      g.font = '18px Consolas, monospace'; g.fillStyle = '#8d8d96'; g.textAlign = 'right'; g.textBaseline = 'middle';
      for (let db = -60; db <= 0; db += 6) {
        g.fillStyle = '#26262b'; g.fillRect(X(db), 14, 1, S); g.fillRect(pad, Y(db), S, 1);
        if (db % 12 === 0) { g.fillStyle = '#8d8d96'; g.fillText(String(db), pad - 6, Y(db)); g.textAlign = 'center'; g.fillText(String(db), X(db), 14 + S + 18); g.textAlign = 'right'; }
      }
      const out = x => { let y = c.on ? compCurve(x, c.threshold, c.ratio, c.knee) + c.makeup : x; if (m.limiter) y = Math.min(y + Math.max(0, l.ceiling - l.threshold), l.ceiling); return y; };
      g.strokeStyle = '#3f3f46'; g.setLineDash([6, 6]); g.beginPath(); g.moveTo(X(-60), Y(-60)); g.lineTo(X(0), Y(0)); g.stroke(); g.setLineDash([]);
      if (c.on) { g.strokeStyle = 'rgba(234,179,8,.5)'; g.beginPath(); g.moveTo(X(c.threshold), 14); g.lineTo(X(c.threshold), 14 + S); g.stroke(); }
      if (m.limiter) { g.strokeStyle = 'rgba(239,68,68,.6)'; g.setLineDash([4, 4]); g.beginPath(); g.moveTo(pad, Y(l.ceiling)); g.lineTo(pad + S, Y(l.ceiling)); g.stroke(); g.setLineDash([]); }
      g.strokeStyle = '#4ade80'; g.lineWidth = 4; g.beginPath();
      for (let x = -60; x <= 0; x += 0.5) { const y = Math.max(-60, Math.min(0, out(x))); if (x === -60) g.moveTo(X(x), Y(y)); else g.lineTo(X(x), Y(y)); }
      g.stroke(); g.lineWidth = 1;
      if (hist.in > -60) { const xi = Math.min(0, hist.in), yo = Math.max(-60, Math.min(0, out(xi))); g.fillStyle = '#fff'; g.beginPath(); g.arc(X(xi), Y(yo), 9, 0, 7); g.fill(); }
      // meters: In · comp GR · limiter GR · Out
      const mg = meters.getContext('2d'), mw = meters.width, mh = meters.height, top = 14, bh = mh - 110, bw = 40;
      mg.clearRect(0, 0, mw, mh);
      const col = (i, label, v, gr) => {
        const x = 8 + i * (bw + 16);
        mg.fillStyle = '#0a0a0c'; mg.fillRect(x, top, bw, bh);
        if (gr) { const f = Math.min(1, -v / (label === 'LIM' ? 30 : 20)); mg.fillStyle = '#f59e0b'; mg.fillRect(x, top, bw, bh * f); }
        else { const f = Math.max(0, (v + 60) / 60); mg.fillStyle = v > -6 ? '#ef4444' : v > -18 ? '#eab308' : '#22c55e'; mg.fillRect(x, top + bh * (1 - f), bw, bh * f); }
        mg.fillStyle = '#d4d4d8'; mg.font = '700 28px Inter, Segoe UI, sans-serif'; mg.textAlign = 'center'; mg.fillText(label, x + bw / 2, top + bh + 36);
        mg.font = '600 24px Consolas, monospace'; mg.fillStyle = '#a1a1aa'; mg.fillText(gr ? (v < -0.05 ? v.toFixed(1) : '0') : (v <= -60 ? '−∞' : v.toFixed(0)), x + bw / 2, top + bh + 76);
      };
      col(0, 'In', hist.in, false); col(1, 'GR', hist.comp, true); col(2, 'LIM', hist.lim, true); col(3, 'Out', hist.out, false);
    };
    // L2-style meters: 0 dB at the top, −30 at the bottom, same scale as the faders next to them
    const drawL2 = () => {
      const k = devicePixelRatio, y = db => (L2P + L2H * Math.min(1, Math.max(0, -db / 30))) * k;
      const lvl = (cv, a, b, scaleLeft) => {
        const g = cv.getContext('2d'), W = cv.width, H = cv.height; g.clearRect(0, 0, W, H);
        const sw = 30 * k, bw = 22 * k, gap = 6 * k, x0 = scaleLeft ? sw : 4 * k;
        g.font = `600 ${12 * k}px Consolas, monospace`; g.textBaseline = 'middle'; g.textAlign = scaleLeft ? 'right' : 'left';
        for (let d = 0; d >= -30; d -= 3) { g.fillStyle = '#9fb0c2'; g.fillText(String(-d === 0 ? 0 : d), scaleLeft ? sw - 5 * k : x0 + 2 * bw + gap + 5 * k, y(d)); }
        [a, b].forEach((v, i) => {
          const x = x0 + i * (bw + gap);
          g.fillStyle = '#0b0f14'; g.fillRect(x, y(0), bw, y(-30) - y(0));
          g.fillStyle = '#1c2530'; for (let d = -3; d > -30; d -= 3) g.fillRect(x, y(d), bw, 1);
          if (v > -30) {
            const grd = g.createLinearGradient(0, y(-30), 0, y(0)); grd.addColorStop(0, '#16a34a'); grd.addColorStop(0.6, '#4ade80'); grd.addColorStop(0.8, '#facc15'); grd.addColorStop(0.95, '#ef4444');
            g.fillStyle = grd; g.fillRect(x, y(v), bw, y(-30) - y(v));
          }
        });
      };
      lvl(L2.cIn, L2.lv.inL, L2.lv.inR, true);
      lvl(L2.cOut, L2.lv.outL, L2.lv.outR, false);
      // attenuation: grows down from the top, 0 … 30 dB
      const g = L2.cAtt.getContext('2d'), W = L2.cAtt.width; g.clearRect(0, 0, W, L2.cAtt.height);
      const bw = 26 * k, x = 4 * k, ya = d => (L2P + L2H * Math.min(1, d / 30)) * k;
      g.fillStyle = '#0b0f14'; g.fillRect(x, ya(0), bw, ya(30) - ya(0));
      g.fillStyle = '#1c2530'; for (let d = 3; d < 30; d += 3) g.fillRect(x, ya(d), bw, 1);
      if (L2.lv.att > 0.05) { g.fillStyle = '#f59e0b'; g.fillRect(x, ya(0), bw, ya(L2.lv.att) - ya(0)); }
      g.font = `600 ${12 * k}px Consolas, monospace`; g.textBaseline = 'middle'; g.textAlign = 'left'; g.fillStyle = '#9fb0c2';
      for (let d = 0; d <= 30; d += 3) g.fillText(String(d), x + bw + 5 * k, ya(d));
      // highest levels, in the boxes over the meters
      for (const b of body.querySelectorAll('.l2-pk')) {
        const key = b.dataset.pk, v = L2.hold[key];
        b.textContent = key === 'att' ? (v > 0.05 ? v.toFixed(1) : '0.0') : (v <= -60 ? '−∞' : v.toFixed(1));
        b.classList.toggle('hot', key === 'outL' || key === 'outR' ? v > l.ceiling + 0.05 : key === 'att' ? v > 6 : false);
      }
    };
    const tickL2 = () => {
      if (!body.isConnected) return;
      requestAnimationFrame(tickL2);
      const now = performance.now(); if (now - (tickL2.at || 0) < 33) return; tickL2.at = now;
      if (!body.querySelector('.l2')) return;
      const [iL, iR] = mixer.limInput(), A = rt.MA || { peakL: -90, peakR: -90 }, att = m.limiter ? -mixer.dynMeters().lim : 0;
      const fall = (key, v) => { L2.lv[key] = Math.max(v, L2.lv[key] - 1.2); if (v > L2.hold[key]) L2.hold[key] = v; };
      fall('inL', iL); fall('inR', iR); fall('outL', A.peakL); fall('outR', A.peakR);
      L2.lv.att = Math.max(att, L2.lv.att - 0.8); if (att > L2.hold.att) L2.hold.att = att;
      drawL2();
    };
    draw();
    openModal('Master — compressor, limiter & plug-ins', body);
    requestAnimationFrame(tickL2);
    requestAnimationFrame(tick);
  }
  /* ---------- RTA: spectrum analyser with a feedback finder (Sound panel → RTA) ----------
     One fine analyser (16384 points) on the program, the Preview or any input. Shown as 1/1…1/24-octave bars or a line,
     averaged in power, with peak hold, A / C weighting, a +3 dB/oct tilt (pink noise reads flat), a stored reference
     curve, freeze and a waterfall. The feedback finder looks at the raw spectrum (not the bars) for a peak that is
     narrow (stands well above its ±1/6 octave), lasts and does not fade, and has no harmonics (a sung note has them);
     it is listed with its frequency, note, nearest 1/3-octave GEQ band and a PEQ cut, and written in the log. */
  const RTA_DEF = { src: 'program', bands: 3, view: 'bars', avg: 0.5, peak: true, hold: 2, weight: 'flat', tilt: false, top: 0, range: 84, fall: false, fb: true, sens: 0.5, floor: -60 };
  const rtaCfg = () => { const u = settings.ui; if (!u.rta) u.rta = {}; for (const k in RTA_DEF) if (!(k in u.rta)) u.rta[k] = RTA_DEF[k]; return u.rta; };
  const GEQ = [20, 25, 31.5, 40, 50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630, 800, 1000, 1250, 1600, 2000, 2500, 3150, 4000, 5000, 6300, 8000, 10000, 12500, 16000, 20000];
  const NOTE_N = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const hzTxt = f => f < 1000 ? `${Math.round(f)} ${T('Hz')}` : `${(f / 1000).toFixed(f < 10000 ? 2 : 1).replace(/\.?0+$/, '')} ${T('kHz')}`;
  const geqTxt = f => { const b = GEQ.reduce((a, c) => Math.abs(Math.log(c / f)) < Math.abs(Math.log(a / f)) ? c : a); return b < 1000 ? String(b) : `${b / 1000}k`; };
  const noteOf = f => { const m = 12 * Math.log2(f / 440) + 69, n = Math.round(m), c = Math.round((m - n) * 100); return `${NOTE_N[((n % 12) + 12) % 12]}${Math.floor(n / 12) - 1}${c ? (c > 0 ? ' +' : ' −') + Math.abs(c) + '¢' : ''}`; };
  const R = { cells: null, key: '', wKey: '', w: null, avg: null, fast: null, raw: null, val: null, peak: null, peakT: null, t: 0, freeze: false, mx: -1, my: -1, tracks: [], list: [], alertUntil: 0, alertF: 0, none: false };
  const rtaCanvas = el('canvas', { class: 'rta' });
  const fbBadge = el('span', { class: 'fb-badge', title: 'Feedback finder: a ringing frequency (Sound → RTA for the list)', onclick: () => { rtaCfg(); settings.ui.audView = 'rta'; saveSettings(); refresh('audio'); } });
  const fbBox = el('div', { class: 'fb-list' });
  rtaCanvas.addEventListener('pointermove', e => { const r = rtaCanvas.getBoundingClientRect(); R.mx = (e.clientX - r.left) * devicePixelRatio; R.my = (e.clientY - r.top) * devicePixelRatio; });
  rtaCanvas.addEventListener('pointerleave', () => { R.mx = R.my = -1; });
  rtaCanvas.addEventListener('dblclick', () => { R.freeze = !R.freeze; refresh('audio'); });
  // weighting / tilt per bin, in dB (display only — the feedback finder uses the plain spectrum)
  function rtaWeights(sr, n, c) {
    const key = `${sr}|${n}|${c.weight}|${c.tilt}`;
    if (R.wKey === key) return R.w;
    const w = new Float32Array(n), hz = sr / 2 / n;
    for (let i = 0; i < n; i++) {
      const f = Math.max(1, i * hz), f2 = f * f;
      let d = 0;
      if (c.weight === 'A') d = 20 * Math.log10((12194 ** 2 * f2 * f2) / ((f2 + 20.6 ** 2) * Math.sqrt((f2 + 107.7 ** 2) * (f2 + 737.9 ** 2)) * (f2 + 12194 ** 2))) + 2.0;
      else if (c.weight === 'C') d = 20 * Math.log10((12194 ** 2 * f2) / ((f2 + 20.6 ** 2) * (f2 + 12194 ** 2))) + 0.06;
      if (c.tilt) d += 3.01 * Math.log2(f / 1000);
      w[i] = Math.pow(10, d / 10);
    }
    R.wKey = key; R.w = w;
    return w;
  }
  // the cells shown: fractional-octave bands (power sum) or, for the fine line, one per screen column (max of its bins)
  function rtaCells(sr, n, c, px) {
    const key = `${sr}|${n}|${c.bands}|${c.bands ? 0 : px}`;
    if (R.key === key) return R.cells;
    const hz = sr / 2 / n, cells = [], L = Math.log10(20), S = 3;
    if (c.bands) {
      const k0 = Math.ceil(c.bands * Math.log2(20 / 1000)), k1 = Math.floor(c.bands * Math.log2(20000 / 1000));
      for (let k = k0; k <= k1; k++) { const fc = 1000 * Math.pow(2, k / c.bands), e = Math.pow(2, 1 / (2 * c.bands)); cells.push({ fc, lo: fc / e, hi: fc * e }); }
    } else {
      for (let x = 0; x < px; x++) { const lo = Math.pow(10, L + S * x / px), hi = Math.pow(10, L + S * (x + 1) / px); cells.push({ fc: Math.sqrt(lo * hi), lo, hi }); }
    }
    for (const q of cells) { q.i0 = Math.ceil(q.lo / hz); q.i1 = Math.min(n - 1, Math.floor(q.hi / hz)); q.ic = Math.min(n - 1, Math.round(q.fc / hz)); q.bw = (q.hi - q.lo) / hz; }
    R.key = key; R.cells = cells;
    R.val = new Float32Array(cells.length).fill(-140); R.peak = new Float32Array(cells.length).fill(-140); R.peakT = new Float64Array(cells.length);
    return cells;
  }
  // every meter tick (~30 / s): read the spectrum, average it, find feedback
  function rtaStep() {
    const c = rtaCfg(), view = settings.ui.audView === 'rta' && rtaCanvas.isConnected;
    if (!view && !c.fb) { mixer.rtaTap(null); fbBadge.style.display = 'none'; return; }
    const an = mixer.rtaTap(c.src);
    R.none = !an;
    const now = performance.now(), dt = Math.min(0.2, (now - (R.t || now)) / 1000); R.t = now;
    if (an) {
      const n = an.frequencyBinCount, sr = mixer.ctx.sampleRate, hz = sr / 2 / n;
      if (!R.raw || R.raw.length !== n) { R.raw = new Float32Array(n); R.avg = new Float32Array(n); R.fast = new Float32Array(n); }
      an.getFloatFrequencyData(R.raw);
      const a = 1 - Math.exp(-dt / Math.max(0.03, c.avg)), af = 1 - Math.exp(-dt / 0.1);
      for (let i = 0; i < n; i++) {
        const p = Math.pow(10, (R.raw[i] > -200 ? R.raw[i] : -200) / 10);
        if (!R.freeze) R.avg[i] += (p - R.avg[i]) * a;
        R.fast[i] += (p - R.fast[i]) * af;
      }
      if (c.fb) rtaFeedback(n, hz, now, c);
    }
    // badge (shows in both views) while a ringing frequency is fresh
    const on = c.fb && now < R.alertUntil;
    fbBadge.style.display = on ? '' : 'none';
    if (on) { const t = `⚠ ${hzTxt(R.alertF)}`; if (fbBadge.textContent !== t) fbBadge.textContent = t; }
    if (view) drawRta(c, now);
  }
  function rtaFeedback(n, hz, now, c) {
    const CAL = 13.56; // a full-scale sine reads 0 dBFS in its bin (Blackman window)
    const thr = 30 - 18 * c.sens, need = 2.0 - 1.4 * c.sens; // sensitivity 0…1: how far above its neighbours, how long
    const lv = i => 10 * Math.log10(R.fast[i] + 1e-20) + CAL;
    const prom = (i) => { // how far bin i stands above its ±1/6 octave (not counting itself and the bins next to it)
      const lo = Math.max(1, Math.round(i / 1.122)), hi = Math.min(n - 1, Math.round(i * 1.122)), skip = Math.max(3, Math.round(i * 0.012));
      let s = 0, k = 0;
      for (let j = lo; j <= hi; j++) if (Math.abs(j - i) > skip) { s += R.fast[j]; k++; }
      return k ? lv(i) - (10 * Math.log10(s / k + 1e-20) + CAL) : 0;
    };
    const peakNear = f => { const i = Math.round(f / hz), r = Math.max(2, Math.round(i * 0.02)); let b = -1, bv = -1; for (let j = Math.max(2, i - r); j <= Math.min(n - 3, i + r); j++) if (R.fast[j] > bv) { bv = R.fast[j]; b = j; } return b; };
    const cands = [];
    const i0 = Math.ceil(60 / hz), i1 = Math.min(n - 3, Math.floor(16000 / hz));
    for (let i = Math.max(3, i0); i <= i1; i++) {
      const v = R.fast[i];
      if (v < R.fast[i - 1] || v < R.fast[i + 1] || v <= R.fast[i - 2] || v <= R.fast[i + 2]) continue;
      const L = lv(i);
      if (L < c.floor) continue;
      const p = prom(i);
      if (p < thr) continue;
      cands.push({ i, L, p });
    }
    cands.sort((x, y) => y.p - x.p);
    const seen = new Set();
    for (const q of cands.slice(0, 8)) {
      const a = lv(q.i - 1), b = q.L, d = lv(q.i + 1), den = a - 2 * b + d, dl = den ? 0.5 * (a - d) / den : 0;
      const f = (q.i + Math.max(-0.5, Math.min(0.5, dl))) * hz;
      if (f < 4000) { // a sung / played note has harmonics; feedback is one pure tone
        const h2 = peakNear(f * 2), h0 = peakNear(f / 2);
        if ((h2 > 0 && prom(h2) > thr - 8) || (f / 2 > 60 && h0 > 0 && prom(h0) > thr - 8)) continue;
      }
      let t = R.tracks.find(x => Math.abs(x.f - f) / x.f < 0.02);
      if (!t) { t = { f, since: now, lv0: q.L, lv: q.L, last: now, flagged: false }; R.tracks.push(t); }
      t.f = t.f * 0.7 + f * 0.3; t.lv = q.L; t.last = now; seen.add(t);
      if (!t.flagged && (now - t.since) / 1000 >= need && t.lv >= t.lv0 - 3) { t.flagged = true; rtaFlag(t.f, t.lv, now, c); }
      if (t.flagged) { R.alertUntil = now + 4000; R.alertF = t.f; }
    }
    R.tracks = R.tracks.filter(x => now - x.last < 350);
  }
  function rtaFlag(f, L, now, c) {
    let e = R.list.find(x => Math.abs(x.f - f) / x.f < 0.03);
    const clock = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    if (e) { e.n++; e.f = f; e.L = L; e.at = clock; }
    else { e = { f, L, n: 1, first: clock, at: clock }; R.list.unshift(e); if (R.list.length > 12) R.list.pop(); }
    const src = rtaSrcName(c.src);
    logEvent('AUDIO', `feedback? ${Math.round(f)} Hz (${noteOf(f)}, GEQ ${geqTxt(f)}) at ${L.toFixed(0)} dBFS on ${src}${e.n > 1 ? ` · ${e.n}× so far` : ''}`);
    fillFbList();
  }
  const rtaSrcName = v => v === 'program' ? 'program' : v === 'preview' ? 'preview' : ((show.audio.inputs.find(a => a.id === v) || {}).name || v);
  function fillFbList() {
    if (!fbBox.isConnected && !R.list.length) return;
    fbBox.innerHTML = '';
    if (!rtaCfg().fb) { fbBox.style.display = 'none'; return; }
    fbBox.style.display = '';
    if (!R.list.length) { fbBox.append(el('div', { class: 'muted fb-empty' }, 'Feedback finder: listening… a ringing frequency will be listed here.')); return; }
    fbBox.append(el('div', { class: 'fb-head' }, el('b', null, 'Feedback'), el('span', { class: 'grow' }), el('button', { class: 'btn small ghost', title: 'Clear the list', onclick: () => { R.list = []; fillFbList(); } }, '✕')));
    for (const e of R.list) {
      const q = e.f >= 2000 ? 10 : e.f >= 500 ? 8 : 6;
      fbBox.append(el('div', { class: 'fb-row', title: `First at ${e.first}, last at ${e.at}` },
        el('b', { class: 'mono', translate: 'no' }, hzTxt(e.f)),
        el('span', { class: 'mono', translate: 'no' }, `${noteOf(e.f)} · GEQ ${geqTxt(e.f)}`),
        el('span', { class: 'muted' }, `PEQ −6 dB · Q ${q}`),
        el('span', { class: 'grow' }),
        el('span', { class: 'muted mono', translate: 'no' }, `${e.n}× · ${e.at}`)));
    }
  }
  // drawing
  const rtaCol = t => { // 0…1 → dark blue, cyan, green, yellow, red (the waterfall)
    const s = [[8, 10, 30], [20, 60, 160], [20, 170, 200], [40, 200, 90], [240, 220, 40], [240, 60, 40]];
    const x = Math.max(0, Math.min(0.999, t)) * (s.length - 1), i = Math.floor(x), f = x - i;
    return s[i].map((v, k) => Math.round(v + (s[i + 1][k] - v) * f));
  };
  function drawRta(c, now) {
    const r = cssSize(rtaCanvas), k = devicePixelRatio;
    const W = Math.max(40, Math.round(r.width * k)), H = Math.max(40, Math.round(r.height * k));
    if (rtaCanvas.width !== W || rtaCanvas.height !== H) { rtaCanvas.width = W; rtaCanvas.height = H; R.fallImg = null; }
    const g = rtaCanvas.getContext('2d');
    g.clearRect(0, 0, W, H); g.fillStyle = '#0a0a0c'; g.fillRect(0, 0, W, H);
    const left = 30 * k, bottom = 15 * k, topM = 6 * k, PW = W - left - 4 * k;
    const fallH = c.fall ? Math.round((H - bottom) * 0.38) : 0, SH = H - bottom - topM - fallH - (fallH ? 4 * k : 0);
    const LX = Math.log10(20), xf = f => left + (Math.log10(f) - LX) / 3 * PW, top = c.top, bot = c.top - c.range;
    const y = d => topM + SH * (top - Math.max(bot, Math.min(top, d))) / c.range;
    g.font = `${9.5 * k}px Inter, Segoe UI, sans-serif`;
    // grid
    g.strokeStyle = '#202026'; g.lineWidth = 1; g.fillStyle = '#7d7d87'; g.textAlign = 'right'; g.textBaseline = 'middle';
    const step = c.range > 66 ? 12 : c.range > 36 ? 6 : 3;
    for (let d = Math.floor(top / step) * step; d >= bot; d -= step) { const yy = Math.round(y(d)) + 0.5; g.beginPath(); g.moveTo(left, yy); g.lineTo(W, yy); g.stroke(); g.fillText(String(d), left - 4 * k, yy); }
    for (const f of [20, 30, 40, 50, 60, 70, 80, 90, 100, 200, 300, 400, 500, 600, 700, 800, 900, 1000, 2000, 3000, 4000, 5000, 6000, 7000, 8000, 9000, 10000, 20000]) { const xx = Math.round(xf(f)) + 0.5; g.beginPath(); g.moveTo(xx, topM); g.lineTo(xx, topM + SH); g.stroke(); }
    g.textAlign = 'center'; g.textBaseline = 'alphabetic';
    for (const [f, t] of [[31.5, '31'], [63, '63'], [125, '125'], [250, '250'], [500, '500'], [1000, '1k'], [2000, '2k'], [4000, '4k'], [8000, '8k'], [16000, '16k']]) g.fillText(t, xf(f), H - 3 * k);
    if (R.none || !R.avg) { g.fillStyle = '#8d8d96'; g.textAlign = 'center'; g.fillText(T('No sound from this source'), left + PW / 2, topM + SH / 2); return; }
    const n = R.avg.length, sr = mixer.ctx.sampleRate, w = rtaWeights(sr, n, c), cells = rtaCells(sr, n, c, Math.round(PW / k));
    // values
    for (let j = 0; j < cells.length; j++) {
      const q = cells[j];
      let P = 0, v;
      if (c.bands) {
        if (q.i1 >= q.i0) { for (let i = q.i0; i <= q.i1; i++) P += R.avg[i] * w[i]; v = 10 * Math.log10(P + 1e-20) + 11.2; }
        else { v = 10 * Math.log10(R.avg[q.ic] * w[q.ic] * Math.max(0.05, q.bw) / 1.73 + 1e-20) + 13.56; }
      } else {
        if (q.i1 >= q.i0) { for (let i = q.i0; i <= q.i1; i++) P = Math.max(P, R.avg[i] * w[i]); } else P = R.avg[q.ic] * w[q.ic];
        v = 10 * Math.log10(P + 1e-20) + 13.56;
      }
      R.val[j] = v;
      if (v >= R.peak[j]) { R.peak[j] = v; R.peakT[j] = now; } else if (now - R.peakT[j] > c.hold * 1000) R.peak[j] = Math.max(v, R.peak[j] - 15 * 0.033);
    }
    // stored reference curve
    if (c.ref && c.ref.f) { g.strokeStyle = 'rgba(200,200,210,.55)'; g.lineWidth = 1.5 * k; g.setLineDash([5 * k, 3 * k]); g.beginPath(); c.ref.f.forEach((f, j) => { const X = xf(f), Y = y(c.ref.v[j]); j ? g.lineTo(X, Y) : g.moveTo(X, Y); }); g.stroke(); g.setLineDash([]); }
    const grad = g.createLinearGradient(0, topM + SH, 0, topM);
    grad.addColorStop(0, '#14532d'); grad.addColorStop(0.55, '#22c55e'); grad.addColorStop(0.8, '#eab308'); grad.addColorStop(1, '#ef4444');
    if (c.bands && c.view === 'bars') {
      g.fillStyle = grad;
      for (let j = 0; j < cells.length; j++) { const q = cells[j], x0 = xf(Math.max(20, q.lo)) + 0.5 * k, x1 = xf(Math.min(20000, q.hi)) - 0.5 * k; if (x1 <= x0) continue; const Y = y(R.val[j]); g.fillRect(x0, Y, x1 - x0, topM + SH - Y); }
      if (c.peak) { g.fillStyle = '#f4f4f5'; for (let j = 0; j < cells.length; j++) { const q = cells[j], x0 = xf(Math.max(20, q.lo)) + 0.5 * k, x1 = xf(Math.min(20000, q.hi)) - 0.5 * k; if (x1 > x0 && R.peak[j] > bot) g.fillRect(x0, y(R.peak[j]) - 1 * k, x1 - x0, 2 * k); } }
    } else {
      g.beginPath(); cells.forEach((q, j) => { const X = xf(q.fc), Y = y(R.val[j]); j ? g.lineTo(X, Y) : g.moveTo(X, Y); });
      g.lineTo(xf(cells[cells.length - 1].fc), topM + SH); g.lineTo(xf(cells[0].fc), topM + SH); g.closePath();
      g.fillStyle = 'rgba(34,197,94,.18)'; g.fill();
      g.beginPath(); cells.forEach((q, j) => { const X = xf(q.fc), Y = y(R.val[j]); j ? g.lineTo(X, Y) : g.moveTo(X, Y); }); g.strokeStyle = '#4ade80'; g.lineWidth = 1.6 * k; g.stroke();
      if (c.peak) { g.beginPath(); cells.forEach((q, j) => { const X = xf(q.fc), Y = y(R.peak[j]); j ? g.lineTo(X, Y) : g.moveTo(X, Y); }); g.strokeStyle = 'rgba(244,244,245,.6)'; g.lineWidth = 1 * k; g.stroke(); }
    }
    // feedback: a red mark over each ringing frequency
    for (const t of R.tracks) {
      if (!t.flagged) continue;
      const X = xf(t.f);
      g.fillStyle = '#ef4444'; g.beginPath(); g.moveTo(X, topM + 12 * k); g.lineTo(X - 6 * k, topM + 2 * k); g.lineTo(X + 6 * k, topM + 2 * k); g.closePath(); g.fill();
      g.strokeStyle = 'rgba(239,68,68,.6)'; g.lineWidth = 1.5 * k; g.beginPath(); g.moveTo(X, topM + 12 * k); g.lineTo(X, topM + SH); g.stroke();
      const lab = `${hzTxt(t.f)} · ${noteOf(t.f)}`;
      g.font = `700 ${11 * k}px Inter, Segoe UI, sans-serif`; g.textAlign = X + 10 * k + g.measureText(lab).width > W ? 'right' : 'left'; g.textBaseline = 'top'; g.fillStyle = '#fca5a5';
      g.fillText(lab, X + (g.textAlign === 'left' ? 8 : -8) * k, topM + 2 * k);
      g.font = `${9.5 * k}px Inter, Segoe UI, sans-serif`;
    }
    // waterfall: newest row on top
    if (fallH) {
      const fy = topM + SH + 4 * k, fw = Math.round(PW);
      if (!R.fallImg || R.fallImg.width !== fw || R.fallImg.height !== fallH) { R.fallImg = document.createElement('canvas'); R.fallImg.width = fw; R.fallImg.height = fallH; const fg = R.fallImg.getContext('2d'); fg.fillStyle = '#08080c'; fg.fillRect(0, 0, fw, fallH); }
      const fg = R.fallImg.getContext('2d');
      if (!R.freeze) {
        fg.drawImage(R.fallImg, 0, 0, fw, fallH - 1, 0, 1, fw, fallH - 1);
        const row = fg.createImageData(fw, 1);
        let j = 0;
        for (let x = 0; x < fw; x++) {
          const f = Math.pow(10, LX + 3 * (x + 0.5) / fw);
          while (j < cells.length - 1 && cells[j].hi < f) j++;
          const tt = Math.max(0, Math.min(1, (R.val[j] - bot) / c.range)), [rr, gg, bb] = rtaCol(tt * tt); // (squared: the noise floor stays dark)
          row.data.set([rr, gg, bb, 255], x * 4);
        }
        fg.putImageData(row, 0, 0);
      }
      g.drawImage(R.fallImg, left, fy);
    }
    // cursor: frequency, level and note under the mouse
    if (R.mx >= left && R.my >= 0 && R.my < topM + SH) {
      const f = Math.pow(10, LX + 3 * (R.mx - left) / PW);
      let j = 0; while (j < cells.length - 1 && cells[j].hi < f) j++;
      g.strokeStyle = 'rgba(255,255,255,.35)'; g.lineWidth = 1; g.beginPath(); g.moveTo(R.mx, topM); g.lineTo(R.mx, topM + SH); g.stroke();
      const t = `${hzTxt(f)} · ${R.val[j].toFixed(1)} dB · ${noteOf(f)}`;
      g.font = `600 ${11 * k}px Inter, Segoe UI, sans-serif`; const tw = g.measureText(t).width + 10 * k;
      const bx = Math.min(W - tw - 2 * k, Math.max(left, R.mx + 8 * k)), by = Math.max(topM + 2 * k, Math.min(topM + SH - 20 * k, R.my - 22 * k));
      g.fillStyle = 'rgba(10,10,12,.9)'; g.fillRect(bx, by, tw, 18 * k); g.fillStyle = '#f4f4f5'; g.textAlign = 'left'; g.textBaseline = 'middle'; g.fillText(t, bx + 5 * k, by + 9 * k);
    }
    if (R.freeze) { g.fillStyle = '#93c5fd'; g.font = `700 ${10 * k}px Inter, Segoe UI, sans-serif`; g.textAlign = 'right'; g.textBaseline = 'top'; g.fillText(T('❄ FROZEN'), W - 6 * k, topM + 2 * k); }
  }
  const RTA_BANDS = [[1, '1/1 oct'], [3, '1/3 oct'], [6, '1/6 oct'], [12, '1/12 oct'], [24, '1/24 oct'], [0, 'Fine line']];
  const rtaSources = () => [['program', 'Program mix'], ['preview', 'Preview'], ...show.audio.inputs.map(a => [a.id, a.name])];
  function rtaStore() { const c = rtaCfg(); if (!R.cells) return; c.ref = { f: R.cells.map(q => +q.fc.toFixed(1)), v: [...R.val].map(v => +v.toFixed(1)) }; saveSettings(); toast('RTA: this curve is kept as the reference (dashed line).', 'ok'); refresh('audio'); }
  function rtaTools() {
    const c = rtaCfg();
    const set = (k, v) => { c[k] = v; saveSettings(); refresh('audio'); };
    return el('div', { class: 'rta-tools' },
      select(rtaSources(), c.src, v => set('src', v), { title: 'What to look at' }),
      select(RTA_BANDS, c.bands, v => { c.bands = +v; if (!c.bands) c.view = 'line'; saveSettings(); refresh('audio'); }, { title: 'Band width' }),
      el('button', { class: 'btn small' + (c.ref ? ' on' : ''), title: c.ref ? 'Reference curve kept — click to replace it with the current curve; right-click to remove it' : 'Keep the current curve as a reference (dashed line) to compare with', onclick: rtaStore, oncontextmenu: e => { e.preventDefault(); delete c.ref; saveSettings(); refresh('audio'); } }, '📌'),
      el('button', { class: 'btn small' + (R.freeze ? ' on' : ''), title: 'Freeze the picture (double-click the graph does the same)', onclick: () => { R.freeze = !R.freeze; refresh('audio'); } }, '❄'),
      el('button', { class: 'btn small', title: 'RTA settings: bands, speed, peak hold, weighting, range, waterfall, feedback finder', onclick: openRtaSettings }, '⚙'));
  }
  function openRtaSettings() {
    const body = el('div');
    const draw = () => {
      const c = rtaCfg();
      const set = (k, v, re) => { c[k] = v; saveSettings(); refresh('audio'); if (re) draw(); };
      const pct = v => `${Math.round(v * 100)}%`;
      put(body,
        el('div', { class: 'row wrap', style: 'gap:12px;align-items:flex-end' },
          el('div', { class: 'field' }, el('span', null, 'Listen to'), select(rtaSources(), c.src, v => set('src', v))),
          el('div', { class: 'field' }, el('span', null, 'Bands'), select(RTA_BANDS, c.bands, v => { c.bands = +v; if (!c.bands) c.view = 'line'; saveSettings(); refresh('audio'); draw(); })),
          el('div', { class: 'field' }, el('span', null, 'Draw as'), select([['bars', 'Bars'], ['line', 'Line']], c.bands ? c.view : 'line', v => set('view', v), { disabled: c.bands ? null : true })),
          el('div', { class: 'field' }, el('span', null, 'Weighting'), select([['flat', 'Flat (Z)'], ['A', 'A'], ['C', 'C']], c.weight, v => set('weight', v)))),
        el('h4', null, 'Speed & peaks'),
        el('div', { class: 'row wrap', style: 'gap:6px;margin-bottom:4px' }, el('span', { class: 'muted', style: 'font-size:.85em' }, 'Speed'),
          [[0.125, 'Fast'], [0.5, 'Medium'], [1.5, 'Slow'], [4, 'Very slow']].map(([v, t]) => el('button', { class: 'btn small' + (Math.abs(c.avg - v) < 0.01 ? ' on' : ''), onclick: () => set('avg', v, true) }, t))),
        slider({ label: 'Averaging', min: 0.05, max: 5, step: 0.05, value: c.avg, reset: 0.5, fmt: v => `${v.toFixed(2)} s`, onInput: v => set('avg', v) }),
        check(' Peak hold', c.peak, v => set('peak', v)),
        slider({ label: 'Hold peaks for', min: 0.5, max: 10, step: 0.5, value: c.hold, reset: 2, fmt: v => `${v} s`, onInput: v => set('hold', v) }),
        el('h4', null, 'Scale'),
        slider({ label: 'Top', min: -40, max: 6, step: 1, value: c.top, reset: 0, fmt: v => `${v} dBFS`, onInput: v => set('top', v) }),
        slider({ label: 'Range', min: 24, max: 120, step: 6, value: c.range, reset: 84, fmt: v => `${v} dB`, onInput: v => set('range', v) }),
        check(' +3 dB per octave (pink noise reads flat — for tuning the room with pink noise)', c.tilt, v => set('tilt', v)),
        check(' Waterfall (spectrogram) under the graph — shows which frequency keeps ringing and for how long', c.fall, v => set('fall', v)),
        el('h4', null, 'Feedback finder'),
        check(' Look for feedback (also while the Stereo / phase view is shown)', c.fb, v => { set('fb', v); fillFbList(); }),
        slider({ label: 'Sensitivity', min: 0, max: 1, step: 0.05, value: c.sens, reset: 0.5, fmt: pct, onInput: v => set('sens', v) }),
        slider({ label: 'Ignore quieter than', min: -90, max: -20, step: 1, value: c.floor, reset: -60, fmt: v => `${v} dBFS`, onInput: v => set('floor', v) }),
        el('div', { class: 'muted', style: 'font-size:.85em;line-height:1.5;margin-top:6px' },
          'It looks for a peak that is narrow, lasts and does not fade, with no harmonics (a sung note has them). Higher sensitivity finds it sooner but may also mark a long, pure note (a flute, an organ pipe). It only sees what comes into Live Studio from the desk. Every find is written in the log.'),
        el('div', { class: 'row', style: 'gap:8px;margin-top:10px' },
          el('button', { class: 'btn', onclick: rtaStore }, '📌 Keep current curve as reference'),
          c.ref ? el('button', { class: 'btn', onclick: () => { delete c.ref; saveSettings(); refresh('audio'); draw(); } }, 'Remove reference') : null,
          el('span', { class: 'grow' }),
          el('button', { class: 'btn', onclick: () => { R.list = []; R.tracks = []; fillFbList(); } }, 'Clear feedback list')));
    };
    draw();
    openModal('RTA — spectrum analyser', body);
  }
  function drawMaster(A) {
    if (!masterCanvas.isConnected) return;
    const fit = (c) => { const r = cssSize(c); const w = Math.max(10, Math.round(r.width * devicePixelRatio)), h = Math.max(10, Math.round(r.height * devicePixelRatio)); if (c.width !== w || c.height !== h) { c.width = w; c.height = h; } return c.getContext('2d'); };
    let g = fit(masterCanvas); const W = masterCanvas.width, H = masterCanvas.height, k = devicePixelRatio;
    g.clearRect(0, 0, W, H);
    const top = 20 * k, bot = 20 * k, mh = H - top - bot;
    const y = db => top + mh * (1 - meterFrac(db));
    const scaleW = 24 * k, gap = 5 * k, bw = (W - scaleW - gap * 3) / 2;
    g.font = `${10 * k}px Inter, Segoe UI, sans-serif`; g.textAlign = 'right'; g.textBaseline = 'middle';
    let lastY = -1e9;
    const C = meterCol();
    for (const d of meterTicks()) { const yy = y(d); if (yy - lastY < 11 * k) continue; lastY = yy; g.fillStyle = d >= -6 ? '#d4d4d8' : '#8d8d96'; g.fillText(String(d), scaleW - 4 * k, yy); g.fillStyle = '#2a2a2f'; g.fillRect(scaleW, yy, W - scaleW, 1); }
    const bar = (i, peak, rms, hold, clip, label) => {
      const x = scaleW + gap + i * (bw + gap);
      g.fillStyle = '#0a0a0c'; g.fillRect(x, top, bw, mh);
      const grad = g.createLinearGradient(0, top + mh, 0, top);
      grad.addColorStop(0, C.dark); grad.addColorStop(meterFrac(-18), C.body); grad.addColorStop(meterFrac(-12), C.mid); grad.addColorStop(meterFrac(-6), '#f97316'); grad.addColorStop(meterFrac(-2), '#ef4444');
      g.fillStyle = grad; g.fillRect(x, y(peak), bw, top + mh - y(peak));
      g.fillStyle = 'rgba(255,255,255,.28)'; g.fillRect(x, y(rms), bw, top + mh - y(rms));
      g.fillStyle = hold > -3 ? '#ef4444' : '#f4f4f5'; g.fillRect(x, y(hold) - 1.5 * k, bw, 3 * k);
      g.fillStyle = clip ? '#ef4444' : '#2a1416'; g.fillRect(x, 2 * k, bw, 13 * k);
      // (thin bars: "M" instead of "MAX", and one number for both under them — see below)
      g.fillStyle = clip ? '#fff' : '#6b3a3d'; g.textAlign = 'center'; g.font = `700 ${9 * k}px Inter, Segoe UI, sans-serif`; g.fillText(thin ? 'M' : 'MAX', x + bw / 2, 9 * k);
      if (!thin) { g.fillStyle = '#ececef'; g.font = `600 ${11 * k}px Consolas, monospace`; g.fillText(hold <= -60 ? '-∞' : hold.toFixed(1), x + bw / 2, H - 9 * k); }
    };
    const thin = bw < 22 * k; // too narrow for a number under each bar
    bar(0, A.peakL, A.rmsL, A.holdL, A.clipL, 'L');
    bar(1, A.peakR, A.rmsR, A.holdR, A.clipR, 'R');
    if (thin) { const hm = Math.max(A.holdL, A.holdR); g.fillStyle = '#ececef'; g.font = `600 ${11 * k}px Consolas, monospace`; g.fillText(hm <= -60 ? '-∞' : hm.toFixed(1), scaleW + gap + bw + gap / 2, H - 9 * k); }
    // YouTube's peak ceiling (−1 dB)
    g.strokeStyle = '#ef4444'; g.lineWidth = 1.5 * k; g.setLineDash([4 * k, 3 * k]); g.beginPath(); g.moveTo(scaleW, y(-1)); g.lineTo(W, y(-1)); g.stroke(); g.setLineDash([]);
    // phase correlation
    g = fit(corrCanvas); const cw = corrCanvas.width, ch = corrCanvas.height;
    g.clearRect(0, 0, cw, ch);
    g.fillStyle = '#0a0a0c'; g.fillRect(0, 0, cw, ch);
    const grd = g.createLinearGradient(0, 0, cw, 0); grd.addColorStop(0, '#7f1d1d'); grd.addColorStop(0.45, '#3f2a10'); grd.addColorStop(0.55, '#123018'); grd.addColorStop(1, '#14532d');
    g.fillStyle = grd; g.fillRect(0, ch * 0.3, cw, ch * 0.4);
    g.fillStyle = '#52525b'; g.fillRect(cw / 2, 0, 1, ch);
    g.fillStyle = A.silent ? '#52525b' : A.corr < -0.2 ? '#ef4444' : A.corr < 0.2 ? '#f59e0b' : '#22c55e';
    g.fillRect((A.corr + 1) / 2 * cw - 4 * k, 0, 8 * k, ch);
    // stereo picture: a vertical line = mono, wider = more stereo, sideways = out of phase
    g = fit(gonio); const gw = gonio.width, gh = gonio.height;
    g.fillStyle = 'rgba(10,10,12,.5)'; g.fillRect(0, 0, gw, gh);
    g.strokeStyle = '#2a2a2f'; g.lineWidth = 1; g.beginPath(); g.moveTo(gw / 2, 0); g.lineTo(gw / 2, gh); g.moveTo(0, gh / 2); g.lineTo(gw, gh / 2); g.moveTo(gw / 2 - gh / 2, 0); g.lineTo(gw / 2 + gh / 2, gh); g.moveTo(gw / 2 + gh / 2, 0); g.lineTo(gw / 2 - gh / 2, gh); g.stroke();
    g.fillStyle = A.corr < 0 ? 'rgba(239,68,68,.75)' : 'rgba(74,222,128,.75)';
    const sc = Math.min(gw, gh) * 0.62;
    for (let i = 0; i < A.L.length; i += 2) { const l = A.L[i], r = A.R[i]; g.fillRect(gw / 2 + (r - l) * 0.7071 * sc, gh / 2 - (l + r) * 0.7071 * sc, 1.5 * k, 1.5 * k); }
    // loudness against the target (YouTube's −14 LUFS unless changed in the AUTO settings)
    const lu = v => v <= -60 ? '—' : v.toFixed(1), tg = autoCfg().target, yt = tg === -14;
    const d = A.lufsS - tg;
    const cls = A.lufsS <= -60 ? '' : d > 2 ? 'bad' : d < -4 ? 'low' : 'ok';
    const hint = A.lufsS <= -60 ? 'no sound' : yt ? (d > 2 ? `${d.toFixed(0)} dB louder than YouTube’s level — it will be turned down` : d < -4 ? `${(-d).toFixed(0)} dB quieter than YouTube’s level` : 'matches YouTube ✓')
      : (d > 2 ? `${d.toFixed(0)} dB louder than the target` : d < -4 ? `${(-d).toFixed(0)} dB quieter than the target` : 'matches the target ✓');
    lufsBox.innerHTML = `<div><span class="mlabel">Loudness</span><span class="hint">target ${minus(tg)}</span></div><div class="big ${cls}">${lu(A.lufsS)} <small>LUFS</small></div><div class="hint" style="margin:0">${hint}${rt.autoDb ? ` · auto ${rt.autoDb > 0 ? '+' : ''}${rt.autoDb.toFixed(1)} dB` : ''}${rt.autoHold && show.audio.master.auto ? ' · frozen' : ''}</div>`;
  }
  /* AUTO: slow automatic level toward the target loudness (only while there is sound). Every half second:
       measure (Momentary 0.4 s / Short 3 s / Long 10 s gated) → if louder than the gate and outside the dead band,
       move by (error ÷ reaction time) — never faster than the up / down speed, never beyond the boost / cut range.
     The last minute is kept for the graph in DYN → AUTO LEVEL. */
  const autoMeasure = (C, A) => C.window === 'M' ? A.lufsM : C.window === 'L' ? (A.lufsL ?? A.lufsS) : A.lufsS;
  setInterval(() => {
    const m = show.audio.master, C = autoCfg(), A = rt.MA;
    const l = A ? autoMeasure(C, A) : -70;
    let state = 'off';
    if (!m.auto || !A) { if (rt.autoDb) { rt.autoDb = 0; mixer.setAuto(0); } }
    else if (rt.autoHold) state = 'frozen';
    else if (l < C.gate) state = 'quiet';
    else {
      const err = C.target - l;
      if (Math.abs(err) <= C.dead) state = 'ok';
      else {
        const e = err - Math.sign(err) * C.dead;
        const step = clamp(e * 0.5 / Math.max(0.5, C.reaction), -C.down * 0.5, C.up * 0.5);
        rt.autoDb = clamp((rt.autoDb || 0) + step, -C.maxDown, C.maxUp);
        mixer.setAuto(rt.autoDb);
        state = step > 0 ? 'up' : 'down';
      }
    }
    rt.autoState = state; rt.autoNow = l;
    const H = rt.autoHist || (rt.autoHist = []);
    H.push({ l, g: rt.autoDb || 0, on: !!m.auto }); if (H.length > 120) H.shift();
    drawAutoGraph(rt.autoGraph);
    if (rt.autoInfo && rt.autoInfo.isConnected) rt.autoInfo();
  }, 500);
  // the last minute: loudness (green; grey when quieter than the gate), the target and its dead band, AUTO's gain (orange)
  function drawAutoGraph(cv) {
    if (!cv || !cv.isConnected) return;
    const C = autoCfg(), H0 = rt.autoHist || [], g = cv.getContext('2d'), W = cv.width, Hh = cv.height;
    const pl = 86, pr = 86, top = 18, bot = 40, gw = W - pl - pr, gh = Hh - top - bot;
    const lo = Math.min(-40, C.target - 16), hi = Math.max(-4, C.target + 8), rng = Math.max(6, C.maxUp, C.maxDown);
    const Y = v => top + (1 - (clamp(v, lo, hi) - lo) / (hi - lo)) * gh, YG = v => top + (1 - (v + rng) / (2 * rng)) * gh, X = i => pl + gw * (1 - (H0.length - 1 - i) / 119);
    g.clearRect(0, 0, W, Hh); g.fillStyle = '#0a0a0c'; g.fillRect(pl, top, gw, gh);
    g.font = '20px Consolas, monospace'; g.textBaseline = 'middle';
    for (let v = Math.ceil(lo / 6) * 6; v <= hi; v += 6) { g.fillStyle = '#1f1f24'; g.fillRect(pl, Y(v), gw, 1); g.fillStyle = '#8d8d96'; g.textAlign = 'right'; g.fillText(minus(v), pl - 10, Y(v)); }
    g.fillStyle = '#f59e0b'; g.textAlign = 'left';
    for (const v of [rng, rng / 2, 0, -rng / 2, -rng]) g.fillText((v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(Math.round(v)), pl + gw + 10, YG(v));
    g.fillStyle = '#8d8d96'; g.textAlign = 'center'; g.textBaseline = 'alphabetic';
    g.fillText('LUFS', pl / 2, Hh - 10); g.fillText(T('−60 s'), pl + 30, Hh - 10); g.fillText(T('now'), pl + gw - 20, Hh - 10); g.fillStyle = '#f59e0b'; g.fillText(T('dB'), pl + gw + pr / 2, Hh - 10);
    if (C.dead > 0) { g.fillStyle = 'rgba(96,165,250,.13)'; g.fillRect(pl, Y(C.target + C.dead), gw, Y(C.target - C.dead) - Y(C.target + C.dead)); }
    g.strokeStyle = '#60a5fa'; g.lineWidth = 2; g.setLineDash([10, 8]); g.beginPath(); g.moveTo(pl, Y(C.target)); g.lineTo(pl + gw, Y(C.target)); g.stroke();
    if (C.gate > lo) { g.strokeStyle = '#52525b'; g.beginPath(); g.moveTo(pl, Y(C.gate)); g.lineTo(pl + gw, Y(C.gate)); g.stroke(); }
    g.setLineDash([]);
    g.strokeStyle = 'rgba(245,158,11,.35)'; g.lineWidth = 1; g.beginPath(); g.moveTo(pl, YG(0)); g.lineTo(pl + gw, YG(0)); g.stroke();
    g.lineWidth = 3;
    for (let i = 1; i < H0.length; i++) { const a = H0[i - 1], b = H0[i]; if (a.l <= -60 || b.l <= -60) continue; g.strokeStyle = b.l < C.gate ? '#52525b' : '#4ade80'; g.beginPath(); g.moveTo(X(i - 1), Y(a.l)); g.lineTo(X(i), Y(b.l)); g.stroke(); }
    g.strokeStyle = '#f59e0b'; g.beginPath(); H0.forEach((b, i) => { const y = YG(clamp(b.g, -rng, rng)); if (i) g.lineTo(X(i), y); else g.moveTo(X(i), y); }); g.stroke();
    g.lineWidth = 1;
  }

  /* ================= audio / video sync test ================= */
  async function openSyncTest() {
    const inputs = show.audio.inputs;
    if (!inputs.length || !show.cameras.length) { toast('Add a camera and an audio input first.', 'error'); return; }
    const st = { input: inputs[0].id, cam: inputs[0].syncCam || show.cameras[0].id, running: false, audio: [], video: [], result: null };
    const body = el('div');
    const view = el('canvas', { width: 320, height: 180, style: 'width:100%;aspect-ratio:16/9;background:#000;border-radius:8px;display:block' });
    const live = el('div', { class: 'sync-live' });
    const draw = () => {
      body.innerHTML = '';
      engine.sourceViews.set(view, st.cam);
      const inp = inputs.find(i => i.id === st.input);
      const r = st.result;
      put(body,
        el('div', { class: 'muted', style: 'margin-bottom:10px;line-height:1.5' },
          'This measures how far the sound and picture from your capture card are apart, and fixes it. ',
          el('b', null, 'Clap your hands sharply in front of the camera, about once a second'),
          ' (or play an “AV sync test” flash-and-beep video on a phone held up to the camera). Keep other sounds quiet.'),
        el('div', { class: 'grid2' },
          el('div', { class: 'field' }, el('span', null, 'Camera'), select(show.cameras.map(c => [c.id, c.name]), st.cam, v => { st.cam = v; draw(); })),
          el('div', { class: 'field' }, el('span', null, 'Audio input'), select(inputs.map(i => [i.id, i.name]), st.input, v => { st.input = v; draw(); }))),
        view, live,
        el('div', { class: 'row', style: 'margin-top:10px' },
          el('button', { class: 'btn primary big', disabled: st.running, onclick: run }, st.running ? 'Listening… keep clapping' : (r ? '↻ Test again' : '▶ Start test (12 seconds)')),
          el('span', { class: 'grow' }),
          el('span', { class: 'muted' }, `Current delay on “${inp.name}”: ${inp.delay || 0} ms`)),
        r ? el('div', { class: 'sync-result ' + (r.ok ? 'ok' : 'bad') }, ...resultView(r, inp)) : null);
    };
    const resultView = (r, inp) => {
      if (!r.ok) return [el('b', null, 'Not enough claps detected.'), el('div', null, r.msg)];
      const ms = Math.round(r.offset);
      const lines = [el('div', { class: 'big' }, Math.abs(ms) < 15 ? 'In sync ✓' : ms > 0 ? `Sound arrives ${ms} ms before the picture` : `Sound arrives ${-ms} ms after the picture`),
        el('div', { class: 'muted' }, `Measured ${r.pairs} claps · spread ±${Math.round(r.spread)} ms${r.spread > 40 ? ' (uneven — try again with sharper claps)' : ''}`)];
      if (ms >= 0) {
        const want = clamp(ms, 0, 2000);
        lines.push(el('div', { class: 'row', style: 'margin-top:10px' },
          el('button', { class: 'btn primary', onclick: () => { inp.delay = want; mixer.update(inp.id, inp); inp.syncCam = st.cam; changed(); refresh('audio'); toast(`Audio delay set to ${want} ms.`, 'ok'); draw(); } }, `Fix it — set audio delay to ${want} ms`),
          el('span', { class: 'muted' }, 'Then run the test again to confirm.')));
      } else {
        lines.push(el('div', { style: 'margin-top:8px' }, 'The sound is later than the picture, so delaying the sound won’t help. Check the audio delay setting on your sound desk or camera, and set this input’s delay to 0.'),
          el('button', { class: 'btn small', style: 'margin-top:6px', onclick: () => { inp.delay = 0; mixer.update(inp.id, inp); changed(); refresh('audio'); draw(); } }, 'Set delay to 0'));
      }
      return lines;
    };
    async function run() {
      const inp = inputs.find(i => i.id === st.input);
      const strip = mixer.strips.get(inp.id);
      const cam = rt.cams.get(st.cam);
      if (!strip || !cam) { toast('That camera or audio input is not connected.', 'error'); return; }
      mixer.resume();
      st.running = true; st.audio = []; st.video = []; st.result = null; draw();
      try { if (!rt.syncWorklet) { await mixer.ctx.audioWorklet.addModule('sync-worklet.js'); rt.syncWorklet = true; } }
      catch (e) { st.running = false; toast('Sync test could not start: ' + e.message, 'error'); draw(); return; }
      const node = new AudioWorkletNode(mixer.ctx, 'onset-detector');
      strip.raw.connect(node);
      const ctx = mixer.ctx;
      const toPerf = t => { const ts = ctx.getOutputTimestamp(); return ts.performanceTime + (t - ts.contextTime) * 1000 - ((ctx.outputLatency || 0) + (ctx.baseLatency || 0)) * 1000; };
      node.port.onmessage = e => { if (e.data.type === 'onset') { st.audio.push(toPerf(e.data.t)); updLive(); } };
      // picture: watch brightness and movement in a tiny copy of each new frame
      const v = cam.v, c = document.createElement('canvas'); c.width = 64; c.height = 36;
      const g = c.getContext('2d', { willReadFrequently: true });
      let prev = null, base = 0, lastEv = 0, active = true;
      const onFrame = (now, meta) => {
        if (!active) return;
        g.drawImage(v, 0, 0, 64, 36);
        const d = g.getImageData(0, 0, 64, 36).data;
        let lum = 0, diff = 0;
        const cur = new Uint8Array(64 * 36);
        for (let i = 0, j = 0; i < d.length; i += 4, j++) { const y = (d[i] * 54 + d[i + 1] * 183 + d[i + 2] * 19) >> 8; cur[j] = y; lum += y; if (prev) diff += Math.abs(y - prev[j]); }
        const sig = prev ? diff / cur.length : 0;
        const t = (meta && meta.captureTime) || now;
        if (prev && sig > Math.max(6, base * 4) && t - lastEv > 300) { lastEv = t; st.video.push(t); updLive(); }
        base += (sig - base) * 0.08;
        prev = cur;
        v.requestVideoFrameCallback(onFrame);
      };
      v.requestVideoFrameCallback(onFrame);
      const t0 = performance.now();
      const tick = setInterval(updLive, 200);
      function updLive() {
        const left = Math.max(0, 12 - (performance.now() - t0) / 1000);
        live.innerHTML = `<span>🔊 sounds heard: <b>${st.audio.length}</b></span><span>🎥 movements/flashes seen: <b>${st.video.length}</b></span><span>${st.running ? Math.ceil(left) + ' s left' : ''}</span>`;
      }
      await new Promise(r => setTimeout(r, 12000));
      active = false; clearInterval(tick);
      try { strip.raw.disconnect(node); } catch (e) { /* */ }
      node.port.onmessage = null;
      st.running = false;
      // pair every sound with the nearest movement
      const diffs = [];
      for (const a of st.audio) {
        let best = null;
        for (const w of st.video) { const dd = w - a; if (Math.abs(dd) < 600 && (best === null || Math.abs(dd) < Math.abs(best))) best = dd; }
        if (best !== null) diffs.push(best);
      }
      if (diffs.length < 3) st.result = { ok: false, msg: `Heard ${st.audio.length} sounds and saw ${st.video.length} movements, but only ${diffs.length} matched. Clap closer to the camera and microphone, with your hands clearly in view.` };
      else {
        diffs.sort((x, y) => x - y);
        const med = diffs[Math.floor(diffs.length / 2)];
        const near = diffs.filter(x => Math.abs(x - med) < 120);
        const mean = near.reduce((a, b) => a + b, 0) / near.length;
        const spread = Math.sqrt(near.reduce((a, b) => a + (b - mean) ** 2, 0) / near.length);
        st.result = { ok: near.length >= 3, offset: mean, spread, pairs: near.length, msg: 'The measurements didn’t agree. Try again with sharper claps.' };
      }
      updLive(); draw();
    }
    draw(); updLiveInit();
    function updLiveInit() { live.innerHTML = '<span class="muted">Press Start, then clap.</span>'; }
    openModal('Audio / video sync test', body);
  }

  function inputSettings(a) {
    const isNew = !a;
    // a new input starts on the card the other inputs use (the main sound card — e.g. the SSL), else the SSL, else a capture card
    const usual = show.audio.inputs.map(x => rt.devices.audio.find(d => d.id === x.deviceId && d.id !== 'default' && d.id !== 'communications')).find(Boolean);
    const firstDev = usual || rt.devices.audio.find(d => /ssl/i.test(d.label) && d.id !== 'default' && d.id !== 'communications') || rt.devices.audio.find(d => /blackmagic|decklink/i.test(d.label)) || rt.devices.audio[0];
    const cfg = a ? clone(a) : { id: uid('in'), name: `Mic ${show.audio.inputs.length + 1}`, deviceId: (firstDev || {}).id || '', channel: 'stereo', gain: 0, mute: false, delay: 0, lowcut: false, voice: false, pan: 0 };
    // an existing input changes card / input at once (Dec 2026: before, only “Save” did it, and closing the window lost it)
    const liveApply = what => {
      if (isNew) return;
      a.deviceId = cfg.deviceId; a.channel = cfg.channel;
      rememberDevice(a, 'audio'); cfg.deviceLabel = a.deviceLabel; cfg.deviceIdx = a.deviceIdx;
      logEvent('AUDIO', `${a.name}: ${what} → ${what === 'card' ? a.deviceLabel : a.channel}`);
      changed(); openAudioInput(a, true).then(() => refresh('audio'));
    };
    const devSel = select(rt.devices.audio.map(d => [d.id, d.label]), cfg.deviceId, v => { cfg.deviceId = v; liveApply('card'); });
    const chSel = select([['1', 'Input 1 (mono)'], ['2', 'Input 2 (mono)'], ['3', 'Input 3 (mono)'], ['4', 'Input 4 (mono)'], ['stereo', 'Inputs 1+2 as stereo'], ['mix', 'Inputs 1+2 mixed to mono']], cfg.channel, v => { cfg.channel = v; liveApply('input'); });
    const body = el('div', null,
      el('div', { class: 'field' }, el('span', null, 'Name'), el('input', { type: 'text', value: cfg.name, oninput: e => { cfg.name = e.target.value; } })),
      el('div', { class: 'grid2' },
        el('div', { class: 'field' }, el('span', null, 'Audio device'), devSel),
        el('div', { class: 'field' }, el('span', null, 'Which input'), chSel)),
      el('div', { class: 'muted', style: 'font-size:.85em;margin:-4px 0 12px' }, 'Capture card sound (from your sound desk into the camera/SDI): choose the Blackmagic audio device, inputs 1+2 as stereo. SSL interface: mic on input 1 or 2.'),
      el('div', { class: 'grid2' },
        el('div', { class: 'field' }, el('span', null, 'Audio delay (lip sync)'), el('div', { class: 'row' }, el('input', { type: 'number', min: 0, max: 2000, step: 5, value: cfg.delay, oninput: e => { cfg.delay = +e.target.value || 0; } }), 'ms', el('button', { class: 'btn small', onclick: () => { closeModal(); openSyncTest(); } }, '⏱ Measure…'))),
        el('div', { class: 'field' }, el('span', null, 'Pan'), el('input', { type: 'range', min: -1, max: 1, step: 0.05, value: cfg.pan, oninput: e => { cfg.pan = +e.target.value; } }))),
      el('div', { class: 'row wrap', style: 'gap:18px;margin-bottom:14px' },
        check(' Low-cut (removes rumble)', cfg.lowcut, v => { cfg.lowcut = v; }),
        check(' Voice leveler (gentle compression)', cfg.voice, v => { cfg.voice = v; })),
      el('div', { class: 'row' },
        isNew ? null : el('button', { class: 'btn danger', onclick: () => { mixer.removeInput(cfg.id); show.audio.inputs = show.audio.inputs.filter(x => x.id !== cfg.id); changed(); closeModal(); refresh('audio'); vstSync(); } }, 'Remove input'),
        el('span', { class: 'grow' }),
        el('button', { class: 'btn primary', onclick: async () => {
          rememberDevice(cfg, 'audio');
          if (isNew) show.audio.inputs.push(cfg); else Object.assign(a, cfg);
          logEvent('AUDIO', `${cfg.name}: ${isNew ? 'added' : 'saved'} · ${cfg.deviceLabel || cfg.deviceId} · ${cfg.channel}`);
          const target = isNew ? cfg : a;
          changed(); closeModal();
          await openAudioInput(target, true);
          refresh('audio');
        } }, isNew ? 'Add input' : 'Save')));
    openModal(isNew ? 'Add audio input' : `Audio input — ${cfg.name}`, body);
  }
  async function openAudioInput(a, rebuild, attempt = 0) {
    clearTimeout(rt.audRetry.get(a.id));
    try {
      if (rebuild || !mixer.strips.has(a.id)) await mixer.addInput(a);
      else mixer.update(a.id, a);
      rt.audFail.delete(a.id);
      if (attempt) { toast(`${a.name}: sound card connected.`); refresh('audio'); }
    } catch (e) {
      // the card may not be ready yet right after start-up (or its id changed): look again and keep trying
      rt.audFail.set(a.id, e.message || e.name);
      if (attempt === 0) toast(`${a.name}: sound card not ready yet, retrying…`);
      if (attempt === 5) toast(`${a.name}: could not open the sound card (${e.message || e.name}). Still trying — check it is plugged in.`, 'error');
      rt.audRetry.set(a.id, setTimeout(async () => {
        if (!show.audio.inputs.includes(a)) return;
        await refreshDevices(); resolveDevices();
        if (attempt >= 2 && !a.deviceLabel && !rt.devices.audio.find(d => d.id === a.deviceId)) {
          // saved before names were remembered: fall back to the capture card (or the SSL)
          const g = rt.devices.audio.find(d => /blackmagic|decklink/i.test(d.label) && d.id !== 'default' && d.id !== 'communications') || rt.devices.audio.find(d => /ssl/i.test(d.label));
          if (g) { a.deviceId = g.id; rememberDevice(a, 'audio'); }
        }
        openAudioInput(a, true, attempt + 1);
      }, attempt < 5 ? 2000 : 6000));
      refresh('audio');
    }
  }
  function tickMeters() {
    // meters, scope and playbars refresh 30 times a second: smooth to the eye, and it leaves the
    // program thread free for the video (which runs at the full frame rate)
    const tNow = performance.now();
    if (tNow - (rt.uiAt || 0) < 30) { requestAnimationFrame(tickMeters); return; }
    rt.uiAt = tNow;
    const lv = mixer.levels();
    const MA = mixer.masterAnalysis(); rt.MA = MA;
    // how hard the limiter / compressor are working, held for a moment so it can be read
    const gm = mixer.grNow(), m0 = show.audio.master;
    const hold = (key, v) => { const H = rt.grHold || (rt.grHold = {}), o = H[key] || (H[key] = { v: 0, at: 0, t: tNow }); const dt = (tNow - o.t) / 1000; o.t = tNow; if (v >= o.v) { o.v = v; o.at = tNow; } else if (tNow - o.at > 900) o.v = Math.max(v, o.v - 12 * dt); return o.v; }; // peak held ~1 s, then falls 12 dB/s
    const lim = m0.limiter ? hold('lim', Math.max(0, -gm.lim)) : 0, cmp = dynCfg().comp.on ? hold('comp', Math.max(0, -gm.comp)) : 0;
    drawMaster(MA); drawMonMeter(MA, monMeterMain, 'left', m0.limiter ? lim : null);
    try { rtaStep(); } catch (e) { if (!rt.rtaErr) { rt.rtaErr = 1; console.error(e); logEvent('AUDIO', 'RTA: ' + e.message); } }
    for (const b of document.querySelectorAll('.tbtn[data-akey="limiter"]')) {
      // under the monitors there is no room for both: only the number, in the same width — a longer text made the row two
      // lines high and the pictures over it jumped each time the limiter worked (26 Dec)
      const row = !!b.closest('.words-row, .with-words'), t = T(m0.limiter && lim >= 0.3 ? `${row ? '' : 'LIMIT '}−${lim.toFixed(1)}` : 'LIMIT');
      if (b.textContent !== t) b.textContent = t;
      b.classList.toggle('working', m0.limiter && lim >= 0.3); b.classList.toggle('hard', m0.limiter && lim > 6);
    }
    for (const b of document.querySelectorAll('.tbtn[data-akey="dyn"]')) {
      const row = !!b.closest('.words-row, .with-words'), t = T(cmp >= 0.3 ? `${row ? '' : 'DYN '}−${cmp.toFixed(1)}` : 'DYN');
      if (b.textContent !== t) b.textContent = t;
      b.classList.toggle('working', cmp >= 0.3);
    }
    if (miniLufs.isConnected) { const v = MA.lufsS, d = v - autoCfg().target; setText(miniLufs, v <= -60 ? '— LUFS' : `${v.toFixed(1)} LUFS`); const cls = 'mini-lufs mono' + (v <= -60 ? '' : d > 2 ? ' bad' : d < -4 ? ' low' : ' ok'); if (miniLufs.className !== cls) miniLufs.className = cls; } drawMonMeter(mixer.previewAnalysis(), pvMeter, 'right');
    for (const [id, m] of rt.meters) {
      const db = lv[id];
      if (db === undefined) continue;
      const cp = `inset(0 ${(100 - clamp((db + 60) / 72, 0, 1) * 100).toFixed(1)}% 0 0)`; if (m.cp !== cp) { m.cp = cp; m.i.style.clipPath = cp; } // same scale as the fader (−60 … +12 dB); colours stay fixed to the scale
    }
    // media progress on program monitor
    const s = getShot(engine.programId);
    const mid = s ? mediaOf(s)[0] : null;
    const f = mid && rt.files.get(mid);
    if (f && f.el && f.el.duration && !f.el.loop) {
      if (progInfo.classList.contains('hidden')) { progInfo.classList.remove('hidden'); progBar.classList.remove('hidden'); }
      setText(progInfo, `−${fmtShort(f.el.duration - f.el.currentTime)}`);
      const wd = `${((f.el.currentTime / f.el.duration) * 100).toFixed(1)}%`; if (progBar.firstChild.style.width !== wd) progBar.firstChild.style.width = wd;
    } else if (!progInfo.classList.contains('hidden')) { progInfo.classList.add('hidden'); progBar.classList.add('hidden'); }
    timelineLive.update(); timelinePv.update();
    const tlHide = timelineLive.bar.classList.contains('hidden') && timelinePv.bar.classList.contains('hidden');
    if (timeline.classList.contains('hidden') !== tlHide) timeline.classList.toggle('hidden', tlHide);
    const spent = performance.now() - tNow; rt.uiMs = rt.uiMs === undefined ? spent : rt.uiMs * 0.95 + spent * 0.05;
    requestAnimationFrame(tickMeters);
  }

  /* ================= panel: inputs ================= */
  function viewFor(id) {
    let c = rt.views.get(id);
    if (!c) { c = el('canvas', { width: 320, height: 180 }); rt.views.set(id, c); }
    engine.sourceViews.set(c, id);
    return c;
  }
  function refreshInputStatus() {
    document.querySelectorAll('[data-cam-status]').forEach(n => {
      const st = rt.camStatus.get(n.dataset.camStatus) || { ok: false, text: '' };
      n.textContent = st.text; n.className = st.ok ? 'status-ok' : 'status-bad';
    });
  }
  /* how a Blackmagic card is read with the native engine: the Windows driver through FFmpeg (as before), or straight
     through Blackmagic's own interface — less processor, the card notices the signal itself */
  function directRow(cam) {
    if (!NAT.on || !NAT.dl) return null;
    const cards = NAT.dl.filter(c => c.capture);
    if (!cards.length && !cam.direct) return null;
    const cur = cam.direct ? dlKey(cam.direct) : '', why = NAT.dlBad.get(cam.id);
    return el('div', null,
      el('div', { class: 'row', style: 'margin-top:6px' }, el('span', { class: 'muted', style: 'font-size:.85em;white-space:nowrap' }, 'Capture way'),
        select([['', 'Windows driver (FFmpeg)'], ...cards.map(c => [dlKey(c), `Blackmagic direct — ${c.name}`]), ...(cam.direct && !cards.some(c => dlKey(c) === cur) ? [[cur, `Blackmagic direct — ${cam.direct.name} (not found)`]] : [])],
          cur, v => {
            const c = cards.find(x => dlKey(x) === v);
            cam.direct = c ? { idx: c.idx, pid: c.pid || '', name: c.name } : null;
            NAT.dlBad.delete(cam.id); changed();
            logEvent('CAMERA', `${cam.name}: capture way ${c ? 'Blackmagic direct — ' + c.name : 'Windows driver (FFmpeg)'}`);
            NAT.cams.delete(cam.id); natOpenCamera(cam); refresh('inputs');
          }, { class: 'grow', title: 'Blackmagic direct: the card gives its pictures straight to the engine through Blackmagic’s own driver interface — no FFmpeg, less processor. If it does not work, the camera is captured the usual way by itself.' })),
      why ? el('div', { class: 'muted', style: 'font-size:.8em;margin-top:3px' }, `Blackmagic direct did not work: ${why}. Choose it again to retry.`) : null);
  }
  /* the card's own sound (Dec 2026): a switch on each camera — the sound coming into that capture card (from the desk
     over SDI/HDMI) on or off. It is an ordinary sound input in the mixer, found by the card's name (“Line In (Blackmagic
     DeckLink Mini Recorder 4K Audio)” for a DeckLink Mini Recorder 4K), or made when switched on the first time. */
  const isBmAudio = d => /blackmagic|decklink|intensity|ultrastudio/i.test(d.label) && d.id !== 'default' && d.id !== 'communications';
  function camModel(cam) {
    if (cam.direct && cam.direct.name) return cam.direct.name;
    const m = /(decklink[^()]*|intensity[^()]*|ultrastudio[^()]*)/i.exec(cam.deviceLabel || '');
    return m ? m[1].trim() : '';
  }
  const audioOf = (cam, dev) => show.audio.inputs.find(a => a.id === cam.soundIn) || (dev ? show.audio.inputs.find(a => a.deviceId === dev.id || (a.deviceLabel && a.deviceLabel === dev.label)) : null);
  function camSoundDev(cam) {
    const bm = rt.devices.audio.filter(isBmAudio), linked = show.audio.inputs.find(a => a.id === cam.soundIn);
    if (linked) return rt.devices.audio.find(d => d.id === linked.deviceId) || bm.find(d => d.label === linked.deviceLabel) || null;
    if (cam.soundDev) { const d = bm.find(x => x.id === cam.soundDev); if (d) return d; }
    const model = camModel(cam).toLowerCase();
    return (model && bm.find(d => d.label.toLowerCase().includes(model))) || null;
  }
  function camSoundRow(cam) {
    const bm = rt.devices.audio.filter(isBmAudio);
    if (!bm.length) return null;
    const dev = camSoundDev(cam), inp = audioOf(cam, dev), on = !!(inp && !inp.mute);
    const setOn = async want => {
      let a = inp;
      const d = dev || bm.find(x => x.id === cam.soundDev);
      if (want && !a) {
        if (!d) { toast('Choose which sound device belongs to this card first.', 'error'); return; }
        a = { id: uid('in'), name: `${cam.name} — sound`, deviceId: d.id, channel: 'stereo', gain: 0, mute: false, delay: 0, lowcut: false, voice: false, pan: 0 };
        rememberDevice(a, 'audio'); show.audio.inputs.push(a);
        cam.soundIn = a.id; changed();
        await openAudioInput(a, true);
      } else if (a) {
        a.mute = !want; cam.soundIn = a.id; mixer.update(a.id, a); changed();
      }
      logEvent('AUDIO', `${cam.name}: card sound ${want ? 'on' : 'off'}${a ? ` (${a.deviceLabel || a.name})` : ''}`);
      refresh('inputs'); refresh('audio');
    };
    return el('div', { class: 'row', style: 'margin-top:6px;gap:8px' }, el('span', { class: 'muted', style: 'font-size:.85em;white-space:nowrap' }, 'Card sound'),
      el('button', { class: 'btn small cam-snd' + (on ? ' on' : ''), title: on ? 'The sound coming into this card is in the program — click to switch it off' : 'The sound coming into this card is off — click to switch it on', onclick: () => setOn(!on) }, on ? '🔊 On' : '🔇 Off'),
      dev ? el('span', { class: 'muted grow', translate: 'no', style: 'font-size:.8em;overflow:hidden;text-overflow:ellipsis;white-space:nowrap' }, dev.label)
        : select([['', '— which sound device is this card? —'], ...bm.map(d => [d.id, d.label])], cam.soundDev || '', v => { cam.soundDev = v; const d = bm.find(x => x.id === v); const a = d ? show.audio.inputs.find(x => x.deviceId === d.id) : null; cam.soundIn = a ? a.id : ''; changed(); refresh('inputs'); }, { class: 'grow' }));
  }
  RENDER.inputs = body => {
    body.innerHTML = '';
    put(body, el('div', { class: 'section', style: 'border:0;margin:0;padding:0' }, el('h4', null, 'Cameras & capture cards')));
    if (!show.cameras.length) put(body, el('div', { class: 'empty' }, 'No cameras yet. Connect your Blackmagic card, then click “Add camera”.'));
    for (const cam of show.cameras) {
      if (cam.net) { put(body, netCard(cam)); continue; }
      const devOpts = [['', '— choose device —'], ...rt.devices.video.map(d => [d.id, d.label])];
      put(body, el('div', { class: 'input-card' }, viewFor(cam.id),
        el('div', null,
          el('div', { class: 'row' }, el('input', { type: 'text', class: 'grow', value: cam.name, oninput: e => { cam.name = e.target.value; changed(); } }),
            el('button', { class: 'btn small danger', title: 'Remove camera', onclick: () => { closeCamera(cam.id); show.cameras = show.cameras.filter(c => c !== cam); changed(); refreshAll(); } }, '✕')),
          el('div', { class: 'row wrap', style: 'margin-top:6px;gap:6px' },
            select(devOpts, cam.deviceId, v => { cam.deviceId = v; delete cam.fps; rememberDevice(cam, 'video'); changed(); openCamera(cam); }, { class: 'grow' }),
            select([['720', '720p'], ['1080', '1080p'], ['2160', '4K']], cam.res || '1080', v => { cam.res = v; changed(); openCamera(cam); }),
            select([['', 'Auto fps'], ['23.98', '23.98'], ['24', '24'], ['25', '25'], ['29.97', '29.97'], ['30', '30'], ['50', '50'], ['59.94', '59.94'], ['60', '60']], cam.fps || '', v => { cam.fps = v; changed(); openCamera(cam); }, { title: 'Must match the signal your camera sends' }),
            select([['auto', 'p / i: automatic'], ['p', 'Progressive (p)'], ['i', 'Interlaced (1080i)']], cam.signal || 'auto', v => { cam.signal = v; NAT.force.delete(cam.id); NAT.tried.delete(cam.id); changed(); logEvent('CAMERA', `${cam.name}: signal ${v}`); openCamera(cam); refresh('inputs'); }, { title: 'Progressive (1080p) or interlaced (1080i) signal from the camera. Interlaced is deinterlaced back to full motion. Automatic recognises it by itself with the native engine.' })),
          NAT.on && NAT.devices ? el('div', { class: 'row', style: 'margin-top:6px' }, el('span', { class: 'muted', style: 'font-size:.85em;white-space:nowrap' }, 'Card (native engine)'),
            select([['', 'Automatic'], ...NAT.devices.video.map(v => [`${v.name}|${v.n}`, `${v.name} — card ${v.n + 1}${natExact(v, false, cam).length ? '' : (settings.output.fps || 59.94) > 30 && natExact(v, false, cam, (settings.output.fps || 59.94) / 2).length ? ' (1080i only)' : ` (no ${settings.output.fps} fps)`}`])],
              cam.native ? `${cam.native.name}|${cam.native.n}` : '', v => { const i = v.lastIndexOf('|'); cam.native = v ? { name: v.slice(0, i), n: +v.slice(i + 1) } : null; changed(); NAT.cams.delete(cam.id); natOpenCamera(cam); }, { class: 'grow' })) : null,
          directRow(cam),
          camSoundRow(cam),
          el('div', { style: 'font-size:.85em;margin-top:5px' }, el('span', { dataset: { camStatus: cam.id } })))));
    }
    put(body, el('div', { class: 'row', style: 'margin-bottom:14px' },
      el('button', { class: 'btn', onclick: addCamera }, '+ Add camera'),
      el('button', { class: 'btn', title: 'A picture from the network: NDI (other computers, NDI cameras and phones), SRT or RTSP (IP cameras, encoders)', onclick: addNetSource }, '+ Network source (NDI / SRT / RTSP)'),
      el('button', { class: 'btn ghost small', onclick: async () => { await refreshDevices(); natDLList(); refresh('inputs'); toast(`Found ${rt.devices.video.length} video and ${rt.devices.audio.length} audio devices.`); } }, '↻ Rescan devices')));

    put(body, el('div', { class: 'section' }, el('h4', null, 'Video, picture & music files')));
    if (!show.files.length) put(body, el('div', { class: 'empty' }, 'Add intro/ending videos, background loops or logos.'));
    for (const f of show.files) {
      const st = rt.files.get(f.id) || { ok: false, text: '' };
      put(body, el('div', { class: 'input-card' }, f.kind === 'audio' ? el('div', { class: 'music-tile' }, '♪') : viewFor(f.id),
        el('div', null,
          el('div', { class: 'row' }, el('input', { type: 'text', class: 'grow', value: f.name, oninput: e => { f.name = e.target.value; changed(); } }),
            el('button', { class: 'btn small danger', title: 'Remove file', onclick: () => removeFile(f) }, '✕')),
          fileStatus(f.id),
          f.kind === 'deck' ? deckControls(f) : f.kind !== 'image' ? el('div', { style: 'margin-top:5px' }, check(' Loop', f.loop, v => { f.loop = v; const m = rt.files.get(f.id); if (m && m.el) { m.el.loop = v || (engine.programId === 'shot_hold' && f.id === holdVid()); m.el.dispatchEvent(new Event('lsloop')); } changed(); })) : null,
          !st.ok ? el('button', { class: 'btn small', style: 'margin-top:5px', onclick: () => loadFile(f) }, 'Try again') : null)));
    }
    put(body, el('div', { class: 'row wrap', style: 'gap:8px' },
      el('button', { class: 'btn', title: 'Video (MP4, MOV/ProRes, AVI, WMV, MPEG, MXF, MKV …), pictures (JPEG, PNG, HEIC, TIFF, PSD, RAW …), sound (MP3, WAV, AIFF, WMA, FLAC …), slides (PDF, PowerPoint, Word, text)', onclick: addFiles }, '+ Add video / picture / music / slides'),
      el('button', { class: 'btn', title: 'A folder of pictures becomes one slide show: a SoftProjector Pro presentation (Documents → SoftProjector Pro → Presentations → its folder), exported slides or photos. Choosing the “Presentations” folder itself brings every presentation in it.', onclick: addFolderDecks }, '+ Slides from a folder (SoftProjector, pictures)')));
    refreshInputStatus();
  };
  function addNetSource() {
    const cam = { id: uid('cam'), name: `Network ${show.cameras.filter(c => c.net).length + 1}`, net: { type: 'ndi', name: '', url: '' }, res: '1080', color: clone(NEUTRAL) };
    show.cameras.push(cam); changed();
    openCamera(cam); refreshAll();
    if (NAT.on) findNdi(true);
  }
  rt.ndiFound = null;
  async function findNdi(quiet) {
    if (!S.ndiList) return;
    rt.ndiLooking = true; refresh('inputs');
    const r = await S.ndiList().catch(e => ({ error: e.message }));
    rt.ndiLooking = false;
    if (r && r.error) { rt.ndiFound = []; rt.ndiErr = r.error; if (!quiet) toast(`NDI: ${r.error}`, 'error'); }
    else { rt.ndiFound = (r && r.sources) || []; rt.ndiErr = ''; logEvent('NDI', `found ${rt.ndiFound.length}: ${rt.ndiFound.map(x => x.name).join(', ')}${r && r.version ? ` · ${r.version}` : ''}`); if (!quiet) toast(`Found ${rt.ndiFound.length} NDI source${rt.ndiFound.length === 1 ? '' : 's'}.`, rt.ndiFound.length ? 'ok' : ''); }
    refresh('inputs');
  }
  function netCard(cam) {
    const n = cam.net, again = () => { changed(); NAT.cams.delete(cam.id); openCamera(cam); refresh('inputs'); };
    const found = rt.ndiFound || [], names = found.map(x => x.name);
    const typeSel = select([['ndi', 'NDI'], ['srt', 'SRT'], ['rtsp', 'RTSP (IP camera)'], ['url', 'Other address (RTMP / HTTP / UDP)']], n.type, v => { n.type = v; logEvent('CAMERA', `${cam.name}: network type ${v}`); again(); });
    let src;
    if (n.type === 'ndi') {
      src = el('div', null,
        el('div', { class: 'row wrap', style: 'gap:6px' },
          select([['', rt.ndiLooking ? 'Looking for NDI sources…' : found.length ? '— choose an NDI source —' : rt.ndiFound ? 'No NDI sources found' : '— press Find —'], ...found.map(x => [x.name, x.name]), ...(n.name && !names.includes(n.name) ? [[n.name, `${n.name} (not seen now)`]] : [])], n.name || '', v => { n.name = v; again(); }, { class: 'grow' }),
          el('button', { class: 'btn small', onclick: () => findNdi(false) }, '↻ Find')),
        el('div', { class: 'row wrap', style: 'gap:6px;margin-top:6px' },
          el('input', { type: 'text', class: 'grow', value: n.name || '', placeholder: 'or type it: COMPUTER (Source name)', onchange: e => { n.name = e.target.value.trim(); again(); } }),
          check(' Low bandwidth', !!n.low, v => { n.low = v; again(); })),
        rt.ndiErr ? el('div', { class: 'status-bad', style: 'font-size:.85em;margin-top:4px' }, rt.ndiErr) : null);
    } else {
      const ph = { srt: 'srt://0.0.0.0:9000?mode=listener   or   srt://192.168.1.50:9000', rtsp: 'rtsp://user:password@192.168.1.60:554/stream1', url: 'rtmp://…  http://…/index.m3u8  udp://@:1234' }[n.type];
      const hint = { srt: 'The encoder sends to this computer: srt://0.0.0.0:PORT?mode=listener (open that port in the firewall). This computer calls the encoder: srt://ADDRESS:PORT. Add &passphrase=… if it uses one.', rtsp: 'The address from the camera’s manual or web page. Picture only — bring the sound through your desk.', url: 'Any address FFmpeg can read.' }[n.type];
      src = el('div', null,
        el('div', { class: 'row', style: 'gap:6px' }, el('input', { type: 'text', class: 'grow', value: n.url || '', placeholder: ph, spellcheck: false, onchange: e => { n.url = e.target.value.trim(); again(); } }),
          n.type === 'rtsp' ? check(' UDP', !!n.udp, v => { n.udp = v; again(); }) : null),
        el('div', { class: 'muted', style: 'font-size:.8em;margin-top:4px' }, hint));
    }
    return el('div', { class: 'input-card' }, viewFor(cam.id),
      el('div', null,
        el('div', { class: 'row' }, el('input', { type: 'text', class: 'grow', value: cam.name, oninput: e => { cam.name = e.target.value; changed(); } }),
          el('button', { class: 'btn small danger', title: 'Remove this source', onclick: () => { closeCamera(cam.id); show.cameras = show.cameras.filter(c => c !== cam); changed(); refreshAll(); } }, '✕')),
        el('div', { class: 'row wrap', style: 'margin-top:6px;gap:6px;align-items:flex-start' }, el('span', { class: 'net-badge' }, 'NETWORK'), typeSel),
        el('div', { style: 'margin-top:6px' }, src),
        NAT.on ? null : el('div', { class: 'status-bad', style: 'font-size:.85em;margin-top:5px' }, 'Needs the native engine: Settings → Video output → Picture engine → Native.'),
        el('div', { style: 'font-size:.85em;margin-top:5px' }, el('span', { dataset: { camStatus: cam.id } }))));
  }
  function addCamera() {
    const used = new Set(show.cameras.map(c => c.deviceId));
    const dev = rt.devices.video.find(d => !used.has(d.id));
    const cam = { id: uid('cam'), name: `Camera ${show.cameras.length + 1}`, deviceId: dev ? dev.id : '', deviceLabel: dev ? dev.label : '', res: '1080', color: clone(NEUTRAL) };
    show.cameras.push(cam); changed();
    openCamera(cam).then(() => refreshAll());
    refreshAll();
  }
  function removeFile(f) {
    const inUse = show.shots.filter(s => s.main.source === f.id || (s.pip.enabled && s.pip.source === f.id));
    if (inUse.some(s => s.id === engine.programId) || (engine.programId === 'shot_hold' && f.id === holdVid())) { toast('This file is on air — switch away first.', 'error'); return; }
    unloadFile(f.id);
    show.files = show.files.filter(x => x !== f);
    if (SV().start.videoId === f.id) SV().start.videoId = '';
    if (SV().end.videoId === f.id) SV().end.videoId = '';
    if (SV().hold.bgFile === f.id) SV().hold.bgFile = '';
    if (SV().hold.pic2 && SV().hold.pic2.file === f.id) SV().hold.pic2 = null;
    show.pics.forEach(p2 => { if (p2.fileId === f.id) { p2.fileId = ''; engine.removeWeb(p2.id); } });
    syncRoleShots();
    changed(); refreshAll();
  }

  /* ================= settings ================= */
  function openModal(title, body) { const host = popFocusBody(); if (modalEl.parentNode !== host) host.append(modalEl); $('#modalTitle').textContent = title; const b = $('#modalBody'); b.innerHTML = ''; b.append(body); $('#modal').classList.remove('hidden'); }
  let closeModal = () => { $('#modal').classList.add('hidden'); };
  $('#modalClose').addEventListener('click', () => closeModal());
  $('#modal').addEventListener('pointerdown', e => { if (e.target.id === 'modal') closeModal(); });

  async function openSettings(focus) {
    const s = settings, o = s.output, y = s.youtube;
    const live = !!(rt.live || rt.rec);
    let outWarnDraw = () => {};
    // what the engine's own test of its NVIDIA encoder said (filled in when the answer comes)
    const encProbeEl = el('div', { style: 'font-size:.9em;margin-top:4px' });
    const encProbeDraw = rt.encProbeDraw = () => {
      const p = o.engineEncoder === 'on' ? rt.encProbe : null;
      encProbeEl.className = p ? (p.ok ? 'status-ok' : 'status-bad') : 'muted';
      encProbeEl.textContent = T(!p ? (o.engineEncoder === 'on' && NAT.ready ? 'Testing the encoder…' : '') : p.ok ? `Test passed: ${p.card}` : p.noCard ? `Not available here: ${p.error}` : `Test failed (${p.stage}): ${p.error}`);
    };
    encProbeDraw();
    const keyInput = el('input', { type: 'password', value: y.key, placeholder: 'Paste your stream key', class: 'grow', autocomplete: 'off', oninput: e => { y.key = e.target.value.trim(); saveSettings(); } });
    const customRow = el('div', { class: 'field' + (y.server === 'custom' ? '' : ' hidden') }, el('span', null, 'Server address (RTMP/RTMPS)'), el('input', { type: 'text', value: y.custom, placeholder: 'rtmps://…', oninput: e => { y.custom = e.target.value; saveSettings(); } }));
    const version = await S.version();
    const ffv = el('span', { class: 'muted', style: 'font-size:.85em;margin-left:10px' });
    if (S.ffmpegVersion) S.ffmpegVersion().then(v => { ffv.textContent = `· encoder engine FFmpeg ${v}`; }).catch(() => {});
    const updStatus = el('span', { class: 'muted', id: 'updStatus' });
    // what 4K / 1440p needs, said right under the choices
    const outWarn = el('div', { style: 'margin:-2px 0 8px' });
    outWarnDraw = () => {
      outWarn.innerHTML = '';
      if (!bigOut()) return;
      const lines = [];
      if (o.engine !== 'native') lines.push(['status-bad', 'The classic engine sends 1080p — choose “Native” under Picture engine for 4K / 1440p.']);
      if (o.encoder === 'x264') lines.push(['status-bad', '4K / 1440p needs a graphics-card encoder (NVIDIA NVENC) — the processor cannot encode it in time.']);
      lines.push(['muted', `${o.height >= 2160 ? '4K at 60 fps: YouTube recommends about 35,000 kbps' : '1440p at 60 fps: YouTube recommends about 24,000 kbps'} — your internet upload should be about 1.5× that. The 1080p cameras are scaled up; titles, pictures and web pages are drawn at full size. Recording at this size makes large files.`]);
      for (const [c, t] of lines) put(outWarn, el('div', { class: c, style: 'font-size:.85em;margin-top:4px' }, t));
    };
    outWarnDraw();
    const resChange = v => {
      const [w, h] = v.split('x').map(Number);
      if (live) { toast('Stop streaming/recording before changing video output settings.', 'error'); return; }
      o.width = w; changeOut('height', h);
      const want = h >= 2160 ? 35000 : h >= 1440 ? 24000 : 0;
      if (want && (o.bitrate || 0) < want * 0.6) toast(`The stream is set to ${o.bitrate} kbps — for ${h >= 2160 ? '4K' : '1440p'} YouTube recommends ${want.toLocaleString('en-US')} kbps.`, '', { label: `Use ${want.toLocaleString('en-US')} kbps`, fn: () => { o.bitrate = want; o.audioBitrate = Math.max(o.audioBitrate || 160, 192); saveSettings(); openSettings('out'); } });
      logEvent('SETTINGS', `output ${w}×${h}`);
    };
    const changeOut = (k, v) => {
      if (live) { toast('Stop streaming/recording before changing video output settings.', 'error'); return; }
      o[k] = v; saveSettings(); outWarnDraw();
      if (k === 'width' || k === 'height' || k === 'fps') {
        engine.setSize(uiW(), uiH()); engine.setFps(o.fps);
        engine.setSource('bars', makeBars(uiW(), uiH()), 'image');
        previewCanvas.height = Math.round(previewCanvas.width * o.height / o.width);
        if (NAT.on) { clearTimeout(rt.natRestart); rt.natRestart = setTimeout(() => switchEngine('native'), 600); }
      }
    };
    /* picture + sound bitrate with ready-made and your own presets, separately for live and recording */
    const QUAL = {
      live: { v: 'bitrate', a: 'audioBitrate', vr: [1000, 51000], ar: [64, 384], builtin: [['Wirecast “Pilgrim Live Services”', 10000, 192, { on: true, encoder: 'x264', w: 1920, h: 1080, fps: 60, speed: 'superfast', profile: 'main', gop: 120, cbr: false, aligned: false, x264: '--bframes 0', channels: 2, rate: 48000, timecode: false }], ['YouTube 4K 60 fps', 35000, 192], ['YouTube 1440p 60 fps', 24000, 192], ['YouTube 1080p 60 fps', 12000, 192], ['YouTube 1080p 30 fps', 8000, 160], ['YouTube 720p', 5000, 128], ['Slow internet', 3000, 128]] },
      rec: { v: 'recordBitrate', a: 'recordAudioBitrate', vr: [1000, 100000], ar: [96, 512], builtin: [['Wirecast “Default Record Pavel”', 4500, 192, { on: true, encoder: 'x264', w: 1920, h: 1080, fps: 60, speed: 'superfast', profile: 'baseline', gop: 60, cbr: false, aligned: false, x264: '', channels: 2, rate: 48000, timecode: false }], ['4K (for editing)', 80000, 320], ['Standard', 20000, 256], ['High (for editing)', 40000, 320], ['Small files', 10000, 192], ['Very small (like Wirecast)', 3600, 160]] }
    };
    /* Live stream / Recording → Encoder settings: the same choices as Wirecast's encoder presets */
    // dest: an extra stream destination with its own settings (no on / off box: always its own)
    function advBlock(kind, redraw, dest) {
      const K = ADV_KEY[kind], Q = QUAL[kind], isRec = !dest && kind === 'rec';
      const R = dest ? (dest.adv = Object.assign(REC_DEF(), dest.adv || {}, { on: true })) : (o[K] || (o[K] = REC_DEF()));
      const vGet = () => dest ? dest.bitrate : o[Q.v], vSet = x => { if (dest) dest.bitrate = x; else o[Q.v] = x; };
      const aGet = () => dest ? dest.audioBitrate : o[Q.a], aSet = x => { if (dest) dest.audioBitrate = x; else o[Q.a] = x; };
      const save = () => { saveSettings(); redraw(); };
      const enc = R.encoder || o.encoder || 'x264', encName = { x264: 'x264 (software)', nvenc: 'NVIDIA H.264', qsv: 'Intel H.264', amf: 'AMD H.264' };
      const progW = rt.eng ? o.width : uiW(), progH = rt.eng ? o.height : uiH();
      const num = (val, ph, on, attrs) => el('input', Object.assign({ type: 'number', value: val || '', placeholder: String(ph), disabled: live || null, style: 'width:120px', onchange: e => on(Math.max(0, Math.round(+e.target.value) || 0)) }, attrs || {}));
      const row = (label, ...ctl) => [el('span', { class: 'rec-adv-l' }, label), el('div', { class: 'row', style: 'gap:8px' }, ...ctl)];
      const body = (dest || R.on) ? el('div', { class: 'rec-adv' },
        ...row('Encoder', select([['', `Same as Video output — ${encName[o.encoder] || o.encoder}`], ['x264', 'x264 (software)'], ['nvenc', 'NVIDIA H.264 (NVENC)'], ['qsv', 'Intel H.264 (Quick Sync)'], ['amf', 'AMD H.264 (AMF)']], R.encoder || '', v => { R.encoder = v; R.speed = ''; save(); }, { disabled: live || null })),
        ...row('Width', num(R.w, progW, v => { R.w = v & ~1; if (!v) R.h = 0; save(); }), el('span', { class: 'muted', style: 'font-size:.85em' }, 'empty = the program size')),
        ...row('Height', num(R.h, progH, v => { R.h = v & ~1; if (!v) R.w = 0; save(); })),
        ...row('Frames per second', select([[0, `Same as the program (${o.fps})`], [60, '60'], [59.94, '59.94'], [50, '50'], [30, '30'], [29.97, '29.97'], [25, '25'], [24, '24']], R.fps || 0, v => { R.fps = +v; save(); }, { disabled: live || null })),
        ...row('Average bit rate', num(vGet(), isRec ? 20000 : 8000, v => { vSet(clamp(v || (isRec ? 20000 : 8000), Q.vr[0], Q.vr[1])); save(); }, { step: 100 }), el('span', null, 'kbits/sec')),
        ...row('Quality', select(SPEEDS[enc] || SPEEDS.x264, R.speed && (SPEEDS[enc] || []).some(x => x[0] === R.speed) ? R.speed : SPEED_DEF[enc], v => { R.speed = v; save(); }, { disabled: live || null })),
        ...(enc === 'x264' ? row('x264 command line options', el('input', { type: 'text', value: R.x264 || '', placeholder: 'e.g. --bframes 0', disabled: live || null, class: 'grow', onchange: e => { R.x264 = e.target.value.trim(); save(); } })) : []),
        ...row('Profile', select([['baseline', 'Baseline'], ['main', 'Main'], ['high', 'High']], R.profile || 'high', v => { R.profile = v; save(); }, { disabled: live || null })),
        ...row('Key frame every', num(R.gop, Math.round((R.fps || o.fps || 30) * (isRec ? 1 : 2)), v => { R.gop = v; save(); }), el('span', null, 'frames')),
        !isRec && R.gop > 4 * (R.fps || o.fps || 30) ? el('div', { class: 'status-bad', style: 'grid-column:1/-1;font-size:.85em' }, `YouTube needs a key frame at least every 4 seconds (${Math.floor(4 * (R.fps || o.fps || 30))} frames or fewer).`) : null,
        ...(isRec ? [el('span'), check(' Timecode (the time of day, for editing)', R.timecode, v => { R.timecode = v; save(); })] : []),
        el('span'), check(' Strict constant bitrate', R.cbr, v => { R.cbr = v; save(); }),
        el('span'), check(' Keyframe aligned', R.aligned, v => { R.aligned = v; save(); }),
        el('div', { class: 'rec-adv-h' }, 'Audio (AAC)'),
        ...row('Channels', select([[2, 'Stereo'], [1, 'Mono']], R.channels === 1 ? 1 : 2, v => { R.channels = +v; save(); }, { disabled: live || null })),
        ...row('Target bit rate', select([96, 128, 160, 192, 256, 320].map(v => [v, String(v)]).concat([96, 128, 160, 192, 256, 320].includes(aGet() || (isRec ? 256 : 160)) ? [] : [[aGet(), String(aGet())]]), aGet() || (isRec ? 256 : 160), v => { aSet(+v); save(); }, { disabled: live || null }), el('span', null, 'kbits/sec')),
        ...row('Sample rate', select([[48000, '48.000 kHz'], [44100, '44.100 kHz']], R.rate === 44100 ? 44100 : 48000, v => { R.rate = +v; save(); }, { disabled: live || null })),
        enc === 'x264' && (R.w > 1920 || (!R.w && progH > 1080)) ? el('div', { class: 'status-bad', style: 'grid-column:1/-1;font-size:.85em' }, isRec ? 'x264 cannot record 4K / 1440p in time — choose NVIDIA H.264.' : 'x264 cannot stream 4K / 1440p in time — choose NVIDIA H.264.') : null,
        rt.eng || !isRec ? null : el('div', { class: 'muted', style: 'grid-column:1/-1;font-size:.85em' }, 'With the classic engine the recording is encoded once more with these settings (instead of being copied).'))
        : el('div', { class: 'muted', style: 'font-size:.85em' }, isRec ? 'Off: recordings use the encoder from Video output and the bitrates above.' : 'Off: the stream uses the encoder from Video output and the bitrates above.');
      if (dest) return body;
      return el('div', { class: 'section', style: 'margin-top:4px' },
        el('h4', null, isRec ? 'Recording encoder settings' : 'Stream encoder settings'),
        check(isRec ? ' Use my own encoder settings for recordings (like Wirecast’s encoder presets)' : ' Use my own encoder settings for the live stream (like Wirecast’s encoder presets)', R.on, v => { R.on = v; save(); }),
        body);
    }
    /* YouTube → More destinations: the same program to several places at once */
    function destBlock() {
      const wrap = el('div');
      const draw = () => {
        const list = s.streams || (s.streams = []);
        const save = () => { saveSettings(); };
        wrap.innerHTML = '';
        for (const D of list) {
          const keyIn = el('input', { type: 'password', class: 'grow', value: D.key || '', placeholder: D.service === 'custom' ? 'Stream key (if the server gives one)' : 'Paste the stream key', autocomplete: 'off', onchange: e => { D.key = e.target.value.trim(); save(); draw(); } });
          const X = rt.extras.get(D.id);
          const state = !rt.live ? '' : X ? (X.state === 'on' ? '● streaming' : X.state === 'retry' ? `reconnecting… ${X.why || ''}` : 'starting…') : D.on ? (destReady(D) ? '' : 'not started — fill in the address / key') : 'off';
          put(wrap, el('div', { class: 'dest-card' + (D.on ? '' : ' off') },
            el('div', { class: 'row wrap', style: 'gap:8px;align-items:center' },
              check(' On', !!D.on, v => { D.on = v; save(); logEvent('STREAM', `${D.name}: ${v ? 'on' : 'off'}`); if (rt.live) { if (v && destReady(D)) startExtra(D); else stopExtra(D.id); } draw(); }),
              el('input', { type: 'text', value: D.name, style: 'width:180px', oninput: e => { D.name = e.target.value; save(); } }),
              select(Object.entries(STREAM_SERVICES).map(([k, v]) => [k, v.name]), D.service, v => { D.service = v; save(); draw(); }, { disabled: (rt.live && X) || null }),
              el('span', { class: 'grow' }),
              state ? el('span', { class: X && X.state === 'retry' ? 'status-bad' : 'muted', style: 'font-size:.85em' }, state) : null,
              el('button', { class: 'btn small danger', title: 'Remove this destination', onclick: () => { stopExtra(D.id); s.streams = list.filter(x => x !== D); save(); draw(); } }, '✕')),
            D.service === 'custom' ? el('div', { class: 'field', style: 'margin:6px 0 0' }, el('span', null, 'Server address'),
              el('input', { type: 'text', value: D.server || '', placeholder: 'rtmps://server/app   or   srt://server:port?streamid=…', spellcheck: false, onchange: e => { D.server = e.target.value.trim(); save(); draw(); } })) : null,
            !(D.service === 'custom' && /^srt:/i.test(D.server || '')) ? el('div', { class: 'row', style: 'gap:6px;margin-top:6px' }, ...keyInput2(keyIn)) : null,
            el('div', { class: 'row wrap', style: 'gap:8px;margin-top:6px;align-items:center' },
              el('span', { class: 'muted', style: 'font-size:.85em' }, 'Encoder settings'),
              select([['same', 'Same as the YouTube stream'], ['own', 'Own settings for this destination']], D.own ? 'own' : 'same', v => { D.own = v === 'own'; if (D.own && !D.bitrate) { D.bitrate = (STREAM_SERVICES[D.service] || {}).kbps || 6000; D.audioBitrate = 128; } save(); draw(); }, { disabled: live || null })),
            D.own ? advBlock('live', () => { save(); draw(); }, D) : null));
        }
        put(wrap,
          el('div', { class: 'row wrap', style: 'gap:8px;margin-top:6px' },
            el('button', { class: 'btn', onclick: () => { list.push({ id: uid('dst'), name: list.some(x => x.service === 'facebook') ? `Destination ${list.length + 1}` : 'Facebook', service: list.some(x => x.service === 'facebook') ? 'custom' : 'facebook', server: '', key: '', on: true, own: true, bitrate: 6000, audioBitrate: 128, adv: REC_DEF() }); save(); draw(); } }, '+ Add destination')),
          el('div', { class: 'muted', style: 'font-size:.85em;margin-top:6px' }, 'Every destination starts with GO LIVE and has its own encoder: if one drops, it reconnects by itself and the others carry on. Each one is encoded again — with the processor (x264) that is heavy; “NVIDIA H.264” under Encoder is light. Facebook: up to 1080p, about 4,000–6,000 kbps, key frame every 2 seconds.'));
      };
      draw();
      return wrap;
    }
    // a key box with a Show button
    function keyInput2(inp) {
      return [inp, el('button', { class: 'btn small', onclick: e => { inp.type = inp.type === 'password' ? 'text' : 'password'; e.target.textContent = inp.type === 'password' ? 'Show' : 'Hide'; } }, 'Show')];
    }
    /* Recording → ISO: each camera in its own file */
    function isoBlock() {
      const wrap = el('div');
      const draw = () => {
        const C = s.iso || (s.iso = ISO_DEF());
        const save = () => { saveSettings(); draw(); };
        const px = (o.width || 1920) * (o.height || 1080) / 2073600 * (o.fps || 59.94) / 59.94;
        const gbh = { 'prores-proxy': 41, 'prores-lt': 92, 'prores-422': 132, 'prores-hq': 198, mjpeg: { 2: 80, 3: 55, 5: 35, 8: 25 }[C.q] || 55, 'h264-nvenc': 18, 'h264-x264': 18 }[C.codec] * px;
        wrap.innerHTML = '';
        put(wrap,
          check(' Also record every camera in its own file (ISO)', !!C.on, v => { C.on = v; logEvent('SETTINGS', `ISO recording ${v ? 'on' : 'off'}`); save(); }),
          C.on ? el('div', { class: 'grid2', style: 'margin-top:8px' },
            el('div', { class: 'field' }, el('span', null, 'Format'), select([['prores-proxy', 'ProRes 422 Proxy — smallest'], ['prores-lt', 'ProRes 422 LT — recommended'], ['prores-422', 'ProRes 422'], ['prores-hq', 'ProRes 422 HQ — best, largest'], ['mjpeg', 'MJPEG (.avi) — lightest on the processor'], ['h264-nvenc', 'H.264 on the NVIDIA card (.mp4) — small files'], ['h264-x264', 'H.264 on the processor (.mp4)']], C.codec, v => { C.codec = v; save(); }, { disabled: live || null })),
            C.codec === 'mjpeg' ? el('div', { class: 'field' }, el('span', null, 'MJPEG quality'), select([[2, '2 — best'], [3, '3 — high'], [5, '5 — good'], [8, '8 — small files']], C.q || 3, v => { C.q = +v; save(); }, { disabled: live || null })) : el('div')) : null,
          C.on ? el('div', { class: 'muted', style: 'font-size:.85em;margin:2px 0 6px' }, `About ${Math.round(gbh)} GB per hour for each camera (${o.width}×${o.height}, ${o.fps} fps).`) : null,
          C.on ? el('div', { class: 'row wrap', style: 'gap:14px;margin:4px 0' }, el('span', { class: 'muted', style: 'font-size:.85em' }, 'Cameras:'),
            ...(show.cameras.length ? show.cameras.map(cam => check(` ${cam.name}`, cam.iso !== false, v => { cam.iso = v; changed(); })) : [el('span', { class: 'muted' }, 'no cameras yet')])) : null,
          C.on && o.engine !== 'native' ? el('div', { class: 'status-bad', style: 'font-size:.85em' }, 'ISO recording needs the native engine: Video output → Picture engine → Native.') : null,
          C.on ? el('div', { class: 'muted', style: 'font-size:.85em' }, 'The files go next to the recording (“… ISO Camera 1.mov”). Each has the program sound, starts on the same frame as the recording and carries the same timecode — Premiere and DaVinci Resolve line them up by themselves. ProRes and MJPEG are encoded by the processor: if the log says “frames lost”, choose a lighter format.') : null);
      };
      draw();
      return wrap;
    }
    function qualityBlock(kind) {
      const Q = QUAL[kind], wrap = el('div');
      s.presets = s.presets || { live: [], rec: [] };
      const draw = () => {
        const mine = s.presets[kind] || (s.presets[kind] = []);
        const all = [...Q.builtin.map(b => ({ name: b[0], v: b[1], a: b[2], adv: b[3] })), ...mine.map(m => ({ ...m, mine: true }))];
        // (a preset can hold the whole encoder setup; then it only matches when those settings are on and the same)
        const K = ADV_KEY[kind], advOn = !!(o[K] && o[K].on), sameAdv = x => JSON.stringify(Object.assign(REC_DEF(), x, { on: true })) === JSON.stringify(Object.assign(REC_DEF(), o[K], { on: true }));
        const cur = all.findIndex(x => x.v === o[Q.v] && x.a === o[Q.a] && (x.adv ? advOn && sameAdv(x.adv) : !advOn));
        const set = (v, a, adv) => {
          o[Q.v] = clamp(Math.round(v) || Q.vr[0], Q.vr[0], Q.vr[1]); o[Q.a] = clamp(Math.round(a) || Q.ar[0], Q.ar[0], Q.ar[1]);
          if (adv !== undefined) o[K] = adv ? Object.assign(REC_DEF(), clone(adv), { on: true }) : Object.assign(o[K] || REC_DEF(), { on: false });
          saveSettings(); draw();
        };
        const nameIn = el('input', { type: 'text', placeholder: 'Name for a new preset', style: 'flex:1;min-width:120px' });
        wrap.innerHTML = '';
        put(wrap,
          el('div', { class: 'grid2' },
            el('div', { class: 'field' }, el('span', null, 'Preset'), select([...all.map((x, i) => [i, `${x.mine ? '★ ' : ''}${x.name} — ${x.v.toLocaleString()} / ${x.a} kbps`]), ...(cur < 0 ? [[-1, 'Custom (not saved)']] : [])], cur, v => { const x = all[+v]; if (x) set(x.v, x.a, x.adv || null); })),
            el('div', { class: 'row', style: 'gap:10px;align-items:flex-end' },
              el('div', { class: 'field grow' }, el('span', null, 'Picture (kbps)'), el('input', { type: 'number', min: Q.vr[0], max: Q.vr[1], step: 100, value: o[Q.v], disabled: live || null, onchange: e => set(+e.target.value, o[Q.a]) })),
              el('div', { class: 'field grow' }, el('span', null, 'Sound (kbps)'), el('input', { type: 'number', min: Q.ar[0], max: Q.ar[1], step: 1, value: o[Q.a], disabled: live || null, onchange: e => set(o[Q.v], +e.target.value) })))),
          el('div', { class: 'row wrap', style: 'gap:8px;margin:-4px 0 10px' }, nameIn,
            el('button', { class: 'btn small', onclick: () => { const n = nameIn.value.trim(); if (!n) { toast('Type a name for the preset first.', 'error'); return; } const i = mine.findIndex(m => m.name === n); const pr = { name: n, v: o[Q.v], a: o[Q.a] }; if (o[K] && o[K].on) pr.adv = clone(o[K]); if (i >= 0) mine[i] = pr; else mine.push(pr); saveSettings(); draw(); toast(`Preset “${n}” saved.`); } }, '★ Save these numbers as a preset'),
            cur >= 0 && all[cur].mine ? el('button', { class: 'btn small danger', onclick: () => { s.presets[kind] = mine.filter(m => m.name !== all[cur].name); saveSettings(); draw(); } }, 'Delete this preset') : null),
          advBlock(kind, draw));
        if (live) wrap.querySelectorAll('select').forEach(x => { x.disabled = true; });
      };
      draw();
      return wrap;
    }
    const body = el('div', null,
      el('h3', { id: 'set-youtube' }, 'YouTube'),
      el('div', { class: 'row', style: 'margin-bottom:10px' }, el('span', { class: 'muted grow' }, rt.yt.signedIn ? `Connected${rt.yt.channel ? ' to ' + rt.yt.channel.title : ''}. Choosing an event fills in the stream key.` : 'Connect your YouTube account to pick upcoming events and check stream health — or just paste a stream key below.'),
        el('button', { class: 'btn primary', onclick: () => { closeModal(); openYouTube(); } }, rt.yt.signedIn ? 'YouTube events…' : 'Connect YouTube…')),
      rt.yt.signedIn ? null : el('div', { style: 'margin:-4px 0 10px' }, check(' Show the “Not connected” YouTube line in the Service panel', !settings.ui.ytLineHide, v => { settings.ui.ytLineHide = !v; saveSettings(); refreshYtLine(); })),
      el('div', { class: 'field' }, el('span', null, 'Server'), select([['rtmps://a.rtmps.youtube.com:443/live2', 'YouTube — primary (secure RTMPS, recommended)'], ['rtmp://a.rtmp.youtube.com/live2', 'YouTube — primary (RTMP)'], ['custom', 'Custom server (Facebook, Vimeo, other)…']], y.server, v => { y.server = v; customRow.classList.toggle('hidden', v !== 'custom'); saveSettings(); })),
      customRow,
      el('div', { class: 'field' }, el('span', null, 'Stream key'), el('div', { class: 'row' }, keyInput, el('button', { class: 'btn small', onclick: e => { keyInput.type = keyInput.type === 'password' ? 'text' : 'password'; e.target.textContent = keyInput.type === 'password' ? 'Show' : 'Hide'; } }, 'Show'), el('button', { class: 'btn small primary', onclick: () => { saveSettings(); closeModal(); openStreamTest(); } }, '▶ Test this key'))),
      el('div', { class: 'muted', style: 'font-size:.85em' }, 'Find it in YouTube Studio → Create → Go live → Stream → “Stream key”. Keep it private — it is stored encrypted on this computer.'),
      el('h4', { id: 'set-dest', style: 'margin:14px 0 4px' }, 'More destinations — stream to several places at once'),
      destBlock(),

      el('h3', { id: 'set-out' }, 'Video output'),
      live ? el('div', { class: 'status-bad', style: 'margin-bottom:8px' }, 'Locked while live or recording.') : null,
      el('div', { class: 'grid2' },
        el('div', { class: 'field' }, el('span', null, 'Resolution'), select([['3840x2160', '4K (3840×2160) — native engine'], ['2560x1440', '1440p (2560×1440) — native engine'], ['1920x1080', '1080p (1920×1080)'], ['1280x720', '720p (1280×720)']], `${o.width}x${o.height}`, resChange)),
        el('div', { class: 'field' }, el('span', null, 'Frame rate'), select([[25, '25 fps'], [29.97, '29.97 fps (29.97 cameras)'], [30, '30 fps'], [50, '50 fps'], [59.94, '59.94 fps (59.94 cameras — Blackmagic)'], [60, '60 fps']], o.fps, v => changeOut('fps', +v))),
        el('div', { class: 'field' }, el('span', null, 'Encoder'), select([['x264', 'Software (works on every PC)'], ['nvenc', 'NVIDIA graphics card (NVENC)'], ['qsv', 'Intel graphics (Quick Sync)'], ['amf', 'AMD graphics card (AMF)']], o.encoder, v => changeOut('encoder', v))),
        el('div', { class: 'field' }, el('span', null, 'Picture engine'), select([['classic', 'Classic (inside the window)'], ['native', 'Native — OBS-style (test)']], o.engine || 'classic', v => {
          if (live) { toast('Stop streaming/recording before switching the picture engine.', 'error'); return; }
          o.engine = v; saveSettings(); outWarnDraw(); switchEngine(v); toast(v === 'native' ? 'Native engine: the cameras now go straight to it (a few seconds)…' : 'Classic engine', 'ok');
        })),
        (o.engine || 'classic') === 'native' ? el('div', { class: 'field' }, el('span', null, 'Sound/picture sync (native)'), el('div', { class: 'row' },
          el('input', { type: 'number', min: 0, max: 500, step: 10, value: o.videoDelayMs ?? 20, style: 'width:90px', onchange: e => { o.videoDelayMs = Math.max(0, Math.min(500, Math.round(+e.target.value || 0))); saveSettings(); } }),
          el('span', { class: 'muted' }, 'ms the picture waits for the sound (if lips move before you hear the words, raise it; starts with the next stream/recording)'))) : null,
        (o.engine || 'classic') === 'native' ? el('div', { class: 'field' }, el('span', null, 'Cameras on the screen (native)'),
          select(Object.entries(NAT_MON).map(([k, m]) => [k, m.label]), NAT_MON[o.natMon] ? o.natMon : 'sharp', v => { o.natMon = v; saveSettings(); if (NAT.ready) natPreviewCams(); }),
          el('div', { class: 'muted', style: 'font-size:.85em' }, 'Only how the monitors in this window look — YouTube and the recording always get the full picture. Higher uses a little more of the processor.')) : null,
        (o.engine || 'classic') === 'native' && o.encoder === 'nvenc' ? el('div', { class: 'field' }, el('span', null, 'NVIDIA encoder inside the engine (new)'),
          select([['off', 'Off — FFmpeg encodes, as before'], ['on', 'On — when it passes its test']], o.engineEncoder === 'on' ? 'on' : 'off', v => { o.engineEncoder = v; saveSettings(); logEvent('SETTINGS', `NVIDIA encoder inside the engine: ${v}`); rt.encProbe = null; encProbeDraw(); if (v === 'on') natEncProbe(true); }),
          el('div', { class: 'muted', style: 'font-size:.85em' }, 'The way OBS does it: the pictures go from the engine straight to the graphics card’s encoder instead of through a pipe to FFmpeg first — less work for the processor. New: try it with a test recording before a service. It is used from the next time the stream or recording starts; if it fails its test or stops, FFmpeg encodes as before.'),
          encProbeEl) : null),
      outWarn,
      el('div', { class: 'muted', style: 'font-size:.85em' }, 'Tip: use a hardware encoder if your PC has one — it leaves the processor free. Set the frame rate to exactly what the cameras send (Blackmagic at 59.94 → 59.94).'),
      rt.encFallback && rt.encFallback.for === o.encoder ? el('div', { class: 'status-bad', style: 'font-size:.9em;margin-top:6px' }, rt.encFallback.level >= 2 ? `This encoder would not start, so the software encoder is being used until the program is restarted. Updating the graphics card driver usually fixes it. Reported: ${rt.encFallback.detail || 'no details'}` : 'This encoder refused the tuned settings; plain settings are being used.') : null,
      el('h3', null, 'Live stream quality'),
      qualityBlock('live'),
      el('div', { class: 'muted', style: 'font-size:.85em' }, 'YouTube suggests 4,500–9,000 kbps for 1080p at 30 fps, about 12,000 for 1080p at 60 fps, 24,000 for 1440p at 60 fps and 35,000 for 4K at 60 fps. Your upload speed should be about 1.5× the picture bitrate.'),

      el('h3', null, 'Recording'),
      el('div', { class: 'field' }, el('span', null, 'Save recordings to'), el('div', { class: 'row' }, el('input', { type: 'text', class: 'grow', value: s.recordDir, readonly: true, id: 'recDir' }),
        el('button', { class: 'btn small', onclick: async () => { const p = await S.pickFolder(); if (p) { s.recordDir = p; $('#recDir').value = p; saveSettings(); } } }, 'Change…'),
        el('button', { class: 'btn small', onclick: () => S.openFolder(s.recordDir) }, 'Open'))),
      /* when recording starts by itself — one choice for both buttons (Dec 2026: with only “also at GO LIVE” unticked,
         START SERVICE still recorded, by its own tick in Service → Edit, and that looked like the setting not working) */
      el('div', { class: 'field' }, el('span', null, 'Start recording by itself'),
        select([['service', 'With START SERVICE'], ['live', 'Already with GO LIVE'], ['manual', 'Never — only with the REC button']],
          s.autoRecord ? 'live' : (SV().start.record ? 'service' : 'manual'), v => {
            s.autoRecord = v === 'live'; SV().start.record = v !== 'manual';
            saveSettings(); changed();
            logEvent('SETTINGS', `recording starts ${v === 'live' ? 'with GO LIVE' : v === 'service' ? 'with START SERVICE' : 'only with the REC button'}`);
          })),
      recNameBlock(),
      el('h4', { style: 'margin:6px 0' }, 'Recording quality'),
      qualityBlock('rec'),
      el('h4', { id: 'set-recaudio', style: 'margin:12px 0 4px' }, 'Sound recording — only the sound, in its own file'),
      recAudioBlock(),
      el('h4', { id: 'set-iso', style: 'margin:12px 0 4px' }, 'ISO recording — each camera in its own file'),
      isoBlock(),

      el('h3', null, 'Switching'),
      el('div', { class: 'grid2' },
        el('div', null, slider({ label: 'Frame move speed', min: 0.02, max: 0.5, step: 0.01, value: s.moveSpeed, reset: 0.12, fmt: v => v < 0.08 ? 'slow' : v < 0.2 ? 'medium' : 'fast', onInput: v => { s.moveSpeed = v; engine.moveSpeed = v; saveSettings(); } })),
        el('div', null, check(' Fade to black also fades the audio', s.ftbAudio, v => { s.ftbAudio = v; saveSettings(); }),
          check(' TAKE to another shot also takes titles and captions off (smoothly)', s.takeHidesTitles !== false, v => { s.takeHidesTitles = v; saveSettings(); }))),

      el('h3', null, 'Interface'),
      el('div', { class: 'field' }, el('span', null, 'Language'),
        el('div', { class: 'row', style: 'gap:10px' },
          select(window.I18N ? window.I18N.languages : [['en', 'English']], s.lang || 'en', v => { s.lang = v; saveSettings(); setLanguage(v); logEvent('SETTINGS', `language ${v}`); }, { translate: 'no' }),
          el('span', { class: 'muted', style: 'font-size:.85em' }, 'The language of the interface. Names you typed stay as they are.'))),
      el('div', { class: 'grid2' },
        el('div', null, slider({ label: 'Text size', min: 0.85, max: 1.5, step: 0.05, value: s.ui.scale, reset: 1, fmt: v => `${Math.round(v * 100)}%`, onInput: v => { s.ui.scale = v; applyUI(); saveSettings(); } })),
        el('div', null, slider({ label: 'Shot button size', min: 0.7, max: 1.8, step: 0.05, value: s.ui.card, reset: 1, fmt: v => `${Math.round(v * 100)}%`, onInput: v => { s.ui.card = v; applyUI(); saveSettings(); } }))),
      el('div', { class: 'row' }, el('span', null, 'Accent colour'), el('input', { type: 'color', value: s.ui.accent, oninput: e => { s.ui.accent = e.target.value; applyUI(); saveSettings(); } }),
        el('span', { class: 'grow' }), el('button', { class: 'btn small', onclick: () => { closeModal(); setEditing(true); } }, 'Arrange panels…')),

      el('h3', null, 'Show file'),
      el('div', { class: 'muted', style: 'font-size:.85em;margin-bottom:8px' }, 'A show keeps your cameras, shots, labels, intro/ending and audio setup. It saves automatically; save copies for different events.'),
      el('div', { class: 'row wrap' },
        el('button', { class: 'btn', onclick: () => S.exportShow(show) }, 'Save show as…'),
        el('button', { class: 'btn', onclick: async () => { const o2 = await S.importShow(); if (o2) { await loadShowObject(o2); closeModal(); toast('Show opened.', 'ok'); } } }, 'Open show…'),
        el('button', { class: 'btn danger', onclick: async () => { if (rt.live) return toast('End the stream first.', 'error'); await loadShowObject(defaultShow()); closeModal(); } }, 'New empty show')),

      el('h3', { id: 'set-softprojector' }, 'SoftProjector Pro'),
      el('div', { class: 'muted', style: 'font-size:.85em;margin-bottom:8px' }, 'Live Studio and SoftProjector Pro (the projection program) on the same network tell each other what they show: SoftProjector’s stage display shows LIVE IN … / LIVE ON AIR by itself from the opening video, its “Words on stream” light shows whether the words are on the stream, and a pop-up here says when SoftProjector shows words that are not on the stream. The first time, allow Live Studio when Windows Firewall asks.'),
      el('div', { class: 'field' }, el('span', null, 'Its words come in on'), select([['', '— choose the input —'], ...show.cameras.map(c2 => [c2.id, c2.name || c2.id])], spSource(), v => { spCfg().source = v; changed(); })),
      el('div', { class: 'field' }, el('span', null, 'Words over the network'), select([['shot', 'A shot of its own: the camera with the words on it (the dashboard stays as it is)'], ['over', 'Over any camera shot, with SHOW WORDS NOW and the words in Preview'], ['cable', 'Never — only the video input']], spVia(), v => { spCfg().via = v; if (v === 'shot' && !show.shots.some(x => x.spWords)) makeWordsShot(); changed(); refresh('monitors'); refresh('editor'); closeModal(); openSettings('softprojector'); })),
      spVia() === 'shot' ? el('div', { class: 'row', style: 'margin-bottom:6px' }, el('span', { class: 'muted grow', style: 'font-size:.85em' }, 'In any shot’s editor: “SoftProjector’s words on this shot”. Songs wait for you; font, size and languages are set in SoftProjector (Settings → Live Studio).'), el('button', { class: 'btn small', onclick: () => { const c2 = makeWordsShot(); toast(c2 ? `${T('New shot at the end of the row:')} “${c2.name}”` : 'No camera shot to copy.', c2 ? 'ok' : 'warn'); } }, '+ Make a shot with the words')) : null,
      spVia() === 'cable' ? null : el('div', { class: 'field' }, el('span', null, 'From verse to verse'), select([['glide', 'Glide up — the old words go up, the new ones come up after them'], ['dissolve', 'Dissolve — one verse melts into the next']], spnTurn(), v => { spCfg().turn = v; changed(); SPN.part.words.turn = SPN_TURNS[spnTurn()]; if (S.webTurn) S.webTurn(SPN.part.words.page, SPN.part.words.turn); })),
      el('div', { class: 'row', style: 'margin-bottom:6px' }, el('span', { class: 'muted grow', style: 'font-size:.85em' }, 'The presentation in a box over the camera, any size and anywhere (from the second capture card). It opens in Preview; nothing goes on the stream until you TAKE it.'), el('button', { class: 'btn small', onclick: openBoxShot }, '🖥 Presentation in a box')),
      spVia() !== 'over' ? null : el('div', { class: 'field' }, el('span', null, 'Words in this program'), select([['preview', 'In Preview while they wait — TAKE or SHOW WORDS NOW puts them on'], ['screen', 'A third screen beside Preview and Live'], ['window', 'A small window over the dashboard'], ['off', 'Only the buttons and the pop-up']], wdCfg().view, v => { wdCfg().view = v; saveSettings(); })),
      spVia() !== 'over' ? null : el('div', { class: 'field' }, el('span', null, 'A verse that went on by itself comes off after'), select([[0, 'Only when it is cleared'], [30, '30 seconds'], [45, '45 seconds'], [60, '1 minute'], [90, '1½ minutes'], [120, '2 minutes'], [180, '3 minutes']], spAuto().verseMax != null ? +spAuto().verseMax : 60, v => { spAuto().verseMax = +v; changed(); })),
      spVia() !== 'over' ? null : el('div', { class: 'muted', style: 'font-size:.85em;margin-bottom:6px' }, 'Over the network the words lie over your cameras: AUTO WORDS and SHOW WORDS NOW are under the screens. Songs never go on by themselves then.'),
      check(' Pop up when SoftProjector shows words that are not on the stream (while streaming or recording)', spCfg().popup !== false, v => { spCfg().popup = v; changed(); }),
      check(' Count down SoftProjector’s video (time left) in a pop-up here', spCfg().videoPop !== false, v => { spCfg().videoPop = v; changed(); }),
      check(' When SoftProjector’s video ends while its input is on the stream, fade back to the camera', spCfg().videoBack !== false, v => { spCfg().videoBack = v; changed(); }),
      el('div', { style: 'margin-top:8px;font-weight:600' }, 'AUTO WORDS (the button next to FADE TO BLACK)'),
      el('div', { class: 'muted', style: 'font-size:.85em;margin-bottom:4px' }, 'While a camera shot is live (not during the opening or closing video), the shot with SoftProjector’s input goes on air by itself. Never from a slide, video or picture or while the ticker runs (e.g. the offering), never while black. If you take another shot while the words are up, that stays until the next song or chapter.'),
      check(' AUTO WORDS on', spAuto().on, v => awSet(v)),
      el('div', { class: 'muted', style: 'font-size:.85em;margin-bottom:4px' }, 'OFF: SoftProjector switches nothing here and shows no pop-ups, also when its video ends — everything by hand. It stays off until you turn it on.'),
      check(' Songs', spAuto().songs, v => { spAuto().songs = v; changed(); }),
      check(' Bible verses — only when SoftProjector’s listener heard the pastor say or read that verse', spAuto().bible, v => { spAuto().bible = v; changed(); }),
      check(' Back to the camera when the words are gone (when SoftProjector goes to the translation: as soon as its Live Output lets the words go; when the words are cleared: 3 s later)', spAuto().back, v => { spAuto().back = v; changed(); }),
      el('div', { class: 'muted', style: 'font-size:.85em;margin-top:4px' }, Date.now() - SPW.at < 6000 ? `SoftProjector Pro found on ${SPW.host}.` : 'SoftProjector Pro not heard yet — it needs version 3.0.92 or newer, running on this network.'),
      el('div', { style: 'margin-top:10px;font-weight:600' }, 'Control from the projector computer'),
      el('div', { class: 'muted', style: 'font-size:.85em;margin-bottom:4px' }, 'SoftProjector Pro (3.0.97 or newer) can show what goes out on the stream and press Live Studio’s buttons: shots, TAKE / CUT, GO LIVE, REC, FADE TO BLACK, AUTO WORDS, START / END SERVICE, names and titles. Only a computer paired once with the code below; every press shows here (📡) and goes into the log.'),
      rcBlock(),

      el('h3', { id: 'set-timecodes' }, 'Timecodes'),
      el('div', { class: 'muted', style: 'font-size:.85em;margin-bottom:8px' }, 'YouTube chapters: START SERVICE, songs and verses from SoftProjector, name captions, Space = a mark.'),
      el('div', { class: 'field' }, el('span', null, 'Show them'), select([
        ['grid', 'As a panel of their own — put it anywhere in the layout, resize it or hide it (✕)'],
        ['window', 'Only in a window of its own (⏱ at the top) — move it to any monitor or close it'],
        ['service', 'In the Service panel (the latest timecodes)'],
        ['off', 'Nowhere (Space still marks; the chapters still go into the MP4 and the .txt beside it)']], tcView(), v => { logEvent('SETTINGS', `timecodes shown: ${v}`); tcSetView(v); })),
      check(' Open the list after END SERVICE', settings.chaptersAfter !== false, v => { settings.chaptersAfter = v; saveSettings(); }),

      el('h3', { id: 'set-plan' }, 'Service plan'),
      el('div', { class: 'muted', style: 'font-size:.85em;margin-bottom:8px' }, 'The plan shared with SoftProjector Pro, Service Player and Church Cameras: NOW / NEXT and the ticks are the same on every computer.'),
      el('div', { class: 'field' }, el('span', null, 'Show it'), select([
        ['window', 'Only in a window of its own (📋 Plan at the top) — move it anywhere or close it'],
        ['mini', 'A small NOW / NEXT window — put it anywhere, on top of the other windows'],
        ['panel', 'In the Service panel (NOW / NEXT strip)'],
        ['off', 'Nowhere (still shared in the background: mark names and timecodes keep working)']], plView(), v => { settings.planView = v; saveSettings(); logEvent('SETTINGS', `service plan shown: ${v}`); plApplyView(); })),
      check(' The small window stays on top of the other windows', settings.planMiniTop !== false, v => { settings.planMiniTop = v; saveSettings(); if (S.planMiniTop) S.planMiniTop(v); refresh('planmini'); }),
      check(' Share the plan with the other computers (receive and send)', settings.planShare !== false, v => { settings.planShare = v; saveSettings(); if (S.planShare) S.planShare(v).then(j => { PL.info = j; plRefresh(); }); }),

      el('h3', { id: 'set-keys' }, 'Keyboard shortcuts & MIDI'),
      el('div', { class: 'row' }, el('span', { class: 'muted grow' }, 'Choose your own key — or a button on a MIDI controller (Behringer, Korg, Akai, Stream Deck MIDI) — for every action, shot, label and speaker; MIDI faders for the volumes. F11 = full screen.'),
        el('button', { class: 'btn', onclick: openShortcuts }, '⌨ Keys & 🎹 MIDI…')),

      el('h3', null, 'About'),
      el('div', { class: 'row' }, el('span', null, `Live Studio ${version}`), ffv, el('span', { class: 'grow' }), updStatus,
        el('button', { class: 'btn small', onclick: async () => {
          rt.upd = { status: 'checking' }; updRender();
          const r = await S.checkUpdates();
          if (r.status === 'dev') rt.upd = { status: 'note', message: 'Updates work in the installed app.' };
          else if (r.status === 'error') rt.upd = { status: 'error', message: r.message };
          updRender();
        } }, 'Check for updates')),
      el('div', { class: 'muted', style: 'font-size:.8em;margin-top:4px' }, 'NDI® is a registered trademark of Vizrt NDI AB (ndi.video). NDI sources need the free NDI Tools on this computer.'),
      el('div', { class: 'field', style: 'margin-top:8px' }, el('span', null, 'Updates'),
        select([['ask', 'Tell me about a new version — I decide when to install it'], ['off', 'Never look by itself — only when I press “Check for updates”'], ['auto', 'Automatic — download and install by itself']], s.updates || 'ask', v => {
          s.updates = v; saveSettings(); logEvent('SETTINGS', `updates: ${v}`);
          toast(v === 'auto' ? 'Updates: automatic.' : v === 'off' ? 'Updates: only when you press “Check for updates”.' : 'Updates: you will be told about a new version; nothing installs until you choose.', 'ok');
        }))
    );
    openModal('Settings', body);
    updRender();
    if (focus) { const t = $(`#set-${focus}`); if (t) t.scrollIntoView(); if (focus === 'youtube') setTimeout(() => keyInput.focus(), 50); }
  }

  async function loadShowObject(obj) {
    for (const id of [...rt.cams.keys()]) closeCamera(id);
    for (const id of [...rt.files.keys()]) unloadFile(id);
    for (const a of show.audio.inputs) mixer.removeInput(a.id);
    for (const L of show.labels) engine.removeLabel(L.id);
    for (const w of show.webs) closeWeb(w.id);
    for (const p2 of show.pics) engine.removeWeb(p2.id);
    rt.webManual.clear(); rt.webSuppress.clear();
    tickerReset();
    show = merge(defaultShow(), obj);
    show.firstRunDone = true;
    changed();
    showNameInput.value = show.showName;
    await bootShow();
    engine.setTicker(tkData(), false); refresh('ticker');
  }

  /* ================= updates ================= */
  const installNow = () => { if (rt.live || rt.rec || rt.arec) return toast('Finish streaming/recording first, then restart to update.', 'error'); S.installUpdate(); };
  // a new version was found and the user chose to get it (Updates: ask / off)
  const downloadNow = async () => {
    if (rt.live || rt.rec || rt.arec) return toast('Finish streaming/recording first, then download the update.', 'error');
    const r = S.downloadUpdate ? await S.downloadUpdate() : { status: 'dev' };
    if (r && r.status === 'error') toast(`The update could not be downloaded: ${r.message}`, 'error');
  };
  // the same status is shown in the top bar and beside "Check for updates" in Settings
  function updRender() {
    const n = $('#updStatus'), u = rt.upd;
    if (!n) return;
    n.innerHTML = ''; n.className = 'muted';
    if (!u) return;
    if (u.status === 'checking') n.textContent = 'Checking for updates…';
    else if (u.status === 'current') { n.textContent = '✓ You have the newest version.'; n.className = 'status-ok'; }
    else if (u.status === 'available') { n.append(`Update ${u.version || ''} is available. `, el('button', { class: 'btn small primary', onclick: downloadNow }, 'Download & install')); }
    else if (u.status === 'downloading') n.textContent = `Update ${u.version || ''} found — downloading${u.percent !== undefined ? ` ${u.percent}%` : '…'}`;
    else if (u.status === 'ready') { n.className = 'status-ok'; n.append(`✓ Update ${u.version || ''} is downloaded. `, el('button', { class: 'btn small primary', onclick: installNow }, 'Restart & update now')); }
    else if (u.status === 'error') { n.textContent = `Update check failed: ${u.message}`; n.className = 'status-bad'; }
    else if (u.message) n.textContent = u.message;
  }
  S.onUpdate(u => {
    const bar = $('#updateBar');
    rt.upd = Object.assign({}, u.status === 'downloading' && rt.upd && rt.upd.status === 'downloading' ? rt.upd : null, u);
    if (u.status === 'ready') {
      bar.innerHTML = '';
      bar.append(el('span', null, `Update ${u.version} is ready.`), el('button', { class: 'btn small primary', onclick: installNow }, 'Restart & update'),
        settings.updates === 'auto' ? el('span', { class: 'muted' }, 'It will also install automatically next time you close the app.') : el('button', { class: 'btn small', onclick: () => bar.classList.add('hidden') }, 'Later'));
      bar.classList.remove('hidden');
    } else if (u.status === 'available') {
      bar.innerHTML = '';
      bar.append(el('span', null, `Update ${u.version} is available.`), el('button', { class: 'btn small primary', onclick: downloadNow }, 'Download & install'), el('button', { class: 'btn small', onclick: () => bar.classList.add('hidden') }, 'Later'));
      bar.classList.remove('hidden');
    } else if (u.status === 'downloading') {
      bar.innerHTML = ''; bar.append(el('span', null, `Downloading update ${rt.upd.version || ''}… ${rt.upd.percent !== undefined ? rt.upd.percent + '%' : ''}`)); bar.classList.remove('hidden');
    } else if (u.status === 'error' && !bar.querySelector('button')) bar.classList.add('hidden');
    updRender();
  });

  /* ================= keyboard shortcuts — every action can have a key you choose ================= */
  const RESERVED = new Set(['F11', 'F12', 'Tab', 'Escape']);
  function actions() {
    const list = [];
    const A = (id, group, label, def, run) => list.push({ id, group, label, def: def || '', run });
    A('take', 'Switching', 'Take — fade Preview to air', 'Ctrl+KeyG', () => take('auto'));
    A('cut', 'Switching', 'Cut — instant switch', 'Ctrl+KeyC', () => take('cut'));
    A('ftb', 'Switching', 'Fade to black / back', 'KeyB', () => setBlack(!engine.isBlack));
    A('autoWords', 'Switching', 'AUTO WORDS on / off (SoftProjector’s words on the stream by themselves)', '', awToggle);
    A('wordsNow', 'Switching', 'SHOW WORDS NOW (SoftProjector’s words over the network: on / off)', '', spnToggle);
    A('nextShot', 'Switching', 'Next shot into Preview', 'ArrowRight', () => stepPreview(1));
    A('prevShot', 'Switching', 'Previous shot into Preview', 'ArrowLeft', () => stepPreview(-1));
    A('startService', 'Service', 'START SERVICE', 'Ctrl+KeyS', startService);
    A('endService', 'Service', 'END SERVICE', 'Ctrl+KeyE', endService);
    A('hold', 'Service', 'Show the holding screen (clock)', '', showHold); // no default key, so it can't be hit by accident mid-service
    A('chapterMark', 'Service', 'YouTube timecode: a mark here (each press, the next mark)', 'Space', chMark);
    A('chapters', 'Service', 'YouTube timecodes: show the list', '', () => openChapters());
    A('program', 'Service', 'Service program: import / edit (names for the marks)', '', () => openProgram());
    show.pics.forEach(p2 => A('pic:' + p2.id, 'Pictures — logo / decorations (show / hide)', p2.name || 'Picture', '', () => togglePic(p2.id)));
    show.webs.forEach(w => A('web:' + w.id, 'Web page overlays (show / hide)', w.name || 'Web page', '', () => toggleWeb(w.id)));
    A('hideAll', 'Labels & speakers', 'Hide all labels and name captions', 'KeyH', hideAllGraphics);
    A('ticker', 'Ticker', 'Ticker on air / off', '', () => tickerGo());
    ensureTicker().messages.forEach(m => A('tkmsg:' + m.id, 'Ticker', `Ticker: “${m.name}” on air`, '', () => { ensureTicker().text = m.text; changed(); if (rt.tkOn) tkUpdate(); else if (tkViaPv()) armTicker(true); else tickerAir(true); }));
    show.speakers.forEach((p, i) => A('spk:' + p.id, 'Speakers (show / hide name caption)', `${p.name}${p.title ? ' — ' + p.title : ''}`, i < 9 ? `Alt+Digit${i + 1}` : '', () => toggleSpeaker(p.id)));
    show.labels.forEach((L, i) => A('lbl:' + L.id, 'Labels (show / hide)', L.title || 'Label', i < 8 ? `F${i + 1}` : '', () => toggleLabel(L.id)));
    const visShots = show.shots.filter(x => !shotHidden(x)); // number keys follow the order you see
    visShots.forEach((sh, i) => A('shot:' + sh.id, 'Shots — put in Preview', sh.name, i < 9 ? `Digit${i + 1}` : '', () => { setPreview(sh.id); editShot(sh.id, true); }));
    visShots.forEach((sh, i) => A('air:' + sh.id, 'Shots — straight to air', sh.name, i < 9 ? `Shift+Digit${i + 1}` : '', () => takeShot(sh.id, 'auto')));
    A('deckNext', 'Slides (PDF / PowerPoint / text)', 'Next slide (presentation clickers send this)', 'PageDown', () => deckStep(1));
    A('deckPrev', 'Slides (PDF / PowerPoint / text)', 'Previous slide', 'PageUp', () => deckStep(-1));
    for (const f of show.files.filter(x => x.kind === 'deck')) {
      A('deckN:' + f.id, 'Slides (PDF / PowerPoint / text)', `Next slide — ${f.name}`, '', () => deckGo(f, deckState(f).page + 1));
      A('deckP:' + f.id, 'Slides (PDF / PowerPoint / text)', `Previous slide — ${f.name}`, '', () => deckGo(f, deckState(f).page - 1));
      A('deckA:' + f.id, 'Slides (PDF / PowerPoint / text)', `Slide show on / off — ${f.name}`, '', () => { deckSlideshow(f); refresh('shots'); });
    }
    A('deckAuto', 'Slides (PDF / PowerPoint / text)', 'Slide show on / off (the slides on air)', '', () => { const f = deckNow(); if (!f) toast('No slides on air or in Preview.', ''); else deckSlideshow(f); });
    A('goLive', 'Streaming', 'Go live', '', () => { if (!rt.live) goLive(); });
    A('endLive', 'Streaming', 'End stream (press twice)', '', () => { if (rt.live) $('#btnLive').click(); });
    A('rec', 'Streaming', 'Start / stop recording (stop: press twice)', '', () => $('#btnRec').click());
    A('recAudio', 'Streaming', 'Start / stop the sound recording (stop: press twice)', '', () => $('#btnRecAudio').click());
    return list;
  }
  function keymap() {
    const list = actions(), ov = settings.hotkeys || {};
    const byCombo = new Map(), byId = new Map();
    for (const a of list) if (ov[a.id] === undefined && a.def) byCombo.set(a.def, a);
    for (const a of list) if (ov[a.id]) byCombo.set(ov[a.id], a); // your own keys win over defaults
    for (const [c, a] of byCombo) byId.set(a.id, c);
    return { list, byCombo, byId };
  }
  function comboFromEvent(e) {
    if (['ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight', 'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight'].includes(e.code) || !e.code) return '';
    const m = [];
    if (e.ctrlKey) m.push('Ctrl');
    if (e.altKey) m.push('Alt');
    if (e.shiftKey) m.push('Shift');
    if (e.metaKey) m.push('Win');
    return [...m, e.code].join('+');
  }
  const KEYNAMES = { Space: 'Space', Enter: 'Enter', NumpadEnter: 'Num Enter', ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓', Backquote: '`', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\', Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/', Backspace: 'Backspace', Delete: 'Del', Insert: 'Ins', Home: 'Home', End: 'End', PageUp: 'PgUp', PageDown: 'PgDn', NumpadAdd: 'Num +', NumpadSubtract: 'Num -', NumpadMultiply: 'Num *', NumpadDivide: 'Num /', NumpadDecimal: 'Num .' };
  function keyName(combo) {
    if (!combo) return '';
    return combo.split('+').map(p => KEYNAMES[p] || p.replace(/^Key/, '').replace(/^Digit/, '').replace(/^Numpad(\d)$/, 'Num $1')).join(' + ');
  }
  function keyChip(id) {
    const c = keymap().byId.get(id);
    return c ? el('kbd', { class: 'keychip', title: 'Keyboard shortcut' }, keyName(c)) : null;
  }
  function stepPreview(d) {
    const list = show.shots.filter(x => !shotHidden(x));
    if (!list.length) return;
    const i = list.findIndex(x => x.id === rt.previewId);
    const n = list[(i + d + list.length) % list.length];
    setPreview(n.id); editShot(n.id, true);
  }
  function assignKey(id, combo) {
    const km = keymap();
    const other = km.byCombo.get(combo);
    if (other && other.id !== id) { settings.hotkeys[other.id] = ''; toast(`${keyName(combo)} was moved from “${other.label}”.`); }
    settings.hotkeys[id] = combo;
    saveSettings();
  }

  /* ================= Stream Deck plug-in and global shortcuts (Dec 2026) =================
     The Live Studio plug-in for Stream Deck: each key runs one action and lights up — red on air, green in Preview.
     The window publishes every action and its state a few times a second (to this computer only: main.js deckServe),
     and runs what a key asks for. Global shortcuts: an action's key can be made to work even when Live Studio is not in
     front — only keys with Ctrl / Alt / Win, or F13–F24 (what Stream Deck can send and no keyboard has), and not the
     ones Windows and every program use (Ctrl+C, Alt+Tab …). */
  const GK_BLOCK = new Set(['Ctrl+KeyC', 'Ctrl+KeyV', 'Ctrl+KeyX', 'Ctrl+KeyZ', 'Ctrl+KeyY', 'Ctrl+KeyA', 'Ctrl+KeyS', 'Ctrl+KeyF', 'Ctrl+KeyP', 'Ctrl+KeyN', 'Ctrl+KeyO', 'Ctrl+KeyW', 'Ctrl+KeyT', 'Ctrl+KeyR', 'Ctrl+Tab', 'Alt+Tab', 'Alt+F4', 'Ctrl+Alt+Delete', 'Ctrl+Shift+Escape', 'Alt+Space']);
  const gkFkey = c => /^F(1[3-9]|2[0-4])$/.test(c.split('+').pop());
  function gkWhy(combo) { // '' = may be global; otherwise why not
    if (!combo) return 'Give it a key first';
    if (GK_BLOCK.has(combo) || /^Win\+/.test(combo)) return 'Windows and other programs use this key — pick another one (e.g. Ctrl+Alt+1)';
    if (!/(^|\+)(Ctrl|Alt|Win)\+/.test(combo) && !gkFkey(combo)) return 'Only keys with Ctrl or Alt (or F13–F24) can work outside Live Studio — a plain key would stop working in other programs';
    return '';
  }
  const ACC = { ArrowLeft: 'Left', ArrowRight: 'Right', ArrowUp: 'Up', ArrowDown: 'Down', Space: 'Space', Enter: 'Enter', NumpadEnter: 'Enter', Backspace: 'Backspace', Delete: 'Delete', Insert: 'Insert', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\', Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/', Backquote: '`', NumpadAdd: 'numadd', NumpadSubtract: 'numsub', NumpadMultiply: 'nummult', NumpadDivide: 'numdiv', NumpadDecimal: 'numdec' };
  function comboAcc(combo) { // 'Ctrl+Alt+KeyG' → 'Control+Alt+G' (Electron's way of writing it)
    const p = combo.split('+'), k = p.pop();
    const key = ACC[k] || (/^Key[A-Z]$/.test(k) ? k.slice(3) : /^Digit\d$/.test(k) ? k.slice(5) : /^Numpad\d$/.test(k) ? 'num' + k.slice(6) : /^F\d{1,2}$/.test(k) ? k : null);
    if (!key) return null;
    return [...p.map(m => m === 'Ctrl' ? 'Control' : m === 'Win' ? 'Super' : m), key].join('+');
  }
  const gkOn = () => settings.globalKeys && typeof settings.globalKeys === 'object' ? settings.globalKeys : (settings.globalKeys = {});
  const deckOn = () => settings.deck !== false;
  // what a key says: the shot's / person's / title's own name, or a short name for the action
  const DECK_SHORT = { autoWords: 'AUTO WORDS', wordsNow: 'SHOW WORDS', deckAuto: 'Slide show', take: 'TAKE', cut: 'CUT', ftb: 'Fade to black', nextShot: 'Next shot', prevShot: 'Previous shot', startService: 'START SERVICE', endService: 'END SERVICE', hold: 'Holding screen', hideAll: 'Hide all', ticker: 'Ticker', deckNext: 'Next slide', deckPrev: 'Previous slide', goLive: 'Go live', endLive: 'End stream', rec: 'Recording' };
  function deckPublish() {
    if (!S || !S.deckState) return;
    let list;
    try { list = actions(); } catch (e) { return; }
    // global shortcuts: (re)registered whenever the list of them changes
    const km = keymap(), gk = gkOn(), want = [];
    for (const a of km.list) { const c = km.byId.get(a.id); if (gk[a.id] && c && !gkWhy(c)) { const acc = comboAcc(c); if (acc) want.push({ acc, id: a.id }); } }
    const wj = JSON.stringify(want);
    if (wj !== rt.gkJson && S.globalKeys) {
      rt.gkJson = wj;
      S.globalKeys(want).then(r => { rt.gkFailed = new Set((r && r.failed) || []); if (r && r.failed && r.failed.length) logEvent('KEYS', `${r.failed.length} global shortcut(s) taken by another program`); if (rt.redrawShortcuts && document.querySelector('.key-row')) rt.redrawShortcuts(); }).catch(() => {});
      if (want.length) logEvent('KEYS', `global shortcuts: ${want.map(w => w.acc).join(', ')}`);
    }
    if (rt.deckWas !== deckOn()) { rt.deckWas = deckOn(); S.deckEnable(rt.deckWas); }
    if (!rt.deckWas && !rt.rcOn) return;   // (also for SoftProjector's remote control)
    const on = {}, gfx = new Map(gfxItems().map(it => [it.id, it])), Tk = ensureTicker();
    const pg = engine.programId, pv = rt.previewId, cued = !!(rt.armedSpk || rt.armedGfx || rt.armedTk || rt.armedWords);
    const out = list.map(a => {
      const i = a.id.indexOf(':'), k = i < 0 ? a.id : a.id.slice(0, i), id = i < 0 ? '' : a.id.slice(i + 1);
      let st = '', short = '';
      switch (k) {
        case 'shot': { st = id === pg ? 'on' : id === pv ? 'cue' : ''; short = (getShot(id) || {}).name; break; }
        case 'air': { st = id === pg ? 'on' : ''; short = '▶ ' + ((getShot(id) || {}).name || ''); break; }
        case 'spk': { const p = show.speakers.find(x => x.id === id); st = speakerOnAir(id) ? 'on' : rt.armedSpk === id ? 'cue' : ''; short = p ? p.name : ''; break; }
        case 'lbl': case 'pic': case 'web': { const it = gfx.get(id); st = it && it.on() ? 'on' : rt.armedGfx === id ? 'cue' : ''; short = it ? it.name : ''; break; }
        case 'tkmsg': { const m = Tk.messages.find(x => x.id === id); const same = m && Tk.text === m.text; st = rt.tkOn && same ? 'on' : rt.armedTk && same ? 'cue' : ''; short = m ? m.name : ''; break; }
        case 'ticker': st = rt.tkOn ? 'on' : rt.armedTk ? 'cue' : ''; break;
        case 'ftb': st = engine.isBlack ? 'on' : ''; break;
        case 'autoWords': st = spAuto().on ? 'on' : ''; break;
        case 'wordsNow': st = SPN.vis ? 'on' : ''; break;
        case 'goLive': case 'endLive': st = rt.live ? 'on' : ''; break;
        case 'rec': st = rt.rec ? 'on' : ''; break;
        case 'recAudio': st = rt.arec ? 'on' : ''; break;
        case 'deckAuto': { const f = deckNow(); st = f && f.auto && f.auto.on ? 'on' : ''; break; }
        case 'deckA': { const f = fileById(id); st = f && f.auto && f.auto.on ? 'on' : ''; short = '⏵ ' + (f ? f.name : ''); break; }
        case 'deckN': case 'deckP': { const f = fileById(id); short = (k === 'deckN' ? '▶ ' : '◀ ') + (f ? f.name : ''); break; }
        case 'take': case 'cut': st = cued ? 'cue' : ''; break;
        default: break;
      }
      if (st) on[a.id] = st;
      return { id: a.id, group: T(a.group), label: T(a.label), short: short || T(DECK_SHORT[a.id] || a.label) };
    });
    const json = JSON.stringify({ app: 'Live Studio', lang: settings.lang || 'en', live: !!rt.live, rec: !!rt.rec, liveAt: rt.live ? rt.liveStart : 0, recAt: rt.rec ? rt.recStart : 0, actions: out, on });
    if (json !== rt.deckJson) { rt.deckJson = json; S.deckState(json); }
  }
  function deckRun(id, via) {
    const a = actions().find(x => x.id === id);
    if (!a) { logEvent('KEYS', `${via}: “${id}” is not in this show`); return; }
    logEvent('KEYS', `${via}: ${a.label}`);
    try { a.run(); } catch (e) { console.warn(via, e); }
    setTimeout(deckPublish, 30);
  }
  if (S && S.onDeckRun) S.onDeckRun(id => deckRun(id, 'Stream Deck'));
  if (S && S.onGlobalKey) S.onGlobalKey(id => deckRun(id, 'global key'));
  setInterval(deckPublish, 250);

  /* ---- remote control from SoftProjector Pro on the projector computer (main.js, remote-server.js) ----
     Its presses come here like Stream Deck's and say so on screen; while it watches, the Program picture goes to it
     small, 5 times a second (only then). Off until switched on in Settings → SoftProjector Pro. */
  rt.rcOn = false;
  if (S && S.remoteInfo) S.remoteInfo().then(i => { rt.rcOn = !!(i && i.on); }).catch(() => {});
  if (S && S.onRemoteRun) S.onRemoteRun((id, who) => {
    const a = actions().find(x => x.id === id);
    deckRun(id, `SoftProjector (${who})`);
    if (a) toast(`📡 ${who} → ${T(a.label)}`);
  });
  if (S && S.onRemoteEvent) S.onRemoteEvent((kind, text) => { logEvent('REMOTE', text); if (kind === 'paired') toast('📡 ' + text, 'ok'); });
  let rcLoop = null;
  const rcCv = document.createElement('canvas');
  if (S && S.onRemoteWant) S.onRemoteWant(ms => {
    rt.rcWant = Date.now() + (ms || 3000);
    if (rcLoop) return;
    const tick = () => {
      if (Date.now() > rt.rcWant) { clearInterval(rcLoop); rcLoop = null; return; }
      const src = engine.canvas;
      if (rt.rcBusy || !src || !src.width || !src.height) return;
      const w = 640, h = Math.round(w * src.height / src.width / 2) * 2;
      if (rcCv.width !== w || rcCv.height !== h) { rcCv.width = w; rcCv.height = h; }
      rcCv.getContext('2d').drawImage(src, 0, 0, w, h);
      rt.rcBusy = true;
      rcCv.toBlob(b => {
        if (!b) { rt.rcBusy = false; return; }
        b.arrayBuffer().then(ab => S.remoteFrame(new Uint8Array(ab))).catch(() => {}).finally(() => { rt.rcBusy = false; });
      }, 'image/jpeg', 0.72);
    };
    rcLoop = setInterval(tick, 200);
    tick();
  });
  // Settings → SoftProjector Pro: on / off, the pairing code, who is paired and connected
  function rcBlock() {
    const box = el('div', { class: 'rc-box' });
    const st = el('div', { class: 'muted', style: 'font-size:.85em;margin-top:4px' });
    const ago = ms => ms < 5000 ? T('now') : `${Math.round(ms / 1000)} s`;
    const status = i => {
      if (!i.on) return '';
      if (i.err) return '⚠ ' + i.err;
      if (i.clients.length) return T('Connected: {0}').replace('{0}', i.clients.map(c => `${c.name} (${c.ip}, ${ago(c.ago)})`).join(', '));
      if (i.paired.length) return T('Paired: {0} — not connected right now (it connects while its 🎥 tab is open)').replace('{0}', i.paired.map(p => p.name).join(', '));
      return T('No computer paired yet.');
    };
    const draw = i => {
      box.innerHTML = '';
      box.append(check(' Let SoftProjector Pro on the projector computer see and control Live Studio', i.on, async v => {
        const r = await S.remoteSet(v); rt.rcOn = !!r.on; logEvent('REMOTE', `control from SoftProjector ${r.on ? 'on' : 'off'}`); draw(r);
      }));
      if (i.on) {
        box.append(
          el('div', { class: 'row', style: 'gap:10px;margin:6px 0 2px' },
            el('span', null, 'Pairing code'),
            el('b', { class: 'mono', translate: 'no', style: 'font-size:1.35em;letter-spacing:.12em' }, i.code.slice(0, 3) + ' ' + i.code.slice(3)),
            el('button', { class: 'btn small', title: 'A new code: every computer paired before has to pair again', onclick: async () => { const r = await S.remoteNewCode(); logEvent('REMOTE', 'new pairing code'); draw(r); } }, 'New code')),
          el('div', { class: 'muted', style: 'font-size:.85em' }, 'In SoftProjector Pro on the projector computer: the 🎥 tab on the right — type this code there once. The first time, Windows may ask whether Live Studio may use the network: allow it (private networks).'),
          st);
        st.textContent = status(i);
      }
    };
    draw({ on: rt.rcOn, code: '······', paired: [], clients: [] });
    if (S && S.remoteInfo) {
      S.remoteInfo().then(draw).catch(() => {});
      const t = setInterval(() => { if (!box.isConnected) { clearInterval(t); return; } S.remoteInfo().then(i => { if (i.on) st.textContent = status(i); }).catch(() => {}); }, 1000);
    } else box.append(el('div', { class: 'muted', style: 'font-size:.85em' }, 'Only in the installed program.'));
    return box;
  }
  // the Stream Deck part of the shortcuts window
  function deckBlock(draw) {
    const box = el('div', { class: 'midi-status row wrap deck-status' }, el('b', null, '🎛 Stream Deck'), el('span', { class: 'muted deck-st' }, '…'), el('span', { class: 'grow' }),
      el('label', { class: 'row', style: 'gap:6px' }, el('input', { type: 'checkbox', checked: deckOn(), onchange: e => { settings.deck = e.target.checked; saveSettings(); deckPublish(); logEvent('KEYS', `Stream Deck plug-in ${settings.deck ? 'allowed' : 'off'}`); setTimeout(draw, 300); } }), 'Allow the Stream Deck plug-in'),
      el('button', { class: 'btn small primary', disabled: !S || !S.deckPlugin, title: 'Puts the plug-in into the Stream Deck program and restarts it', onclick: async () => {
        const r = await S.deckPlugin().catch(e => ({ error: e.message }));
        if (r && r.error === 'nodeck') { toast('The Stream Deck program is not installed on this computer — install it from elgato.com (Stream Deck software), then press this button again.', 'error'); logEvent('KEYS', 'Stream Deck plug-in: the Stream Deck program is not installed'); }
        else if (r && r.error) { toast(r.error, 'error'); logEvent('KEYS', `Stream Deck plug-in: ${r.error}`); }
        else { toast(r.restarted ? 'Plug-in installed — the Stream Deck program is starting again. Then drag “Live Studio button” (in the Live Studio group on the right) onto a key and pick the action.' : 'Plug-in installed — start the Stream Deck program (or restart it). Then drag “Live Studio button” onto a key and pick the action.'); logEvent('KEYS', `Stream Deck plug-in installed: ${r.path}${r.restarted ? ' (Stream Deck restarted)' : ''}`); }
      } }, 'Install the plug-in'));
    const st = box.querySelector('.deck-st');
    const upd = async () => {
      if (!document.body.contains(st)) return;
      const i = S && S.deckInfo ? await S.deckInfo().catch(() => null) : null;
      if (!i) st.textContent = 'Only in the installed app';
      else if (!i.on) st.textContent = 'Off';
      else if (i.err) { st.textContent = `Cannot start: ${i.err}`; st.className = 'status-bad deck-st'; }
      else if (i.seen !== null && i.seen < 3000) { st.textContent = '● Plug-in connected — keys light up red on air, green in Preview'; st.className = 'status-ok deck-st'; }
      else { st.textContent = 'Plug-in not connected — install it, then put “Live Studio button” on a key'; st.className = 'muted deck-st'; }
      setTimeout(upd, 1500);
    };
    setTimeout(upd, 0); // (once it is in the window)
    return box;
  }
  // the 🌐 button of one action: its key works outside Live Studio too
  function gkCell(a, combo, draw) {
    const on = !!gkOn()[a.id], why = gkWhy(combo), bad = on && rt.gkFailed && rt.gkFailed.has(a.id);
    return el('button', {
      class: 'btn small gk' + (on && !why ? ' sel' : '') + (bad ? ' bad' : ''),
      title: bad ? 'Another program already uses this key — pick another one' : why && !on ? why : on ? (why || 'Works even when Live Studio is not in front — click to switch off') : 'Make this key work even when Live Studio is not in front (Stream Deck, another program in front)',
      disabled: !on && !!why,
      onclick: () => { if (on) delete gkOn()[a.id]; else gkOn()[a.id] = true; saveSettings(); deckPublish(); draw(); }
    }, bad ? '⚠' : '🌐');
  }

  function openShortcuts() {
    const body = el('div');
    const draw = () => {
      body.innerHTML = '';
      const km = keymap(), ov = settings.hotkeys;
      put(body,
        el('div', { class: 'muted', style: 'margin-bottom:12px' }, 'Click “Change”, then press the key you want (you can hold Ctrl, Alt or Shift too). Works with USB keypads and Stream Deck buttons set to send a key.'),
        midiStatus(), deckBlock(draw),
        el('div', { class: 'muted', style: 'margin:2px 0 8px' }, '🌐 = the key works even when Live Studio is not in front (for Stream Deck “Hotkey” buttons or a keypad). Only keys with Ctrl / Alt or F13–F24.'),
        el('div', { class: 'row', style: 'margin-bottom:6px' }, el('span', { class: 'grow' }), el('button', { class: 'btn small danger', onclick: () => { settings.hotkeys = {}; saveSettings(); draw(); refreshAll(); } }, 'Reset all to defaults')));
      let group = '';
      for (const a of km.list) {
        if (a.group !== group) { group = a.group; body.append(el('h3', null, group)); }
        const combo = km.byId.get(a.id);
        const capturing = rt.capture === a.id;
        const custom = ov[a.id] !== undefined && ov[a.id] !== a.def;
        body.append(el('div', { class: 'key-row' + (capturing ? ' capturing' : '') },
          el('span', { class: 'grow' }, a.label),
          capturing ? el('kbd', { class: 'keychip big wait' }, 'Press a key… (Esc to cancel)') : (combo ? el('kbd', { class: 'keychip big' }, keyName(combo)) : el('span', { class: 'muted' }, 'none')),
          el('button', { class: 'btn small', onclick: () => { rt.capture = a.id; draw(); } }, 'Change'),
          el('button', { class: 'btn small', title: 'No key', disabled: !combo, onclick: () => { settings.hotkeys[a.id] = ''; saveSettings(); draw(); refreshAll(); } }, '✕'),
          el('button', { class: 'btn small', title: 'Back to default', disabled: !custom, onclick: () => { delete settings.hotkeys[a.id]; saveSettings(); draw(); refreshAll(); } }, '↺'),
          gkCell(a, combo, draw),
          midiCell('action', a.id)));
      }
      // faders and knobs → volumes
      body.append(el('h3', null, 'MIDI faders & knobs → volume'),
        el('div', { class: 'muted', style: 'margin-bottom:6px' }, 'Click “🎹 Learn”, then move a fader or turn a knob on the controller. ¾ of the way up = 0 dB, the top = +12 dB, the bottom = off.'));
      for (const f of midiFaders()) body.append(el('div', { class: 'key-row' + (MIDI.learn && MIDI.learn.id === f.id ? ' capturing' : '') }, el('span', { class: 'grow' }, f.name), midiCell('fader', f.id)));
    };
    // the MIDI part of a row: what it is set to, Learn, ✕
    function midiCell(kind, id) {
      const map = kind === 'action' ? midiCfg().actions : midiCfg().faders, k = map[id];
      const learning = MIDI.learn && MIDI.learn.id === id && MIDI.learn.kind === kind;
      return el('span', { class: 'midi-cell' },
        learning ? el('kbd', { class: 'keychip big wait' }, kind === 'action' ? 'Press a button on the controller… (Esc)' : 'Move a fader or knob… (Esc)')
          : k ? el('kbd', { class: 'keychip big midi' }, midiName(k)) : null,
        el('button', { class: 'btn small', title: kind === 'action' ? 'Press a button on the MIDI controller for this' : 'Move a fader or knob on the MIDI controller for this', onclick: () => { rt.capture = null; MIDI.learn = learning ? null : { kind, id }; draw(); } }, learning ? 'Cancel' : '🎹 Learn'),
        k ? el('button', { class: 'btn small', title: 'Remove the MIDI control', onclick: () => { delete map[id]; saveSettings(); draw(); } }, '✕') : null);
    }
    function midiStatus() {
      const cfg = midiCfg();
      return el('div', { class: 'midi-status row wrap' },
        el('b', null, '🎹 MIDI'),
        el('span', { class: MIDI.names.length ? 'status-ok' : 'muted', translate: MIDI.names.length ? 'no' : null }, MIDI.err || (MIDI.names.length ? MIDI.names.join(', ') : 'No MIDI controller found — plug it in by USB, it shows up here by itself.')),
        el('span', { class: 'grow' }),
        el('label', { class: 'row', style: 'gap:6px' }, el('input', { type: 'checkbox', checked: cfg.on, onchange: e => { cfg.on = e.target.checked; saveSettings(); logEvent('MIDI', `controllers ${cfg.on ? 'on' : 'off'}`); } }), 'Use MIDI'),
        el('button', { class: 'btn small danger', disabled: !Object.keys(cfg.actions).length && !Object.keys(cfg.faders).length, onclick: () => { cfg.actions = {}; cfg.faders = {}; saveSettings(); draw(); } }, 'Clear all MIDI'));
    }
    rt.redrawShortcuts = draw;
    draw();
    openModal('Keyboard & MIDI shortcuts', body);
  }
  // capture a new key while the shortcut editor is waiting
  document.addEventListener('keydown', e => {
    if (MIDI.learn && e.code === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); MIDI.learn = null; rt.redrawShortcuts && rt.redrawShortcuts(); return; }
    if (!rt.capture) return;
    e.preventDefault(); e.stopImmediatePropagation();
    const id = rt.capture;
    if (e.code === 'Escape') { rt.capture = null; rt.redrawShortcuts && rt.redrawShortcuts(); return; }
    const combo = comboFromEvent(e);
    if (!combo) return; // waiting for the actual key after a modifier
    if (RESERVED.has(e.code)) { toast(`${keyName(e.code)} is used by the app itself — pick another key.`, 'error'); return; }
    rt.capture = null;
    assignKey(id, combo);
    rt.redrawShortcuts && rt.redrawShortcuts();
    refreshAll();
  }, true);
  const _closeModal = closeModal;
  closeModal = () => { rt.capture = null; MIDI.learn = null; _closeModal(); };

  document.addEventListener('keydown', e => {
    if (rt.capture) return;
    const t = e.target;
    if (t && (t.tagName === 'INPUT' && t.type !== 'range' && t.type !== 'checkbox' && t.type !== 'radio' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) { if (e.key === 'Escape') t.blur(); return; }
    if (!$('#modal').classList.contains('hidden')) { if (e.key === 'Escape') closeModal(); return; }
    if (e.repeat) { if (comboFromEvent(e) && keymap().byCombo.has(comboFromEvent(e))) e.preventDefault(); return; }
    const combo = comboFromEvent(e);
    const a = combo && keymap().byCombo.get(combo);
    if (a) { e.preventDefault(); a.run(); return; }
    if (e.key === 'Escape' && rt.editing) setEditing(false);
  });
  // buttons shouldn't keep keyboard focus (so Space/Enter always mean Take/Cut)
  document.addEventListener('mouseup', e => { const b = e.target.closest && e.target.closest('button'); if (b) setTimeout(() => b.blur(), 0); });

  /* ================= MIDI controllers (Dec 2026) — Behringer X-Touch / BCF / BCR, Korg nanoKONTROL, Akai APC…,
     and Stream Deck through its MIDI plug-in. Like the keyboard shortcuts: “Learn”, then press a button on the
     controller. Buttons run actions; faders and knobs set mixer volumes. Kept in the settings, not in the show. ===== */
  const MIDI = { acc: null, err: '', names: [], learn: null, cc: new Map(), seen: '' };
  const midiCfg = () => { const m = settings.midi = settings.midi || {}; m.actions = m.actions || {}; m.faders = m.faders || {}; if (m.on === undefined) m.on = true; return m; };
  // what a message is: a button press (note, CC going up, program change) or a position (CC, pitch bend) 0…1
  function midiParse(d) {
    const st = d[0] & 0xf0, ch = (d[0] & 0x0f) + 1;
    if (st === 0x90 && d[2] > 0) return { key: `n${ch}:${d[1]}`, press: true, val: d[2] / 127 };
    if (st === 0x80 || (st === 0x90 && d[2] === 0)) return { key: `n${ch}:${d[1]}`, press: false, val: 0, release: true };
    if (st === 0xb0) {
      // a CC button: pressed when it goes up past the middle — or sends “on” again after a pause (buttons that never send “off”)
      const key = `c${ch}:${d[1]}`, now = performance.now(), prev = MIDI.cc.get(key) || { v: 0, t: 0 }; MIDI.cc.set(key, { v: d[2], t: now });
      return { key, press: d[2] >= 64 && (prev.v < 64 || now - prev.t > 250), val: d[2] / 127, pos: true };
    }
    if (st === 0xc0) return { key: `p${ch}:${d[1]}`, press: true, val: 1 };
    if (st === 0xe0) return { key: `b${ch}`, press: false, val: ((d[2] << 7) | d[1]) / 16383, pos: true };
    return null;
  }
  const NOTE = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  function midiName(k) {
    if (!k) return '';
    const m = /^([ncpb])(\d+)(?::(\d+))?$/.exec(k); if (!m) return k;
    const ch = `ch ${m[2]}`, n = +m[3];
    if (m[1] === 'n') return `Note ${n} (${NOTE[n % 12]}${Math.floor(n / 12) - 1}) · ${ch}`;
    if (m[1] === 'c') return `CC ${n} · ${ch}`;
    if (m[1] === 'p') return `Program ${n + 1} · ${ch}`;
    return `Fader (pitch bend) · ${ch}`;
  }
  // every fader a controller can drive: master, each input, the videos, the recording tracks
  function midiFaders() {
    const out = [{ id: 'master', name: 'Master (program)', cfg: show.audio.master, apply: () => mixer.setMaster(show.audio.master) }];
    for (const a of show.audio.inputs) out.push({ id: 'in:' + a.id, name: a.name, cfg: a, apply: () => mixer.update(a.id, a), meter: a.id });
    out.push({ id: 'media', name: 'Videos', cfg: show.audio.media, apply: () => mixer.update('media', show.audio.media), meter: 'media' });
    for (const t of tracksOn()) out.push({ id: 'tr:' + t.n, name: `Track ${t.n} — ${trackName(t)}`, cfg: t, apply: () => applyTracks(), meter: 'tr:' + t.n });
    return out;
  }
  // fader position → dB: ¾ of the way up = 0 dB (like a desk), top = +12, bottom = off
  const posToDb = v => (v >= 0.75 ? Math.round((v - 0.75) / 0.25 * 12 * 2) / 2 : v < 0.01 ? -60 : Math.max(-60, Math.round(40 * Math.log10(v / 0.75) * 2) / 2)) + 0;
  function midiSetFader(f, v) {
    const db = posToDb(v);
    if (f.cfg.gain === db) return;
    f.cfg.gain = db; f.apply(); changed();
    // move the fader on screen too, if the mixer is open
    const w = f.id === 'master' ? document.querySelector('[data-master-fader]') : (rt.meters.get(f.meter) || {}).m;
    const r = w && w.querySelector('input[type=range]');
    if (r) { r.value = db; const dbs = w.nextElementSibling; if (dbs && dbs.classList.contains('ch-db')) dbs.textContent = dbText(db); }
  }
  function midiMessage(e, port) {
    const msg = midiParse(e.data); if (!msg) return;
    const cfg = midiCfg();
    MIDI.seen = `${midiName(msg.key)} — ${port}`;
    if (MIDI.learn) {
      const L = MIDI.learn;
      if (L.kind === 'action' && !msg.press) return;              // wait for a press (not a release or a fader)
      if (L.kind === 'fader' && !msg.pos) return;                 // wait for a fader / knob
      MIDI.learn = null;
      const map = L.kind === 'action' ? cfg.actions : cfg.faders;
      for (const [id, k] of Object.entries(map)) if (k === msg.key && id !== L.id) { delete map[id]; toast(L.kind === 'action' ? `${midiName(msg.key)} was moved from another action.` : `${midiName(msg.key)} was moved from another fader.`); }
      map[L.id] = msg.key; saveSettings();
      logEvent('MIDI', `learned ${midiName(msg.key)} (${port}) → ${L.kind} ${L.id}`);
      rt.redrawShortcuts && rt.redrawShortcuts();
      return;
    }
    if (!cfg.on) return;
    if (msg.pos) {
      const fid = Object.keys(cfg.faders).find(id => cfg.faders[id] === msg.key);
      if (fid) { const f = midiFaders().find(x => x.id === fid); if (f) midiSetFader(f, msg.val); return; }
    }
    if (msg.press) {
      const aid = Object.keys(cfg.actions).find(id => cfg.actions[id] === msg.key);
      const a = aid && actions().find(x => x.id === aid);
      if (a) { logEvent('MIDI', `${midiName(msg.key)} → ${a.label}`); a.run(); }
    }
  }
  function midiPorts() {
    if (!MIDI.acc) return;
    const names = [];
    MIDI.acc.inputs.forEach(inp => { names.push(inp.name); inp.onmidimessage = e => midiMessage(e, inp.name); });
    const was = MIDI.names.join(', '), now = names.join(', ');
    MIDI.names = names;
    if (was !== now) logEvent('MIDI', now ? `controllers: ${now}` : 'no MIDI controller connected');
    rt.redrawShortcuts && rt.redrawShortcuts();
  }
  async function midiStart() {
    if (!navigator.requestMIDIAccess) { MIDI.err = 'MIDI is not available on this computer.'; return; }
    try {
      MIDI.acc = await navigator.requestMIDIAccess({ sysex: false });
      MIDI.acc.onstatechange = () => midiPorts();                   // plugged in / out while the program runs
      midiPorts();
    } catch (e) {
      // ask again once, with sysex — some Chromium versions only grant the bundled permission that way
      try { MIDI.acc = await navigator.requestMIDIAccess({ sysex: true }); MIDI.acc.onstatechange = () => midiPorts(); midiPorts(); logEvent('MIDI', 'started (second way)'); return; } catch { /* report the first error */ }
      MIDI.err = 'MIDI could not start: ' + (e && e.message || e); logEvent('MIDI', MIDI.err);
    }
  }
  midiStart();
  const midiChip = id => { const k = midiCfg().actions[id]; return k ? el('kbd', { class: 'keychip midi', title: 'MIDI controller' }, '🎹 ' + midiName(k)) : null; };

  /* ================= audio wake-up (browsers need a click before sound) ================= */
  const wake = $('#audioWake');
  const checkWake = () => wake.classList.toggle('hidden', !mixer.suspended);
  document.addEventListener('pointerdown', () => { mixer.resume(); setTimeout(checkWake, 100); }, true);
  mixer.ctx.addEventListener('statechange', checkWake);

  /* ================= start-up ================= */
  async function firstRun() {
    // automatically set up Blackmagic inputs and an SSL interface the first time
    const bm = rt.devices.video.filter(d => /blackmagic|decklink|intensity|ultrastudio/i.test(d.label));
    const cams = (bm.length ? bm : rt.devices.video.slice(0, 1));
    cams.forEach((d, i) => show.cameras.push({ id: uid('cam'), name: `Camera ${i + 1}`, deviceId: d.id, deviceLabel: d.label, res: '1080', color: clone(NEUTRAL) }));
    const camShots = [];
    show.cameras.forEach((c, i) => {
      camShots.push(newShot(`${c.name} — wide`, c.id, SHOT_COLORS[(i * 2 + 1) % SHOT_COLORS.length]));
      const close = newShot(`${c.name} — close`, c.id, SHOT_COLORS[(i * 2 + 2) % SHOT_COLORS.length]);
      close.main.frame = { zoom: 2, x: 0.5, y: 0.4 };
      camShots.push(close);
    });
    show.shots = [...camShots, ...show.shots];
    // audio normally comes from the capture card (sound mixed in with the camera signal); an SSL interface is the fallback
    const card = rt.devices.audio.find(d => /blackmagic|decklink|intensity|ultrastudio/i.test(d.label));
    const ssl = rt.devices.audio.find(d => /ssl/i.test(d.label));
    const dev = card || ssl || rt.devices.audio.find(d => d.id === 'default') || rt.devices.audio[0];
    if (dev) show.audio.inputs.push({ id: uid('in'), name: card ? 'Capture card' : ssl ? 'SSL' : 'Audio in', deviceId: dev.id, channel: 'stereo', gain: 0, mute: false, delay: 0, lowcut: false, voice: false, pan: 0, syncCam: show.cameras[0] ? show.cameras[0].id : '' });
    show.cameras.forEach(c => rememberDevice(c, 'video')); show.audio.inputs.forEach(a => rememberDevice(a, 'audio'));
    show.firstRunDone = true;
    changed();
  }
  async function bootShow() {
    if (!show.firstRunDone) { await firstRun(); await S.saveShow(show); await S.saveSettings(settings); }
    show.labels.forEach(l => engine.setLabel(l, false));
    // older shows: carry the before-service / ending video over to Start / End Service
    if (show.intro && show.intro.fileId && !SV().start.videoId) SV().start.videoId = show.intro.fileId;
    if (show.ending && show.ending.fileId && !SV().end.videoId) SV().end.videoId = show.ending.fileId;
    delete show.intro; delete show.ending; delete show.autoIntro;
    { const h = SV().hold; if (h.zoom === 1.12 && h.focusX === 0.3) { h.zoom = 1.06; h.focusX = 0.4; } } // 1.3.3 framing → new default
    syncRoleShots();
    mixer.update('media', show.audio.media);
    applyTracks();
    drawHold();
    engine.cut('shot_hold');
    rt.service = 'hold';
    audioGate(50, 'shot_hold');
    const prev = getShot(SV().start.cameraShot) || show.shots.find(x => !x.role) || show.shots[0];
    setPreview(prev ? prev.id : null);
    rt.editingId = prev ? prev.id : null;
    renderGrid();
    resolveDevices();
    if (settings.output.engine === 'native') await natStart();
    vstSync().catch(e => logEvent('PLUGINS', 'could not start: ' + e.message));
    await Promise.all([
      ...show.cameras.map(c => openCamera(c)),
      ...show.files.map(f => loadFile(f)),
      ...show.webs.map(w => openWeb(w)),
      (async () => { for (const p2 of show.pics) if (p2.on) rt.webManual.add(p2.id); })()
    ]);
    // sound cards after the cameras: a capture card can refuse audio while its video is still starting
    await refreshDevices(); resolveDevices();
    applyOutput(true);
    applyPlayback(true);
    await Promise.all(show.audio.inputs.map(a => openAudioInput(a, true)));
    refreshAll();
    if (engine.programId === 'shot_hold') refreshOnAir(getShot('shot_hold')); // music before the service starts with the holding slide
    updatePfl();
    setTimeout(resetFrameStats, 8000); // starting up (opening cards, loading videos) is not counted as dropped frames
  }

  applyUI();
  await refreshDevices();
  engine.start();
  requestAnimationFrame(tickMeters);
  await bootShow();
  booting = false; dirty.show = dirty.settings = false; updateSaveBtn();
  if (tkNoteFirst) setTimeout(() => toast('New: the Ticker (running text). Show its panel with “+ Show hidden panel…” at the top (Arrangement).'), 4000);
  renderHeader();
  checkWake();
  popRestore().catch(e => console.warn('windows', e));
  plInit();
  setTimeout(plApplyView, 1500); // (after the windows of last time are back)
  // 1.74: the timecodes become a panel of their own in the layout (once — after that, it stays where you put it or hid it)
  setTimeout(() => { if (!settings.tcView) tcSetView('grid', true); else tcApplyButton(); }, 1600);
  if (S.pcStats) { const poll = () => S.pcStats().then(p2 => { rt.pc = p2; }).catch(() => {}); poll(); setInterval(poll, 3000); }
  setTimeout(resetFrameStats, 4000); // don't count the start-up hiccups
  ytInit().catch(e => console.warn('youtube', e));
  /* ================= service log =================
     A plain text file for every session in Documents\Live Studio\Logs, to send for troubleshooting:
     a status line every second while live / recording / in a service (every 10 s otherwise), every event, and a
     summary every 10 minutes. Lines starting with "!" had a problem in that second. F9 adds a mark ("I saw a glitch"). */
  function startServiceLog() {
    if (!LOG.on) return;
    const o = settings.output, nameOf = id => { const sh = id && getShot(id); return sh ? sh.name : (id || '—'); };
    const camName = id => { const c = show.cameras.find(x => x.id === id); return c ? c.name : id; };
    S.version().then(v => S.ffmpegVersion().then(fv => logEvent('START', `Live Studio ${v} · FFmpeg ${fv || '?'} · output ${o.width}×${o.height} at ${o.fps} fps · encoder ${o.encoder} · stream ${o.bitrate} kbps / audio ${o.audioBitrate || 160} · recording ${o.recordBitrate} kbps · picture engine ${o.engine === 'native' ? 'NATIVE (OBS-style)' : 'classic'} · screen ${screen.width}×${screen.height} @${devicePixelRatio}×`)).catch(() => {})).catch(() => {});
    for (const c of show.cameras) { const st = rt.camStatus.get(c.id) || {}; const nd = NAT.on && NAT.cams.get(c.id); logEvent('CAMERA', `${c.name}: ${nd && nd.dev.direct ? 'Blackmagic direct' : c.deviceLabel || 'device'} · wanted ${c.res || 1080}p ${c.fps || 'auto'} · ${st.text || ''} ${nd ? '' : ` · ${engine.sources.get(c.id) && engine.sources.get(c.id).sync ? 'frame sync on' : 'frame sync off (screen-refresh timing)'}`}`); }
    for (const a of show.audio.inputs) logEvent('AUDIO', `input ${a.name || a.id}: ${a.deviceLabel || a.label || ''}`);
    logEvent('AUDIO', `headphones: ${settings.monitorOut && settings.monitorOut.label || 'Windows default'} · program playback: ${settings.playbackOut && settings.playbackOut.label || 'off'} · limiter ${show.audio.master.limiter ? 'on' : 'off'} · compressor ${show.audio.master.dyn && show.audio.master.dyn.comp && show.audio.master.dyn.comp.on ? 'on' : 'off'} · plug-ins: ${allChains().filter(c => chainIns(c).length).map(c => `${chainName(c)}: ${chainIns(c).map(x => x.name + (x.bypass ? ' (bypassed)' : '')).join(' → ')}`).join(' · ') || 'none'}${allIns().length ? ` (${vstMs()} ms)` : ''} · recording tracks: ${tracksOn().map(t => `${t.n} ${trackName(t)} ← ${[...show.audio.inputs, { id: 'media', name: 'Videos', tracks: show.audio.media.tracks }].filter(a => (a.tracks || []).includes(t.n)).map(a => a.name).join(', ') || 'nothing'}`).join(' · ') || 'none'}`);
    // the screen's refresh rate (the program used to follow it; it matters for smooth video)
    { const ts = []; const f = t => { ts.push(t); if (ts.length < 301) requestAnimationFrame(f); else {
        const d = ts.slice(1).map((x, i) => x - ts[i]), med = [...d].sort((a, b) => a - b)[150];
        let n = 0, sumT = 0; for (const x of d) { const k = Math.round(x / med); if (k >= 1 && k <= 3) { n += k; sumT += x; } }
        const hz = 1000 * n / sumT; rt.screenHz = hz;
        logEvent('DISPLAY', `screen refresh ${hz.toFixed(3)} Hz${hz < engine.fps - 0.02 ? ` — LOWER than the output ${engine.fps} fps: set the screen to 60 Hz in Windows display settings` : ''}`);
      } }; requestAnimationFrame(f); }
    setTimeout(() => { if (rt.pc) { const g = rt.pc.gpuFeat; logEvent('PC', `${(rt.pc.cpuName || '').trim()} · ${rt.pc.cores} threads · ${rt.pc.gpuName || 'GPU ?'}${g ? ` · this window: video decoding ${g.video}, WebGL ${g.webgl}, compositing ${g.raster}` : ''}`); } }, 4000);

    // events: what changed, checked 10 times a second
    const last = { prog: null, pv: null, live: false, rec: false, recon: false, service: null, black: 0, webs: new Map(), labels: new Map() };
    setInterval(() => {
      const prog = engine.trans ? engine.trans.to : engine.programId;
      if (prog !== last.prog) { logEvent('PROGRAM', `${nameOf(prog)}${engine.trans ? ` (fade ${engine.trans.dur} ms)` : ' (cut)'}`); last.prog = prog; }
      if (engine.previewId !== last.pv) { logEvent('PREVIEW', nameOf(engine.previewId)); last.pv = engine.previewId; }
      if (!!rt.live !== last.live) { logEvent('LIVE', rt.live ? 'stream started' : 'stream ended'); last.live = !!rt.live; }
      if (!!rt.reconnecting !== last.recon) { logEvent('LIVE', rt.reconnecting ? 'reconnecting…' : 'connected'); last.recon = !!rt.reconnecting; }
      if (!!rt.rec !== last.rec) { logEvent('REC', rt.rec ? 'recording started' : 'recording stopped'); last.rec = !!rt.rec; }
      if (rt.service !== last.service) { logEvent('SERVICE', String(rt.service)); last.service = rt.service; }
      if (engine.black.to !== last.black) { logEvent('BLACK', engine.black.to ? 'fade to black' : 'back from black'); last.black = engine.black.to; }
      for (const [id, w] of engine.webs) { if (id.startsWith(SPN_ID + ':')) continue; const on = w.target > 0; if (last.webs.get(id) !== on) { if (last.webs.has(id) || on) { const x = show.webs.find(q => q.id === id) || show.pics.find(q => q.id === id); logEvent('GRAPHIC', `${x ? x.name || x.url || id : id} ${on ? 'on' : 'off'}`); } last.webs.set(id, on); } }
      for (const [id, L] of engine.labels) { const on = L.target > 0; if (last.labels.get(id) !== on) { if (last.labels.has(id) || on) logEvent('CAPTION', `${(L.data && (L.data.title || L.data.text)) || id} ${on ? 'shown' : 'hidden'}`); last.labels.set(id, on); } }
    }, 100);
    document.addEventListener('visibilitychange', () => logEvent('WINDOW', document.hidden ? 'hidden / minimised' : 'visible'));
    window.addEventListener('blur', () => logEvent('WINDOW', 'another program was clicked'));
    window.addEventListener('focus', () => logEvent('WINDOW', 'Live Studio clicked again'));
    window.addEventListener('error', e => logEvent('ERROR', `${e.message} @ ${(e.filename || '').split('/').pop()}:${e.lineno}`));
    window.addEventListener('unhandledrejection', e => logEvent('ERROR', `unhandled: ${e.reason && (e.reason.message || e.reason)}`));
    window.addEventListener('beforeunload', () => { logEvent('CLOSE', 'Live Studio closing'); logFlush(); });

    // status line every second (every 10 s when nothing is running)
    const prev = { missed: engine.stats.missed, rep: 0, skip: 0, ld: 0, lr: 0, rd: 0, rr: 0, late: new Map(), at: 0, liveId: null, recId: null };
    const sum = { start: Date.now(), missed: 0, rep: 0, skip: 0, camLate: 0, dup: 0, drop: 0, busy: 0, busyMax: 0, worstGap: 0, cpuT: 0, gpuT: 0, cpu: 0, bad: 0, cpuSum: 0, cpuN: 0, parts: {}, natRep: 0, natSkip: 0, natLate: 0, natGap: 0, natMix: 0 };
    let n = 0, decodeSeen = null;
    setInterval(() => {
      n++;
      const dm = rt.pc && rt.pc.decode && rt.pc.decode.mode;
      if (dm && dm !== 'checking' && dm !== decodeSeen) { decodeSeen = dm; logEvent('DECODE', `encoders decode the picture on the ${DECODE_WORDS[dm] || dm}${rt.pc.decode.tried ? ` · tried: ${rt.pc.decode.tried.join('; ')}` : ''}${rt.pc.decode.note ? ` · ${rt.pc.decode.note}` : ''}`); }
      const st = engine.stats, active = rt.live || rt.rec || (rt.service && rt.service !== 'hold');
      const busy = rt.longWin || []; rt.longWin = [];
      const cams = engine.cameraStats(true);
      if (!active && n % 10) return;
      const flags = [];
      const missed = Math.max(0, st.missed - prev.missed); prev.missed = st.missed; // (counters can be reset in the frame monitor)
      const rep = Math.max(0, (st.camRepeat || 0) - prev.rep), skip = Math.max(0, (st.camSkip || 0) - prev.skip); prev.rep = st.camRepeat || 0; prev.skip = st.camSkip || 0;
      if (missed > 0) flags.push('miss'); if (rep > 0 || skip > 0) flags.push('cam');
      const cs = engine._clockSrc(), mode = cs && cs.sync ? `sync q${cs.q ? cs.q.length : 0}` : st.locked ? 'cam-lock' : 'refresh';
      const rafs = Math.max(0, (st.rafs || 0) - (prev.rafs || 0)); prev.rafs = st.rafs || 0; // screen refreshes this window was given
      // the window given few screen refreshes for 3 s in a row on air: a performance recording of it, once a session (main.js perf:trace)
      prev.slow = rafs && rafs < 30 ? (prev.slow || 0) + 1 : 0;
      if (prev.slow >= 3 && !rt.traced && S.perfTrace && (rt.live || rt.rec)) {
        rt.traced = true; logEvent('TRACE', 'the monitors get few screen refreshes: recording 6 s of this window’s performance for troubleshooting…');
        S.perfTrace(6).then(r => logEvent('TRACE', r && r.file ? `performance recording saved: ${r.file} (${Math.round((r.size || 0) / 1e6)} MB) — please send it with this log` : `performance recording failed: ${(r && r.error) || '?'}`)).catch(() => {});
      }
      let line = `out ${st.fps}fps${rafs && rafs < 50 ? ` (refreshes ${rafs})` : ''} miss ${missed} draw ${st.renderMs.toFixed(1)}ms ui ${(rt.uiMs || 0).toFixed(1)}ms` + (busy.length ? ` busy ${busy.length}×${Math.round(Math.max(...busy))}ms` : '');
      line += ` | air "${nameOf(engine.trans ? engine.trans.to : engine.programId)}" ${mode} rep ${rep} skip ${skip}`;
      { const ve = st.vidEng || 0, vo = st.vidOwn || 0; st.vidEng = 0; st.vidOwn = 0; if (ve || vo) line += ` video pictures: engine ${ve} own ${vo}`; } // (the window's monitors: the engine's pictures of the video on air, or its own copy's)
      for (const c of cams) {
        const late = Math.max(0, c.late - (prev.late.get(c.id) || 0)); prev.late.set(c.id, c.late);
        if (late > 0) flags.push('camlate');
        line += ` | ${camName(c.id)} ${c.alive ? c.fps.toFixed(2) : 'NO SIGNAL'} gap ${Math.round(c.win)}${late ? ` late ${late}` : ''}`;
        sum.camLate += Math.max(0, late); sum.worstGap = Math.max(sum.worstGap, c.win);
      }
      const L = rt.live && rt.liveStats, R = rt.rec && rt.recStats;
      if (rt.live && rt.live.id !== prev.liveId) { prev.liveId = rt.live.id; prev.ld = 0; prev.lr = 0; }
      if (rt.rec && rt.rec.id !== prev.recId) { prev.recId = rt.rec.id; prev.rd = 0; prev.rr = 0; }
      if (L) {
        const dd = (L.dup || 0) - prev.ld, dr = (L.drop || 0) - prev.lr; prev.ld = L.dup || 0; prev.lr = L.drop || 0;
        if ((dd > 0 || dr > 0) && !rt.live.conv) flags.push('yt'); if (L.speed && L.speed < 0.97) flags.push('slow');
        if (!rt.live.conv) { sum.dup += Math.max(0, dd); sum.drop += Math.max(0, dr); }
        line += ` | yt ${Math.round(L.fps || 0)}fps ${((L.bitrate || 0) / 1000).toFixed(1)}Mb dup ${dd} drop ${dr} x${(L.speed || 0).toFixed(2)} buf ${Math.round((L.backlog || 0) / 1024)}K`;
      } else if (rt.live) line += ' | yt starting';
      for (const X of rt.extras.values()) line += ` | ${String(X.D.name).slice(0, 14)} ${X.state === 'on' && X.stats ? `${Math.round(X.stats.fps || 0)}fps ${((X.stats.bitrate || 0) / 1000).toFixed(1)}Mb x${(X.stats.speed || 0).toFixed(2)}` : X.state}`;
      if (R) { const dd = (R.dup || 0) - prev.rd, dr = (R.drop || 0) - prev.rr; prev.rd = R.dup || 0; prev.rr = R.drop || 0; if ((dd > 0 || dr > 0) && !rt.rec.conv) flags.push('rec'); line += ` | rec ${Math.round(R.fps || 0)}fps dup ${dd} drop ${dr} x${(R.speed || 0).toFixed(2)}`; }
      // native engine: what IT did this second (frames made, camera frame shown twice / skipped, sound waiting)
      const E = rt.eng && rt.engStats;
      if (rt.eng && !rt.eng.ready) line += ' | native STARTING';
      else if (E && !E.used) {
        E.used = true;
        const drops = Object.values(E.outputs || {}).reduce((a, o2) => a + (o2.dropped || 0), 0), dropNew = drops - (prev.natDrops || 0); prev.natDrops = drops;
        line += ` | native ${E.ticks}f rep ${E.repeat} skip ${E.skip}${E.late ? ` late ${E.late} (${E.maxLateMs}ms)` : ''}${E.resync ? ' STALL' : ''} mix ${E.renderMs}/${E.renderMaxMs}ms sound ${E.audioMs}ms ${E.audioPpm}ppm${E.audioUnder ? ` GAP ${E.audioUnder}` : ''}${dropNew > 0 ? ` enc-drop ${dropNew}` : ''}`;
        // (encoded inside the engine: how long the card takes per picture, slowest output)
        const encMs = Math.max(0, ...Object.values(E.outputs || {}).filter(o2 => o2.enc).map(o2 => o2.encMs || 0)); if (encMs > 0) line += ` nvenc ${encMs}ms`;
        for (const [id, c] of Object.entries(E.cams || {})) line += ` ${camName(id)} ${c.ok ? `${c.fps} (uneven ${c.jitMs ?? '?'}ms${c.late ? `, ${c.late} too late` : ''})` : 'NO SIGNAL'}`;
        for (const [id, v] of Object.entries(E.videos || {})) if (v.playing && v.repeats) line += ` video-rep ${v.repeats}`;
        if (E.repeat || E.skip) flags.push('native'); if (E.late || E.resync) flags.push('late'); if (E.audioUnder) flags.push('sound'); if (dropNew > 0) flags.push('enc');
        sum.natRep += E.repeat; sum.natSkip += E.skip; sum.natLate += E.late; sum.natGap += E.audioUnder || 0; sum.natMix = Math.max(sum.natMix, E.renderMaxMs || 0);
      } else if (rt.eng) line += ' | native (no news)';
      const pc = rt.pc;
      if (pc) {
        const top = pc.parts && (pc.parts.otherPrograms || 0) >= 1 && pc.topOther && pc.topOther.length ? ` = ${pc.topOther.map(([n, v]) => `${n} ${Math.round(v)}`).join(' ')}` : '';
        line += ` | cpu ${pc.cpu}%${pc.parts ? ` (${cpuPartsShort(pc.parts)}${top})` : ''}${pc.cpuTemp !== null ? ` ${pc.cpuTemp}°` : ''} gpu ${pc.gpu !== null ? pc.gpu + '%' : '?'}${pc.gpuTemp !== null ? ` ${pc.gpuTemp}°` : ''} mem ${pc.mem}%`;
        sum.cpu = Math.max(sum.cpu, pc.cpu || 0); sum.cpuT = Math.max(sum.cpuT, pc.cpuTemp || 0); sum.gpuT = Math.max(sum.gpuT, pc.gpuTemp || 0);
        if (pc.cpu !== null) { sum.cpuSum += pc.cpu; sum.cpuN++; if (pc.parts) for (const [k, v] of Object.entries(pc.parts)) sum.parts[k] = (sum.parts[k] || 0) + v; }
      }
      if (performance.memory) line += ` heap ${Math.round(performance.memory.usedJSHeapSize / 1048576)}M`;
      if (rt.MA) line += ` | ${rt.MA.lufsS <= -60 ? '—' : rt.MA.lufsS.toFixed(1)} LUFS${show.audio.master.auto ? ` auto ${(rt.autoDb || 0) >= 0 ? '+' : ''}${(rt.autoDb || 0).toFixed(1)}${rt.autoState && rt.autoState !== 'off' ? ' ' + rt.autoState : ''}` : ''}`;
      if (busy.length) flags.push('busy');
      sum.missed += Math.max(0, missed); sum.rep += Math.max(0, rep); sum.skip += Math.max(0, skip); sum.busy += busy.length; sum.busyMax = Math.max(sum.busyMax, ...busy, 0); if (flags.length) sum.bad++;
      if (LOG.on) LOG.buf.push(`${logTime()}${flags.length ? ' !' : '  '} ${(rt.live ? 'LIVE ' : '') + (rt.rec ? 'REC ' : '')}${line}${flags.length ? '  [' + flags.join(',') + ']' : ''}`);
      if (Date.now() - sum.start >= 600000) {
        logEvent('SUMMARY', `last 10 min: ${sum.bad} seconds with a problem · frames missed ${sum.missed} · camera repeated ${sum.rep} / skipped ${sum.skip} · camera late ${sum.camLate} (longest gap ${Math.round(sum.worstGap)} ms) · YouTube repeated ${sum.dup} / dropped ${sum.drop} · busy moments ${sum.busy} (longest ${Math.round(sum.busyMax)} ms) · max CPU ${sum.cpu}% ${sum.cpuT}° · max GPU ${sum.gpuT}°`);
        if (sum.cpuN) { const avg = {}; for (const [k, v] of Object.entries(sum.parts)) avg[k] = v / sum.cpuN; logEvent('SUMMARY', `average CPU ${Math.round(sum.cpuSum / sum.cpuN)}% = ${cpuPartsShort(avg) || '?'}`); }
        if (rt.eng) logEvent('SUMMARY', `native engine: camera frame shown twice ${sum.natRep} / skipped ${sum.natSkip} · late frames ${sum.natLate} · sound gaps ${sum.natGap} · slowest mix ${sum.natMix} ms`);
        Object.assign(sum, { start: Date.now(), missed: 0, rep: 0, skip: 0, camLate: 0, dup: 0, drop: 0, busy: 0, busyMax: 0, worstGap: 0, cpuT: 0, gpuT: 0, cpu: 0, bad: 0, cpuSum: 0, cpuN: 0, parts: {}, natRep: 0, natSkip: 0, natLate: 0, natGap: 0, natMix: 0 });
      }
    }, 1000);
  }
  // F9: “I just saw a glitch” — puts a mark in the log so that moment can be found
  function markGlitch() { logEvent('MARK', '>>> F9 pressed: glitch seen on screen / YouTube <<<'); logFlush(); toast('Marked in the log ✓ (F9)', 'ok'); }
  document.addEventListener('keydown', e => { if (e.key === 'F9') { e.preventDefault(); markGlitch(); } });
  startServiceLog();
  window.__live = { Feed, engine, mixer, get show() { return show; }, settings, rt, take, takeShot, setPreview, addFiles, deckStep, refreshAll, startService, endService, showHold, toggleLabel, setBlack, toggleWeb, markGlitch, logFlush, switchEngine, NAT, goLive, togglePic, VSTR, vstSync, openDynamics, openSettings, openServiceEdit, openHoldDesigner, openMixer, openShortcuts, inputSettings, openYouTube, setLanguage, MIDI, midiMessage, tickerAir, CH, openChapters, chMark, PL, plApplyView, plRefresh, tcSetView, curLayout, startRecAudio, stopRecAudio, mixer, drawHold };
})();
