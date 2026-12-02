'use strict';

/* ================= Version ================= */
const APP_VERSION = '2.3.0';

/* ================= Speicher ================= */
const KEY_STATE = 'zeit.state.v1';
const KEY_NAME = 'zeit.name';
const KEY_SITES = 'zeit.baustellen';

const TYPES = {
  work:   { label: 'Arbeit',       color: '#1f8a4c' },
  pause:  { label: 'Pause',        color: '#d99a00' },
  smoke:  { label: 'Raucherpause', color: '#a8622a' },
  driver: { label: 'Fahrzeit',     color: '#2a6fb8' },
  wait:   { label: 'Wartezeit',    color: '#7a4bb0' },
};
const SMOKE_MS = 10 * 60000; // feste Raucherpause
const RING_ICON = { idle: 'play', work: 'play', pause: 'pause', smoke: 'smoke', driver: 'car', wait: 'hourglass', ended: 'check' };
const RING_SUB = {
  idle: 'Tippen zum Starten', work: 'seit Arbeitsbeginn', pause: 'Arbeit pausiert', smoke: 'Tippen zum Weiterarbeiten',
  driver: 'Fahrzeit wird erfasst', wait: 'Wartezeit wird erfasst', ended: 'Stundenzettel ist fertig',
};
const STATUS_TEXT = {
  idle: 'Start', work: 'Arbeit läuft', pause: 'Pause läuft', smoke: 'Raucherpause',
  driver: 'Fahrzeit läuft', wait: 'Wartezeit läuft', ended: 'Feierabend',
};

function load(key, fallback) {
  try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; } catch (e) { return fallback; }
}
function store(key, val) {
  try { localStorage.setItem(key, JSON.stringify(val)); } catch (e) { toast('Speichern nicht möglich!'); }
}
function emptyState() {
  return { status: 'idle', date: null, dayStart: null, dayEnd: null, draftSite: '', sites: [], events: [] };
}

let state = load(KEY_STATE, null) || emptyState();
// Übernahme eines laufenden Tages aus der alten Version (Raucherpause mit Timer)
if (state.status === 'smoke' && state.events.some((e) => e.end == null && e.type === 'smoke')) {
  const o = state.events.find((e) => e.end == null);
  if (o) { o.end = o.start + SMOKE_MS; state.events.push({ id: Math.random().toString(36).slice(2, 10), type: 'work', start: o.end, end: null, reason: '' }); }
  state.status = 'work';
}
let employee = load(KEY_NAME, '');
let knownSites = load(KEY_SITES, []);

function save() { store(KEY_STATE, state); }

/* ================= Zeit-Helfer ================= */
const $ = (id) => document.getElementById(id);
const pad = (n) => String(n).padStart(2, '0');
const minIdx = (t) => Math.floor(t / 60000);            // Minute seit 1970 (Sekunden werden abgeschnitten)
const hm = (t) => { const d = new Date(t); return pad(d.getHours()) + ':' + pad(d.getMinutes()); };
const mins = (a, b) => Math.max(0, minIdx(b) - minIdx(a));
function fmtDur(m) { return Math.floor(m / 60) + ':' + pad(m % 60) + ' Std.'; }
function fmtDate(t) {
  return new Date(t).toLocaleDateString('de-DE', { weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric' });
}
function isoDate(t) { const d = new Date(t); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
function uid() { return Math.random().toString(36).slice(2, 10); }

/* ---------- Rundung ---------- */
/** Arbeitsbeginn: bis Minute 2 → volle Stunde, sonst auf die nächste Viertelstunde aufrunden. */
function roundStart(t) {
  const d = new Date(t); d.setSeconds(0, 0);
  const m = d.getMinutes();
  d.setMinutes(m <= 2 ? 0 : Math.ceil(m / 15) * 15); // 60 → nächste volle Stunde
  return d.getTime();
}
/** Feierabend: 0–15 → volle Stunde, 16–45 → halbe Stunde, 46–59 → nächste volle Stunde. */
function roundEnd(t) {
  const d = new Date(t); d.setSeconds(0, 0);
  const m = d.getMinutes();
  d.setMinutes(m <= 15 ? 0 : m <= 45 ? 30 : 60);
  return d.getTime();
}

/* ---------- Uhrzeit aus dem Internet ---------- */
let clockOffset = 0; // Abweichung Handyuhr → Internetzeit in ms (letzter Abgleich)
const nowMs = () => Date.now() + clockOffset;

/** Holt version.json am Server: liefert die echte Uhrzeit (Date-Header) und prüft auf Updates. */
async function fetchServer() {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 4000);
  try {
    const sent = Date.now();
    const res = await fetch('version.json?t=' + sent, { cache: 'no-store', signal: ctrl.signal });
    const recv = Date.now();
    const date = Date.parse(res.headers.get('Date') || '');
    try { const v = await res.clone().json(); if (v && v.version) checkVersion(v.version); } catch (e) { /* egal */ }
    if (isNaN(date)) return null;
    return { offset: date + 500 - (sent + recv) / 2 }; // Date-Header hat Sekundengenauigkeit
  } catch (e) {
    return null;
  } finally { clearTimeout(timer); }
}

/** Zeitstempel für eine Aktion: Internetzeit, ohne Netz die Handyzeit (wird vermerkt). */
async function stamp() {
  const s = await fetchServer();
  if (s) { clockOffset = s.offset; return { t: Date.now() + s.offset, local: false }; }
  return { t: Date.now(), local: true };
}
/** Unauffälliger Vermerk, wenn die Handyuhr benutzt wurde (nur in den Daten / PDF-Eigenschaften). */
function mark(code, s) {
  if (!s.local) return;
  (state.ref = state.ref || []).push(code + hm(s.t).replace(':', ''));
}

/* ---------- Update-Meldung ---------- */
function newerVersion(a, b) {
  const pa = String(a).split('.').map(Number), pb = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) { const d = (pa[i] || 0) - (pb[i] || 0); if (d) return d > 0; }
  return false;
}
function checkVersion(remote) {
  if (newerVersion(remote, APP_VERSION)) $('updBanner').hidden = false;
}

const isPause = (e) => e.type === 'pause' || e.type === 'smoke';
const openEvent = () => state.events.find((e) => e.end == null);
const currentSite = () => state.sites[state.sites.length - 1];

/** Pausenminuten (Pause + Raucherpause) innerhalb [a, b]. */
function pauseMinutes(a, b, now) {
  const A = minIdx(a), B = minIdx(b);
  let sum = 0;
  for (const e of state.events) {
    if (!isPause(e)) continue;
    const s = Math.max(A, minIdx(e.start));
    const en = Math.min(B, minIdx(e.end ?? now));
    if (en > s) sum += en - s;
  }
  return sum;
}
function netMinutes(now) {
  if (!state.dayStart) return 0;
  const end = state.dayEnd ?? now;
  return mins(state.dayStart, end) - pauseMinutes(state.dayStart, end, now);
}
function siteMinutes(site, now) {
  const end = site.end ?? now;
  return mins(site.start, end) - pauseMinutes(site.start, end, now);
}

/* ================= Aktionen ================= */
function locked() { return state.status === 'ended'; }

function rememberSite(name) {
  knownSites = [name, ...knownSites.filter((s) => s.toLowerCase() !== name.toLowerCase())].slice(0, 50);
  store(KEY_SITES, knownSites);
  fillSiteList();
}

function switchTo(type, t) {
  const open = openEvent();
  if (open) open.end = t;
  state.events.push({ id: uid(), type, start: t, end: null, reason: '' });
  state.status = type;
}

/** Jede Aktion: erst bestätigen, dann Uhrzeit holen, dann ausführen. */
let busy = false;
async function action(title, text, fn, danger) {
  if (busy) return;
  busy = true;
  try {
    const ok = await dialog({ title, text, ok: 'Bestätigen', danger });
    if (!ok) return;
    const s = await stamp();
    if (fn(s) === false) return;
    save(); render();
  } finally { busy = false; }
}

function doStart() {
  // Nach der Raucherpause: Start bestätigt nur, dass die Arbeit weiterläuft.
  // Die 10 Minuten sind schon fest gebucht, egal wann hier getippt wird.
  if (state.status === 'smoke') {
    action('Arbeit fortsetzen?', '', (s) => {
      if (state.status !== 'smoke') return false;
      const ev = [...state.events].reverse().find((e) => e.type === 'smoke');
      if (ev) ev.back = s.t; // nur zur Info in den Daten
      state.status = 'work';
    });
    return;
  }
  if (state.status !== 'idle') return; // Start nur einmal am Tag
  const name = $('siteInput').value.trim();
  if (!name) {
    const inp = $('siteInput');
    inp.classList.remove('shake'); void inp.offsetWidth; inp.classList.add('shake');
    inp.focus();
    toast('Bitte zuerst den Namen der Baustelle eingeben.');
    return;
  }
  action('Arbeitsbeginn buchen?', 'Baustelle: ' + name, (s) => {
    if (state.status !== 'idle') return false;
    const t = roundStart(s.t);
    mark('A', s);
    state.rawStart = s.t;
    state.dayStart = t;
    state.date = isoDate(t);
    state.sites.push({ id: uid(), name, start: t, end: null, desc: '', material: '' });
    rememberSite(name);
    switchTo('work', t);
    toast('Arbeitsbeginn: ' + hm(t) + ' Uhr');
  });
}

const BREAK_TEXT = {
  pause: ['Pause beginnen?', 'Pause beenden?', 'P'],
  driver: ['Fahrzeit beginnen?', 'Fahrzeit beenden?', 'F'],
  wait: ['Wartezeit beginnen?', 'Wartezeit beenden?', 'W'],
};

/** Pause / Fahrzeit / Wartezeit beginnen – oder, wenn sie gerade läuft, beenden. */
function doBreak(type) {
  if (locked() || state.status === 'idle' || state.status === 'smoke') return;
  const ending = state.status === type;
  const [qStart, qEnd, code] = BREAK_TEXT[type];
  action(ending ? qEnd : qStart, ending ? 'Danach läuft wieder die Arbeitszeit.' : '', (s) => {
    if (locked() || state.status === 'idle') return false;
    if (state.status === type) { mark('Z', s); switchTo('work', s.t); }
    else { mark(code, s); switchTo(type, s.t); }
  });
}

/** Raucherpause: bucht sofort feste 10 Minuten, kein Timer. */
function doSmoke() {
  if (state.status !== 'work') return; // nur während der Arbeit
  action('Raucherpause buchen?', '', (s) => {
    if (state.status !== 'work') return false;
    mark('R', s);
    state.events.push({ id: uid(), type: 'smoke', start: s.t, end: s.t + SMOKE_MS, reason: '' });
    state.status = 'smoke'; // Anzeige, bis mit Start bestätigt wird – zählt nicht weiter ab
  });
}

function doEnd() {
  if (locked() || state.status === 'idle') return;
  action('Wirklich beenden?', 'Der Arbeitstag wird abgeschlossen. Danach lässt sich nichts mehr ändern.', (s) => {
    if (locked() || state.status === 'idle') return false;
    mark('E', s);
    state.rawEnd = s.t;
    const end = Math.max(roundEnd(s.t), state.dayStart);
    const open = openEvent();
    if (open) open.end = end;
    state.dayEnd = end;
    finalizeDay();
    state.status = 'ended';
    setTimeout(() => { ensureStz(); $('doneCard').scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 50);
  }, true);
}

/** Nach dem Ende: Zeiten auf [Beginn, Ende] begrenzen und gesetzliche Mindestpause ergänzen. */
function finalizeDay() {
  const A = state.dayStart, B = state.dayEnd;
  const clamp = (t) => Math.min(B, Math.max(A, t));
  for (const site of state.sites) { site.start = clamp(site.start); site.end = clamp(site.end ?? B); }
  for (const e of state.events) {
    if (e.end == null) e.end = B;
    if (e.type === 'smoke') {
      const d = e.end - e.start; // feste Dauer: lieber verschieben als kürzen
      if (e.end > B) { e.end = B; e.start = B - d; }
      if (e.start < A) { e.start = A; e.end = Math.min(B, A + d); }
    } else { e.start = clamp(e.start); e.end = clamp(e.end); }
  }
  state.events = state.events.filter((e) => e.end > e.start);

  // Gesetzliche Pause: über 6 Std. Arbeit → 30 Min., über 9 Std. → 45 Min.
  const have = pauseMinutes(A, B, B);
  const net = mins(A, B) - have;
  const need = net > 540 ? 45 : net > 360 ? 30 : 0;
  if (need > have) addRequiredPause(need - have);
  state.events.sort((a, b) => a.start - b.start);
}

/** Fehlende Pausenminuten als normale Pause in eine freie Lücke um die Tagesmitte legen. */
function addRequiredPause(m) {
  const A0 = minIdx(state.dayStart), B0 = minIdx(state.dayEnd);
  const busyIv = state.events.filter((e) => e.type !== 'work').map((e) => [minIdx(e.start), minIdx(e.end)]);
  const free = (s) => s >= A0 && s + m <= B0 && !busyIv.some(([a, b]) => s < b && s + m > a);
  const mid = Math.round((A0 + B0 - m) / 2 / 15) * 15;
  let s = null;
  for (let k = 0; k <= (B0 - A0) / 15 + 1 && s == null; k++) {
    for (const c of [mid + k * 15, mid - k * 15]) if (s == null && free(c)) s = c;
  }
  if (s == null) for (let c = A0; c <= B0 - m; c++) if (free(c)) { s = c; break; }
  if (s == null) s = Math.max(A0, B0 - m);
  const ts = s * 60000, te = (s + m) * 60000;
  // Arbeitsabschnitt an dieser Stelle aufteilen, damit das Protokoll stimmig bleibt
  const w = state.events.find((e) => e.type === 'work' && e.start <= ts && e.end >= te);
  if (w) {
    state.events.push({ id: uid(), type: 'work', start: te, end: w.end, reason: '' });
    w.end = ts;
  }
  state.events.push({ id: uid(), type: 'pause', start: ts, end: te, reason: '', auto: 1 });
  state.events = state.events.filter((e) => e.end > e.start);
}

async function doChangeSite() {
  if (busy || locked() || state.status === 'idle') return;
  busy = true;
  try {
    const name = await dialog({
      title: 'Baustelle wechseln',
      text: 'Die bisherige Baustelle „' + currentSite().name + '“ endet beim Bestätigen. Neue Baustelle:',
      input: true, ok: 'Bestätigen',
    });
    if (!name) return;
    const s = await stamp(); // Uhrzeit des Bestätigens
    if (locked()) return;
    mark('B', s);
    const cur = currentSite();
    cur.end = s.t;
    state.sites.push({ id: uid(), name, start: s.t, end: null, desc: '', material: '' });
    rememberSite(name);
    save(); render();
    toast('Neue Baustelle: ' + name + ' (seit ' + hm(s.t) + ' Uhr)');
  } finally { busy = false; }
}

async function newDay() {
  const ok = await dialog({
    title: 'Neuen Arbeitstag beginnen?',
    text: 'Der abgeschlossene Tag wird vom Handy gelöscht. Hast du den Stundenzettel schon verschickt oder gespeichert?',
    ok: 'Bestätigen',
  });
  if (!ok) return;
  state = emptyState();
  save(); render();
  window.scrollTo({ top: 0 });
}

async function askName(force) {
  if (employee && !force) return;
  let name = '';
  while (!name) {
    name = await dialog({
      title: 'Dein Name',
      text: 'Bitte gib einmalig deinen Namen ein. Er steht auf jedem Stundenzettel.',
      input: true, value: employee, ok: 'Speichern', noCancel: !employee, noSuggest: true,
    });
    if (!name && employee) return;
  }
  employee = name;
  store(KEY_NAME, employee);
  render();
}

/* ================= Diktat ================= */
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
let dict = null;

function joinText(a, b) {
  a = (a || '').trim(); b = (b || '').trim();
  if (!b) return a;
  if (!a) return b.charAt(0).toUpperCase() + b.slice(1);
  const sep = /[.!?:]$/.test(a) ? ' ' : (a.endsWith(',') ? ' ' : ', ');
  return a + sep + b;
}

/** target: { title, get(), set(text) } */
function dictate(target) {
  if (!SR) {
    toast('Spracherkennung wird von diesem Browser nicht unterstützt. Bitte den Text eintippen (Chrome oder Safari verwenden).');
    if (target.focusEl) target.focusEl.focus();
    return;
  }
  if (dict) return;
  dict = { target, base: target.get(), committed: '', stopped: false, gotSomething: false, rec: null };
  $('dTitle').textContent = target.title;
  $('dHint').textContent = 'Bitte sprechen … Tippe auf „Fertig“, wenn du fertig bist.';
  showDictText('');
  $('dictModal').hidden = false;
  startRec();
}

function startRec() {
  const d = dict;
  const rec = new SR();
  d.rec = rec;
  d.gotSomething = false;
  rec.lang = 'de-DE';
  rec.continuous = false;
  rec.interimResults = true;
  rec.maxAlternatives = 1;
  let sessionFinal = '';
  rec.onresult = (e) => {
    let fin = '', interim = '';
    for (let i = 0; i < e.results.length; i++) {
      const r = e.results[i];
      if (r.isFinal) fin += r[0].transcript + ' ';
      else interim += r[0].transcript + ' ';
    }
    sessionFinal = fin.trim();
    if (sessionFinal || interim.trim()) d.gotSomething = true;
    const text = joinText(d.base, joinText(d.committed, sessionFinal));
    d.target.set(text);
    showDictText(text, interim.trim());
  };
  rec.onerror = (e) => {
    if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
      toast('Kein Zugriff aufs Mikrofon. Bitte in den Browser-Einstellungen erlauben.');
      d.stopped = true;
    } else if (e.error === 'network') {
      toast('Die Spracherkennung braucht eine Internetverbindung.');
      d.stopped = true;
    }
  };
  rec.onend = () => {
    d.committed = joinText(d.committed, sessionFinal);
    // Weiter zuhören, solange "Fertig" nicht gedrückt wurde und noch gesprochen wird
    if (!d.stopped && d.gotSomething && dict === d) {
      try { startRec(); return; } catch (err) { /* fällt durch */ }
    }
    finishDictation();
  };
  try { rec.start(); } catch (err) { finishDictation(); }
}

function showDictText(text, interim) {
  const el = $('dText');
  el.textContent = text || '';
  if (interim) {
    const s = document.createElement('span');
    s.className = 'interim';
    s.textContent = (text ? ' ' : '') + interim;
    el.appendChild(s);
  }
  if (!text && !interim) el.textContent = '…';
  el.scrollTop = el.scrollHeight;
}

function stopDictation() {
  if (!dict) return;
  dict.stopped = true;
  try { dict.rec.stop(); } catch (e) { finishDictation(); }
  setTimeout(() => { if (dict) finishDictation(); }, 1500);
}

function finishDictation() {
  if (!dict) return;
  const d = dict;
  dict = null;
  d.target.set(joinText(d.base, d.committed) || d.target.get());
  $('dictModal').hidden = true;
  save();
}

/* Diktat-Ziele */
function siteTarget(site, field) {
  const label = field === 'desc' ? 'Beschreibung der Tätigkeit' : 'Verwendetes Material';
  const id = 'f-' + field + '-' + site.id;
  return {
    title: label + ' – ' + site.name,
    focusEl: $(id),
    get: () => site[field],
    set: (v) => { site[field] = v; const el = $(id); if (el) el.value = v; save(); },
  };
}
function waitTarget(ev) {
  const id = 'r-' + ev.id;
  return {
    title: 'Grund der Wartezeit (' + hm(ev.start) + ' Uhr)',
    focusEl: $(id),
    get: () => ev.reason,
    set: (v) => { ev.reason = v; const el = $(id); if (el) el.value = v; save(); },
  };
}

function dictateWaitReason() {
  if (locked()) return;
  const open = openEvent();
  let ev = open && open.type === 'wait' ? open : null;
  if (!ev) ev = [...state.events].reverse().find((e) => e.type === 'wait');
  if (!ev) { toast('Es wurde noch keine Wartezeit erfasst.'); return; }
  dictate(waitTarget(ev));
}

/* ================= Anzeige ================= */
function el(tag, attrs, ...children) {
  const n = document.createElement(tag);
  for (const k in attrs || {}) {
    if (k === 'class') n.className = attrs[k];
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), attrs[k]);
    else if (attrs[k] === true) n.setAttribute(k, '');
    else if (attrs[k] !== false && attrs[k] != null) n.setAttribute(k, attrs[k]);
  }
  for (const c of children) if (c != null) n.append(c);
  return n;
}

/** Symbol aus dem SVG-Vorrat in index.html */
function icon(name) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('class', 'i'); svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(NS, 'use');
  use.setAttribute('href', '#i-' + name);
  svg.append(use);
  return svg;
}

function fillSiteList() {
  const dl = $('siteList');
  dl.innerHTML = '';
  for (const s of knownSites) dl.append(el('option', { value: s }));
}

function render() {
  const st = state.status;
  const lockedNow = locked();
  const started = st !== 'idle';

  $('who').textContent = employee ? employee + (state.dayStart ? ' · ' + new Date(state.dayStart).toLocaleDateString('de-DE') : '') : '';

  // Baustellenfeld
  const inp = $('siteInput');
  if (started) {
    inp.value = currentSite() ? currentSite().name : '';
    inp.readOnly = true;
  } else {
    inp.readOnly = false;
    if (document.activeElement !== inp) inp.value = state.draftSite || '';
  }
  $('plusBtn').disabled = !started || lockedNow;

  // Knöpfe
  $('btnStart').disabled = started && st !== 'smoke'; // Start einmal am Tag, sonst nur nach Raucherpause
  for (const [id, type, label] of [['btnPause', 'pause', 'Pause'], ['btnDriver', 'driver', 'Fahrzeit'], ['btnWait', 'wait', 'Warten']]) {
    const b = $(id);
    b.disabled = !started || lockedNow || st === 'smoke';
    b.classList.toggle('active', st === type);
    b.querySelector('span:nth-child(2)').textContent = st === type ? label + ' beenden' : label;
  }
  $('btnSmoke').disabled = st !== 'work';
  $('btnSmoke').classList.toggle('active', st === 'smoke');
  $('btnEnd').disabled = !started || lockedNow;
  $('btnWaitMic').disabled = lockedNow || !state.events.some((e) => e.type === 'wait');

  // Hinweis auf alten, offenen Tag
  const banner = $('oldBanner');
  if (started && !lockedNow && state.date && state.date !== isoDate(nowMs())) {
    banner.hidden = false;
    banner.textContent = 'Achtung: Diese Erfassung vom ' + new Date(state.dayStart).toLocaleDateString('de-DE') + ' wurde noch nicht mit „Ende“ abgeschlossen.';
  } else banner.hidden = true;

  $('doneCard').hidden = !lockedNow;
  renderSites();
  renderLog();
  tick();
}

function renderSites() {
  const box = $('sites');
  box.innerHTML = '';
  $('sitesSection').hidden = state.sites.length === 0;
  const ro = locked();
  const now = nowMs();
  state.sites.forEach((site, i) => {
    const isCur = !ro && i === state.sites.length - 1;
    const card = el('div', { class: 'card site-card' + (isCur ? ' current' : '') });
    card.append(el('h3', null, site.name, isCur ? el('span', { class: 'tag' }, 'aktuell') : null));
    card.append(el('div', { class: 'when' },
      'Bruttoarbeitszeit ' + fmtDur(mins(site.start, site.end ?? now)))); // ohne Abzug von Pausen
    for (const field of ['desc', 'material']) {
      const label = field === 'desc' ? 'Beschreibung der Tätigkeit' : 'Verwendetes Material';
      const ta = el('textarea', {
        id: 'f-' + field + '-' + site.id, readonly: ro, rows: 3,
        placeholder: ro ? '' : (field === 'desc' ? 'Diktieren oder eintippen …' : 'Diktieren oder eintippen …'),
        oninput: (e) => { site[field] = e.target.value; save(); },
      });
      ta.value = site[field];
      const head = el('div', { class: 'field-head' }, el('label', { for: ta.id }, label));
      if (!ro) head.append(el('button', { class: 'mic-sm', type: 'button', 'aria-label': label + ' diktieren', onclick: () => dictate(siteTarget(site, field)) }, icon('mic')));
      card.append(el('div', { class: 'field' }, head, ta));
    }
    box.append(card);
  });
}

/** Kein Tagesprotokoll mehr – nur noch die Wartezeiten, damit man den Grund eintragen kann. */
function renderLog() {
  const box = $('log');
  box.innerHTML = '';
  const waits = state.events.filter((e) => e.type === 'wait');
  $('logSection').hidden = waits.length === 0;
  const ro = locked();
  waits.forEach((ev, i) => {
    const row = el('div', { class: 'entry' },
      el('div', { class: 'entry-main' },
        el('span', { class: 'entry-type' }, el('span', { class: 'dot', style: 'background:' + TYPES.wait.color }),
          'Wartezeit' + (waits.length > 1 ? ' ' + (i + 1) : '') + (ev.end == null ? ' (läuft)' : ''))));
    const inp = el('input', {
      class: 'reason', id: 'r-' + ev.id, readonly: ro, placeholder: ro ? 'kein Grund angegeben' : 'Grund der Wartezeit …',
      oninput: (e) => { ev.reason = e.target.value; save(); },
    });
    inp.value = ev.reason || '';
    const rr = el('div', { class: 'reason-row' }, inp);
    if (!ro) rr.append(el('button', { class: 'mic-sm', type: 'button', 'aria-label': 'Grund diktieren', onclick: () => dictate(waitTarget(ev)) }, icon('mic')));
    row.append(rr);
    box.append(row);
  });
}

/** Uhr und laufende Zeiten jede Sekunde aktualisieren (ohne Eingabefelder neu zu zeichnen). */
function tick() {
  const now = nowMs();
  $('clock').textContent = hm(now);
  const st = state.status;
  const ring = $('btnStart');
  ring.classList.remove('s-idle', 's-work', 's-pause', 's-smoke', 's-driver', 's-wait', 's-ended');
  ring.classList.add('s-' + st);
  $('ringIcon').setAttribute('href', '#i-' + RING_ICON[st]);
  $('statusLabel').textContent = STATUS_TEXT[st];
  const open = openEvent();
  // Statuskarte zeigt nur, was gerade läuft – keine Zeiten
  $('statusDetail').textContent = RING_SUB[st];
  $('statusNet').textContent = '';
}

/* ================= Dialog & Toast ================= */
function dialog({ title, text, input, value, ok, danger, noCancel, noSuggest }) {
  return new Promise((resolve) => {
    const m = $('modal'), inp = $('mInput'), okB = $('mOk'), cancelB = $('mCancel');
    $('mTitle').textContent = title;
    $('mText').textContent = text || '';
    inp.hidden = !input;
    inp.value = value || '';
    if (noSuggest) inp.removeAttribute('list'); else inp.setAttribute('list', 'siteList');
    okB.textContent = ok || 'OK';
    okB.classList.toggle('danger', !!danger);
    cancelB.hidden = !!noCancel;
    m.hidden = false;
    if (input) setTimeout(() => inp.focus(), 50);
    const done = (result) => {
      m.hidden = true;
      okB.onclick = cancelB.onclick = inp.onkeydown = null;
      resolve(result);
    };
    okB.onclick = () => {
      if (input) {
        const v = inp.value.trim();
        if (!v) { inp.classList.remove('shake'); void inp.offsetWidth; inp.classList.add('shake'); return; }
        done(v);
      } else done(true);
    };
    cancelB.onclick = () => done(input ? null : false);
    inp.onkeydown = (e) => { if (e.key === 'Enter') okB.onclick(); };
  });
}

let toastTimer;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 3500);
}

/* ================= Verschlüsselter Stundenzettel (.stz) ================= */
// Öffentlicher Schlüssel des Chefs: damit kann nur verschlüsselt werden.
// Entschlüsseln geht nur mit dem geheimen Schlüssel im Stundenzettel-Umwandler auf dem PC.
const PUB_KEY = 'stzpub1.MIIBojANBgkqhkiG9w0BAQEFAAOCAY8AMIIBigKCAYEA3Co/nO8Q9cIDgfBAvpOhEmb6YjoOv2xgB0uUVk63363iPbU5TWr7zLFk/MKlhjBmus6SQLlk8/9pLj3UZ0ZOe7J1rbp4pkJ3gKX16GlrI9C+EKWM0JHifQb7LarBdD8ndb3LQIPiH4SzDOJNiKKeQO4hsxpjJHT3q0rwvizMnP831xWJP0BzJPZjcldvc5GSAB1tixpMRgUPzflgTTREMGV4yKTeMUTGR/+YDI4jO2eKItodjyzUTiinwYDbDimtXZffcJE8vaLJ6z0XVL53HUPgbz8ldoJtR6pK1QgYavgmlAwjDOY+4eHjLvMUVdblohJpctKDBEYI0mGURYxXxpazxh0mmL0WlOcUXaGDoJqVN+mMeNw8A6bK89oSrcOICOpfuWvMlwF6apun8vn2jzKJ+M/WizRrB1RozKwifhZQ7DA8750ioXozaDSkLWHBpdu2TbkbRzyub1fuVNs4ie6B4/UNULW7XZ7XMRW+WzT6dnldN0EsNE50C1UzNKjpAgMBAAE=';

const toB64 = (buf) => { const b = new Uint8Array(buf); let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000)); return btoa(s); };
const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** Tagesdaten verschlüsseln: zufälliger AES-Schlüssel für die Daten, dieser wiederum mit RSA (öffentlicher Schlüssel). */
async function encryptDay() {
  const plain = { ...state }; delete plain.stz;
  const payload = { v: 1, app: APP_VERSION, created: nowMs(), employee, state: plain };
  const spki = fromB64(PUB_KEY.replace(/^stzpub1\./, ''));
  const pub = await crypto.subtle.importKey('spki', spki, { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['encrypt']);
  const kid = [...new Uint8Array(await crypto.subtle.digest('SHA-256', spki)).slice(0, 8)].map((x) => x.toString(16).padStart(2, '0')).join('');
  const raw = crypto.getRandomValues(new Uint8Array(32)), iv = crypto.getRandomValues(new Uint8Array(12));
  const aes = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt']);
  const d = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aes, new TextEncoder().encode(JSON.stringify(payload)));
  const k = await crypto.subtle.encrypt({ name: 'RSA-OAEP' }, pub, raw);
  return JSON.stringify({ typ: 'stz', v: 1, kid, k: toB64(k), iv: toB64(iv), d: toB64(d) });
}

/** Verschlüsselte Datei einmal erzeugen und aufbewahren (bleibt danach unverändert). */
async function ensureStz() {
  if (!locked()) return null;
  if (!state.stz) {
    if (!window.crypto || !crypto.subtle) { toast('Verschlüsselung wird von diesem Browser nicht unterstützt.'); return null; }
    try { state.stz = await encryptDay(); save(); } catch (e) { console.error(e); toast('Stundenzettel konnte nicht erstellt werden.'); return null; }
  }
  return state.stz;
}

function stzBase() {
  const n = (employee || 'Mitarbeiter').replace(/[^\wäöüÄÖÜß-]+/g, '_');
  return 'Stundenzettel_' + n + '_' + state.date;
}

async function shareStz() {
  const text = await ensureStz();
  if (!text) return;
  const datum = new Date(state.dayStart).toLocaleDateString('de-DE');
  // Nicht jedes Handy teilt unbekannte Dateitypen – dann als .stz.txt
  const candidates = [
    new File([text], stzBase() + '.stz', { type: 'application/octet-stream' }),
    new File([text], stzBase() + '.stz.txt', { type: 'text/plain' }),
  ];
  const file = navigator.canShare ? candidates.find((f) => { try { return navigator.canShare({ files: [f] }); } catch (e) { return false; } }) : null;
  if (file) {
    try {
      await navigator.share({ files: [file], title: 'Stundenzettel ' + datum, text: 'Anbei mein Stundenzettel vom ' + datum + '.\n\n' + employee });
    } catch (e) {
      if (e.name !== 'AbortError') toast('Teilen hat nicht geklappt. Bitte „Datei speichern“ verwenden.');
    }
  } else {
    downloadBlob(new Blob([text], { type: 'application/octet-stream' }), stzBase() + '.stz');
    toast('Teilen wird hier nicht unterstützt – die Datei wurde gespeichert.');
  }
}

async function saveStz() {
  const text = await ensureStz();
  if (text) downloadBlob(new Blob([text], { type: 'application/octet-stream' }), stzBase() + '.stz');
}

function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = el('a', { href: url, download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

/* ================= Start ================= */
/** Uhr abgleichen und dabei nach Updates schauen. */
async function syncClock() {
  const s = await fetchServer();
  if (s) { clockOffset = s.offset; tick(); }
}

async function reloadApp() {
  try {
    const reg = navigator.serviceWorker && await navigator.serviceWorker.getRegistration();
    if (reg) await reg.update();
  } catch (e) { /* egal */ }
  location.reload();
}

function init() {
  fillSiteList();
  $('siteInput').addEventListener('input', (e) => { if (state.status === 'idle') { state.draftSite = e.target.value; save(); } });
  $('siteInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') e.target.blur(); });
  $('plusBtn').onclick = doChangeSite;
  $('btnStart').onclick = doStart;
  $('btnPause').onclick = () => doBreak('pause');
  $('btnSmoke').onclick = doSmoke;
  $('btnDriver').onclick = () => doBreak('driver');
  $('btnWait').onclick = () => doBreak('wait');
  $('btnWaitMic').onclick = dictateWaitReason;
  $('btnEnd').onclick = doEnd;
  $('btnReload').onclick = reloadApp;
  $('ver').textContent = 'Version ' + APP_VERSION;
  $('dStop').onclick = stopDictation;
  $('btnShare').onclick = shareStz;
  $('btnView').onclick = saveStz;
  $('btnNewDay').onclick = newDay;
  $('btnName').onclick = () => askName(true);

  render();
  setInterval(tick, 1000);
  syncClock();
  setInterval(syncClock, 10 * 60000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { render(); syncClock(); } });
  // Wenn die App in einem anderen Tab geändert wurde
  window.addEventListener('storage', (e) => { if (e.key === KEY_STATE) { state = load(KEY_STATE, emptyState()); render(); } });

  askName(false);

  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}
init();
