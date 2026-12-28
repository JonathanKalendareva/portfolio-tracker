// The app's interface: a quiet dashboard and a holdings table, coloured by one of Sanzo Wada's
// combinations (palettes.js). The inventory, the maths and the server calls are the shared core's;
// this file draws, listens, and remembers what was chosen in Settings.
import { store, fmt, METALS, METAL_KEYS, FORMS, FORM_KEYS, PRESETS, blankItem, toOz, sortRows, filterRows, parseBackup, changeOver, today, GRAMS_PER_OZ } from '/shared/core.js';
import { motion, flip, changeNumber, spin, leave, glide, movePill, enter, repaint } from './motion.js';
import { finance } from '/shared/finance.js';
import { financeViews } from './finance.js';
import { subscriptions } from '/shared/subscriptions.js';
import { income } from '/shared/income.js';
import { keepAlive } from '/ui/alive.js';
import { esc, niceStep } from '/shared/common.js';

const P = window.WadaPalettes;
const $ = (id) => document.getElementById(id);
const plural = (n, one, many = one + 's') => `${fmt.num(n)} ${n === 1 ? one : many}`;

// ---- what is remembered: palette and theme on the server (and here, for the first paint); the sort only here
const KEY = 'gold-stack.wada';
const kept = (() => { try { return JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { return {}; } })();
const prefs = {
  palette: P.find(kept.palette).id,
  theme: P.THEMES.includes(kept.theme) ? kept.theme : 'auto',
  gainLoss: kept.gainLoss === 'plain' ? 'plain' : 'colour',
  motion: motion.LEVELS.includes(kept.motion) ? kept.motion : 'none',
  marks: P.PAIRS.some((p) => p.id === kept.marks) ? kept.marks : 'own', // the pair of colours Allocation's marks take
  sort: kept.sort && kept.sort.key ? kept.sort : { key: 'melt', dir: 'desc' },
  unit: kept.unit === 'g' ? 'g' : 'oz', // every weight is shown in troy ounces or in grams, however it was entered
  change: [1, 7, 30].includes(kept.change) ? kept.change : 1, // the dashboard's change line: over how many days
};
// A weight, in the unit chosen on the Weight column (prefs.unit), whatever unit it was entered in.
const trim = (n, most) => n.toLocaleString('en-US', { maximumFractionDigits: most });
function wt(oz, digits = 2) {
  if (oz == null || !Number.isFinite(oz)) return fmt.DASH;
  return prefs.unit === 'g' ? `${(oz * GRAMS_PER_OZ).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} g` : fmt.oz(oz, digits);
}
const wtPiece = (oz) => (prefs.unit === 'g' ? `${trim(oz * GRAMS_PER_OZ, 2)} g` : `${trim(oz, 4)} oz`); // one piece, without padding: 1 oz, 10 g
const wtOther = (oz) => (prefs.unit === 'g' ? fmt.oz(oz, 4) : `${trim(oz * GRAMS_PER_OZ, 2)} g`); // the same weight in the unit not chosen
const keep = () => { try { localStorage.setItem(KEY, JSON.stringify(prefs)); } catch { /* private window */ } };
// A number of pieces, which may be a fraction: 2, 0.5, 1.25 (no trailing zeros)
const pieces = (n) => (Number.isFinite(n) ? trim(n, 4) : fmt.DASH);

// every view, by its address: #/networth ... The first is the home.
const ROUTES = { networth: 'Net worth', spending: 'Spending', investments: 'Investments', liabilities: 'Debts', subscriptions: 'Subscriptions', dashboard: 'Gold', holdings: 'Purchases', accounts: 'Accounts' };
// the tabs' newer names lead to the same views: #/debts is #/liabilities, #/purchases is #/holdings
const ALIASES = { debts: 'liabilities', purchases: 'holdings' };

const ui = {
  route: 'networth',
  query: '',
  filter: null,    // null | { kind: 'metal' | 'form', value }: what a dashboard row narrowed Holdings to
  editing: null,   // null | 'new' | an item's id: what the form is open on
  back: null,      // the data-focus of what opened the form, to return to
  importing: null, // { json, count } while the import dialog is open
  spotTouched: false, // the form's purchase-day price was typed in or emptied
  spotKind: 'auto', // where the price in the form came from: 'auto' | 'history' | 'live' | 'manual'
  // for motion: what was last drawn (so a change can be shown), and what the next draw should do
  last: { melt: null, spot: null, dot: {} },
  spinner: null, // the refresh icon's turn, while a price is fetched
  moveRows: false, // the next draw of the table slides its rows to their new places
  fresh: new Set(), // ids of purchases just added or changed: their rows are marked for a moment
  arriving: true, // the view was just opened: its blocks come in on the next draw
  banner: '', // what the banner says now (it is set only when that changes)
  routed: false, // the address has been read once
};

// ---------------------------------------------------------------- palette and theme

const THEME_NAMES = { auto: 'Auto', light: 'Light', dark: 'Dark' };
const GAIN_LOSS_NAMES = { colour: 'Red and green', plain: 'Plain' };
const MOTION_NAMES = { none: 'None', lively: 'Lively', bold: 'Boldest' };

function paint() {
  P.apply(prefs.palette, prefs.theme, prefs.gainLoss, prefs.marks);
  motion.set(prefs.motion);
  const stripes = (c) => Object.values(c.colors).map(([, hex]) => `<i style="background:${hex}"></i>`).join('');
  const now = P.find(prefs.palette);
  // each pair as it comes out in this combination and theme (a pale one is lifted or ringed), so drawn each time
  $('pairs').innerHTML = P.PAIRS.map((p) => {
    const t = P.derive(now, P.resolve(prefs.theme), prefs.gainLoss, p.id).tokens;
    return `<button class="combo" type="button" data-marks="${p.id}" data-focus="marks:${p.id}" aria-pressed="${p.id === prefs.marks}">
        <span class="mini pair" aria-hidden="true"><i style="background:${t.m1}"></i><i style="background:${t.m2}"></i></span>
        <span><b>${esc(p.name)}</b><small>${esc(p.note)}</small></span></button>`;
  }).join('');
  // the choices are built once and afterwards only marked, so the mark can ease from one to the next
  if (!$('themes').childElementCount) {
    const group = (names, attr, key) => Object.entries(names).map(([k, name]) => `<button type="button" data-${attr}="${k}" data-focus="${key}:${k}">${name}</button>`).join('');
    $('themes').innerHTML = group(THEME_NAMES, 'theme', 'theme');
    $('gainloss').innerHTML = group(GAIN_LOSS_NAMES, 'gl', 'gl');
    $('motions').innerHTML = group(MOTION_NAMES, 'motion', 'motion');
    $('combos').innerHTML = P.COMBOS.map((c) => `
      <button class="combo" type="button" data-palette="${c.id}" data-focus="palette:${c.id}">
        <span class="mini" aria-hidden="true">${stripes(c)}</span>
        <span><b>Combination ${c.id}</b><small>${esc(Object.values(c.colors).map(([name]) => name).join(', '))}</small></span>
      </button>`).join('');
  }
  const mark = (id, attr, value) => { for (const b of $(id).children) b.setAttribute('aria-pressed', String(b.dataset[attr] === String(value))); };
  mark('themes', 'theme', prefs.theme);
  mark('gainloss', 'gl', prefs.gainLoss);
  mark('motions', 'motion', prefs.motion);
  mark('combos', 'palette', prefs.palette);
  $('motion-note').hidden = !(motion.reduced && prefs.motion !== 'none');
}

async function choose(change, focusKey) {
  const colours = ['palette', 'theme', 'gainLoss', 'marks'].some((k) => k in change && change[k] !== prefs[k]);
  Object.assign(prefs, change);
  keep();
  if (colours) repaint(paint); else paint();
  if (focusKey) document.querySelector(`[data-focus="${focusKey}"]`)?.focus();
  try {
    await fetch('/api/settings', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ palette: prefs.palette, theme: prefs.theme, gainLoss: prefs.gainLoss, motion: prefs.motion, marks: prefs.marks }) });
  } catch { /* still kept in this browser */ }
}

// The server's copy wins, so every browser on this Mac opens in the same colours.
async function readServerPrefs() {
  try {
    const s = await (await fetch('/api/settings')).json();
    if (s.palette == null) { if (kept.palette) choose({}); return; }
    prefs.palette = P.find(s.palette).id;
    prefs.theme = P.THEMES.includes(s.theme) ? s.theme : 'auto';
    prefs.gainLoss = s.gainLoss === 'plain' ? 'plain' : 'colour';
    prefs.motion = motion.LEVELS.includes(s.motion) ? s.motion : 'none';
    prefs.marks = P.PAIRS.some((p) => p.id === s.marks) ? s.marks : 'own';
    keep();
    paint();
  } catch { /* keep what this browser has */ }
}

// ---------------------------------------------------------------- small pieces

const ICON = {
  plus: '<svg viewBox="0 0 14 14" aria-hidden="true"><path d="M7 2v10M2 7h10"/></svg>',
  edit: '<svg viewBox="0 0 14 14" aria-hidden="true"><path d="M2.5 11.5l.8-3L9.8 2l2.2 2.2-6.5 6.5z"/></svg>',
  remove: '<svg viewBox="0 0 14 14" aria-hidden="true"><path d="M2.5 4h9M5.5 4V2.5h3V4M4 4l.5 7.5h5L10 4"/></svg>',
};

// Gain or loss is an arrow, a sign and (where there is room) a word, in green or red unless
// Settings switches the colour off (app.css colours .pl.up and .pl.down).
function pl(n, text) {
  const t = fmt.trend(n);
  const arrow = t === 'up' ? '▲' : t === 'down' ? '▼' : '';
  return `<span class="pl ${t}">${arrow ? `<span class="arw" aria-hidden="true">${arrow}</span>` : ''}${text}</span>`;
}

// What the data marks stand for: the forms of one metal, or the metals when more than one is held.
function grouping(s) {
  const held = s.metals.filter((m) => m.held);
  const byMetal = held.length > 1;
  const keys = byMetal ? METAL_KEYS : FORM_KEYS;
  const of = (row) => (byMetal ? row.metal : row.form);
  const slot = (key) => 'm' + (Math.max(0, keys.indexOf(key)) + 1);
  const name = (key) => (byMetal ? METALS[key]?.name : FORMS[key]?.name) || key;
  const groups = keys.map((key) => {
    const mine = s.rows.filter((r) => of(r) === key);
    const sum = (k) => mine.reduce((a, r) => a + (r[k] || 0), 0);
    return { key, slot: slot(key), label: byMetal ? name(key) : FORMS[key].plural, lots: mine.length, qty: sum('qty'), oz: sum('totalOz'), melt: s.hasSpot ? sum('melt') : null, cost: sum('cost') };
  }).filter((g) => g.lots);
  return { byMetal, held, of, slot, name, groups };
}

// What was paid, against the metal's worth at spot on the purchase day.
const overSpot = (x) => (x == null ? '' : x >= 0 ? `${fmt.usd(x)} over spot` : `${fmt.usd(-x)} under spot`);


// Spot now against the average spot on the purchase days, per ounce: a bullet graph whose scale
// does not start at zero, so spot now is a dot and the average a tick (Stephen Few's specification).
function bullet(m) {
  const spot = m.spot, avg = m.avgSpotThenPerOz;
  const low = Math.min(spot, avg), high = Math.max(spot, avg);
  const gap = Math.max(high - low, high * 0.02);
  const step = niceStep((gap * 2.7) / 4);
  const lo = Math.max(0, Math.floor((low - gap * 0.85) / step) * step);
  const hi = Math.ceil((high + gap * 0.85) / step) * step;
  const at = (v) => ((v - lo) / (hi - lo) * 100).toFixed(2) + '%';
  const ticks = [];
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(v);
  const cents = step < 1;
  // the lower marker's label ends at it, the higher one's starts at it, so they never collide
  const tag = (v, label, before) => before
    ? `<div class="tag before" style="right:min(calc(100% - ${at(v)}), calc(100% - 96px))">${label}<b>${fmt.usd(v)}</b></div>`
    : `<div class="tag" style="left:min(${at(v)}, calc(100% - 96px))">${label}<b>${fmt.usd(v)}</b></div>`;
  return `<div class="bullet" role="img" aria-label="Spot now ${fmt.usd(spot)} per ounce against ${fmt.usd(avg)}, the average spot price on your purchase days">
    <div class="track"></div>
    <div class="band" style="left:${at(low)};width:calc(${at(high)} - ${at(low)})"></div>
    <div class="tick" style="left:${at(avg)}"></div><div class="dot" data-dot="${m.key}" style="left:${at(spot)}"></div>
    ${tag(spot, 'Spot now', spot <= avg)}${tag(avg, 'When you bought', avg < spot)}
    ${ticks.map((v, i) => `<span class="ax ${i === 0 ? 'first' : i === ticks.length - 1 ? 'last' : ''}" style="left:${at(v)}">${fmt.usd(v, { cents })}</span>`).join('')}
  </div>`;
}

// ---------------------------------------------------------------- the top bar

function drawTop() {
  for (const a of document.querySelectorAll('.tab')) {
    if (a.dataset.route === ui.route) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
  movePill(document.querySelector('.tabs'));
  const gold = store.summary.gold, spot = store.spot;
  $('spot').innerHTML = gold.spot == null
    ? (store.loaded ? 'No spot price yet' : '')
    : `Gold spot <b>${fmt.usd(gold.spot)}</b><span class="long"> per oz · ${spot.stale ? 'last known price, from ' : 'updated '}${fmt.ago(spot.fetchedAt)}</span>`;
  changeNumber($('spot').querySelector('b'), ui.last.spot, gold.spot, fmt.usd);
  ui.last.spot = gold.spot;
  const busy = store.busy || finance.busy;
  $('refresh').setAttribute('aria-busy', String(busy));
  if (busy && !ui.spinner) ui.spinner = spin($('refresh').querySelector('svg'));
  if (!busy && ui.spinner) { ui.spinner.stop(); ui.spinner = null; }
  $('envtag').hidden = !(finance.data?.configured && finance.data.env === 'sandbox');
  money.freshness(); // "Updated 3m ago" / "Updating…" under a money page's headline
  const note = [esc(store.error || '') || (store.outdated ? 'The Portfolio Tracker that is running is older than this page. Quit Portfolio Tracker and open it again: until then the newer details of a purchase are not saved.' : ''), ROUTES[ui.route] && !DRAW[ui.route] ? esc(ui.failed || '') : '', moneyNote()]
    .filter(Boolean).join(' ');
  // set only when it changes: it is a live region, and this runs on every draw
  if (note !== ui.banner) {
    ui.banner = note;
    $('banner').hidden = !note;
    $('banner').innerHTML = note;
  }
}

// The bank side, when something there needs attention: a connection that cannot be read (a new
// sign-in, for one) or a refresh that failed. Its figures elsewhere are then the last ones read.
// As HTML, escaped here; Accounts says it all in place, so there it is left out.
function moneyNote() {
  if (ui.route === 'accounts') return '';
  const bad = (finance.data?.items || []).filter((it) => it.error || it.gone);
  const parts = [];
  if (bad.length) parts.push(`${esc(bad.length === 1 ? bad[0].institutionName || 'A connection' : plural(bad.length, 'connection'))} ${bad.length === 1 ? 'needs' : 'need'} attention, so ${bad.length === 1 ? 'its' : 'their'} figures may be out of date.`);
  if (finance.error) parts.push(`${esc(finance.error)}.`.replace(/\.\.$/, '.'));
  return parts.length ? `${parts.join(' ')} <a href="#/accounts">Open Accounts</a>` : '';
}

// ---------------------------------------------------------------- dashboard

// The stack as it is now, against the spot price a day, a week or thirty days ago. The past price
// is one a day, so the line names the day it compares with.
const CHANGE_NAMES = { 1: '24 hours', 7: '7 days', 30: '30 days' };
function changeLine(s) {
  if (!s.hasSpot || !store.change) return '';
  const past = store.change.windows?.[prefs.change], c = changeOver(s, past);
  const day = past ? fmt.date(past.date, { month: 'short', day: 'numeric' }) : '';
  const tabs = Object.entries(CHANGE_NAMES).map(([k, name]) => `<button type="button" data-change="${k}" data-focus="change:${k}" aria-pressed="${Number(k) === prefs.change}">${name}</button>`).join('');
  let text = `<span class="muted">No price for ${day} yet, so there is no change to show</span>`;
  if (c) {
    const detail = c.metals.length === 1 && !c.missing.length
      ? `${c.metals[0].name.toLowerCase()} was ${fmt.usd(c.metals[0].then)} per oz on ${day}`
      : `${c.metals.map((m) => `${m.name} ${fmt.pct(m.pct, { digits: 2 })}`).join(' · ')} since ${day}${c.missing.length ? ` · no price for ${c.missing.join(', ').toLowerCase()}` : ''}`;
    text = `${pl(c.amount, `${fmt.usdSigned(c.amount)} (${fmt.pct(c.pct, { digits: 2 })})`)}<span class="muted">${esc(detail)}</span>`;
  }
  return `<div class="change" title="The spot price moving, on what you hold now. Purchases made since then are not counted as change.">
      <div class="choice small" role="group" aria-label="Change over">${tabs}</div><p class="delta">${text}</p></div>`;
}

// Lots that cannot be counted in full: no spot price for their metal (left out of the value), or no
// price paid entered (left out of "against what you paid"); and gifts, which are in the value but
// were never paid for. One short line, only when there are any.
function leftOutLine(t) {
  const words = [
    t.unpriced > 0 ? `${plural(t.unpriced, 'lot')} with no spot price ${t.unpriced === 1 ? 'is' : 'are'} left out of the value` : '',
    t.uncosted > 0 ? `${plural(t.uncosted, 'lot')} with no price paid ${t.uncosted === 1 ? 'is' : 'are'} left out of “against what you paid”` : '',
    t.gifts > 0 ? `${plural(t.gifts, 'gift')} ${t.gifts === 1 ? 'is' : 'are'} in the value but not in what you paid` : '',
  ].filter(Boolean);
  return words.length ? `<p class="delta"><span class="muted">${esc(words.join(' · '))}</span></p>` : '';
}

function drawDashboard() {
  const el = $('view-dashboard'), s = store.summary, t = s.totals;
  if (!store.loaded) { el.innerHTML = '<p class="muted" style="padding:40px 0">Reading your stack…</p>'; return; }
  if (!s.rows.length) {
    el.innerHTML = `<div class="card empty" style="margin-top:40px">
      <h2>Nothing in the stack yet</h2>
      <p>Add your first purchase, or import a backup from this app or from MyOunces.</p>
      <div class="btns"><button class="btn plain" type="button" data-act="import" data-focus="import">Import a backup</button>
      <button class="btn solid" type="button" data-act="add" data-focus="add-dash">${ICON.plus}Add purchase</button></div></div>`;
    return;
  }
  const g = grouping(s), one = g.held.length === 1 ? g.held[0] : null;

  // The gain that leads is spot now against spot on each purchase day; what was paid comes second.
  const leftOut = t.undated ? ` · ${plural(t.undated, 'purchase')} with no purchase-day price left out` : '';
  const delta = !s.hasSpot ? '<span class="muted">Waiting for a spot price. Weights and what you paid are shown meanwhile.</span>'
    : t.pl != null ? `${pl(t.pl, `${fmt.usdSigned(t.pl)} (${fmt.pct(t.plPct)})`)}<span class="muted">on the spot price since you bought${leftOut}</span>`
    : '<span class="muted">No purchase-day spot price yet, so there is no gain to show</span>';

  const byForm = FORM_KEYS.map((k) => [k, s.rows.filter((r) => r.form === k).reduce((a, r) => a + r.qty, 0)]).filter(([, n]) => n)
    .map(([k, n]) => `${pieces(n)} ${(n === 1 ? FORMS[k].name : FORMS[k].plural).toLowerCase()}`).join(', ');
  const biggest = [...g.held].sort((a, b) => (b.melt || 0) - (a.melt || 0) || b.oz - a.oz);
  // each: label, value (made here, so it may hold the gain's arrow), note
  const stats = [
    ['Worth when you bought', fmt.usd(t.basis), 'At the spot price on each purchase day'],
    ['Paid', fmt.usd(t.cost), t.premium != null ? `${overSpot(t.premium)} on those days` : one && one.avgPaidPerOz != null ? `Average ${fmt.usd(one.avgPaidPerOz)} per oz` : plural(t.lots, 'purchase')],
    ['Against what you paid', t.plPaid == null || !(t.cost > 0) ? fmt.DASH : pl(t.plPaid, fmt.usdSigned(t.plPaid)), t.plPaidPct == null || !(t.cost > 0) ? 'Melt value less what you paid' : `${fmt.pct(t.plPaidPct)} · melt value less what you paid`],
    one ? ['Fine weight', wt(one.oz, 4), `${pieces(t.qty)} ${t.qty === 1 ? 'piece' : 'pieces'}: ${byForm}`]
        : [`${biggest[0].name}, fine weight`, wt(biggest[0].oz, 4), biggest.slice(1).map((m) => `${m.name} ${wt(m.oz, 2)}`).join(' · ')],
  ];

  const sinceBought = g.held.map((m) => {
    const head = one ? '' : `<h3 class="metal-name">${m.name}</h3>`;
    if (m.spot == null) return `${head}<p class="sub">No spot price for ${m.name.toLowerCase()} yet.</p>`;
    if (m.avgSpotThenPerOz == null) return `${head}<p class="sub">${m.lots > 0 && s.rows.filter((r) => r.metal === m.key).every((r) => r.gift) ? `Only gifts, so there is no purchase day to measure from.` : 'No purchase-day spot price yet. Open a purchase under Purchases to enter one.'}</p>`;
    const gap = m.spot - m.avgSpotThenPerOz;
    const say = Math.abs(gap) < 0.005 ? `${m.name} is where it was when you bought` : `${m.name} is ${fmt.usd(Math.abs(gap))} ${gap > 0 ? 'above' : 'below'} its price when you bought`;
    const paid = m.avgPaidPerOz == null || !(m.cost > 0) ? '' : ` You paid ${fmt.usd(m.avgPaidPerOz)} per oz on average.`;
    return `${head}<p class="say">${say}</p><p class="sub">${fmt.pct(m.spot / m.avgSpotThenPerOz - 1)} per ounce against the average spot price on your purchase days.${paid}</p>${bullet(m)}`;
  }).join('');

  const basis = (x) => (s.hasSpot ? x.melt : x.oz) || 0;
  const whole = g.groups.reduce((a, x) => a + basis(x), 0);
  const share = (x) => (whole > 0 ? fmt.pct(basis(x) / whole, { signed: false, digits: 0 }) : fmt.DASH);
  const allocation = `<div class="seg" role="img" aria-label="${esc(g.groups.map((x) => `${x.label} ${share(x)}`).join(', '))}">
      ${g.groups.map((x) => `<div class="${x.slot}" style="flex:${Math.max(basis(x), 1e-9)}"></div>`).join('')}</div>
    <div class="rows">
      <div class="r h"><span>${g.byMetal ? 'Metal' : 'Form'}</span><span>Share</span><span>Pieces</span><span>Weight</span><span>Melt value</span></div>
      ${g.groups.map((x) => `<a class="r" href="#/holdings" data-filter="${g.byMetal ? 'metal' : 'form'}" data-value="${x.key}" data-focus="alloc:${x.key}" title="Show only ${esc(x.label.toLowerCase())} in Purchases"><span><i class="sw ${x.slot}"></i>${esc(x.label)}</span><span>${share(x)}</span><span>${pieces(x.qty)}</span><span>${wt(x.oz, 4)}</span><span>${fmt.usd(x.melt)}</span></a>`).join('')}
    </div>`;

  const ranked = s.hasSpot ? s.top : sortRows(s.rows, 'totalOz', 'desc');
  const size = (r) => (s.hasSpot ? r.melt : r.totalOz) || 0, most = size(ranked[0]) || 1;
  const rank = ranked.slice(0, 6).map((r, i) => `<a class="r" href="#/holdings" data-open="${esc(r.id)}" data-focus="rank:${esc(r.id)}" style="--r:${i}" title="Open ${esc(r.name)} in Purchases"><span class="nm">${esc(r.name)}</span><span>${esc(g.name(g.of(r)))}</span>
      <span><div class="bar ${g.slot(g.of(r))}" style="width:${(size(r) / most * 100).toFixed(1)}%"></div></span>
      <span>${s.hasSpot ? fmt.usd(r.melt) : wt(r.totalOz, 4)}</span><span class="muted">${s.hasSpot ? fmt.pct(r.share, { signed: false, digits: 0 }) : ''}</span></a>`).join('')
    + (ranked.length > 6 ? `<a class="more" href="#/holdings">All ${ranked.length} purchases</a>` : '');

  const recent = s.recent.slice(0, 4).map((r) => `<a class="r" href="#/holdings" data-open="${esc(r.id)}" data-focus="recent:${esc(r.id)}" title="Open ${esc(r.name)} in Purchases"><span class="muted">${fmt.date(r.date, { month: 'short', day: 'numeric' })}</span>
      <span class="nm">${esc(r.name)}<small>${esc([r.dealer, r.mint].filter(Boolean).join(' · ') || FORMS[r.form]?.name || '')}</small></span><span class="num">${r.gift ? '<span class="muted">Gift</span>' : fmt.usd(r.cost)}</span></a>`).join('');

  const metals = !g.byMetal ? '' : `<section class="card wide">
      <div class="hd"><h2>By metal</h2><span>Spot, weight and value</span></div>
      <div class="bd"><div class="rows metals" style="margin-top:0">
        <div class="r h"><span>Metal</span><span>Spot per oz</span><span>Weight</span><span>Paid</span><span>Melt value</span><span>Gain or loss</span></div>
        ${g.held.map((m) => `<a class="r" href="#/holdings" data-filter="metal" data-value="${m.key}" data-focus="metal:${m.key}" title="Show only ${m.name.toLowerCase()} in Purchases"><span><i class="sw ${g.slot(m.key)}"></i>${m.name}</span><span>${fmt.usd(m.spot)}</span><span>${wt(m.oz, 4)}</span><span>${fmt.usd(m.cost)}</span><span>${fmt.usd(m.melt)}</span>
          <span>${m.pl == null ? fmt.DASH : pl(m.pl, `${fmt.usdSigned(m.pl)}${m.plPct == null ? '' : ` (${fmt.pct(m.plPct)})`}`)}</span></a>`).join('')}
      </div></div></section>`;

  el.innerHTML = `
    <section class="lead">
      <div>
        <p class="label">Melt value</p>
        <p class="hero" id="hero">${fmt.usd(t.melt)}</p>
        <p class="delta">${delta}</p>
        ${leftOutLine(t)}
        ${changeLine(s)}
      </div>
      <button class="btn solid" type="button" data-act="add" data-focus="add-dash">${ICON.plus}Add purchase</button>
    </section>
    <section class="card stats">${stats.map(([l, v, n]) => `<div class="stat"><p class="label">${esc(l)}</p><p class="v">${v}</p><p class="n" title="${esc(n)}">${esc(n)}</p></div>`).join('')}</section>
    <div class="grid">
      <section class="card"><div class="hd"><h2>Since you bought</h2><span>Spot per troy ounce</span></div><div class="bd">${sinceBought}</div></section>
      <section class="card"><div class="hd"><h2>Allocation</h2><span>${s.hasSpot ? 'Share of melt value' : 'Share of fine weight'}</span></div><div class="bd">${allocation}</div></section>
    </div>
    <div class="grid">
      <section class="card"><div class="hd"><h2>Purchases by value</h2><span>${s.hasSpot ? 'Share of melt value' : 'By fine weight'}</span></div><div class="bd rank">${rank}</div></section>
      <section class="card"><div class="hd"><h2>Recent purchases</h2><span>Paid</span></div><div class="bd list">${recent}</div></section>
      ${metals}
    </div>
    <div style="height:40px"></div>`;

  // what changed since the last draw is shown changing: the melt value, and each marker on its scale
  changeNumber($('hero'), ui.last.melt, t.melt, fmt.usd);
  ui.last.melt = t.melt;
  for (const dot of el.querySelectorAll('[data-dot]')) {
    glide(dot, 'left', ui.last.dot[dot.dataset.dot], dot.style.left);
    ui.last.dot[dot.dataset.dot] = dot.style.left;
  }
}

// ---------------------------------------------------------------- holdings

const COLS = [
  { key: 'name', label: 'Product', first: 'asc' },
  { key: 'date', label: 'Bought', first: 'desc' },
  { key: 'qty', label: 'Qty', first: 'desc' },
  { key: 'totalOz', label: 'Weight', first: 'desc' },
  { key: 'cost', label: 'Paid', first: 'desc' },
  { key: 'melt', label: 'Melt', first: 'desc' },
  { key: 'pl', label: 'Gain or loss', first: 'desc', hint: 'Spot now against spot on the day you bought' },
];

// What a dashboard row narrowed the table to, as words: "Bars", "Gold".
const filterName = () => (!ui.filter ? '' : ui.filter.kind === 'metal' ? METALS[ui.filter.value]?.name : FORMS[ui.filter.value]?.plural) || '';
const narrowed = () => (ui.filter ? store.summary.rows.filter((r) => r[ui.filter.kind] === ui.filter.value) : store.summary.rows);
const shown = () => sortRows(filterRows(narrowed(), ui.query), prefs.sort.key, prefs.sort.dir);

// The details kept with a purchase: a bar's serial number and seal, and where it is. (The year on
// a coin goes beside its form.)
const details = (r) => [
  r.form === 'bar' && r.serial ? `No. ${r.serial}` : '',
  r.form === 'bar' && r.sealed ? 'Sealed in assay' : '',
  r.storage ? `Kept in ${r.storage}` : '',
].filter(Boolean).join(' · ');

// On paper only: the day, the spot prices the values were worked out from, and what is shown.
const SORT_WORDS = { name: ['A to Z', 'Z to A'], date: ['oldest first', 'newest first'] };
function drawPrint(rows, all) {
  const spot = store.spot;
  const prices = !spot ? '' : METAL_KEYS.filter((k) => rows.some((r) => r.metal === k))
    .map((k) => `${METALS[k].name} ${fmt.usd(store.summary.metals.find((m) => m.key === k)?.spot)} per oz`).join(' · ');
  const at = spot?.fetchedAt ? new Date(spot.fetchedAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
  const col = COLS.find((c) => c.key === prefs.sort.key) || COLS[0];
  const order = (SORT_WORDS[col.key] || ['lowest first', 'highest first'])[prefs.sort.dir === 'asc' ? 0 : 1];
  const only = [ui.filter ? `${filterName().toLowerCase()} only` : '', ui.query.trim() ? `matching “${ui.query.trim()}”` : ''].filter(Boolean).join(', ');
  $('print-head').innerHTML = `<h1>Portfolio Tracker: purchases</h1>
    <p>Printed ${fmt.date(today())}${prices ? ` · Spot ${spot.stale ? 'last known, from' : 'at'} ${esc(at)}: ${esc(prices)}` : ' · No spot price'}</p>
    <p>${rows.length < all ? `${fmt.num(rows.length)} of ${plural(all, 'purchase')}` : plural(all, 'purchase')}${only ? ` (${esc(only)})` : ''} · sorted by ${col.label.toLowerCase()}, ${order}</p>`;
  const free = rows.filter((r) => !r.gift && !(r.cost > 0)).length, undated = rows.filter((r) => !r.gift && r.basis == null).length, gifts = rows.filter((r) => r.gift).length;
  $('print-foot').textContent = 'Melt is the fine weight at the spot price above. Gain or loss is melt against what the metal was worth at spot on the day of each purchase; “over spot” is what was paid above that worth.'
    + (free ? ` ${plural(free, 'purchase')} ${free === 1 ? 'has' : 'have'} no price paid entered and ${free === 1 ? 'adds' : 'add'} nothing to Paid.` : '')
    + (undated ? ` ${plural(undated, 'purchase')} ${undated === 1 ? 'has' : 'have'} no purchase-day spot price and ${undated === 1 ? 'is' : 'are'} left out of the gain.` : '')
    + (gifts ? ` ${plural(gifts, 'gift')} ${gifts === 1 ? 'is' : 'are'} in the melt value but not in Paid or the gain.` : '');
}

function drawTable() {
  const s = store.summary, g = grouping(s), rows = shown(), all = s.rows.length;
  const one = g.held.length === 1 ? g.held[0] : null;
  $('holdmeta').textContent = !all ? '' : [plural(all, 'purchase'), one ? wt(one.oz, 4) : plural(g.held.length, 'metal'), s.hasSpot ? `melt ${fmt.usd(s.totals.melt)}` : ''].filter(Boolean).join(' · ');
  // one filled button at a time: while the form is open, its Save button is the one
  const add = $('add-btn');
  add.classList.toggle('solid', !ui.editing);
  add.classList.toggle('plain', Boolean(ui.editing));
  if (ui.editing === 'new') add.setAttribute('aria-pressed', 'true'); else add.removeAttribute('aria-pressed');
  $('filters').hidden = !ui.filter;
  $('filters').innerHTML = !ui.filter ? '' : `<span class="muted">Showing only</span><button class="chip" type="button" data-act="unfilter" data-focus="unfilter" aria-label="${esc(filterName())}: show everything again">${esc(filterName())}<svg viewBox="0 0 14 14" aria-hidden="true"><path d="M3.5 3.5l7 7M10.5 3.5l-7 7"/></svg></button>`;
  drawPrint(rows, all);

  if (!store.loaded) { $('table').innerHTML = '<p class="muted" style="padding:24px">Reading your stack…</p>'; return; }
  if (!all) {
    $('table').innerHTML = `<div class="empty"><h2>Nothing in the stack yet</h2><p>Add your first purchase, or import a backup from this app or from MyOunces.</p></div>`;
    return;
  }

  const head = COLS.map((c) => {
    const on = prefs.sort.key === c.key;
    return `<th${c.hint ? ` title="${c.hint}"` : ''}${on ? ` aria-sort="${prefs.sort.dir === 'asc' ? 'ascending' : 'descending'}"` : ''}><button class="sort" type="button" data-sort="${c.key}" data-focus="sort:${c.key}">${c.label}${on ? `<span aria-hidden="true">${prefs.sort.dir === 'asc' ? '↑' : '↓'}</span>` : ''}</button>${c.key === 'totalOz' ? `<button class="unit" type="button" data-unit data-focus="unit" title="Show weights in ${prefs.unit === 'g' ? 'troy ounces' : 'grams'}" aria-label="Weights are in ${prefs.unit === 'g' ? 'grams' : 'troy ounces'}. Switch to ${prefs.unit === 'g' ? 'troy ounces' : 'grams'}">${prefs.unit}</button>` : ''}</th>`;
  }).join('') + '<th class="act"><span class="sr">Actions</span></th>';

  const body = rows.map((r) => `<tr data-key="${esc(r.id)}" class="${r.id === ui.editing ? 'sel' : ''}${ui.fresh.has(r.id) ? ' fresh' : ''}">
      <td class="nm"><b>${esc(r.name)}</b><small><i class="sw ${g.slot(g.of(r))}"></i>${esc([g.byMetal ? `${METALS[r.metal]?.name || r.metal} ${(FORMS[r.form]?.name || r.form).toLowerCase()}` : FORMS[r.form]?.name || r.form, r.form !== 'bar' && r.year ? String(r.year) : '', r.dealer, r.mint].filter(Boolean).join(' · '))}${details(r) ? `<br>${esc(details(r))}` : ''}${r.notes ? `<br>${esc(r.notes)}` : ''}</small></td>
      <td>${r.gift ? '<span class="muted">Gift</span>' : `${fmt.date(r.date)}<small>${r.spotThen == null ? 'no spot price' : `spot ${fmt.usd(r.spotThen)}${r.spotAtPurchaseSource === 'manual' ? ', yours' : ''}`}</small>`}</td>
      <td>${pieces(r.qty)}</td>
      <td>${wtPiece(r.unitOz)}${r.qty === 1 ? '' : ' each'}<small>${r.qty === 1 ? wtOther(r.unitOz) : `${wt(r.totalOz, 4)} in all`}</small></td>
      <td>${r.gift ? '<span class="muted">Gift</span>' : `${fmt.usd(r.cost)}<small>${overSpot(r.premium)}</small>`}</td>
      <td>${fmt.usd(r.melt)}<small>${r.melt == null ? '' : fmt.pct(r.share, { signed: false, digits: 0 })}</small></td>
      <td>${r.pl == null ? fmt.DASH : pl(r.pl, fmt.usdSigned(r.pl))}<small>${r.plPct == null ? '' : fmt.pct(r.plPct)}</small></td>
      <td class="act"><span class="acts">
        <button class="iconbtn" type="button" data-edit="${esc(r.id)}" data-focus="edit:${esc(r.id)}" aria-label="Change ${esc(r.name)}">${ICON.edit}</button>
        <button class="iconbtn" type="button" data-remove="${esc(r.id)}" data-focus="remove:${esc(r.id)}" aria-label="Remove ${esc(r.name)}">${ICON.remove}</button>
      </span></td></tr>`).join('');

  const sum = (k) => rows.reduce((a, r) => a + (r[k] || 0), 0);
  const of = (list, k) => list.reduce((a, r) => a + (r[k] || 0), 0);
  const dated = rows.filter((r) => r.basis != null), priced = dated.filter((r) => r.cost > 0);
  const missing = rows.filter((r) => !r.gift && r.basis == null).length, gifts = rows.filter((r) => r.gift).length; // a gift has no day: not missing one
  const cost = sum('cost'), melt = s.hasSpot ? sum('melt') : null, basis = of(dated, 'basis');
  const gain = !s.hasSpot || !dated.length ? null : of(dated, 'melt') - basis;
  const premium = priced.length ? of(priced, 'cost') - of(priced, 'basis') : null;
  const sameMetal = rows.every((r) => r.metal === rows[0]?.metal);
  const foot = !rows.length ? '' : `<tfoot><tr>
      <td>Total<small>${rows.length < all ? `${rows.length} of ${plural(all, 'purchase')}` : plural(rows.length, 'purchase')}</small></td>
      <td></td><td>${pieces(sum('qty'))}</td><td>${sameMetal ? wt(sum('totalOz'), 4) : fmt.DASH}</td>
      <td>${fmt.usd(cost)}<small>${overSpot(premium)}</small></td>
      <td>${fmt.usd(melt)}</td>
      <td>${gain == null ? fmt.DASH : pl(gain, fmt.usdSigned(gain))}<small>${gain == null || !(basis > 0) ? '' : fmt.pct(gain / basis)}${gain != null && missing ? ` · ${missing} left out` : ''}${gain != null && gifts ? ` · ${plural(gifts, 'gift')} not counted` : ''}</small></td><td class="act"></td></tr></tfoot>`;

  const draw = () => { $('table').innerHTML = `<table><thead><tr>${head}</tr></thead><tbody>${body || `<tr><td colspan="8" style="text-align:left;padding:24px 20px">${ui.query.trim() ? `Nothing matches “${esc(ui.query.trim())}”${ui.filter ? ` among the ${esc(filterName().toLowerCase())}` : ''}.` : `No ${esc(filterName().toLowerCase())} in the stack.`}</td></tr>`}</tbody>${foot}</table>`; };
  // after a sort, an addition or a removal the rows slide to their new places; otherwise they are just drawn
  if (ui.moveRows) flip($('table'), draw); else draw();
  ui.moveRows = false;
}

// A purchase just added or changed: its row is marked for a moment.
function markFresh(id) {
  ui.fresh.add(id);
  setTimeout(() => ui.fresh.delete(id), 1700);
}

// ---------------------------------------------------------------- the form

const FIELDS = { name: 'f-name', qty: 'f-qty', weight: 'f-weight', cost: 'f-cost', spot: 'f-spot', year: 'f-year' };
const NEXT_YEAR = new Date().getFullYear() + 1; // the latest year a coin can carry

// A bar has a serial number and may be sealed in its assay card; a coin or a round has a year.
// What is typed in a field that goes out of view is kept, so changing the form by mistake loses nothing.
function fitForm() {
  const form = new FormData($('form')).get('form') || 'other';
  $('serial-field').hidden = $('sealed-field').hidden = form !== 'bar';
  $('year-field').hidden = form !== 'coin' && form !== 'round';
  $('kept-row').classList.toggle('solo', form === 'other');
}

// The purchase-day spot price in the form. It is looked up by the server unless a price is typed.
const SPOT_HINT = {
  auto: 'Looked up when you save.',
  history: 'Looked up for that day. Type over it to correct it.',
  live: 'The price when you added it. Type over it to correct it.',
  manual: 'Yours. Empty it to have it looked up.',
};
function spotHint(kind) { ui.spotKind = kind; $('h-spot').textContent = $('f-gift').checked ? GIFT_HINT : SPOT_HINT[kind]; }

// A gift: what was paid, the day and that day's spot do not apply. The three fields go hollow
// (emptied, greyed, out of the tab order, their errors cleared); switched off, they come back empty,
// the day set to today as for a new purchase.
const GIFT_HINT = 'A gift: it counts in the melt value, not in what you paid or the gain since you bought.';
const GIFT_FIELDS = ['f-cost', 'f-date', 'f-spot'];
function giftMode(on, { fresh = false } = {}) {
  for (const id of GIFT_FIELDS) {
    const f = $(id);
    if (on || fresh) f.value = '';
    f.disabled = on;
    f.removeAttribute('aria-invalid');
    // a placeholder ("Looked up", "0.00") would read as if something were there
    if (on) { f.dataset.placeholder ??= f.placeholder; f.placeholder = ''; } else if (f.dataset.placeholder != null) f.placeholder = f.dataset.placeholder;
  }
  for (const k of ['cost', 'spot']) { $('e-' + k).hidden = true; $('e-' + k).textContent = ''; }
  if (!on && fresh) {
    $('f-date').value = today();
    ui.spotTouched = true; // emptied: looked up again when saved
  }
  spotHint(on ? ui.spotKind : $('f-spot').value.trim() === '' ? 'auto' : ui.spotKind);
}

function setUpForm() {
  $('f-preset').innerHTML = '<option value="">Choose one to fill the form</option>' + PRESETS.map((p, i) => `<option value="${i}">${esc(p.name)}</option>`).join('');
  $('f-metal').innerHTML = METAL_KEYS.map((k) => `<option value="${k}">${METALS[k].name}</option>`).join('');
  $('f-form').innerHTML = FORM_KEYS.map((k) => `<label><input class="sr" type="radio" name="form" value="${k}" id="f-form-${k}"><span>${FORMS[k].name}</span></label>`).join('');
}

function putInForm(it) {
  $('f-name').value = it.name || '';
  $('f-metal').value = METALS[it.metal] ? it.metal : 'gold';
  ($('f-form-' + it.form) || $('f-form-other')).checked = true;
  $('f-qty').value = it.qty ?? 1;
  $('f-weight').value = it.weight ?? '';
  $('f-unit').value = it.weightUnit || 'oz';
  $('f-cost').value = it.costPerUnit === '' || it.costPerUnit == null ? '' : it.costPerUnit;
  $('f-date').value = it.date || '';
  $('f-spot').value = it.spotAtPurchase > 0 ? Math.round(it.spotAtPurchase * 100) / 100 : '';
  ui.spotTouched = false;
  $('f-gift').checked = it.gift === true;
  giftMode(it.gift === true);
  spotHint(it.spotAtPurchase > 0 ? it.spotAtPurchaseSource || 'history' : 'auto');
  $('f-dealer').value = it.dealer || '';
  $('f-mint').value = it.mint || '';
  $('f-storage').value = it.storage || '';
  $('f-serial').value = it.serial || '';
  $('f-sealed').checked = it.sealed === true;
  $('f-year').value = it.year || '';
  $('f-notes').value = it.notes || '';
  fitForm();
}

function readForm() {
  const fd = new FormData($('form'));
  const n = (k) => (String(fd.get(k) ?? '').trim() === '' ? NaN : Number(fd.get(k)));
  return {
    name: String(fd.get('name') || '').trim(), metal: fd.get('metal'), form: fd.get('form') || 'other',
    qty: n('qty'), weight: n('weight'), weightUnit: fd.get('weightUnit'),
    costPerUnit: String(fd.get('costPerUnit') ?? '').trim() === '' ? 0 : Number(fd.get('costPerUnit')),
    date: fd.get('date') || '', dealer: String(fd.get('dealer') || '').trim(), mint: String(fd.get('mint') || '').trim(), notes: String(fd.get('notes') || '').trim(),
    storage: String(fd.get('storage') || '').trim(), serial: String(fd.get('serial') || '').trim(), sealed: fd.get('sealed') === 'on', gift: fd.get('gift') === 'on',
    year: String(fd.get('year') ?? '').trim() === '' ? null : Number(fd.get('year')),
  };
}

function check(d) {
  const e = {};
  if (!d.name) e.name = 'Give the purchase a name.';
  if (!(d.qty > 0) || $('f-qty').validity.badInput) e.qty = 'Enter how many pieces, more than 0 (a fraction like 0.5 is fine).';
  if (!(d.weight > 0)) e.weight = 'Enter the fine weight of one piece.';
  // a gift's price and spot fields are hollow: nothing in them to check
  // a number field holding text the browser cannot read ("1,500") reads as empty: said, not saved as nothing
  if (!d.gift && (!(d.costPerUnit >= 0) || $('f-cost').validity.badInput)) e.cost = 'Enter what one piece cost, as a plain number like 1500.50, or leave it empty.';
  const spot = $('f-spot').value.trim();
  if (!d.gift && ($('f-spot').validity.badInput || (ui.spotTouched && spot !== '' && !(Number(spot) > 0)))) e.spot = 'Enter a price above zero, or leave it empty.';
  if (!$('year-field').hidden && ($('f-year').validity.badInput || (d.year != null && !(Number.isInteger(d.year) && d.year >= 1 && d.year <= NEXT_YEAR)))) e.year = `Enter a year up to ${NEXT_YEAR}, or leave it empty.`;
  return e;
}

function showErrors(e = {}) {
  for (const [k, id] of Object.entries(FIELDS)) {
    const msg = e[k], out = $('e-' + k);
    out.hidden = !msg;
    out.textContent = msg || '';
    if (msg) $(id).setAttribute('aria-invalid', 'true'); else $(id).removeAttribute('aria-invalid');
  }
  $('e-form').hidden = !e.form;
  $('e-form').textContent = e.form || '';
}

// What the purchase in the form is worth today.
function reckon() {
  if (!ui.editing) return;
  const d = readForm();
  const oz = d.qty > 0 && d.weight > 0 ? d.qty * toOz(d.weight, d.weightUnit) : null;
  const price = store.spot?.prices?.[d.metal]?.price;
  const melt = oz != null && Number.isFinite(price) ? oz * price : null;
  const cost = d.qty > 0 && d.costPerUnit > 0 ? d.qty * d.costPerUnit : null;
  const then = Number($('f-spot').value), basis = oz != null && then > 0 ? oz * then : null;
  $('reckon').innerHTML = `<div><dt>Melt value today</dt><dd>${fmt.usd(melt)}</dd></div>`
    + (oz != null ? `<div><dt>Fine weight</dt><dd>${wt(oz, 4)}</dd></div>` : '')
    + (d.gift ? '<div><dt>Paid</dt><dd>Nothing: a gift</dd></div>' : '')
    + (cost != null ? `<div><dt>Paid</dt><dd>${fmt.usd(cost)}</dd></div>` : '')
    + (basis != null && cost != null ? `<div><dt>Paid against spot that day</dt><dd>${overSpot(cost - basis)}</dd></div>` : '')
    + (melt != null && basis != null ? `<div><dt>Gain or loss on spot</dt><dd>${pl(melt - basis, `${fmt.usdSigned(melt - basis)} (${fmt.pct((melt - basis) / basis)})`)}</dd></div>` : '');
}

function openForm(id, back) {
  const it = id === 'new' ? blankItem() : store.items.find((x) => x.id === id);
  if (!it) return;
  ui.editing = id;
  ui.back = back || (id === 'new' ? 'add' : `edit:${id}`);
  $('panel-title').textContent = id === 'new' ? 'Add a purchase' : 'Change a purchase';
  $('save').textContent = id === 'new' ? 'Save purchase' : 'Save changes';
  $('preset-field').hidden = id !== 'new';
  $('f-preset').value = '';
  putInForm(it);
  const uniq = (k) => [...new Set(store.items.map((x) => x[k]).filter(Boolean))].sort().map((v) => `<option value="${esc(v)}">`).join('');
  $('dealers').innerHTML = uniq('dealer');
  $('mints').innerHTML = uniq('mint');
  $('storages').innerHTML = uniq('storage');
  showErrors();
  $('panel').hidden = false;
  $('cols').classList.add('open');
  drawTable();
  reckon();
  (id === 'new' ? $('f-preset') : $('f-name')).focus();
  $('panel').scrollIntoView({ block: 'nearest' });
  if (id !== 'new') $('table').querySelector('tr.sel')?.scrollIntoView({ block: 'nearest' });
}

async function closeForm(returnFocus = true) {
  if (!ui.editing) return;
  ui.editing = null;
  await leave($('panel'), [{ opacity: 1, translate: '0 0' }, { opacity: 0, translate: '16px 0' }]);
  if (ui.editing) return; // opened again meanwhile
  $('panel').hidden = true;
  $('cols').classList.remove('open');
  drawTable();
  if (returnFocus) (document.querySelector(`[data-focus="${CSS.escape(ui.back || 'add')}"]`) || $('add-btn')).focus();
}

async function saveForm() {
  const d = readForm(), e = check(d);
  showErrors(e);
  const bad = Object.keys(FIELDS).find((k) => e[k]);
  if (bad) { $(FIELDS[bad]).focus(); return; }
  // a typed price is kept as yours; an emptied field asks for a fresh lookup; untouched, the server decides
  const typed = $('f-spot').value.trim();
  if (ui.spotTouched && !d.gift) Object.assign(d, typed === '' ? { spotAtPurchaseSource: 'auto' } : { spotAtPurchase: Number(typed), spotAtPurchaseSource: 'manual' });
  $('save').disabled = true;
  try {
    const adding = ui.editing === 'new';
    ui.moveRows = true;
    const it = adding ? await store.add(d) : await store.update(ui.editing, d);
    markFresh(it.id);
    if (adding) ui.back = 'add';
    toast(`${adding ? 'Added' : 'Saved'} ${it.name}${it.gift ? ', a gift' : ''}.${it.gift || it.spotAtPurchase > 0 ? '' : ` No spot price was found for ${fmt.date(it.date)}: open it to enter one.`}`);
    closeForm();
  } catch (err) {
    showErrors({ form: `Could not save: ${err.message}` });
  } finally {
    $('save').disabled = false;
  }
}

// A double-click on Remove must not take the row that moves up under the pointer: while one
// removal runs, and for half a second after, Remove does nothing.
let removing = false, removeHold = 0;
async function removeItem(id) {
  if (removing || Date.now() < removeHold) return;
  removing = true;
  const order = shown().map((r) => r.id), i = order.indexOf(id), next = order[i + 1] || order[i - 1];
  try {
    ui.moveRows = true;
    const gone = await store.remove(id);
    if (ui.editing === id) closeForm(false);
    // focus goes to the next row's Change button, not its Remove button: a second Enter must not remove another
    (document.querySelector(`[data-focus="edit:${CSS.escape(next || '')}"]`) || $('add-btn')).focus();
    toast(`Removed ${gone.name}.`, 'Undo', async () => {
      const { id: _id, createdAt: _at, unitOz: _oz, ...rest } = gone;
      ui.moveRows = true;
      markFresh((await store.add(rest)).id);
      drawTable();
      toast(`Put ${gone.name} back.`);
    });
  } catch (err) {
    toast(`Could not remove it: ${err.message}`);
  } finally {
    removing = false;
    removeHold = Date.now() + 500;
  }
}

// ---------------------------------------------------------------- import, toast

async function pickFile(file) {
  if (!file) return;
  try {
    let json;
    try { json = JSON.parse(await file.text()); } catch { throw new Error('That file is not JSON.'); }
    const items = parseBackup(json);
    // what a MyOunces backup held that the app cannot take (a metal or a weight it does not know)
    const skipped = items.skipped || [];
    const why = [...new Set(skipped.map((x) => x.why).filter(Boolean))].slice(0, 3).join('; ');
    const skips = skipped.length ? ` ${plural(skipped.length, 'purchase')} will be skipped${why ? `: ${why}` : ''}.` : '';
    if (!items.length) throw new Error(`That backup holds no purchases.${skips}`);
    ui.importing = { json, count: items.length };
    // those with no date that can be read would be measured from today: say which, before anything is added
    const undated = items.undated || [], some = undated.slice(0, 5).map((x) => String(x.name || 'no name').slice(0, 60)).join(', ');
    const dated = undated.length ? ` ${plural(undated.length, 'purchase')} without a date that can be read will be dated today: ${some}${undated.length > 5 ? ` and ${undated.length - 5} more` : ''}. Set the right day on each afterwards, or its gain counts from today.` : '';
    $('import-found').textContent = `${file.name} holds ${plural(items.length, 'purchase')}.${skips}${dated}`;
    $('import-ask').hidden = false;
    $('import-sure').hidden = true;
    document.querySelector('[data-act="import-replace"]').hidden = store.items.length === 0;
    if (!$('import-dialog').open) $('import-dialog').showModal();
  } catch (err) {
    toast(err.message);
  }
}

async function runImport(mode) {
  const before = store.items.length, job = ui.importing;
  $('import-dialog').close();
  ui.importing = null;
  if (!job) return;
  try {
    await store.importData(job.json, mode);
    toast(mode === 'replace' ? `Stack replaced: ${plural(store.items.length, 'purchase')}.` : `${fmt.num(store.items.length - before)} added, ${plural(store.items.length, 'purchase')} in all.`);
  } catch (err) {
    toast(`Could not import: ${err.message}`);
  }
}

// One toast at a time. One with an Undo is never replaced: what comes meanwhile waits its turn.
let toastTimer = null, toastCount = 0, undoUp = false;
const toastQueue = [];
const nextToast = () => { const n = toastQueue.shift(); if (n) toast(...n); };
function toast(text, label, run) {
  if (undoUp) { toastQueue.push([text, label, run]); return; }
  const el = $('toast');
  el.innerHTML = `<span>${esc(text)}</span>${label ? `<button type="button">${esc(label)}</button>` : ''}`;
  el.hidden = false;
  undoUp = Boolean(label);
  const mine = ++toastCount;
  const away = () => leave(el, [{ opacity: 1, translate: '0 0' }, { opacity: 0, translate: '0 8px' }]).then(() => { if (mine === toastCount) { el.hidden = true; undoUp = false; nextToast(); } });
  // an Undo stays 12 seconds, and for as long as the pointer or the keyboard is on it
  const wait = () => { clearTimeout(toastTimer); toastTimer = setTimeout(away, label ? 12000 : 4000); };
  el.onmouseenter = el.onfocusin = () => clearTimeout(toastTimer);
  el.onmouseleave = el.onfocusout = wait;
  wait();
  if (label) el.querySelector('button').onclick = async () => {
    clearTimeout(toastTimer);
    el.hidden = true;
    undoUp = false;
    try { await run(); } catch (err) { toast(err.message); }
    if (el.hidden) nextToast();
  };
}

// ---------------------------------------------------------------- drawing and listening

const money = financeViews({ $, esc, pl, plural, store, toast });
const DRAW = { networth: money.drawNetWorth, spending: money.drawSpending, investments: money.drawInvestments, liabilities: money.drawLiabilities, subscriptions: money.drawSubscriptions, accounts: money.drawAccounts };

function render() {
  const key = document.activeElement?.dataset?.focus;
  // what was open in the view ("Show as a table", the Export menu) stays open across the draw
  const view = $('view-' + ui.route);
  const open = [...view.querySelectorAll('details[data-keep][open]')].map((x) => x.dataset.keep);
  drawTop();
  for (const r of Object.keys(ROUTES)) $('view-' + r).hidden = ui.route !== r;
  if (DRAW[ui.route]) DRAW[ui.route](view);
  else {
    // Gold and Purchases are drawn into parts of the page that stay, so a failure is said in the banner
    let failed = '';
    try {
      if (ui.route === 'dashboard') drawDashboard();
      else { if (ui.editing && ui.editing !== 'new' && !store.items.some((x) => x.id === ui.editing)) closeForm(false); drawTable(); reckon(); }
    } catch (err) { console.error(err); failed = `This page could not be shown in full: ${err.message}. Reload to try again.`; }
    if (failed !== ui.failed) { ui.failed = failed; drawTop(); }
  }
  for (const k of open) view.querySelector(`details[data-keep="${CSS.escape(k)}"]`)?.setAttribute('open', '');
  if (ui.arriving && store.loaded) { ui.arriving = false; enter($('view-' + ui.route)); }
  if (key && document.activeElement?.dataset?.focus !== key) document.querySelector(`[data-focus="${CSS.escape(key)}"]`)?.focus();
}

// To Holdings from a dashboard row, without waiting for the address to change.
function toHoldings() {
  if (ui.route !== 'holdings') { ui.arriving = true; ui.route = 'holdings'; location.hash = '#/holdings'; }
  render();
}

function route() {
  // only #/name is a view: the skip link's #main moves the focus and leaves the view as it is
  if (location.hash && !location.hash.startsWith('#/') && ui.routed) return;
  ui.routed = true;
  const raw = location.hash.replace(/^#\/?/, '').split('/')[0];
  const name = Object.hasOwn(ALIASES, raw) ? ALIASES[raw] : raw;
  const to = Object.hasOwn(ROUTES, name) ? name : 'networth';
  if (to !== ui.route) ui.arriving = true;
  ui.route = to;
  document.title = `Portfolio Tracker · ${ROUTES[ui.route]}`;
  render();
}

document.addEventListener('click', (e) => {
  const on = (sel) => e.target.closest(sel);
  let b;
  if ((b = on('#themes [data-theme]'))) return choose({ theme: b.dataset.theme }, `theme:${b.dataset.theme}`);
  if ((b = on('#gainloss [data-gl]'))) return choose({ gainLoss: b.dataset.gl }, `gl:${b.dataset.gl}`);
  if ((b = on('#motions [data-motion]'))) return choose({ motion: b.dataset.motion }, `motion:${b.dataset.motion}`);
  if ((b = on('#pairs [data-marks]'))) return choose({ marks: b.dataset.marks }, `marks:${b.dataset.marks}`);
  if ((b = on('#combos [data-palette]'))) return choose({ palette: Number(b.dataset.palette) }, `palette:${b.dataset.palette}`);
  if (money.click(e, render)) return;
  if ((b = on('[data-unit]'))) { prefs.unit = prefs.unit === 'g' ? 'oz' : 'g'; keep(); return render(); }
  if ((b = on('[data-sort]'))) {
    const col = COLS.find((c) => c.key === b.dataset.sort);
    prefs.sort = prefs.sort.key === col.key ? { key: col.key, dir: prefs.sort.dir === 'asc' ? 'desc' : 'asc' } : { key: col.key, dir: col.first };
    keep();
    ui.moveRows = true;
    return render();
  }
  if ((b = on('[data-edit]'))) return openForm(b.dataset.edit);
  if ((b = on('[data-remove]'))) return removeItem(b.dataset.remove);
  if ((b = on('[data-change]'))) { prefs.change = Number(b.dataset.change); keep(); return render(); }
  // a dashboard row: a purchase opens in Holdings; a form or a metal narrows Holdings to it
  if ((b = on('a[data-open], a[data-filter]')) && !(e.metaKey || e.ctrlKey || e.shiftKey)) {
    e.preventDefault();
    ui.query = $('search').value = '';
    ui.filter = b.dataset.filter ? { kind: b.dataset.filter, value: b.dataset.value } : null;
    toHoldings();
    return b.dataset.open ? openForm(b.dataset.open) : undefined;
  }
  // anywhere on a row of the table opens it, unless words in it were being selected
  if ((b = on('#table tbody tr[data-key]')) && !on('button, a')) {
    if (b.dataset.key !== ui.editing && !String(getSelection()).trim()) openForm(b.dataset.key);
    return;
  }
  if (!(b = on('[data-act]'))) return;
  const act = b.dataset.act;
  if (act === 'print') return window.print();
  if (act === 'unfilter') { ui.filter = null; render(); return $('search').focus(); }
  if (act === 'add') {
    if (ui.route !== 'holdings') { location.hash = '#/holdings'; ui.route = 'holdings'; render(); }
    return ui.editing === 'new' ? $('f-preset').focus() : openForm('new', 'add');
  }
  if (act === 'close') return closeForm();
  if (act === 'import') { $('file').value = ''; return $('file').click(); }
  if (act === 'import-cancel') { ui.importing = null; return $('import-dialog').close(); }
  if (act === 'import-merge') return runImport('merge');
  if (act === 'import-replace') {
    $('import-warn').textContent = `Replace the ${plural(store.items.length, 'purchase')} in your stack with the ${fmt.num(ui.importing.count)} in this file?`;
    $('import-ask').hidden = true;
    $('import-sure').hidden = false;
    return document.querySelector('[data-act="import-back"]').focus();
  }
  if (act === 'import-back') { $('import-ask').hidden = false; $('import-sure').hidden = true; return; }
  if (act === 'import-replace-yes') return runImport('replace');
});

$('refresh').addEventListener('click', () => { store.refreshSpot(true); finance.refresh(true); });
$('file').addEventListener('change', (e) => pickFile(e.target.files[0]));
$('search').addEventListener('input', (e) => { ui.query = e.target.value; drawTable(); });
$('form').addEventListener('submit', (e) => { e.preventDefault(); saveForm(); });
$('form').addEventListener('input', (e) => {
  const field = Object.entries(FIELDS).find(([, id]) => id === e.target.id);
  if (field && e.target.hasAttribute('aria-invalid')) { e.target.removeAttribute('aria-invalid'); $('e-' + field[0]).hidden = true; }
  if (e.target.id === 'f-gift') giftMode(e.target.checked, { fresh: true });
  if (e.target.id === 'f-spot') { ui.spotTouched = true; spotHint(e.target.value.trim() === '' ? 'auto' : 'manual'); }
  // another day or metal has another price: a looked-up one is dropped, a typed one is yours and stays
  if ((e.target.id === 'f-date' || e.target.id === 'f-metal') && ui.spotKind !== 'manual' && !$('f-gift').checked) { $('f-spot').value = ''; ui.spotTouched = true; spotHint('auto'); }
  if (e.target.name === 'form') fitForm();
  reckon();
});
$('f-preset').addEventListener('change', (e) => {
  const p = PRESETS[Number(e.target.value)];
  if (e.target.value === '' || !p) return;
  putInForm({ ...readForm(), costPerUnit: $('f-cost').value, ...p, mint: p.mint || $('f-mint').value });
  showErrors();
  reckon();
});
$('import-dialog').addEventListener('close', () => { ui.importing = null; });
// Every dialog (import, disconnect, subscription) closes on a click on the dimmed surround: pressed
// and let go outside its box, so a click on its own padding or a drag out of a field does not close
// it. Not while a save in it is running (its button is aria-busy): then Escape waits too.
for (const dlg of document.querySelectorAll('dialog.dialog')) {
  let downOutside = false;
  const outside = (e) => { const r = dlg.getBoundingClientRect(); return e.target === dlg && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom); };
  const busy = () => Boolean(dlg.querySelector('[aria-busy="true"]'));
  dlg.addEventListener('pointerdown', (e) => { downOutside = outside(e); });
  dlg.addEventListener('click', (e) => { if (downOutside && outside(e) && !busy()) dlg.close(); downOutside = false; });
  dlg.addEventListener('cancel', (e) => { if (busy()) e.preventDefault(); });
}

// a backup dropped anywhere on the page
const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
addEventListener('dragover', (e) => { if (hasFiles(e)) { e.preventDefault(); document.documentElement.classList.add('drop'); } });
addEventListener('dragleave', (e) => { if (!e.relatedTarget) document.documentElement.classList.remove('drop'); });
addEventListener('drop', (e) => { if (!hasFiles(e)) return; e.preventDefault(); document.documentElement.classList.remove('drop'); pickFile(e.dataTransfer.files[0]); });

addEventListener('keydown', (e) => {
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '');
  const layered = document.querySelector('dialog[open], [popover]:popover-open');
  if (e.key === '/' && ui.route === 'holdings' && !typing && !layered) { e.preventDefault(); $('search').focus(); }
  if (e.key === '/' && ui.route === 'spending' && !typing && !layered && $('spend-search')) { e.preventDefault(); $('spend-search').focus(); }
  if (e.key === 'Escape' && ui.editing && !layered) closeForm();
});

// the paper's heading is drawn again as the print window opens, so its date and prices are current
addEventListener('beforeprint', () => { if (ui.route === 'holdings' && store.loaded) drawTable(); });
addEventListener('hashchange', route);
new ResizeObserver(() => movePill(document.querySelector('.tabs'))).observe(document.querySelector('.tabs'));
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (prefs.theme === 'auto') paint(); });

// A short "still open" every 15 seconds (ui/alive.js): when the server was started by the launcher
// it stops a little after the last page goes quiet.
keepAlive();

// The spot price is asked for every minute, and each ask tells twice (busy, then done). The view is
// drawn again only when something it shows changed; otherwise only the top bar (the spinner).
let storeSeen = null;
function storeChanged() {
  const now = [store.loaded, store.items, store.change, store.error, store.outdated, store.spot?.stale, ...METAL_KEYS.map((k) => store.spot?.prices?.[k]?.price)];
  const same = storeSeen && now.length === storeSeen.length && now.every((v, i) => Object.is(v, storeSeen[i]));
  storeSeen = now;
  if (same) drawTop(); else render();
}

// The same for the bank side: a refresh starting changes nothing shown except on Accounts (its
// button) and the top bar. While a connection is still importing its history, ask again each minute.
let financeSeen = null, importTimer = null;
function financeChanged() {
  const now = [finance.loaded, finance.data, finance.error, ...METAL_KEYS.map((k) => finance.past[k])];
  const same = financeSeen && now.every((v, i) => Object.is(v, financeSeen[i]));
  financeSeen = now;
  if (same && ui.route !== 'accounts') drawTop(); else render();
  const importing = (finance.data?.items || []).some((it) => !it.error && !it.gone && it.transactions !== 'HISTORICAL_UPDATE_COMPLETE');
  if (importing && !importTimer) importTimer = setInterval(() => { if (!document.hidden) finance.refresh(false); }, 60_000);
  if (!importing && importTimer) { clearInterval(importTimer); importTimer = null; }
}

setUpForm();
paint();
store.subscribe(storeChanged);
finance.subscribe(financeChanged);
subscriptions.subscribe(render);
income.subscribe(render);
route();
readServerPrefs();
store.load();
finance.load();
subscriptions.load();
income.load();
