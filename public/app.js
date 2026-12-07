'use strict';

const TOKEN = window.HUB_TOKEN;

// Split view: the window can show up to 5 chats side by side. Each pane is this same page loaded
// in an iframe with ?pane=1. Panes don't open their own live connection (browsers allow only ~6
// per server); the window holds one connection for all panes and forwards events to them.
const PANE = new URLSearchParams(location.search).has('pane');
if (PANE) document.documentElement.classList.add('pane-mode');
const MAX_PANES = 5;
const split = { active: false, panes: [], focus: 0, es: null, timer: null }; // pane: { el, frame, id }
const $ = (s, el = document) => el.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const SPARK = (() => {
  let rays = '';
  for (let i = 0; i < 12; i++) {
    const len = i % 2 ? 7.2 : 9.6;
    rays += `<rect x="11.1" y="${12 - len}" width="1.8" height="${len}" rx="0.9" transform="rotate(${i * 30 + (i % 3) * 4} 12 12)"/>`;
  }
  return `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">${rays}</svg>`;
})();
document.querySelectorAll('.spark').forEach(el => { el.innerHTML = SPARK; });

const CHEV = '<svg class="chev" viewBox="0 0 16 16"><path d="M6 4l4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const ICONS = {
  terminal: '<svg viewBox="0 0 16 16" width="14" height="14"><path d="M3 5l3 3-3 3M8 11h5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  file: '<svg viewBox="0 0 16 16" width="14" height="14"><path d="M4 2h5l3 3v9H4z M9 2v3h3" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>',
  edit: '<svg viewBox="0 0 16 16" width="14" height="14"><path d="M10.5 2.5l3 3L6 13H3v-3z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>',
  search: '<svg viewBox="0 0 16 16" width="14" height="14"><circle cx="7" cy="7" r="4.2" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M10.2 10.2L13.5 13.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>',
  globe: '<svg viewBox="0 0 16 16" width="14" height="14"><circle cx="8" cy="8" r="5.6" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M2.5 8h11M8 2.4c-2 2.2-2 9 0 11.2M8 2.4c2 2.2 2 9 0 11.2" fill="none" stroke="currentColor" stroke-width="1.1"/></svg>',
  agent: '<svg viewBox="0 0 16 16" width="14" height="14"><circle cx="8" cy="6" r="2.6" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M3 14c.6-2.7 2.6-4 5-4s4.4 1.3 5 4" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>',
  think: '<svg viewBox="0 0 16 16" width="14" height="14"><path d="M8 2.5a4 4 0 0 0-2.3 7.3V12h4.6V9.8A4 4 0 0 0 8 2.5zM6.3 14h3.4" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  list: '<svg viewBox="0 0 16 16" width="14" height="14"><path d="M6 4.5h7M6 8h7M6 11.5h7M3 4.5h.01M3 8h.01M3 11.5h.01" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>',
  tool: '<svg viewBox="0 0 16 16" width="14" height="14"><path d="M9.8 2.6a3.4 3.4 0 0 0-3.9 4.6L2.6 10.5a1.3 1.3 0 0 0 1.9 1.9l3.3-3.3a3.4 3.4 0 0 0 4.6-3.9l-2 2-1.8-.3-.3-1.8z" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/></svg>',
  shield: '<svg viewBox="0 0 16 16" width="14" height="14"><path d="M8 2l5 1.9v3.7c0 3-2 5.3-5 6.4-3-1.1-5-3.4-5-6.4V3.9z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>',
  sparkle: '<svg viewBox="0 0 16 16" width="14" height="14"><path d="M8 2v3M8 11v3M2 8h3M11 8h3M4 4l2 2M10 10l2 2M12 4l-2 2M6 10l-2 2" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>',
};

// ------------------------------------------------------------------ state

const state = {
  sessions: [],
  current: null,      // session id, or null on the new-chat screen
  items: [],          // loaded items (contiguous range)
  start: 0,           // index of items[0] in the full transcript
  es: null,
  hostStatus: null,   // starting | busy | idle | exited | null
  activity: '',
  perms: new Map(),
  draft: '',
  dirs: [],
  temporary: false,   // new-chat toggle
  attachments: [],    // { id, name, size, path, uploading, error, preview }
  quotes: [],         // text quoted with the Quote button, sent ahead of the message
  home: '',
};

const pref = {
  get(k, d) { try { const v = localStorage.getItem('hub-' + k); return v === null ? d : v; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('hub-' + k, v); } catch { /* storage unavailable */ } },
};

async function api(path, opts = {}) {
  const r = await fetch('/api' + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { 'x-hub-token': TOKEN, 'content-type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  // Server restarted with a different token: reload to pick up the current one (at most once a minute).
  if (r.status === 401) {
    let last = 0;
    try { last = Number(sessionStorage.getItem('hub-reloaded')) || 0; } catch { /* storage unavailable */ }
    if (Date.now() - last > 60000) {
      try { sessionStorage.setItem('hub-reloaded', String(Date.now())); } catch { /* storage unavailable */ }
      location.reload();
      return new Promise(() => {});
    }
  }
  const data = await r.json().catch(() => ({}));
  // A plain "Not found" means the server doesn't know this request: the page was updated but the
  // app's built-in server is still the old version.
  if (r.status === 404 && data.error === 'Not found') {
    throw Object.assign(new Error('Claude Hub needs a restart to finish updating: quit it (Ctrl+Q) and open it again.'), { status: 404, data });
  }
  if (!r.ok) throw Object.assign(new Error(data.error || r.statusText), { status: r.status, data });
  return data;
}

function toast(msg, err) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'show' + (err ? ' err' : '');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => { t.className = ''; }, err ? 5000 : 2200);
}

function copy(text, label = 'Copied') {
  // Fallback for when the async clipboard API is unavailable or refused.
  const legacy = () => {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0;pointer-events:none';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    ta.remove();
    return ok;
  };
  const done = ok => toast(ok ? label : 'Copy failed', !ok);
  if (navigator.clipboard && window.isSecureContext) {
    navigator.clipboard.writeText(text).then(() => done(true), () => done(legacy()));
  } else done(legacy());
}

function ago(ms) {
  const s = (Date.now() - ms) / 1000;
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)}d`;
  return new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

const home = p => (p && state.home && p.startsWith(state.home) ? '~' + p.slice(state.home.length) : p || '');
const base = p => (p ? p.split('/').filter(Boolean).pop() || '/' : '');
const currentSession = () => state.sessions.find(s => s.id === state.current);

// ------------------------------------------------------------------ markdown

if (window.marked) marked.setOptions({ gfm: true, breaks: false });

function md(text) {
  const html = window.marked ? marked.parse(text || '') : `<p>${esc(text).replace(/\n/g, '<br>')}</p>`;
  const clean = window.DOMPurify ? DOMPurify.sanitize(html) : html;
  const div = document.createElement('div');
  div.className = 'md';
  div.innerHTML = clean;
  div.querySelectorAll('pre > code').forEach(code => {
    const pre = code.parentElement;
    const lang = (code.className.match(/language-([\w+-]+)/) || [])[1] || '';
    const wrap = document.createElement('div');
    wrap.className = 'codeblock';
    wrap.innerHTML = `<div class="codeblock-head"><span>${esc(lang || 'text')}</span><button class="copy-btn" type="button">Copy</button></div>`;
    pre.replaceWith(wrap);
    wrap.appendChild(pre);
    if (window.hljs && lang && hljs.getLanguage(lang)) { try { hljs.highlightElement(code); } catch { /* ignore */ } }
    $('.copy-btn', wrap).onclick = () => copy(code.textContent);
  });
  div.querySelectorAll('a[href]').forEach(a => { a.target = '_blank'; a.rel = 'noopener'; });
  return div;
}

// ------------------------------------------------------------------ sidebar

function sessClass(id) {
  if (!split.active) return id === state.current ? ' active' : '';
  if (split.panes[split.focus] && split.panes[split.focus].id === id) return ' active';
  return split.panes.some(p => p.id === id) ? ' in-pane' : '';
}

function renderSidebar() {
  // don't wipe an open rename box; render once it closes
  if (state.renaming) { state.sidebarStale = true; return; }
  const q = $('#search').value.trim().toLowerCase();
  const match = s => !q || (s.title || '').toLowerCase().includes(q) || (s.cwd || '').toLowerCase().includes(q);
  const isLive = s => !!(s.terminal || (s.hosted && s.hosted.status !== 'exited'));
  const mode = $('#group-by').value;
  // Pinned chats get their own section on top and are left out of the groups below.
  const pinned = state.sessions.filter(s => s.pinned && match(s)).sort((a, b) => b.pinned - a.pinned);
  const sort = $('#sort-by').value;
  const recent = sortSessions(state.sessions.filter(s => !s.pinned && match(s)), sort).slice(0, 400);
  const row = s => {
    const st = s.hosted ? s.hosted.status : s.terminal ? s.terminal.status : null;
    const where = s.hosted ? 'here' : s.terminal ? 'terminal' : '';
    const dot = st ? `<span class="dot ${st === 'busy' || st === 'starting' ? 'busy' : 'idle'}" title="${esc(where)} · ${esc(st)}"></span>` : '';
    const sub = s.hosted && s.hosted.temporary ? ['temporary · not saved', ago(s.mtime)].join(' · ') : [mode === 'folder' ? '' : base(s.cwd), where && (st === 'busy' ? `working in ${where}` : `open in ${where}`), ago(s.mtime)].filter(Boolean).join(' · ');
    return `<li class="sess-li" data-id="${s.id}"><a class="sess${sessClass(s.id)}" href="#/s/${s.id}"><span class="txt"><span class="t">${esc(s.title)}</span><span class="sub">${esc(sub)}</span></span>${dot}</a><button type="button" class="icon-btn xs sess-more" aria-label="More options for ${esc(s.title)}" title="More"><svg viewBox="0 0 16 16" width="15" height="15"><circle cx="3.5" cy="8" r="1.3" fill="currentColor"/><circle cx="8" cy="8" r="1.3" fill="currentColor"/><circle cx="12.5" cy="8" r="1.3" fill="currentColor"/></svg></button></li>`;
  };
  $('#pinned-section').hidden = !pinned.length;
  $('#pinned-list').innerHTML = pinned.map(row).join('');
  const box = $('#chat-groups');
  const groups = groupSessions(recent, mode, sort);
  const expanded = expandedGroups(mode);
  // Opening a chat leaves only its group open (all groups close for a pinned chat).
  if (state.focusGroupFor && state.focusGroupFor === state.current) {
    const own = groups.find(g => g.items.some(s => s.id === state.current));
    const isPinned = pinned.some(s => s.id === state.current);
    if (own || isPinned) {
      expanded.clear();
      if (own) expanded.add(own.key);
      state.focusGroupFor = null;
    }
  }
  $('#collapse-all').hidden = mode === 'none' || groups.length < 2;
  if (!recent.length) {
    box.innerHTML = `<ul><li class="sb-empty">${q ? 'No matches' : 'No sessions yet'}</li></ul>`;
  } else if (mode === 'none') {
    box.innerHTML = `<ul>${recent.map(row).join('')}</ul>`;
  } else {
    box.innerHTML = groups.map(g => {
      // while searching, show every match regardless of collapsed groups
      const closed = !q && !expanded.has(g.key);
      const add = g.cwd ? `<button type="button" class="icon-btn xs g-new" data-cwd="${esc(g.cwd)}" title="New chat in ${esc(home(g.cwd))}" aria-label="New chat in this folder"><svg viewBox="0 0 16 16" width="12" height="12"><path d="M8 3v10M3 8h10" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg></button>` : '';
      return `<div class="sb-group${closed ? ' closed' : ''}" data-key="${esc(g.key)}">
        <div class="g-head"><button type="button" class="g-toggle" title="${esc(g.title || g.label)}" aria-expanded="${!closed}">${CHEV}<span class="g-label">${esc(g.label)}</span>${g.hint ? `<span class="g-hint">${esc(g.hint)}</span>` : ''}<span class="g-count">${g.items.length}</span></button>${add}</div>
        <ul>${(closed ? g.items.filter(isLive) : g.items).map(row).join('')}</ul>
      </div>`;
    }).join('');
  }
  $('#count-label').textContent = `${state.sessions.length} sessions · ${state.sessions.filter(isLive).length} live`;
}

// ------------------------------------------------------------------ sidebar grouping

const DAY = 86400000;

function dateBucket(ms) {
  const start = new Date(); start.setHours(0, 0, 0, 0);
  const t0 = start.getTime();
  if (ms >= t0) return ['0', 'Today'];
  if (ms >= t0 - DAY) return ['1', 'Yesterday'];
  if (ms >= t0 - 7 * DAY) return ['2', 'Previous 7 days'];
  if (ms >= t0 - 30 * DAY) return ['3', 'Previous 30 days'];
  const d = new Date(ms);
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return [`m${d.getFullYear()}-${String(d.getMonth()).padStart(2, '0')}`, d.toLocaleDateString(undefined, sameYear ? { month: 'long' } : { month: 'long', year: 'numeric' })];
}

function prettyModel(m) {
  if (!m) return 'Unknown model';
  const x = m.replace(/^claude-/, '').replace(/-\d{8}$/, '');
  const [fam, ...ver] = x.split('-');
  return fam[0].toUpperCase() + fam.slice(1) + (ver.length ? ' ' + ver.join('.') : '');
}

function statusOf(s) {
  const st = s.hosted && s.hosted.status !== 'exited' ? s.hosted.status : s.terminal ? s.terminal.status : null;
  if (st === 'busy' || st === 'starting') return ['0', 'Working now'];
  if (s.hosted && s.hosted.status !== 'exited') return ['1', 'Open here'];
  if (s.terminal) return ['2', 'Open in a terminal'];
  return ['3', 'Inactive'];
}

const byName = (a, b) => (a.title || '').localeCompare(b.title || '', undefined, { sensitivity: 'base', numeric: true });
const SORTS = {
  recent: (a, b) => b.mtime - a.mtime,
  newest: (a, b) => (b.created || b.mtime) - (a.created || a.mtime),
  oldest: (a, b) => (a.created || a.mtime) - (b.created || b.mtime),
  az: byName,
  za: (a, b) => byName(b, a),
};
const sortSessions = (list, sort) => list.slice().sort(SORTS[sort] || SORTS.recent);

// Returns [{ key, label, hint?, title?, cwd?, items }]; items keep the order of `list` (already sorted).
function groupSessions(list, mode, sort = 'recent') {
  const when = s => (sort === 'newest' || sort === 'oldest' ? s.created || s.mtime : s.mtime);
  if (mode === 'none') return [{ key: 'all', label: 'All', items: list }];
  const map = new Map();
  const put = (key, meta, s) => {
    if (!map.has(key)) map.set(key, { key, items: [], ...meta });
    map.get(key).items.push(s);
  };
  for (const s of list) {
    if (mode === 'date') { const [k, label] = dateBucket(when(s)); put(k, { label, order: k }, s); }
    else if (mode === 'status') { const [k, label] = statusOf(s); put(k, { label, order: k }, s); }
    else if (mode === 'model') { const label = prettyModel(s.model || (s.hosted && s.hosted.model)); put(label, { label }, s); }
    else if (mode === 'folder') {
      const cwd = s.cwd || '';
      put(cwd || '?', { label: cwd ? base(cwd) : 'Unknown folder', title: home(cwd), cwd: cwd || null }, s);
    }
  }
  const groups = [...map.values()];
  if (mode === 'date') {
    groups.sort((a, b) => (a.order[0] === 'm' && b.order[0] === 'm' ? b.order.localeCompare(a.order) : a.order.localeCompare(b.order)));
    if (sort === 'oldest') groups.reverse();
  } else if (mode === 'status') groups.sort((a, b) => a.order.localeCompare(b.order));
  else if (sort === 'az' || sort === 'za') groups.sort((a, b) => (sort === 'az' ? 1 : -1) * a.label.localeCompare(b.label, undefined, { sensitivity: 'base' }));
  else groups.sort((a, b) => SORTS[sort === 'recent' ? 'recent' : sort](a.items[0], b.items[0])); // follows the first (top-sorted) chat
  if (mode === 'folder') {
    // same folder name in two places: show where each one lives
    const seen = {};
    for (const g of groups) seen[g.label] = (seen[g.label] || 0) + 1;
    for (const g of groups) if (seen[g.label] > 1 && g.cwd) g.hint = home(g.cwd.slice(0, g.cwd.lastIndexOf('/')) || '/');
  }
  return groups;
}

// Groups start closed every time the app opens; the ones you open stay open until it's closed.
const openGroups = {};
const expandedGroups = mode => (openGroups[mode] ||= new Set());

$('#group-by').value = ['none', 'date', 'folder', 'status', 'model'].includes(pref.get('group', 'date')) ? pref.get('group', 'date') : 'date';
$('#group-by').addEventListener('change', e => { pref.set('group', e.target.value); renderSidebar(); });
$('#sort-by').value = Object.keys(SORTS).includes(pref.get('sort', 'recent')) ? pref.get('sort', 'recent') : 'recent';
$('#sort-by').addEventListener('change', e => { pref.set('sort', e.target.value); renderSidebar(); });

$('#chat-groups').addEventListener('click', e => {
  const add = e.target.closest('.g-new');
  if (add) {
    $('#cwd-input').value = add.dataset.cwd;
    location.hash = '#/new';
    setTimeout(() => $('#input').focus(), 50);
    return;
  }
  const t = e.target.closest('.g-toggle');
  if (!t) return;
  const mode = $('#group-by').value;
  const key = t.closest('.sb-group').dataset.key;
  const set = expandedGroups(mode);
  set.has(key) ? set.delete(key) : set.add(key);
  renderSidebar();
});

$('#collapse-all').onclick = () => {
  const mode = $('#group-by').value;
  const keys = [...document.querySelectorAll('#chat-groups .sb-group')].map(g => g.dataset.key);
  const set = expandedGroups(mode);
  // close everything, or open everything if it's all closed already
  if (set.size) set.clear(); else keys.forEach(k => set.add(k));
  renderSidebar();
};

$('#search').addEventListener('input', renderSidebar);

// ------------------------------------------------------------------ header / banner / composer state

function renderChrome() {
  const s = currentSession();
  const main = $('#main');
  main.classList.toggle('new', !state.current);
  main.classList.toggle('temp', !state.current ? state.temporary : !!(currentSession()?.hosted?.temporary));
  $('#temp-btn').setAttribute('aria-pressed', String(state.temporary));
  if (!state.current) {
    document.title = state.temporary ? 'Temporary chat · Claude Hub' : 'Claude Hub';
    $('#banner').hidden = true;
    const h = new Date().getHours();
    $('#greeting').textContent = state.temporary ? 'Temporary chat' : h < 5 ? 'Up late?' : h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
    $('#greet-sub').textContent = state.temporary
      ? "This chat won't be saved to your history. It ends when you disconnect it or after 30 idle minutes."
      : 'Pick a session on the left, or start a new one in any folder.';
    $('#input').placeholder = state.temporary ? 'Ask anything. This chat won\'t be saved' : 'How can I help you today?';
    updateSend();
    return;
  }
  if ($('#title')) $('#title').textContent = s ? s.title : 'Loading…';
  document.title = (s ? s.title : 'Session') + ' · Claude Hub';
  $('#cwd-chip').textContent = s && s.cwd ? home(s.cwd) : '';
  $('#open-folder-btn').hidden = !(s && s.cwd);
  $('#resume-btn').hidden = !s;
  const hostSt = state.hostStatus && state.hostStatus !== 'exited' ? state.hostStatus : null;
  $('#release-btn').hidden = !hostSt;
  const pill = $('#status-pill');
  const temp = !!(s && s.hosted && s.hosted.temporary) || state.tempEnded;
  if (temp) {
    pill.hidden = false;
    pill.className = 'pill temp-pill';
    pill.innerHTML = state.tempEnded ? 'Temporary · ended' : `<span class="dot ${hostSt === 'idle' ? 'idle' : 'busy'}"></span>Temporary · not saved`;
  } else if (hostSt) {
    pill.hidden = false;
    pill.className = 'pill';
    pill.innerHTML = `<span class="dot ${hostSt === 'idle' ? 'idle' : 'busy'}"></span>Running here · ${hostSt === 'idle' ? 'ready' : 'working'}`;
  } else if (s && s.terminal) {
    pill.hidden = false;
    pill.className = 'pill';
    pill.innerHTML = `<span class="dot ${s.terminal.status === 'busy' ? 'busy' : 'idle'}"></span>Terminal · ${s.terminal.status === 'busy' ? 'working' : 'idle'}`;
  } else pill.hidden = true;

  $('#resume-btn').hidden = !s || temp;
  const banner = $('#banner');
  if (state.tempEnded) {
    banner.hidden = false;
    banner.innerHTML = '<span>This temporary chat has ended and was not saved. <a href="#/new">Start a new chat</a></span>';
  } else if (s && s.terminal && !hostSt) {
    banner.hidden = false;
    banner.innerHTML = `<span class="dot ${s.terminal.status === 'busy' ? 'busy' : 'idle'}"></span><span>Open in a terminal (pid ${s.terminal.pid}) — you're watching it live. Sending a message lets you take it over or fork it.</span>`;
  } else banner.hidden = true;
  $('#input').placeholder = 'Reply to Claude…';
  renderWorking();
  updateSend();
}

function isBusy() {
  if (state.hostStatus === 'busy' || state.hostStatus === 'starting') return true;
  const s = currentSession();
  return !!(s && !state.hostStatus && s.terminal && s.terminal.status === 'busy');
}

function updateSend() {
  const btn = $('#send');
  const uploading = state.attachments.some(a => a.uploading);
  const hasText = $('#input').value.trim().length > 0 || state.attachments.some(a => a.path) || state.quotes.length > 0;
  const canStop = state.current && (state.hostStatus === 'busy' || state.hostStatus === 'starting');
  btn.classList.toggle('stop', !hasText && !!canStop);
  btn.disabled = (!hasText && !canStop) || (hasText && uploading);
  btn.title = uploading ? 'Waiting for uploads to finish' : '';
  btn.setAttribute('aria-label', btn.classList.contains('stop') ? 'Stop' : 'Send');
}

// ------------------------------------------------------------------ thread rendering

const R = { turn: null, group: null, cards: new Map(), lastCmd: null, cost: null, costs: [], total: new Map() };

function resetRender() {
  $('#thread').innerHTML = '';
  R.turn = null; R.group = null; R.cards = new Map(); R.lastCmd = null; R.cost = null; R.costs = []; R.total = new Map();
  renderCostTotal();
}

function closeTurn() { R.turn = null; R.group = null; }

function ensureTurn() {
  if (!R.turn) {
    R.turn = document.createElement('div');
    R.turn.className = 'turn';
    insertBeforeTail(R.turn);
  }
  return R.turn;
}

// Keep the live "working" indicator and streaming draft at the bottom of the thread.
function insertBeforeTail(el) {
  const thread = $('#thread');
  const tail = thread.querySelector(':scope > .tail');
  thread.insertBefore(el, tail);
}

function toolInfo(name, input = {}) {
  const fp = input.file_path || input.notebook_path || input.path || '';
  switch (name) {
    case 'Bash': return { ico: 'terminal', cat: 'cmd', sub: input.description || input.command };
    case 'Read': return { ico: 'file', cat: 'read', sub: home(fp) };
    case 'Write': return { ico: 'edit', cat: 'write', sub: home(fp) };
    case 'Edit': case 'MultiEdit': case 'NotebookEdit': return { ico: 'edit', cat: 'edit', sub: home(fp) };
    case 'Grep': return { ico: 'search', cat: 'search', sub: input.pattern + (input.path ? `  in ${home(input.path)}` : '') };
    case 'Glob': return { ico: 'search', cat: 'search', sub: input.pattern };
    case 'WebFetch': return { ico: 'globe', cat: 'web', sub: input.url };
    case 'WebSearch': return { ico: 'globe', cat: 'web', sub: input.query };
    case 'Agent': case 'Task': return { ico: 'agent', cat: 'agent', sub: input.description || input.prompt };
    case 'TodoWrite': case 'TaskCreate': case 'TaskUpdate': return { ico: 'list', cat: 'todo', sub: input.subject || input.description || 'Updated tasks' };
    case 'Skill': return { ico: 'sparkle', cat: 'tool', sub: input.skill };
    case 'ToolSearch': return { ico: 'search', cat: 'tool', sub: input.query };
    default: {
      const first = Object.values(input).find(v => typeof v === 'string');
      return { ico: name.startsWith('mcp__') ? 'tool' : 'tool', cat: 'tool', sub: first || '' };
    }
  }
}

function groupLabel(counts) {
  const parts = [];
  const n = (k, one, many) => { if (counts[k]) parts.push(counts[k] === 1 ? one : many.replace('#', counts[k])); };
  n('think', 'thought', 'thought');
  n('cmd', 'ran a command', 'ran # commands');
  n('read', 'read a file', 'read # files');
  n('edit', 'edited a file', 'made # edits');
  n('write', 'wrote a file', 'wrote # files');
  n('search', 'searched', 'searched # times');
  n('web', 'browsed the web', 'browsed the web');
  n('agent', 'ran an agent', 'ran # agents');
  n('todo', 'updated tasks', 'updated tasks');
  n('tool', 'used a tool', 'used # tools');
  const s = parts.join(', ');
  return s ? s[0].toUpperCase() + s.slice(1) : 'Working';
}

function ensureGroup() {
  if (R.group) return R.group;
  const g = document.createElement('div');
  g.className = 'steps';
  g.innerHTML = `<button type="button" class="steps-head">${CHEV}<span class="lbl"></span><span class="cnt"></span></button><div class="steps-body"></div>`;
  g.counts = {};
  g.total = 0;
  $('.steps-head', g).onclick = () => g.classList.toggle('open');
  ensureTurn().appendChild(g);
  R.group = g;
  return g;
}

function bumpGroup(g, cat) {
  g.counts[cat] = (g.counts[cat] || 0) + 1;
  g.total++;
  $('.lbl', g).textContent = groupLabel(g.counts);
  $('.cnt', g).textContent = g.total > 1 ? `${g.total} steps` : '';
}

function addStep(g, { ico, name, sub, body, status }) {
  const st = document.createElement('div');
  st.className = 'step';
  st.innerHTML = `<button type="button" class="step-head"><span class="step-ico">${ICONS[ico] || ICONS.tool}</span><span class="step-name">${esc(name)}</span><span class="step-sub">${esc(String(sub || '').split('\n')[0])}</span><span class="step-stat ${status || ''}"></span>${CHEV}</button><div class="step-body"></div>`;
  $('.step-head', st).onclick = () => st.classList.toggle('open');
  if (body) $('.step-body', st).append(...body);
  $('.steps-body', g).appendChild(st);
  return st;
}

function pre(text, cls) {
  const p = document.createElement('pre');
  if (cls) p.className = cls;
  p.textContent = text;
  return p;
}

function miniLabel(t) { const d = document.createElement('div'); d.className = 'lbl-mini'; d.textContent = t; return d; }

function diffView(oldS, newS) {
  const d = document.createElement('div');
  d.className = 'diff';
  const lines = [];
  for (const l of String(oldS ?? '').split('\n')) lines.push(`<div class="del">- ${esc(l)}</div>`);
  for (const l of String(newS ?? '').split('\n')) lines.push(`<div class="add">+ ${esc(l)}</div>`);
  d.innerHTML = lines.join('');
  return d;
}

function toolBody(name, input = {}) {
  if (name === 'Bash') return [pre('$ ' + (input.command || ''))];
  if (name === 'Edit') return [diffView(input.old_string, input.new_string)];
  if (name === 'MultiEdit' && Array.isArray(input.edits)) return input.edits.map(e => diffView(e.old_string, e.new_string));
  if (name === 'Write') return [pre(input.content || '')];
  if (name === 'Read') return [];
  return [pre(JSON.stringify(input, null, 2))];
}

// ---- cost per prompt (API-equivalent price of the tokens used for that turn)
const fmtUSD = n => (n < 0.01 ? '<$0.01' : n < 10 ? `$${n.toFixed(2)}` : `$${n.toFixed(1)}`);
const fmtTok = n => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n));

function sumUsage(list) {
  const t = { cost: 0, input: 0, cacheWrite: 0, cacheRead: 0, output: 0, calls: 0, models: new Set() };
  for (const u of list) {
    t.cost += u.cost; t.calls++;
    t.input += u.tokens.input; t.cacheWrite += u.tokens.cacheWrite; t.cacheRead += u.tokens.cacheRead; t.output += u.tokens.output;
    t.models.add(prettyModel(u.model));
  }
  t.total = t.input + t.cacheWrite + t.cacheRead + t.output;
  return t;
}

function costTooltip(t, what) {
  return `${what}: ${fmtUSD(t.cost)} (API-equivalent price)\n` +
    `Input ${fmtTok(t.input)} · Cache write ${fmtTok(t.cacheWrite)} · Cache read ${fmtTok(t.cacheRead)} · Output ${fmtTok(t.output)}\n` +
    `${t.calls} API call${t.calls === 1 ? '' : 's'} · ${[...t.models].join(', ')}\n` +
    'On a Claude subscription you are not charged per token; this shows what the same usage would cost on the API.';
}

// Settings → Usage display: 'both' | 'cost' | 'tokens' | 'off'
const usageMode = () => { const m = pref.get('usage', 'both'); return ['both', 'cost', 'tokens', 'off'].includes(m) ? m : 'both'; };

function usageText(t, approx = '≈ ') {
  const m = usageMode();
  if (m === 'cost') return `${approx}${fmtUSD(t.cost)}`;
  if (m === 'tokens') return `${fmtTok(t.total)} tokens`;
  return `${approx}${fmtUSD(t.cost)} · ${fmtTok(t.total)} tokens`;
}

function renderTurnCost(c) {
  if (!c.msgs.size || usageMode() === 'off') { c.el.hidden = true; return; }
  const t = sumUsage(c.msgs.values());
  c.el.hidden = false;
  c.el.textContent = usageText(t);
  c.el.title = costTooltip(t, 'This prompt');
}

function rerenderUsage() {
  for (const c of R.costs) renderTurnCost(c);
  renderCostTotal();
}

function renderCostTotal() {
  const el = $('#cost-total');
  if (!el) return;
  if (!R.total.size || !state.current || usageMode() === 'off') { el.hidden = true; return; }
  const t = sumUsage(R.total.values());
  const partial = state.start > 0;
  el.hidden = false;
  el.textContent = usageMode() === 'tokens' ? `${partial ? '≥ ' : ''}${fmtTok(t.total)} tokens` : `${partial ? '≥ ' : '≈ '}${fmtUSD(t.cost)}`;
  el.title = costTooltip(t, partial ? 'Loaded messages (scroll up and load earlier to include the rest)' : 'This chat so far');
}

// "2:34 PM" today, "Nov 9, 4:12 PM" this year, "Nov 9 2025, 4:12 PM" before; full date on hover
function fmtWhen(ts) {
  const d = new Date(ts);
  if (isNaN(d)) return null;
  const now = new Date();
  const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  if (d.toDateString() === now.toDateString()) return time;
  const yesterday = new Date(now); yesterday.setDate(now.getDate() - 1);
  if (d.toDateString() === yesterday.toDateString()) return `Yesterday, ${time}`;
  const date = d.toLocaleDateString(undefined, d.getFullYear() === now.getFullYear() ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' });
  return `${date}, ${time}`;
}

function userMeta(ts) {
  const meta = document.createElement('div');
  meta.className = 'user-meta';
  const label = ts && fmtWhen(ts);
  if (label) {
    const t = document.createElement('time');
    t.className = 'when';
    t.dateTime = ts;
    t.textContent = label;
    t.title = new Date(ts).toLocaleString(undefined, { dateStyle: 'full', timeStyle: 'medium' });
    meta.appendChild(t);
  }
  return meta;
}

function renderItem(it) {
  const thread = $('#thread');
  switch (it.kind) {
    case 'user': {
      closeTurn();
      const el = userBubble(it.text);
      const txt = $('.user-text', el);
      if (it.images) txt.insertAdjacentHTML('afterend', `<span class="img-note">${it.images} image${it.images > 1 ? 's' : ''}</span>`);
      if (txt.textContent.split('\n').length > 9 || txt.textContent.length > 700) {
        txt.classList.add('clamped');
        const b = document.createElement('button');
        b.className = 'more-btn'; b.type = 'button'; b.textContent = 'Show more';
        b.onclick = () => { const c = txt.classList.toggle('clamped'); b.textContent = c ? 'Show more' : 'Show less'; };
        txt.after(b);
      }
      // time sent, then this prompt's cost (filled in as usage arrives)
      const meta = userMeta(it.ts);
      const costEl = document.createElement('span');
      costEl.className = 'turn-cost';
      costEl.hidden = true;
      meta.appendChild(costEl);
      el.appendChild(meta);
      R.cost = { el: costEl, msgs: new Map() };
      R.costs.push(R.cost);
      insertBeforeTail(el);
      break;
    }
    case 'usage': {
      R.total.set(it.msg, it);
      if (R.cost) { R.cost.msgs.set(it.msg, it); renderTurnCost(R.cost); }
      renderCostTotal();
      break;
    }
    case 'text': {
      R.group = null;
      const block = md(it.text);
      ensureTurn().appendChild(block);
      linkifyPaths(block);
      break;
    }
    case 'thinking': {
      const g = ensureGroup();
      const body = document.createElement('div');
      body.className = 'think';
      body.textContent = it.text;
      addStep(g, { ico: 'think', name: 'Thinking', sub: it.text.slice(0, 140), body: [body] });
      bumpGroup(g, 'think');
      break;
    }
    case 'tool': {
      const g = ensureGroup();
      const info = toolInfo(it.name, it.input);
      const label = it.name.startsWith('mcp__') ? it.name.split('__').slice(2).join(' ') || it.name : it.name;
      const st = addStep(g, { ico: info.ico, name: label, sub: info.sub, body: toolBody(it.name, it.input), status: 'run' });
      R.cards.set(it.id, st);
      bumpGroup(g, info.cat);
      break;
    }
    case 'tool_result': {
      const st = R.cards.get(it.id);
      if (!st) break;
      const stat = $('.step-stat', st);
      stat.className = 'step-stat' + (it.isError ? ' err' : '');
      if (it.text && it.text.trim()) {
        const body = $('.step-body', st);
        body.append(miniLabel(it.isError ? 'Error' : 'Output'), pre(it.text, it.isError ? 'err' : ''));
      }
      break;
    }
    case 'command': {
      closeTurn();
      const el = document.createElement('div');
      el.className = 'msg';
      el.innerHTML = `<span class="command">${esc(it.name.startsWith('/') || it.name === '!' ? it.name : '/' + it.name)} ${esc(it.args || '')}</span>`;
      insertBeforeTail(el);
      R.lastCmd = el;
      break;
    }
    case 'cmdout': {
      const el = document.createElement('div');
      el.className = 'cmdout';
      el.textContent = it.text;
      if (R.lastCmd) R.lastCmd.appendChild(el); else insertBeforeTail(el);
      break;
    }
    case 'recap': {
      const el = document.createElement('div');
      el.className = 'recap';
      el.innerHTML = `<span class="spark sm">${SPARK}</span><div><b>Recap · </b>${esc(it.text)}</div>`;
      ensureTurn().appendChild(el);
      R.group = null;
      break;
    }
    case 'divider': {
      closeTurn();
      const el = document.createElement('div');
      el.className = 'divider';
      el.textContent = it.text;
      insertBeforeTail(el);
      break;
    }
    case 'summary': {
      closeTurn();
      const el = document.createElement('details');
      el.className = 'summary';
      el.innerHTML = '<summary>Summary of the earlier conversation</summary>';
      el.appendChild(md(it.text));
      insertBeforeTail(el);
      break;
    }
    case 'note': {
      const el = document.createElement('div');
      el.className = 'note' + (it.level === 'error' ? ' error' : '');
      el.textContent = it.text;
      ensureTurn().appendChild(el);
      break;
    }
  }
  void thread;
}

function renderAll() {
  resetRender();
  const thread = $('#thread');
  const tail = document.createElement('div');
  tail.className = 'tail';
  thread.appendChild(tail);
  if (state.start > 0) {
    const b = document.createElement('button');
    b.className = 'ghost-btn load-earlier';
    b.type = 'button';
    b.textContent = `Load earlier messages (${state.start})`;
    b.onclick = loadEarlier;
    thread.prepend(b);
  }
  for (const it of state.items) renderItem(it);
  if (!state.items.length) {
    const e = document.createElement('div');
    e.className = 'empty-thread';
    e.textContent = 'No messages yet.';
    insertBeforeTail(e);
  }
  // keep the most recent work group open
  const groups = thread.querySelectorAll('.steps');
  if (groups.length && isBusy()) groups[groups.length - 1].classList.add('open');
  renderWorking();
}

function renderWorking() {
  const tail = $('#thread > .tail');
  if (!tail) return;
  let draft = $('.draft', tail);
  if (state.draft) {
    if (!draft) {
      draft = document.createElement('div');
      draft.className = 'turn draft';
      tail.prepend(draft);
    }
    const m = md(state.draft);
    const last = m.lastElementChild || m;
    last.classList.add('cursor');
    draft.replaceChildren(m);
  } else if (draft) draft.remove();

  let w = $('.working', tail);
  if (isBusy()) {
    if (!w) {
      w = document.createElement('div');
      w.className = 'working';
      w.innerHTML = `<span class="spark mid spin">${SPARK}</span><span class="wl"></span>`;
      tail.appendChild(w);
    }
    $('.wl', w).textContent = state.activity || (state.hostStatus ? 'Working…' : 'Working in terminal…');
  } else if (w) w.remove();
}

const scroller = $('#scroller');
const nearBottom = () => scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 140;
const toBottom = () => { scroller.scrollTop = scroller.scrollHeight; };

function appendItems(from, items) {
  const end = state.start + state.items.length;
  if (from > end) { loadSession(state.current, true); return; }
  const fresh = items.slice(end - from);
  if (!fresh.length) return;
  const stick = nearBottom();
  if (!state.items.length) $('#thread .empty-thread')?.remove();
  state.items.push(...fresh);
  for (const it of fresh) {
    renderItem(it);
    if (it.kind === 'user') document.querySelectorAll('.msg.user.optimistic').forEach(e => e.remove());
    if (it.kind === 'text') state.draft = '';
  }
  if (isBusy() && R.group) R.group.classList.add('open');
  renderWorking();
  if (stick) toBottom();
}

async function loadEarlier() {
  const prevH = scroller.scrollHeight;
  const data = await api(`/sessions/${state.current}/items?before=${state.start}`);
  state.items = data.items.concat(state.items);
  state.start = data.start;
  renderAll();
  scroller.scrollTop = scroller.scrollHeight - prevH;
}

// ------------------------------------------------------------------ live events

function handleEvent(type, d) {
  if (type === 'sessions') {
    state.sessions = d;
    renderSidebar();
    if (state.current) {
      const s = currentSession();
      if (s && s.hosted && state.hostStatus !== s.hosted.status) state.hostStatus = s.hosted.status;
      if (s && !s.hosted && state.hostStatus && state.hostStatus !== 'exited') state.hostStatus = null;
      renderChrome();
    }
    return;
  }
  if (d.sid && d.sid !== state.current) return;
  if (type === 'items') appendItems(d.from, d.items);
  else if (type === 'host') onHost(d);
}

function connect(sessionId) {
  if (state.es) { state.es.close(); state.es = null; }
  if (PANE) { toWindow({ hub: 'sub', id: sessionId || null }); return; }
  if (split.active) return; // the split connection serves the panes
  const es = new EventSource(`/api/events?token=${TOKEN}${sessionId ? `&session=${sessionId}` : ''}`);
  state.es = es;
  for (const type of ['sessions', 'items', 'host']) {
    es.addEventListener(type, e => { if (es === state.es) handleEvent(type, JSON.parse(e.data)); });
  }
}

// System notification when a reply finishes while the window isn't in front.
function notifyDone(evt) {
  if (!('Notification' in window) || (PANE ? window.parent.document.hasFocus() : document.hasFocus())) return;
  const s = currentSession();
  const show = () => {
    const n = new Notification(s ? s.title : 'Claude Hub', { body: evt.isError ? 'Claude hit an error' : 'Claude finished replying', icon: '/favicon.svg', silent: false });
    n.onclick = () => { window.focus(); n.close(); };
  };
  if (Notification.permission === 'granted') show();
  else if (Notification.permission !== 'denied') Notification.requestPermission().then(p => { if (p === 'granted') show(); });
}

let draftTimer = null;
function onHost(evt) {
  switch (evt.t) {
    case 'status':
      state.hostStatus = evt.state;
      if (evt.state !== 'busy' && evt.state !== 'starting') state.activity = '';
      if (evt.state === 'exited') { state.perms.clear(); renderPerms(); }
      renderChrome();
      break;
    case 'activity':
      state.activity = { thinking: 'Thinking…', writing: 'Writing…', requesting: 'Working…' }[evt.what] || (evt.what === 'tool' ? `Using ${evt.name}…` : 'Working…');
      if (evt.what === 'tool' || evt.what === 'thinking') state.draft = '';
      renderWorking();
      break;
    case 'delta': {
      const stick = nearBottom();
      state.draft += evt.text;
      if (!draftTimer) draftTimer = requestAnimationFrame(() => { draftTimer = null; renderWorking(); if (stick) toBottom(); });
      break;
    }
    case 'perm':
      state.perms.set(evt.requestId, evt);
      renderPerms();
      break;
    case 'perm_done':
      state.perms.delete(evt.requestId);
      renderPerms();
      break;
    case 'result':
      if (evt.isError && evt.text) toast(evt.text, true);
      notifyDone(evt);
      // drop a leftover draft if the transcript never delivered it
      setTimeout(() => { if (state.draft && state.hostStatus !== 'busy') { state.draft = ''; renderWorking(); } }, 6000);
      break;
    case 'error':
      toast(evt.message, true);
      break;
    case 'notice':
      toast(evt.message);
      break;
    case 'moved':
      location.hash = `#/s/${evt.to}`;
      break;
  }
}

// ------------------------------------------------------------------ permission prompts

function permPreview(p) {
  const i = p.input || {};
  if (p.tool === 'Bash') return pre('$ ' + (i.command || ''));
  if (p.tool === 'Edit') return diffView(i.old_string, i.new_string);
  if (p.tool === 'Write') { const e = pre(i.content || ''); e.title = i.file_path; return e; }
  if (i.file_path) return pre(home(i.file_path));
  if (i.url) return pre(i.url);
  return pre(JSON.stringify(i, null, 2));
}

function renderPerms() {
  const area = $('#perm-area');
  area.innerHTML = '';
  for (const p of state.perms.values()) {
    const card = document.createElement('div');
    card.className = 'perm-card';
    const respond = async (behavior, updatedInput) => {
      card.style.opacity = '.5';
      try { await api(`/sessions/${state.current}/permission`, { body: { requestId: p.requestId, behavior, updatedInput } }); }
      catch (e) { toast(e.message, true); card.style.opacity = ''; }
    };

    if (p.tool === 'AskUserQuestion' && Array.isArray(p.input && p.input.questions)) {
      card.innerHTML = `<div class="perm-title"><span class="ico">${ICONS.sparkle}</span>Claude has a question</div>`;
      const answers = {};
      p.input.questions.forEach(q => {
        const blk = document.createElement('div');
        blk.className = 'q-block';
        blk.innerHTML = `<div class="q-head">${esc(q.question)}</div><div class="q-opts"></div>`;
        const chosen = new Set();
        const sync = () => { answers[q.question] = [...chosen].join(', '); };
        (q.options || []).forEach(o => {
          const b = document.createElement('button');
          b.type = 'button'; b.className = 'q-opt';
          b.innerHTML = `<span>${esc(o.label)}</span>${o.description ? `<small>${esc(o.description)}</small>` : ''}`;
          b.onclick = () => {
            if (q.multiSelect) { chosen.has(o.label) ? chosen.delete(o.label) : chosen.add(o.label); b.classList.toggle('sel'); }
            else { chosen.clear(); chosen.add(o.label); blk.querySelectorAll('.q-opt').forEach(x => x.classList.remove('sel')); b.classList.add('sel'); other.value = ''; }
            sync();
          };
          $('.q-opts', blk).appendChild(b);
        });
        const other = document.createElement('input');
        other.className = 'q-other'; other.placeholder = 'Other…';
        other.oninput = () => { if (other.value.trim()) { chosen.clear(); blk.querySelectorAll('.q-opt').forEach(x => x.classList.remove('sel')); answers[q.question] = other.value.trim(); } };
        blk.appendChild(other);
        card.appendChild(blk);
      });
      const act = document.createElement('div');
      act.className = 'perm-actions';
      act.innerHTML = '<button class="btn" data-a="deny">Skip</button><button class="btn primary" data-a="ok">Submit</button>';
      act.querySelector('[data-a=deny]').onclick = () => respond('deny');
      act.querySelector('[data-a=ok]').onclick = () => respond('allow', { ...p.input, answers });
      card.appendChild(act);
    } else if (p.tool === 'ExitPlanMode') {
      card.innerHTML = `<div class="perm-title"><span class="ico">${ICONS.list}</span>Ready to start on this plan?</div>`;
      const plan = md((p.input && p.input.plan) || '');
      plan.classList.add('plan-md');
      card.appendChild(plan);
      const act = document.createElement('div');
      act.className = 'perm-actions';
      act.innerHTML = '<button class="btn" data-a="deny">Keep planning</button><button class="btn primary" data-a="ok">Approve plan</button>';
      act.querySelector('[data-a=deny]').onclick = () => respond('deny');
      act.querySelector('[data-a=ok]').onclick = () => respond('allow');
      card.appendChild(act);
    } else {
      card.innerHTML = `<div class="perm-title"><span class="ico">${ICONS.shield}</span>Allow Claude to use ${esc(p.display || p.tool)}?</div>${p.description ? `<div class="perm-desc">${esc(p.description)}</div>` : ''}`;
      card.appendChild(permPreview(p));
      if (p.blockedPath) card.insertAdjacentHTML('beforeend', `<div class="perm-desc">Outside the working folder: ${esc(home(p.blockedPath))}</div>`);
      const act = document.createElement('div');
      act.className = 'perm-actions';
      act.innerHTML = `<button class="btn" data-a="deny">Deny</button>${p.suggestions && p.suggestions.length ? '<button class="btn" data-a="always">Always allow</button>' : ''}<button class="btn accent" data-a="allow">Allow once</button>`;
      act.querySelectorAll('button').forEach(b => { b.onclick = () => respond(b.dataset.a); });
      card.appendChild(act);
    }
    area.appendChild(card);
  }
}

// ------------------------------------------------------------------ navigation

async function loadSession(id, keepScroll) {
  const data = await api(`/sessions/${id}/items`);
  if (state.current !== id) return;
  state.tempEnded = !!data.gone && !currentSession();
  if (state.tempEnded) renderChrome();
  state.items = data.items;
  state.start = data.start;
  renderAll();
  if (!keepScroll) requestAnimationFrame(toBottom);
}

async function openSession(id) {
  const changed = state.current !== id;
  state.current = id;
  if (changed) {
    loadQuick();
    clearQuotes();
    state.tempEnded = false;
    state.focusGroupFor = id;
    state.items = []; state.start = 0; state.draft = ''; state.activity = '';
    state.perms.clear(); renderPerms();
    const s = currentSession();
    state.hostStatus = s && s.hosted ? s.hosted.status : null;
    resetRender();
    const ps = (s && (s.hosted?.permissionMode || s.permissionMode)) || pref.get('perm', 'manual');
    setSelect('#perm-mode', ps);
    setSelect('#model', (s && s.hosted && s.hosted.model) || '');
    setSelect('#effort', (s && s.hosted && s.hosted.effort) || pref.get('effort', ''));
    connect(id);
  }
  renderChrome();
  renderSidebar();
  try { await loadSession(id); } catch (e) { toast(e.message, true); }
  closeSidebarOnMobile();
  $('#input').focus();
}

// Short model names saved before the picker listed every model
const MODEL_ALIASES = { opus: 'claude-opus-5-5', sonnet: 'claude-sonnet-5-5', haiku: 'claude-haiku-4-5', fable: 'claude-fable-5-1' };

function setSelect(sel, v) {
  if (sel === '#model' && MODEL_ALIASES[v]) v = MODEL_ALIASES[v];
  const el = $(sel);
  if ([...el.options].some(o => o.value === v)) el.value = v;
}

function showNew() {
  state.current = null;
  loadQuick();
  state.items = []; state.draft = ''; state.hostStatus = null; state.perms.clear();
  renderPerms();
  resetRender();
  connect(null);
  state.temporary = false;
  state.tempEnded = false;
  setSelect('#perm-mode', pref.get('perm', 'manual'));
  setSelect('#model', pref.get('model', ''));
  setSelect('#effort', pref.get('effort', ''));
  renderChrome();
  renderSidebar();
  closeSidebarOnMobile();
  $('#input').focus();
}

function route() {
  if (split.active) { paneGo(split.focus, location.hash.startsWith('#/s/') ? location.hash : '#/new'); return; }
  const m = location.hash.match(/^#\/s\/([\w-]+)/);
  if (m) openSession(m[1]); else showNew();
}
window.addEventListener('hashchange', route);

// ------------------------------------------------------------------ composer

const input = $('#input');
function autosize() { input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, window.innerHeight * 0.4) + 'px'; }
input.addEventListener('input', () => { autosize(); updateSend(); });
input.addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('#composer').requestSubmit(); }
});

function chooseMode() {
  const dlg = $('#choice');
  return new Promise(resolve => {
    dlg.querySelectorAll('button[data-mode]').forEach(b => { b.onclick = () => { dlg.close(); resolve(b.dataset.mode || null); }; });
    dlg.onclose = () => resolve(null);
    dlg.showModal();
  });
}

const ATTACH_RE = /^\[Attached file: (.+)\]$/gm;
const IMG_EXT = /\.(png|jpe?g|gif|webp|svg)$/i;
const fileUrl = p => `/api/upload-file?token=${TOKEN}&path=${encodeURIComponent(p)}`;
const fmtSize = n => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1048576).toFixed(1)} MB`);
const FILE_ICON = '<svg viewBox="0 0 16 16" width="16" height="16"><path d="M4 1.8h5l3 3v9.4H4z M9 1.8v3h3" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/></svg>';

// A user message bubble; "[Attached file: …]" lines become file chips / image thumbnails.
// Lines starting with "> " (from the Quote button) show as a quote block; the rest as plain text.
function renderQuotedText(el, text) {
  el.textContent = '';
  const lines = String(text).split('\n');
  let i = 0;
  while (i < lines.length) {
    const isQuote = /^>\s?/.test(lines[i]);
    const chunk = [];
    while (i < lines.length && /^>\s?/.test(lines[i]) === isQuote) chunk.push(isQuote ? lines[i].replace(/^>\s?/, '') : lines[i]), i++;
    if (isQuote) {
      const q = document.createElement('blockquote');
      q.className = 'user-quote';
      q.textContent = chunk.join('\n');
      el.appendChild(q);
    } else {
      const t = chunk.join('\n').replace(/^\n+|\n+$/g, '');
      if (t) el.appendChild(document.createTextNode(t));
    }
  }
}

function userBubble(text) {
  const files = [...String(text).matchAll(ATTACH_RE)].map(m => m[1]);
  const body = String(text).replace(ATTACH_RE, '').trim();
  const el = document.createElement('div');
  el.className = 'msg user';
  el.innerHTML = '<div class="user-bubble"><span class="avatar">D</span><div class="user-col"><div class="user-files"></div><div class="user-text"></div></div></div>';
  renderQuotedText($('.user-text', el), body);
  if (!body) $('.user-text', el).hidden = true;
  const box = $('.user-files', el);
  for (const p of files) {
    const name = p.split('/').pop();
    if (IMG_EXT.test(p) && p.includes('/claude-hub/uploads/')) {
      box.insertAdjacentHTML('beforeend', `<button type="button" class="file-thumb" data-path="${esc(p)}" title="Open ${esc(name)}"><img src="${fileUrl(p)}" alt="${esc(name)}" loading="lazy"></button>`);
    } else {
      box.insertAdjacentHTML('beforeend', `<button type="button" class="file-chip" data-path="${esc(p)}" title="Open ${esc(name)}">${FILE_ICON}<span>${esc(name)}</span></button>`);
    }
  }
  if (!files.length) box.remove();
  return el;
}

// Ask what to do when a chat's folder no longer exists. Resolves 'nearest', a folder path,
// 'delete', or null (cancelled). `error` re-opens it with a message after a bad path.
function chooseFolder(missing, nearest, error) {
  const dlg = $('#folder-gone');
  $('.fg-path', dlg).textContent = home(missing);
  $('.fg-nearest', dlg).textContent = home(nearest);
  $('#fg-dirs').innerHTML = state.dirs.map(d => `<option value="${esc(home(d))}">`).join('');
  const inp = $('.fg-input', dlg);
  const err = $('.fg-err', dlg);
  err.hidden = !error;
  err.textContent = error || '';
  return new Promise(resolve => {
    let result = null;
    const done = v => { result = v; dlg.close(); };
    dlg.querySelectorAll('[data-act]').forEach(b => {
      b.onclick = () => {
        const act = b.dataset.act;
        if (act === 'path') {
          if (!inp.value.trim()) { err.hidden = false; err.textContent = 'Type or pick a folder'; inp.focus(); return; }
          done(inp.value.trim());
        } else done(act || null);
      };
    });
    inp.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); dlg.querySelector('[data-act="path"]').click(); } };
    dlg.onclose = () => resolve(result);
    dlg.showModal();
    if (error) inp.select();
  });
}

function optimisticUser(text) {
  const el = userBubble(text);
  el.classList.add('optimistic');
  el.appendChild(userMeta(new Date().toISOString()));
  $('#thread .empty-thread')?.remove();
  closeTurn();
  insertBeforeTail(el);
  toBottom();
}

$('#composer').addEventListener('submit', async e => {
  e.preventDefault();
  const quickText = state.quickText; // set when a quick-message bubble was clicked
  state.quickText = null;
  if (quickText == null && state.attachments.some(a => a.uploading)) { toast('Wait for the files to finish uploading'); return; }
  const files = quickText != null ? [] : state.attachments.filter(a => a.path);
  const typed = quickText != null ? quickText : input.value.trim();
  const quotes = quickText != null ? [] : state.quotes.slice();
  // quotes go first as "> " blocks (shown as quote blocks in the sent message), then the reply
  let text = [...quotes.map(q => q.split('\n').map(l => `> ${l}`).join('\n')), typed].filter(Boolean).join('\n\n');
  if (files.length) text = (text || 'Please look at the attached file' + (files.length > 1 ? 's.' : '.')) + '\n\n' + files.map(a => `[Attached file: ${a.path}]`).join('\n');
  const permissionMode = $('#perm-mode').value;
  const model = $('#model').value;
  const effort = $('#effort').value;
  if (!text) {
    if (state.current && (state.hostStatus === 'busy' || state.hostStatus === 'starting')) {
      try { await api(`/sessions/${state.current}/interrupt`, { body: {} }); state.activity = 'Stopping…'; renderWorking(); } catch (err) { toast(err.message, true); }
    }
    return;
  }
  if (!state.current) {
    const cwd = $('#cwd-input').value.trim() || $('#cwd-input').placeholder;
    try {
      const r = await api('/new', { body: { cwd, text, permissionMode, model, effort, temporary: state.temporary } });
      pref.set('cwd', r.cwd || cwd);
      if (r.created) toast(`Created folder ${home(r.cwd)}`);
      if (quickText == null) { input.value = ''; clearAttachments(); clearQuotes(); autosize(); updateSend(); }
      // the New chat screen's bubbles carry over to the chat it starts
      if (quickBubbles.length) api(`/quick/${r.id}`, { method: 'PUT', body: { items: quickBubbles } }).catch(() => {});
      location.hash = `#/s/${r.id}`;
      // placeholder until the real message arrives, unless the chat already loaded it (temporary chats)
      setTimeout(() => { if (!state.items.some(it => it.kind === 'user')) optimisticUser(text); }, 50);
    } catch (err) { toast(err.message, true); }
    return;
  }
  const id = state.current;
  const send = async (mode, folder) => api(`/sessions/${id}/send`, { body: { text, mode, permissionMode, model, effort, folder } });
  const keptFiles = state.attachments.slice();
  if (quickText == null) { input.value = ''; clearAttachments(); clearQuotes(); autosize(); }
  optimisticUser(text);
  state.hostStatus = state.hostStatus === 'idle' ? 'busy' : state.hostStatus || 'starting';
  renderChrome();
  const restore = () => {
    document.querySelectorAll('.msg.user.optimistic').forEach(x => x.remove());
    if (quickText == null) { input.value = typed; state.attachments = keptFiles; renderAttachments(); state.quotes = quotes; renderQuotes(); autosize(); }
    state.hostStatus = null; renderChrome();
  };
  try {
    let r, mode, folder, missing;
    for (;;) {
      try { r = await send(mode, folder); break; }
      catch (err) {
        const d = err.data || {};
        if (d.needsChoice && !mode) {
          mode = await chooseMode();
          if (!mode) return restore();
          if (mode === 'takeover') toast('Closing the terminal session…');
          continue;
        }
        if (d.missingFolder || d.badFolder) {
          if (d.missingFolder) missing = d;
          const pick = await chooseFolder(missing.missingFolder, missing.nearest, d.badFolder ? err.message : null);
          if (!pick) return restore();
          if (pick === 'delete') { restore(); await deleteChat(id); return; }
          folder = pick;
          continue;
        }
        throw err;
      }
    }
    if (r.id && r.id !== id) location.hash = `#/s/${r.id}`;
  } catch (err) {
    toast(err.message, true);
    document.querySelectorAll('.msg.user.optimistic').forEach(x => x.remove());
    input.value = text.replace(ATTACH_RE, '').trim(); state.attachments = keptFiles; renderAttachments(); autosize();
    state.hostStatus = null; renderChrome();
  }
  updateSend();
});

$('#perm-mode').addEventListener('change', async e => {
  pref.set('perm', e.target.value);
  if (state.current && state.hostStatus && state.hostStatus !== 'exited') {
    try { await api(`/sessions/${state.current}/settings`, { body: { permissionMode: e.target.value } }); toast('Permission mode updated'); } catch (err) { toast(err.message, true); }
  }
});
$('#effort').addEventListener('change', e => {
  pref.set('effort', e.target.value);
  // effort is fixed when claude starts: a running chat restarts with it before the next message
  const s = currentSession();
  if (state.current && s && s.hosted && !s.hosted.temporary && state.hostStatus && state.hostStatus !== 'exited') toast('Effort applies from your next message');
});
$('#model').addEventListener('change', async e => {
  pref.set('model', e.target.value);
  if (state.current && state.hostStatus && state.hostStatus !== 'exited') {
    try { await api(`/sessions/${state.current}/settings`, { body: { model: e.target.value } }); toast('Model updated'); } catch (err) { toast(err.message, true); }
  }
});

// ------------------------------------------------------------------ header actions, sidebar, theme

$('#cwd-chip').onclick = () => { const s = currentSession(); if (s && s.cwd) copy(s.cwd, 'Path copied'); };
$('#open-folder-btn').onclick = async () => {
  if (!state.current) return;
  try { const r = await api(`/sessions/${state.current}/open-folder`, { body: {} }); toast(`Opened ${home(r.dir)}`); }
  catch (e) { toast(e.message, true); }
};
$('#resume-btn').onclick = () => {
  const s = currentSession();
  if (s) copy(`cd ${JSON.stringify(s.cwd || '.')} && claude --resume ${s.id}`, 'Resume command copied');
};
$('#release-btn').onclick = async () => {
  try { await api(`/sessions/${state.current}/release`, { body: {} }); toast('Disconnected — the conversation is saved'); } catch (e) { toast(e.message, true); }
};

const app = $('#app');
if (pref.get('sb', 'open') === 'closed' || window.innerWidth <= 820) app.classList.add('sb-hidden');
$('#sb-close').onclick = () => { app.classList.add('sb-hidden'); pref.set('sb', 'closed'); };
$('#sb-open').onclick = () => { app.classList.remove('sb-hidden'); pref.set('sb', 'open'); };
$('#scrim').onclick = () => app.classList.add('sb-hidden');
function closeSidebarOnMobile() { if (window.innerWidth <= 820) app.classList.add('sb-hidden'); }

$('#theme-btn').onclick = () => {
  const root = document.documentElement;
  const dark = root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  root.dataset.theme = dark ? 'light' : 'dark';
  pref.set('theme', root.dataset.theme);
  toPanes({ hub: 'theme', theme: root.dataset.theme });
};

document.addEventListener('keydown', e => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); app.classList.remove('sb-hidden'); $('#search').focus(); }
  if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'o') { e.preventDefault(); location.hash = '#/new'; }
});

// Typing anywhere goes to the message box: no need to click it first.
const isEditable = el => !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
document.addEventListener('keydown', e => {
  if (e.defaultPrevented || e.isComposing) return;
  const t = document.activeElement;
  if (isEditable(t) || document.querySelector('dialog[open], .dd-menu')) return;
  const paste = (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'v';
  const printable = e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey;
  if (!paste && !printable) return;
  if (e.key === ' ' && t && t.closest && t.closest('button, a, summary, [role="button"]')) return; // Space presses buttons
  if (split.active) {
    // the window (sidebar) has focus: send the keys to the focused pane's message box
    const p = split.panes[split.focus];
    const box = p && p.frame.contentDocument && p.frame.contentDocument.querySelector('#input');
    if (!box) return;
    p.frame.focus();
    box.focus();
    if (printable) {
      e.preventDefault();
      box.setRangeText(e.key, box.selectionStart, box.selectionEnd, 'end');
      box.dispatchEvent(new Event('input', { bubbles: true }));
    }
    return;
  }
  $('#input').focus(); // the key itself then lands in the box
});

setInterval(() => { if (!$('#search').matches(':focus')) renderSidebar(); }, 60000);

// ------------------------------------------------------------------ rename / delete chats

const ICON_SPLIT = '<svg viewBox="0 0 16 16" width="15" height="15"><rect x="2" y="2.8" width="12" height="10.4" rx="1.6" fill="none" stroke="currentColor" stroke-width="1.25"/><path d="M8 2.8v10.4" stroke="currentColor" stroke-width="1.25"/></svg>';
const ICON_PIN = '<svg viewBox="0 0 16 16" width="15" height="15"><path d="M10.2 2.2l3.6 3.6-2.3 1.1-2.6 2.6.4 2.9-1.2 1.2-2.6-2.6L2.8 13.7M5.5 8.4L3 5.9l1.2-1.2 2.9.4 2.6-2.6z" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round" stroke-linecap="round"/></svg>';
const ICON_PEN = '<svg viewBox="0 0 16 16" width="15" height="15"><path d="M10.5 2.5l3 3L6 13H3v-3z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>';
const ICON_TRASH = '<svg viewBox="0 0 20 20" width="15" height="15"><path d="M4.5 6h11M8 6V4.5h4V6M6 6l.7 10h6.6L14 6" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';

function chatMenu(anchor, id) {
  anchor.classList.add('open');
  Dropdown.open({
    anchor, align: 'end',
    items: [
      { value: 'split', label: 'Open side by side', icon: ICON_SPLIT },
      { value: 'pin', label: state.sessions.find(x => x.id === id)?.pinned ? 'Unpin' : 'Pin', icon: ICON_PIN },
      { value: 'rename', label: 'Rename', icon: ICON_PEN },
      { value: 'delete', label: 'Delete', icon: ICON_TRASH, danger: true },
    ],
    onPick: v => (v === 'split' ? openSideBySide(id) : v === 'pin' ? togglePin(id) : v === 'rename' ? renameInSidebar(id) : deleteChat(id)),
    onClose: () => anchor.classList.remove('open'),
  });
}

async function togglePin(id) {
  const s = state.sessions.find(x => x.id === id);
  if (!s) return;
  const on = !s.pinned;
  s.pinned = on ? Date.now() : 0; // show it right away; the server broadcast confirms the order
  renderSidebar();
  try { await api(`/sessions/${id}/pin`, { body: { pinned: on } }); toast(on ? 'Pinned' : 'Unpinned'); }
  catch (e) { toast(e.message, true); }
}

// Inline text box in place of `el`; resolves with the new text, or null if cancelled.
function inlineEdit(el, value, cls) {
  return new Promise(resolve => {
    const input = document.createElement('input');
    input.className = 'inline-edit ' + (cls || '');
    input.value = value;
    input.setAttribute('aria-label', 'Chat name');
    el.replaceWith(input);
    input.focus();
    input.select();
    let done = false;
    const finish = v => { if (done) return; done = true; input.replaceWith(el); resolve(v); };
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); finish(input.value.trim()); }
      if (e.key === 'Escape') { e.preventDefault(); finish(null); }
    });
    input.addEventListener('blur', () => finish(input.value.trim()));
  });
}

async function renameChat(id, title) {
  const s = state.sessions.find(x => x.id === id);
  if (!title || !s || title === s.title) return;
  s.title = title; // show it right away; the server broadcast confirms
  try { await api(`/sessions/${id}/rename`, { body: { title } }); }
  catch (e) { toast(e.message, true); }
}

async function renameInSidebar(id) {
  const li = document.querySelector(`#nav .sess-li[data-id="${id}"]`);
  const s = state.sessions.find(x => x.id === id);
  if (!li || !s) return;
  state.renaming = id;
  const v = await inlineEdit(li.querySelector('.sess'), s.title, 'in-sidebar');
  state.renaming = null;
  await renameChat(id, v);
  state.sidebarStale = false;
  renderSidebar();
  if (id === state.current) renderChrome();
}

$('#title').addEventListener('click', async () => {
  const s = currentSession();
  if (!s || state.renaming) return;
  state.renaming = s.id;
  const v = await inlineEdit($('#title'), s.title, 'in-title');
  state.renaming = null;
  await renameChat(s.id, v);
  renderSidebar();
  renderChrome();
});

function confirmBox({ title, body, ok, danger }) {
  const dlg = $('#confirm');
  $('h3', dlg).textContent = title;
  $('p', dlg).textContent = body;
  const yes = $('[data-ok]', dlg);
  yes.textContent = ok;
  yes.className = 'btn ' + (danger ? 'danger' : 'accent');
  return new Promise(resolve => {
    yes.onclick = () => { dlg.close(); resolve(true); };
    $('[data-cancel]', dlg).onclick = () => dlg.close();
    dlg.onclose = () => resolve(false);
    dlg.showModal();
    yes.focus();
  });
}

async function deleteChat(id) {
  const s = state.sessions.find(x => x.id === id);
  if (!s) return;
  if (s.terminal) { toast('This chat is open in a terminal. Close it there first.', true); return; }
  const ok = await confirmBox({
    title: 'Delete chat?',
    body: s.hosted && s.hosted.temporary
      ? `"${s.title}" is a temporary chat. It will end and can't be recovered.`
      : `"${s.title}" will be moved to your Trash.${s.hosted ? ' It is running here and will be stopped.' : ''}`,
    ok: 'Delete', danger: true,
  });
  if (!ok) return;
  try {
    const r = await api(`/sessions/${id}/delete`, { body: {} });
    state.sessions = state.sessions.filter(x => x.id !== id);
    renderSidebar();
    if (state.current === id) location.hash = '#/new';
    toast(r.trashed ? 'Moved to Trash' : s.hosted && s.hosted.temporary ? 'Temporary chat ended' : 'Chat deleted');
  } catch (e) { toast(e.message, true); }
}

$('#nav').addEventListener('click', e => {
  const more = e.target.closest('.sess-more');
  if (!more) return;
  e.preventDefault();
  chatMenu(more, more.closest('.sess-li').dataset.id);
});

// right-click a chat for the same menu
$('#nav').addEventListener('contextmenu', e => {
  const li = e.target.closest('.sess-li');
  if (!li) return;
  e.preventDefault();
  chatMenu(li.querySelector('.sess-more'), li.dataset.id);
});

// ------------------------------------------------------------------ temporary chat toggle

$('#temp-btn').onclick = () => {
  state.temporary = !state.temporary;
  renderChrome();
  $('#input').focus();
};

// ------------------------------------------------------------------ file attachments

function renderAttachments() {
  const tray = $('#attach-tray');
  tray.hidden = !state.attachments.length;
  tray.innerHTML = '';
  for (const a of state.attachments) {
    const el = document.createElement('div');
    el.className = 'att' + (a.uploading ? ' uploading' : '') + (a.error ? ' failed' : '');
    el.title = a.error || a.path || a.name;
    el.innerHTML = (a.preview ? `<img src="${a.preview}" alt="">` : `<span class="att-ico">${FILE_ICON}</span>`) +
      `<span class="att-meta"><span class="att-name">${esc(a.name)}</span><span class="att-sub">${a.error ? esc(a.error) : a.uploading ? 'Uploading…' : fmtSize(a.size)}</span></span>` +
      '<button type="button" class="att-x" aria-label="Remove">✕</button>';
    el.addEventListener('click', e => { if (!e.target.closest('.att-x') && (a.path || a.preview)) openViewer(a.path, a.name, a.preview); });
    $('.att-x', el).onclick = () => {
      state.attachments = state.attachments.filter(x => x !== a);
      if (a.preview) URL.revokeObjectURL(a.preview);
      renderAttachments();
    };
    tray.appendChild(el);
  }
  updateSend();
}

function clearAttachments() {
  for (const a of state.attachments) if (a.preview) URL.revokeObjectURL(a.preview);
  state.attachments = [];
  renderAttachments();
}

async function addFiles(fileList) {
  for (const f of [...fileList]) {
    if (f.size > 100 * 1024 * 1024) { toast(`${f.name} is larger than 100 MB`, true); continue; }
    const a = { name: f.name || 'pasted-file', size: f.size, uploading: true, preview: f.type.startsWith('image/') ? URL.createObjectURL(f) : null };
    state.attachments.push(a);
    renderAttachments();
    try {
      const r = await fetch(`/api/upload?name=${encodeURIComponent(a.name)}`, { method: 'POST', headers: { 'x-hub-token': TOKEN, 'content-type': 'application/octet-stream' }, body: f });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || `Upload failed (${r.status})`);
      a.path = d.path;
    } catch (e) {
      a.error = e.message;
    }
    a.uploading = false;
    renderAttachments();
  }
}

$('#attach-btn').onclick = () => $('#file-input').click();
$('#file-input').onchange = e => { addFiles(e.target.files); e.target.value = ''; };
input.addEventListener('paste', e => {
  const files = e.clipboardData && e.clipboardData.files;
  if (files && files.length) { e.preventDefault(); addFiles(files); }
});

// drag & drop anywhere over the chat area
let dragDepth = 0;
const hasFiles = e => e.dataTransfer && [...e.dataTransfer.types].includes('Files');
$('#main').addEventListener('dragenter', e => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth++; $('#drop-overlay').hidden = false; });
$('#main').addEventListener('dragover', e => { if (hasFiles(e)) e.preventDefault(); });
$('#main').addEventListener('dragleave', () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) $('#drop-overlay').hidden = true; });
$('#main').addEventListener('drop', e => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth = 0;
  $('#drop-overlay').hidden = true;
  addFiles(e.dataTransfer.files);
  input.focus();
});

// ------------------------------------------------------------------ settings

function openSettings() {
  const dlg = $('#settings-dialog');
  const sync = () => dlg.querySelectorAll('.seg-opt').forEach(b => {
    const on = b.dataset.usage === usageMode();
    b.classList.toggle('sel', on);
    b.setAttribute('aria-checked', String(on));
  });
  dlg.querySelectorAll('.seg-opt').forEach(b => {
    b.onclick = () => { pref.set('usage', b.dataset.usage); sync(); rerenderUsage(); toPanes({ hub: 'usage' }); };
  });
  sync();
  dlg.showModal();
}
$('#settings-btn').onclick = openSettings;
$('#settings-close').onclick = () => $('#settings-dialog').close();
$('#settings-dialog').addEventListener('click', e => { if (e.target === e.currentTarget) e.currentTarget.close(); });

// ------------------------------------------------------------------ split view

const toWindow = msg => { try { window.parent.postMessage(msg, location.origin); } catch { /* not in a pane */ } };
function toPane(p, msg) { try { p.frame.contentWindow.postMessage(msg, location.origin); } catch { /* still loading */ } }
function toPanes(msg) { for (const p of split.panes) toPane(p, msg); }

function splitSave() {
  pref.set('split', split.active ? JSON.stringify({ ids: split.panes.map(p => p.id), focus: split.focus }) : '');
}

function makePane(id) {
  const el = document.createElement('div');
  el.className = 'pane';
  const frame = document.createElement('iframe');
  frame.title = 'Chat';
  frame.src = `/?pane=1${id ? `#/s/${id}` : '#/new'}`;
  el.appendChild(frame);
  $('#panes').appendChild(el);
  return { el, frame, id: id || null };
}

function setFocus(i) {
  setTimeout(sendPresence, 0);
  split.focus = Math.max(0, Math.min(i, split.panes.length - 1));
  split.panes.forEach((p, j) => { p.el.classList.toggle('focused', j === split.focus); toPane(p, { hub: 'focused', on: j === split.focus }); });
  renderSidebar();
  splitSave();
}

// One live connection for every chat shown in a pane; reconnects when the set changes.
function resubscribe(force) {
  clearTimeout(split.timer);
  split.timer = setTimeout(() => {
    const ids = [...new Set(split.panes.map(p => p.id).filter(Boolean))];
    const key = ids.join(',');
    if (!force && split.es && split.es.key === key) return;
    if (split.es) split.es.close();
    split.es = null;
    if (!split.active) return;
    const es = new EventSource(`/api/events?token=${TOKEN}${ids.map(id => `&session=${id}`).join('')}`);
    es.key = key;
    split.es = es;
    for (const type of ['sessions', 'items', 'host']) {
      es.addEventListener(type, e => {
        if (es !== split.es) return;
        const d = JSON.parse(e.data);
        if (type === 'sessions') { state.sessions = d; renderSidebar(); toPanes({ hub: 'evt', type, data: d }); return; }
        for (const p of split.panes) if (p.id && p.id === d.sid) toPane(p, { hub: 'evt', type, data: d });
      });
    }
  }, 120);
}

function enterSplit(ids, focus) {
  if (state.es) { state.es.close(); state.es = null; }
  split.active = true;
  document.body.classList.add('split');
  for (const id of ids) split.panes.push(makePane(id));
  setFocus(focus == null ? split.panes.length - 1 : focus);
  resubscribe(true);
}

function exitSplit(keepId) {
  split.active = false;
  clearTimeout(split.timer);
  if (split.es) { split.es.close(); split.es = null; }
  for (const p of split.panes) p.el.remove();
  split.panes = [];
  document.body.classList.remove('split');
  splitSave();
  state.current = '\u0000'; // force the normal view to reload and reconnect
  const hash = keepId ? `#/s/${keepId}` : '#/new';
  if (location.hash !== hash) location.hash = hash; else route();
}

function openSideBySide(id) {
  if (!split.active) {
    const first = state.current && state.current !== id ? state.current : null;
    enterSplit(first || id === null ? [first, id] : [id, null]);
    return;
  }
  const at = id ? split.panes.findIndex(p => p.id === id) : -1;
  if (at >= 0) { setFocus(at); return; }
  if (split.panes.length >= MAX_PANES) { toast(`Up to ${MAX_PANES} chats side by side. Close one first.`, true); return; }
  split.panes.push(makePane(id));
  setFocus(split.panes.length - 1);
  resubscribe();
}

function closePane(i) {
  const [p] = split.panes.splice(i, 1);
  if (!p) return;
  p.el.remove();
  if (split.panes.length === 1) { exitSplit(split.panes[0].id); return; }
  setFocus(Math.min(split.focus >= i ? split.focus - 1 : split.focus, split.panes.length - 1));
  resubscribe();
}

function paneGo(i, hash, cwd) {
  const p = split.panes[i];
  if (p) toPane(p, { hub: 'go', hash, cwd });
}

if (PANE) {
  // Messages from the window: forwarded live events, navigation, focus, theme/settings changes.
  window.addEventListener('message', e => {
    const m = e.data;
    if (e.origin !== location.origin || !m || !m.hub) return;
    if (m.hub === 'evt') handleEvent(m.type, m.data);
    else if (m.hub === 'go') {
      if (m.cwd) $('#cwd-input').value = m.cwd;
      if (location.hash !== m.hash) location.hash = m.hash; else route();
    } else if (m.hub === 'focused') document.documentElement.classList.toggle('pane-focused', !!m.on);
    else if (m.hub === 'theme') document.documentElement.dataset.theme = m.theme;
    else if (m.hub === 'usage') rerenderUsage();
  });
  const focusMe = () => toWindow({ hub: 'focus' });
  document.addEventListener('pointerdown', focusMe, true);
  document.addEventListener('focusin', focusMe);
  $('#pane-close').onclick = () => toWindow({ hub: 'close' });
} else {
  window.addEventListener('message', e => {
    const m = e.data;
    if (e.origin !== location.origin || !m || !m.hub) return;
    const i = split.panes.findIndex(p => p.frame.contentWindow === e.source);
    if (i < 0) return;
    const p = split.panes[i];
    if (m.hub === 'sub') {
      // a pane opened a chat (or a new chat got its id): follow it, and resend live state for it
      p.id = m.id;
      toPane(p, { hub: 'focused', on: i === split.focus });
      resubscribe(true);
      renderSidebar();
      splitSave();
    } else if (m.hub === 'focus') { if (split.focus !== i) setFocus(i); }
    else if (m.hub === 'close') closePane(i);
  });

  $('#split-btn').onclick = () => openSideBySide(null);

  // Sidebar: Ctrl/Cmd+click or middle-click opens a chat side by side; in split view a plain click
  // loads it into the focused pane.
  $('#nav').addEventListener('click', e => {
    const a = e.target.closest('a.sess');
    if (!a || e.target.closest('.sess-more')) return;
    const id = a.closest('.sess-li').dataset.id;
    if (e.ctrlKey || e.metaKey) { e.preventDefault(); openSideBySide(id); }
    else if (split.active) { e.preventDefault(); paneGo(split.focus, `#/s/${id}`); }
  }, true);
  $('#nav').addEventListener('auxclick', e => {
    const a = e.target.closest('a.sess');
    if (!a || e.button !== 1) return;
    e.preventDefault();
    openSideBySide(a.closest('.sess-li').dataset.id);
  });
  for (const link of document.querySelectorAll('a[href="#/new"]')) {
    link.addEventListener('click', e => { if (split.active) { e.preventDefault(); paneGo(split.focus, '#/new'); } }, true);
  }
  $('#chat-groups').addEventListener('click', e => {
    const add = e.target.closest('.g-new');
    if (add && split.active) { e.preventDefault(); e.stopImmediatePropagation(); paneGo(split.focus, '#/new', add.dataset.cwd); }
  }, true);
}

// ------------------------------------------------------------------ quick-message bubbles

// Each chat has its own bubbles; the New chat screen has a set ('_new') that new chats start with.
let quickBubbles = [];
let quickKey = null;
const EDIT_ICON = '<svg viewBox="0 0 16 16" width="12" height="12"><path d="M10.5 2.5l3 3L6 13H3v-3z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>';

async function loadQuick() {
  const key = state.current || '_new';
  quickKey = key;
  quickBubbles = [];
  renderQuick();
  try {
    const d = await api(`/quick/${key}`);
    if (quickKey === key) { quickBubbles = d.items; renderQuick(); }
  } catch { /* none */ }
}

function saveQuickBubbles() {
  const key = quickKey;
  api(`/quick/${key}`, { method: 'PUT', body: { items: quickBubbles } }).catch(e => toast(e.message, true));
  renderQuick();
}

function renderQuick() {
  const row = $('#quick-row');
  row.innerHTML = '';
  quickBubbles.forEach((text, i) => {
    const b = document.createElement('div');
    b.className = 'quick';
    b.innerHTML = `<button type="button" class="quick-send"></button><button type="button" class="quick-edit" title="Edit or delete" aria-label="Edit this quick message">${EDIT_ICON}</button>`;
    const send = $('.quick-send', b);
    send.textContent = text.replace(/\s+/g, ' ');
    send.title = `Send: ${text}`;
    send.onclick = () => sendQuick(text);
    $('.quick-edit', b).onclick = () => editQuick(i);
    b.addEventListener('contextmenu', e => { e.preventDefault(); editQuick(i); });
    row.appendChild(b);
  });
  const add = document.createElement('button');
  add.type = 'button';
  add.className = 'quick-add';
  add.title = 'Add a quick message for this chat';
  add.innerHTML = quickBubbles.length ? '+' : '+ Quick message';
  add.onclick = () => editQuick(-1);
  row.appendChild(add);
}

function sendQuick(text) {
  if (state.tempEnded) { toast('This temporary chat has ended', true); return; }
  state.quickText = text;
  $('#composer').requestSubmit();
}

function editQuick(i) {
  const dlg = $('#quick-dialog');
  const ta = $('.qd-text', dlg);
  ta.value = i >= 0 ? quickBubbles[i] : '';
  $('.qd-title', dlg).textContent = i >= 0 ? 'Edit quick message' : 'New quick message';
  $('.qd-delete', dlg).hidden = i < 0;
  $('.qd-save', dlg).onclick = () => {
    const v = ta.value.trim();
    if (!v) { ta.focus(); return; }
    if (i >= 0) quickBubbles[i] = v; else quickBubbles.push(v);
    saveQuickBubbles();
    dlg.close();
  };
  $('.qd-delete', dlg).onclick = () => { quickBubbles.splice(i, 1); saveQuickBubbles(); dlg.close(); };
  $('.qd-cancel', dlg).onclick = () => dlg.close();
  ta.onkeydown = e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); $('.qd-save', dlg).click(); } };
  dlg.showModal();
  ta.focus();
}

// ------------------------------------------------------------------ file viewer

// Attached files open inside the app (not in the browser): images, PDFs and text/code files.
const VIEW_IMG = /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i;
const VIEW_PDF = /\.pdf$/i;
const VIEW_TEXT = /\.(txt|md|markdown|csv|tsv|json|jsonl|log|ya?ml|toml|ini|xml|html?|css|js|mjs|cjs|ts|tsx|jsx|py|rb|go|rs|java|kt|c|h|cc|cpp|hpp|cs|php|sh|bash|zsh|sql|env|conf|cfg|srt|vtt)$/i;

async function openViewer(p, name, localUrl) {
  name = name || String(p).split('/').pop();
  const v = $('#viewer');
  $('.vw-name', v).textContent = name;
  $('.vw-path', v).textContent = p ? home(p) : '';
  $('.vw-copy', v).hidden = !p;
  $('.vw-copy', v).onclick = () => copy(p, 'Path copied');
  const body = $('.vw-body', v);
  body.innerHTML = '';
  const url = localUrl || (p ? localFileUrl(p) : '');
  $('.vw-open', v).hidden = $('.vw-reveal', v).hidden = !p;
  $('.vw-open', v).onclick = () => openPath(p, false);
  $('.vw-reveal', v).onclick = () => openPath(p, true);
  if (VIEW_IMG.test(name)) {
    body.innerHTML = `<img class="vw-img" alt="">`;
    $('.vw-img', body).src = url;
  } else if (VIEW_PDF.test(name) && url) {
    body.innerHTML = `<iframe class="vw-frame" title="${esc(name)}"></iframe>`;
    $('.vw-frame', body).src = url;
  } else if (VIEW_TEXT.test(name) && url) {
    body.innerHTML = '<pre class="vw-text">Loading…</pre>';
    try {
      const r = await fetch(url);
      if (!r.ok) throw new Error(r.status === 404 ? 'the file no longer exists' : `HTTP ${r.status}`);
      const text = await r.text();
      $('.vw-text', body).textContent = text.length > 2e6 ? text.slice(0, 2e6) + '\n\n… (file truncated in preview)' : text;
    } catch (e) { $('.vw-text', body).textContent = `Couldn't open the file: ${e.message}`; }
  } else {
    body.innerHTML = `<div class="vw-none">${FILE_ICON}<b></b><span>This kind of file can't be previewed here. Claude can still read it.</span></div>`;
    $('.vw-none b', body).textContent = name;
  }
  v.hidden = false;
  $('.vw-close', v).focus();
}

function closeViewer() {
  const v = $('#viewer');
  v.hidden = true;
  $('.vw-body', v).innerHTML = '';
}

$('#viewer').addEventListener('click', e => { if (e.target.id === 'viewer' || e.target.closest('.vw-close')) closeViewer(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#viewer').hidden) { e.preventDefault(); closeViewer(); } }, true);
$('#thread').addEventListener('click', e => {
  const f = e.target.closest('.file-thumb[data-path], .file-chip[data-path]');
  if (f) { e.preventDefault(); openViewer(f.dataset.path); }
});

// ------------------------------------------------------------------ resizable left panel

const SB_DEFAULT = 288, SB_MIN = 220, SB_MAX = 560;
function setSidebarWidth(w, save) {
  w = Math.round(Math.max(SB_MIN, Math.min(SB_MAX, Math.min(w, window.innerWidth - 360))));
  document.documentElement.style.setProperty('--sb-w', `${w}px`);
  if (save) pref.set('sbw', String(w));
}
setSidebarWidth(Number(pref.get('sbw', SB_DEFAULT)) || SB_DEFAULT);
{
  const handle = $('.sb-resizer');
  handle.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);
    document.body.classList.add('sb-resizing');
    const left = $('#sidebar').getBoundingClientRect().left;
    const move = ev => setSidebarWidth(ev.clientX - left, false);
    const up = ev => {
      handle.releasePointerCapture(e.pointerId);
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      document.body.classList.remove('sb-resizing');
      setSidebarWidth(ev.clientX - left, true);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
  });
  handle.addEventListener('dblclick', () => setSidebarWidth(SB_DEFAULT, true));
}

// ------------------------------------------------------------------ presence (for permission notifications)

// Tell the server which chats are on screen and whether this window has focus, so it only
// sends a desktop notification for a permission request you can't already see.
let presenceTimer = null;
function sendPresence() {
  if (PANE) return; // the window reports for its panes
  clearTimeout(presenceTimer);
  presenceTimer = setTimeout(() => {
    const chats = split.active ? split.panes.map(p => p.id).filter(Boolean) : (state.current ? [state.current] : []);
    api('/presence', { body: { focused: document.hasFocus() && !document.hidden, chats } }).catch(() => {});
  }, 150);
}
window.addEventListener('focus', sendPresence);
window.addEventListener('blur', sendPresence);
document.addEventListener('visibilitychange', sendPresence);
window.addEventListener('hashchange', sendPresence);
window.addEventListener('pagehide', () => {
  try { navigator.sendBeacon(`/api/presence?token=${TOKEN}`, new Blob([JSON.stringify({ focused: false, chats: [] })], { type: 'application/json' })); } catch { /* best effort */ }
});
setInterval(sendPresence, 60000);

// ------------------------------------------------------------------ quote selected text

// Select text anywhere in a chat and a "Quote" button appears; it puts the text into the
// message box as a "> " quote, keeping whatever was already typed.
const quoteBtn = document.createElement('button');
quoteBtn.type = 'button';
quoteBtn.id = 'quote-btn';
quoteBtn.hidden = true;
quoteBtn.innerHTML = '<svg viewBox="0 0 16 16" width="13" height="13"><path d="M3 4.5h4v4H5c0 1.5.7 2.3 2 2.6v1.4C4.3 12.2 3 10.5 3 8V4.5zM9 4.5h4v4h-2c0 1.5.7 2.3 2 2.6v1.4C10.3 12.2 9 10.5 9 8V4.5z" fill="currentColor"/></svg><span>Quote</span>';
document.body.appendChild(quoteBtn);

function selectedChatText() {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
  const range = sel.getRangeAt(0);
  const host = range.commonAncestorContainer.nodeType === 1 ? range.commonAncestorContainer : range.commonAncestorContainer.parentElement;
  if (!host || !host.closest('#thread') || host.closest('textarea, input')) return null;
  const text = sel.toString().replace(/\u00a0/g, ' ').trim();
  return text ? { text, rect: range.getBoundingClientRect() } : null;
}

function placeQuoteButton() {
  const s = selectedChatText();
  if (!s) { quoteBtn.hidden = true; return; }
  quoteBtn.hidden = false;
  const w = quoteBtn.offsetWidth, h = quoteBtn.offsetHeight;
  const top = s.rect.top - h - 8 < 56 ? s.rect.bottom + 8 : s.rect.top - h - 8;
  const left = Math.max(8, Math.min(window.innerWidth - w - 8, s.rect.left + s.rect.width / 2 - w / 2));
  quoteBtn.style.top = `${top}px`;
  quoteBtn.style.left = `${left}px`;
}

// Quoted text shows as cards above the message box (not inside it) and is sent with the message.
function quoteIntoComposer(text) {
  state.quotes.push(text.slice(0, 8000));
  renderQuotes();
  $('#input').focus();
}

function renderQuotes() {
  const tray = $('#quote-tray');
  tray.hidden = !state.quotes.length;
  tray.innerHTML = '';
  state.quotes.forEach((q, i) => {
    const card = document.createElement('div');
    card.className = 'quote-card';
    card.innerHTML = '<span class="qc-bar"></span><span class="qc-text"></span><button type="button" class="qc-x" aria-label="Remove quote">✕</button>';
    $('.qc-text', card).textContent = q.replace(/\s+/g, ' ');
    card.title = q;
    $('.qc-x', card).onclick = () => { state.quotes.splice(i, 1); renderQuotes(); };
    tray.appendChild(card);
  });
  updateSend();
}

function clearQuotes() { state.quotes = []; renderQuotes(); }

document.addEventListener('mouseup', () => setTimeout(placeQuoteButton, 0));
document.addEventListener('keyup', e => { if (e.shiftKey || e.key === 'Shift') placeQuoteButton(); });
document.addEventListener('selectionchange', () => { if (!selectedChatText()) quoteBtn.hidden = true; });
$('#scroller').addEventListener('scroll', () => { if (!quoteBtn.hidden) placeQuoteButton(); }, { passive: true });
quoteBtn.addEventListener('mousedown', e => e.preventDefault()); // keep the selection while clicking
quoteBtn.addEventListener('click', () => {
  const s = selectedChatText();
  if (!s) return;
  quoteIntoComposer(s.text);
  window.getSelection().removeAllRanges();
  quoteBtn.hidden = true;
});

// ------------------------------------------------------------------ clickable file paths in replies

// Paths Claude mentions (`~/x.csv`, /tmp/out.png, `scripts/run.py`) become links once the server
// confirms they exist; relative paths are looked up in the chat's folder. Files open in the
// viewer, folders in the file manager; Ctrl/Cmd+click opens a file with its default app.
const localFileUrl = p => `/api/local-file?token=${TOKEN}&path=${encodeURIComponent(p)}${state.current ? `&chat=${state.current}` : ''}`;
const CODE_PATH = /^(?:~\/|\.{1,2}\/|\/)?[\w@.+\-~%]+(?:\/[\w@.+\-~% ]*)*\/?$/;
const TEXT_PATH = /(^|[\s(\[“"'])((?:~\/|\/)[\w@.+\-~%/]*[\w@+\-~%/])/g;
const pathCache = new Map();   // chat|raw -> {path, kind} | null
const pathWaiting = new Map(); // raw -> [callback]
let pathTimer = null;

function looksLikePath(t) {
  if (t.length < 2 || t.length > 400 || t.includes('://') || /^\d+(\.\d+)*$/.test(t)) return false;
  return CODE_PATH.test(t) && (t.includes('/') || /\.[A-Za-z0-9]{1,8}$/.test(t));
}

function checkPath(raw, cb) {
  const key = `${state.current}|${raw}`;
  if (pathCache.has(key)) { const r = pathCache.get(key); if (r) cb(r); return; }
  if (!pathWaiting.has(raw)) pathWaiting.set(raw, []);
  pathWaiting.get(raw).push(cb);
  clearTimeout(pathTimer);
  pathTimer = setTimeout(flushPathChecks, 120);
}

async function flushPathChecks() {
  const chat = state.current;
  const batch = new Map(pathWaiting);
  pathWaiting.clear();
  try {
    const { results } = await api('/paths', { body: { chat, paths: [...batch.keys()] } });
    for (const [raw, cbs] of batch) {
      const r = results[raw] || null;
      pathCache.set(`${chat}|${raw}`, r);
      if (r && chat === state.current) cbs.forEach(cb => cb(r));
    }
  } catch { /* leave as plain text */ }
}

function linkifyPaths(root) {
  // inline code that looks like a path
  root.querySelectorAll('code').forEach(code => {
    if (code.closest('pre')) return;
    const raw = code.textContent.trim();
    if (!looksLikePath(raw)) return;
    checkPath(raw, r => {
      code.classList.add('path-link');
      code.dataset.path = r.path;
      code.dataset.kind = r.kind;
      code.title = r.kind === 'dir' ? `Open folder ${home(r.path)}` : `Open ${home(r.path)} (Ctrl+click: open with app)`;
    });
  });
  // absolute or ~ paths in plain text
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: n => (n.parentElement.closest('code, pre, a') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  const nodes = [];
  while (walker.nextNode()) if (/(^|[\s(\[“"'])(~\/|\/)\w/.test(walker.currentNode.nodeValue)) nodes.push(walker.currentNode);
  for (const node of nodes) {
    const found = [...node.nodeValue.matchAll(TEXT_PATH)].map(m => m[2]);
    const ok = new Map();
    let left = found.length;
    const done = () => {
      if (--left > 0 || !ok.size || !node.parentNode) return;
      const frag = document.createDocumentFragment();
      let last = 0;
      for (const m of node.nodeValue.matchAll(TEXT_PATH)) {
        const raw = m[2], at = m.index + m[1].length, r = ok.get(raw);
        if (!r) continue;
        frag.append(node.nodeValue.slice(last, at));
        const a = document.createElement('a');
        a.href = '#';
        a.className = 'path-link';
        a.dataset.path = r.path;
        a.dataset.kind = r.kind;
        a.textContent = raw;
        a.title = r.kind === 'dir' ? `Open folder ${home(r.path)}` : `Open ${home(r.path)} (Ctrl+click: open with app)`;
        frag.append(a);
        last = at + raw.length;
      }
      frag.append(node.nodeValue.slice(last));
      node.replaceWith(frag);
    };
    for (const raw of found) {
      let answered = false;
      const fin = () => { if (!answered) { answered = true; done(); } };
      checkPath(raw, r => { ok.set(raw, r); fin(); });
      setTimeout(fin, 3000); // paths that don't exist never call back
    }
  }
}

async function openPath(p, reveal) {
  try { const r = await api('/open-path', { body: { path: p, chat: state.current, reveal } }); toast(reveal ? `Showing ${home(r.path)}` : `Opened ${home(r.path)}`); }
  catch (e) { toast(e.message, true); }
}

$('#thread').addEventListener('click', e => {
  const link = e.target.closest('.path-link');
  if (!link) return;
  e.preventDefault();
  const p = link.dataset.path;
  if (link.dataset.kind === 'dir') openPath(p, false);
  else if (e.ctrlKey || e.metaKey) openPath(p, false);
  else openViewer(p);
});

// ------------------------------------------------------------------ boot

(async () => {
  try {
    const [list, dirs] = await Promise.all([api('/sessions'), api('/dirs')]);
    state.sessions = list;
    state.home = dirs.home;
    state.dirs = dirs.dirs;
    $('#cwd-input').placeholder = dirs.dirs[0] || dirs.home;
    $('#cwd-input').value = pref.get('cwd', '');
  } catch (e) { toast('Could not reach the Claude Hub server', true); }
  let saved = null;
  if (!PANE) { try { saved = JSON.parse(pref.get('split', '') || 'null'); } catch { saved = null; } }
  if (saved && Array.isArray(saved.ids) && saved.ids.length >= 2) {
    renderSidebar();
    enterSplit(saved.ids.slice(0, MAX_PANES), saved.focus);
  } else route();
  sendPresence();
})();
