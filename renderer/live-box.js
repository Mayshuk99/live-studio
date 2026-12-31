'use strict';
/* LIVE IN 0:20 … LIVE ON AIR in the bottom right corner (live-in.js is the network part). No sound on purpose.
   LiveBox({ lang() → 'ru' | 'en', note, above: [selectors of other pop-ups in the corner] }) → { on(event, data) }. Its class is
   .live-box: give it to ChatBox in `above`, then messages and the video time stand over it. The same file in SoftProjector Pro
   (inside ctl-panels.js, fed by liveStudioMsg), Live Studio and Service Player. The line gets shorter: the whole of it is the
   opening video (dur; not known: the longest time left heard). */
window.LiveBox = function (o) {
  o = o || {};
  const RU = { 'LIVE IN': 'ЭФИР ЧЕРЕЗ', 'LIVE ON AIR': 'В ЭФИРЕ', 'The microphones are on the stream': 'Микрофоны идут в эфир', 'The stream has started': 'Трансляция началась', 'Hide': 'Скрыть' }, T = (s) => (o.lang && o.lang() === 'ru' && RU[s]) || s;
  const sheet = new CSSStyleSheet(); sheet.replaceSync(`.live-box{position:fixed;right:16px;bottom:16px;z-index:9540;box-sizing:border-box;width:270px;padding:8px 12px 10px;background:#141a26;color:#eef2f8;border:2px solid #3b82f6;border-radius:12px;box-shadow:0 12px 40px rgba(0,0,0,.6);font:14px/1.35 system-ui,"Segoe UI",sans-serif;text-align:left}
.live-box .l{display:flex;align-items:center;font-size:15px;font-weight:800;color:#93c5fd}.live-box .l span{flex:1}.live-box button{cursor:pointer;background:none;border:0;color:#aab6cc;font-size:17px;padding:0 4px}
.live-box .t{font-size:46px;font-weight:800;line-height:1.1;font-variant-numeric:tabular-nums}.live-box .bar{height:7px;border-radius:4px;background:#2a3650;overflow:hidden;margin-top:6px}.live-box .bar i{display:block;height:100%;border-radius:4px;background:#3b82f6;transition:width .25s linear}.live-box.soon .bar i{background:#fbbf24}.live-box.now .bar i{background:#ef4444}.live-box.air .bar{display:none}
.live-box.soon{border-color:#fbbf24}.live-box.soon .t{color:#fbbf24}.live-box.now{border-color:#ef4444}.live-box.now .t{color:#f87171}
.live-box.air{background:#b91c1c;border-color:#fecaca}.live-box.air .l{color:#fff;font-size:26px}.live-box.air button{color:#fff}.live-box.air .t{font-size:14px;font-weight:600}`);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  let box = null, to = 0, full = 0, air = 0, hidden = false;
  const el = (tag, cls, txt) => { const e = document.createElement(tag); if (cls) e.className = cls; if (txt) e.textContent = txt; return e; };
  function draw() {
    const now = Date.now(), left = Math.max(0, (to - now) / 1000);
    if (hidden || !(to || air > now)) { if (box) { box.remove(); box = null; } return; }
    if (!box) {
      box = el('div', 'live-box'); box.setAttribute('data-no-i18n', '');
      const x = el('button', '', '✕'), l = el('div', 'l'); x.type = 'button'; x.tabIndex = -1; x.title = T('Hide'); x.onmousedown = (e) => e.preventDefault(); x.onclick = () => { hidden = true; draw(); };
      l.append(el('span'), x); const bar = el('div', 'bar'); bar.append(el('i')); box.append(l, el('div', 't'), bar); document.body.append(box);
    }
    const s = Math.ceil(left), on = air > now;
    box.className = 'live-box' + (on ? ' air' : left <= 10 ? ' now' : left <= 30 ? ' soon' : '');
    box.querySelector('span').textContent = on ? '● ' + T('LIVE ON AIR') : T('LIVE IN');
    box.querySelector('.t').textContent = on ? T(o.note || 'The microphones are on the stream') : Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
    box.querySelector('i').style.width = (full > 0 ? Math.min(100, 100 * left / full) : 0) + '%';
    let up = 16; const H = window.innerHeight;
    for (const q of o.above || []) for (const e of document.querySelectorAll(q)) { const r = e.getBoundingClientRect(); if (r.height && r.right > window.innerWidth - 300) up = Math.max(up, H - r.top + 10); }
    box.style.bottom = (up > H - 140 ? 16 : up) + 'px';
  }
  setInterval(draw, 200);
  return { on(e, d) {
    if (e === 'in') { const t = Date.now() + d.left * 1000; if (!to) { hidden = false; full = 0; } full = d.dur > 0 && d.dur >= d.left - 1 ? d.dur : Math.max(full, d.left); if (!to || Math.abs(t - to) > 400) to = t; air = 0; }
    else if (e === 'on') { to = 0; hidden = false; air = Date.now() + 10000; }
    else if (e === 'off') to = 0;
    draw();
  } };
};
