'use strict';
/* Messages between the church's programs, the part that is seen (church-chat.js is the network part): a 💬 button, a small
   window like text messages, and a pop-up for every message that comes. The same file in SoftProjector Pro (inside
   ctl-panels.js), Live Studio and Service Player. No sound on purpose: these computers play into the hall and the stream.
   ChatBox({ me, send(to, text, urgent) → Promise<{ seq … }>, seen(id, seq), lang() → 'ru' | 'en', above: [selectors of other pop-ups in the corner] })
   → { button, on(event, data), open(), video(v) } */
window.ChatBox = function (o) {
  const NAMES = { softprojector: 'SoftProjector', 'live-studio': 'Live Studio', 'service-player': 'MP3 PC' }, COLOR = { softprojector: '#f47a20', 'live-studio': '#3b82f6', 'service-player': '#22c55e' };
  const RU = { 'Messages': 'Сообщения', 'Everyone': 'Всем', 'Write a message…': 'Напишите сообщение…', 'Send': 'Отправить', 'OK': 'ОК', 'Reply': 'Ответить', 'Coming': 'Иду', '1 minute': '1 минуту', 'Got it': 'Понял', 'Hide': 'Скрыть',
    'I have a problem': 'У меня проблема', 'Come help, please': 'Подойдите, пожалуйста', 'Wait, please': 'Подождите, пожалуйста', 'Ready': 'Готов', 'Thank you': 'Спасибо', 'to everyone': 'всем', 'You': 'Вы', 'sending…': 'отправляется…', 'arrived': 'доставлено', 'read': 'прочитано',
    'NOT delivered': 'НЕ доставлено', 'is not on': 'не включён', 'Nobody else is on': 'Больше никто не включён', 'No messages yet': 'Сообщений пока нет', 'on': 'включён', 'off': 'выключен', 'Video on SoftProjector': 'Видео в SoftProjector', 'paused': 'пауза', 'of': 'из', 'Hide until the next video': 'Скрыть до следующего видео', 'Messages to the other computers': 'Сообщения на другие компьютеры', 'more messages': 'ещё сообщений' };
  const T = (s) => ((o.lang && o.lang() === 'ru' && RU[s]) || s);
  const h = (tag, cls, ...kids) => { const e = document.createElement(tag); if (cls) e.className = cls; for (const k of kids) if (k != null) e.append(k); return e; };
  const CSS = `.cc-btn{position:relative;display:inline-flex;align-items:center;gap:5px;cursor:pointer;font:600 13px/1 system-ui,sans-serif;color:inherit;background:rgba(128,140,160,.18);border:1px solid rgba(128,140,160,.35);border-radius:8px;padding:6px 9px;white-space:nowrap}
.cc-btn:hover{background:rgba(128,140,160,.32)}.cc-btn .n{background:#dc2626;color:#fff;border-radius:9px;padding:2px 6px;font-size:11px}.cc-btn.new{background:#1d4ed8;color:#fff}
.cc-win,.cc-pop,.cc-vid{position:fixed;right:16px;bottom:16px;z-index:9600;box-sizing:border-box;width:340px;max-width:calc(100vw - 32px);background:#141a26;color:#eef2f8;border:2px solid #3a4968;border-radius:12px;box-shadow:0 12px 40px rgba(0,0,0,.6);font:14px/1.35 system-ui,"Segoe UI",sans-serif;text-align:left}
.cc-win *,.cc-pop *,.cc-vid *{box-sizing:border-box}.cc-win{display:flex;flex-direction:column;height:min(560px,calc(100vh - 90px))}
.cc-h{display:flex;align-items:center;gap:8px;padding:9px 12px;border-bottom:1px solid #2a3650}.cc-h b{font-size:15px;flex:1}.cc-x{cursor:pointer;background:none;border:0;color:#aab6cc;font-size:17px;line-height:1;padding:4px 6px}.cc-x:hover{color:#fff}
.cc-who{display:flex;gap:12px;flex-wrap:wrap;padding:7px 12px;font-size:12px;color:#aab6cc}.cc-who i,.cc-from i{display:inline-block;width:9px;height:9px;border-radius:50%;margin-right:5px;background:#4b5568}
.cc-list{flex:1;overflow:auto;padding:8px 12px;display:flex;flex-direction:column;gap:7px;min-height:60px}.cc-list .none{margin:auto;color:#7f8ba3}
.cc-m{max-width:86%;align-self:flex-start;background:#26324a;border-radius:12px 12px 12px 3px;padding:6px 10px;overflow-wrap:anywhere;white-space:pre-wrap}.cc-m.mine{align-self:flex-end;background:#1d4ed8;border-radius:12px 12px 3px 12px}.cc-m.urgent{background:#991b1b}
.cc-m small{display:block;font-size:11px;opacity:.78;white-space:normal}.cc-m small.bad{color:#fecaca;font-weight:700;opacity:1}
.cc-row{display:flex;gap:6px;flex-wrap:wrap;padding:0 12px 8px}.cc-b{cursor:pointer;font:600 13px/1.1 system-ui,sans-serif;color:#eef2f8;background:#2a3650;border:1px solid #43547a;border-radius:8px;padding:7px 10px}.cc-b:hover{background:#394a6e}.cc-b.on,.cc-b.go{background:#2563eb;border-color:#5b8cf5}.cc-b.red{background:#b91c1c;border-color:#ef4444}
.cc-in{display:flex;gap:6px;padding:0 12px 12px}.cc-in input{flex:1;min-width:0;font:15px system-ui,sans-serif;color:#fff;background:#0b101a;border:1px solid #43547a;border-radius:8px;padding:8px 10px;outline:none}.cc-in input:focus{border-color:#5b8cf5}
.cc-pop{border-color:#5b8cf5;padding-top:9px;animation:cc-in .25s ease,cc-ring 1s ease 6}.cc-pop.urgent{border-color:#ef4444;background:#2b1216;animation:cc-in .25s ease,cc-red 1s ease 12}.cc-from{display:flex;align-items:center;padding:0 12px;font-size:13px;color:#aab6cc}.cc-from b{color:#fff;margin-right:6px}.cc-from span{flex:1}
.cc-t{padding:5px 12px 11px;font-size:19px;font-weight:650;line-height:1.3;overflow-wrap:anywhere;white-space:pre-wrap;max-height:34vh;overflow:auto}
.cc-vid{border-color:#3b82f6;padding:8px 12px 10px;width:270px;z-index:9550}.cc-vid .l{display:flex;gap:8px;align-items:center;font-size:12.5px;color:#93c5fd;font-weight:700}.cc-vid .l span{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.cc-vid .t{font-size:38px;font-weight:800;line-height:1.1;font-variant-numeric:tabular-nums}.cc-vid .t small{font-size:13px;font-weight:500;color:#aab6cc;margin-left:8px}
.cc-vid .bar{height:5px;border-radius:3px;background:#2a3650;overflow:hidden;margin-top:5px}.cc-vid .bar i{display:block;height:100%;background:#3b82f6}
@keyframes cc-in{from{transform:translateY(14px);opacity:0}}@keyframes cc-ring{50%{box-shadow:0 0 0 7px rgba(91,140,245,.45),0 12px 40px rgba(0,0,0,.6)}}@keyframes cc-red{50%{box-shadow:0 0 0 9px rgba(239,68,68,.55),0 12px 40px rgba(0,0,0,.6)}}`;
  const sheet = new CSSStyleSheet(); sheet.replaceSync(CSS); document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  const all = [], pops = [], early = new Map(); let online = [], to = 'all', win = null, unread = 0, vid = null, vbox = null, vHide = '';
  const time = (t) => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }), clock = (s) => { s = Math.max(0, Math.ceil(s)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
  // a button that does not take the keyboard away from the program (Space, the arrows and Esc go on working there)
  const btn = (txt, cls, fn, title) => { const b = h('button', 'cc-b ' + (cls || ''), txt); b.type = 'button'; b.tabIndex = -1; if (title) b.title = title; b.onmousedown = (e) => e.preventDefault(); b.onclick = (e) => { e.stopPropagation(); fn(); }; return b; };
  const host = (e) => { e.setAttribute('data-no-i18n', ''); for (const k of ['keydown', 'keyup', 'keypress']) e.addEventListener(k, (x) => { if (!/^F\d+$/.test(x.key)) x.stopPropagation(); }); document.body.append(e); return e; };
  const field = (fn, esc) => { const i = h('input'); i.type = 'text'; i.maxLength = 500; i.placeholder = T('Write a message…'); i.spellcheck = false; i.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); if (i.value.trim()) { const v = i.value; i.value = ''; fn(v); } } else if (e.key === 'Escape') { e.preventDefault(); i.blur(); if (esc) esc(); } }); return i; };

  const button = h('button', 'cc-btn', h('span', '', '💬')); button.type = 'button'; button.tabIndex = -1; button.setAttribute('data-no-i18n', '');
  button.onmousedown = (e) => e.preventDefault(); button.onclick = () => { if (win) shut(); else open(); };
  function paint() { button.title = T('Messages to the other computers'); const n = button.querySelector('.n'); if (n) n.remove(); if (unread) button.append(h('span', 'n', String(unread))); button.classList.toggle('new', unread > 0); }

  async function send(text, urgent, dest) {
    const m = { mine: true, text: text.trim(), urgent: !!urgent, to: dest || to, at: Date.now(), got: [], seen: [], failed: [] }; all.push(m); draw();
    try { const r = await o.send(m.to, m.text, m.urgent); if (r && r.seq) { m.seq = r.seq; const e = early.get(r.seq); if (e) { Object.assign(m, e); early.delete(r.seq); } } else m.failed = ['all']; } catch (e) { m.failed = ['all']; }
    draw();
  }
  const list = (a) => a.map(x => NAMES[x] || x).join(', ');
  function state(m) {
    if (m.failed.length) return ['⚠ ' + T('NOT delivered') + ': ' + (m.failed[0] === 'all' ? T('Nobody else is on') : list(m.failed) + ' ' + T('is not on')) + (m.got.length ? ' · ✓ ' + list(m.got) : ''), 'bad'];
    const only = m.got.filter(a => !m.seen.includes(a));
    return [[m.seen.length ? '✓✓ ' + T('read') + ': ' + list(m.seen) : '', only.length ? '✓ ' + T('arrived') + ': ' + list(only) : ''].filter(Boolean).join(' · ') || T('sending…'), ''];
  }
  function draw() {
    paint(); if (!win) return;
    const L = win.querySelector('.cc-list'), end = L.scrollHeight - L.scrollTop - L.clientHeight < 60; L.textContent = '';
    if (!all.length) L.append(h('div', 'none', T('No messages yet')));
    for (const m of all.slice(-100)) {
      const [st, bad] = m.mine ? state(m) : ['', ''];
      L.append(h('div', 'cc-m' + (m.mine ? ' mine' : '') + (m.urgent ? ' urgent' : ''), h('small', '', (m.mine ? '→ ' + (m.to === 'all' ? T('Everyone') : NAMES[m.to]) : NAMES[m.from]) + ' · ' + time(m.at)), m.text, m.mine ? h('small', bad, st) : null));
    }
    if (end) L.scrollTop = L.scrollHeight;
    const W = win.querySelector('.cc-who'); W.textContent = '';
    for (const a of Object.keys(NAMES)) if (a !== o.me) { const d = h('i'), on = online.includes(a); d.style.background = on ? '#22c55e' : ''; W.append(h('span', '', d, NAMES[a] + (on ? '' : ' — ' + T('off')))); }
    const R = win.querySelector('.cc-to'); R.textContent = '';
    for (const a of ['all', ...Object.keys(NAMES).filter(x => x !== o.me)]) R.append(btn(a === 'all' ? T('Everyone') : NAMES[a], to === a ? 'on' : '', () => { to = a; draw(); }));
  }
  function open(dest) {
    if (dest) to = dest; unread = 0;
    if (!win) {
      const inp = field((v) => send(v), shut), x = h('button', 'cc-x', '✕'); x.type = 'button'; x.tabIndex = -1; x.onmousedown = (e) => e.preventDefault(); x.onclick = shut;
      win = host(h('div', 'cc-win', h('div', 'cc-h', h('b', '', '💬 ' + T('Messages')), x), h('div', 'cc-who'), h('div', 'cc-list'), h('div', 'cc-row cc-to'),
        h('div', 'cc-row', btn('🔴 ' + T('I have a problem'), 'red', () => send(T('I have a problem'), true)), ...['Come help, please', 'Wait, please', 'Ready', 'OK', 'Thank you'].map(t => btn(T(t), '', () => send(T(t))))),
        h('div', 'cc-in', inp, btn(T('Send'), 'go', () => { if (inp.value.trim()) { const v = inp.value; inp.value = ''; send(v); } }))));
      place();
    }
    draw(); const L = win.querySelector('.cc-list'); L.scrollTop = L.scrollHeight;
  }
  function shut() { if (win) win.remove(); win = null; paint(); }

  // ---- a message came: a pop-up that stays until it is answered
  function pop(m) {
    const done = () => { const i = pops.indexOf(p); if (i >= 0) pops.splice(i, 1); p.remove(); if (!m.read) { m.read = true; o.seen(m.id, m.seq); if (unread) unread--; } paint(); place(); };
    const d = h('i'); d.style.background = COLOR[m.from] || '';
    const row = h('div', 'cc-row'), quick = (t) => btn(T(t), '', () => { send(T(t), false, m.from); done(); });
    const p = h('div', 'cc-pop' + (m.urgent ? ' urgent' : ''), h('div', 'cc-from', d, h('b', '', NAMES[m.from] || m.from), h('span', '', time(m.at) + (m.all ? ' · ' + T('to everyone') : ''))), h('div', 'cc-t', m.text), row);
    row.append(btn(T('OK'), 'go', done), quick('Coming'), quick('1 minute'), btn(T('Reply'), '', () => {
      const i = field((v) => { send(v, false, m.from); done(); }); row.replaceWith(h('div', 'cc-in', i, btn(T('Send'), 'go', () => { if (i.value.trim()) { send(i.value, false, m.from); done(); } }))); i.focus(); place(); }));
    pops.push(p); host(p); place();
    // a short answer ("OK", "Coming" …) does not have to be pressed away: it leaves by itself (it stays in the messages)
    if (!m.urgent && ['OK', 'Coming', '1 minute', 'Ready', 'Thank you'].some(t => m.text === t || m.text === RU[t])) setTimeout(() => { if (!pops.includes(p) || p.querySelector('input')) return; pops.splice(pops.indexOf(p), 1); p.remove(); if (unread) unread--; paint(); place(); }, 10000);
  }
  // ---- how long SoftProjector's video still goes (for programs that do not show it themselves)
  function video(v) { vid = v ? Object.assign({ heard: Date.now(), key: v.title + '|' + v.dur }, v) : null; if (!v) vHide = ''; tickVideo(); }
  function tickVideo() {
    const left = vid ? Math.max(0, vid.left - (vid.paused ? 0 : (Date.now() - vid.heard) / 1000)) : 0;
    if (!vid || vHide === vid.key || (left <= 0.2 && !vid.paused)) { if (vbox) { vbox.remove(); vbox = null; place(); } return; }
    if (!vbox) { const x = h('button', 'cc-x', '✕'); x.type = 'button'; x.tabIndex = -1; x.title = T('Hide until the next video'); x.onmousedown = (e) => e.preventDefault(); x.onclick = () => { vHide = vid ? vid.key : ''; tickVideo(); };
      vbox = host(h('div', 'cc-vid', h('div', 'l', h('span'), x), h('div', 't'), h('div', 'bar', h('i')))); place(); }
    vbox.querySelector('span').textContent = '🎬 ' + (vid.title || T('Video on SoftProjector')); const t = vbox.querySelector('.t'); t.textContent = '−' + clock(left); t.append(h('small', '', vid.paused ? T('paused') : T('of') + ' ' + clock(vid.dur)));
    t.style.color = vid.paused ? '#9ca3af' : left <= 10 ? '#f87171' : left <= 30 ? '#fbbf24' : ''; vbox.querySelector('.bar i').style.width = Math.min(100, 100 * left / vid.dur) + '%';
  }
  // in the corner, one above the other, over the program's own pop-ups there. Too many: the newest are seen, the button counts the rest
  function place() {
    let up = 16; const H = window.innerHeight;
    for (const s of o.above || []) for (const e of document.querySelectorAll(s)) { const r = e.getBoundingClientRect(); if (r.height && r.right > window.innerWidth - 360) up = Math.max(up, H - r.top + 10); }
    if (up > H * 0.55) up = 16;
    for (const e of [vbox, win, ...pops]) { if (!e) continue; const hgt = e.offsetHeight; if (e !== win && pops.includes(e) && up + hgt > H - 8) { e.style.visibility = 'hidden'; continue; } e.style.visibility = ''; e.style.bottom = Math.min(up, Math.max(16, H - hgt - 8)) + 'px'; up += hgt + 10; }
  }
  setInterval(() => { tickVideo(); if (win || pops.length || vbox) place(); }, 250); window.addEventListener('resize', place);
  paint();
  return { button, open, video, on(ev, d) {
    if (ev === 'msg') { const m = Object.assign({ read: false }, d); all.push(m); unread++; draw(); pop(m); }
    else if (ev === 'state') { const m = all.find(x => x.mine && x.seq === d.seq); if (m) { Object.assign(m, { got: d.got, seen: d.seen, failed: d.failed }); draw(); } else early.set(d.seq, d); if (d.failed.length && !win) open(); }
    else if (ev === 'who') { online = d; draw(); }
    else if (ev === 'video') video(d);
  } };
};
