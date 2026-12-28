// The money views: Net worth, Spending, Investments, Debts (#/liabilities), Subscriptions and Accounts. They draw what
// shared/finance.js holds and work out; app.js calls them from its render() and passes the little
// helpers they share with the gold views.
import { subscriptions, subscriptionRows, subscriptionCharges, chargesBetween, CADENCES, KINDS as SUB_KINDS } from '/shared/subscriptions.js';
import { income, preTaxRate, BASES } from '/shared/income.js';
import { budgetsOf, busiestCard, fitsStatement } from '/shared/budget.js';
import { paychecksOf, payNow, cardPayer, payLevel, guessSplit, savingsRates, takesPay, addsUp, payChange } from '/shared/paychecks.js';
import { finance, byOrder, netWorth, parkedCash, CASH_TICKERS, spending, monthsOf, holdingRows, holdingsByAccount, liabilityRows, KINDS, kindOf, categoryName, categoryOf, categoryLine, subtypeName, payee, signedAmount, isTransfer, isIncome, isOtherIn, isRetirement, rebuildHistory, metalPrices, movesNear, accountLabel, hasMaskInName, cardholders, holderLabel, splitAccounts, holderOf } from '/shared/finance.js';
import { fmt, today, METAL_KEYS } from '/shared/core.js';
import { niceStep, localDay } from '/shared/common.js';

const CONNECT = '/ui/connect/';
const SHOW_STEP = 100; // transactions listed at a time

export function financeViews({ $, esc, pl, plural, store, toast }) {
  const fui = { month: null, category: null, pick: null, query: '', shown: SHOW_STEP, asking: null, editingSub: null, range: '1Y', nwDay: null, who: null, disconnecting: new Set(), notice: '', drag: null, showIncome: false };
  const d = () => finance.data;
  // a bank logo the browser cannot draw becomes the letter tile (no inline handlers: the page's CSP)
  document.addEventListener('error', (e) => {
    const img = e.target;
    if (!(img instanceof HTMLImageElement) || !img.classList.contains('inst-logo')) return;
    const tile = document.createElement('span');
    tile.className = 'inst-dot'; tile.setAttribute('aria-hidden', 'true'); tile.textContent = img.dataset.letter || '';
    img.replaceWith(tile);
  }, true);
  const goldMelt = () => (store.items.length && store.summary.hasSpot ? store.summary.totals.melt : null);
  const monthName = (ym, long = true) => { const [y, m] = ym.split('-').map(Number); return new Date(y, m - 1, 1).toLocaleDateString('en-US', long ? { month: 'long', year: 'numeric' } : { month: 'short' }); };
  const mask = (a) => (a?.mask && !String(a?.name || '').includes(a.mask) ? `••${esc(a.mask)}` : '');
  const importing = () => (d()?.items || []).filter((it) => !it.error && it.transactions !== 'HISTORICAL_UPDATE_COMPLETE');
  // Figures inside sentences and small labels go without cents; headline figures and table cells keep
  // them. Under a dollar the cents stay, so $0.12 does not read as "$0".
  const small = (v) => Math.abs(v) < 1 && Math.abs(v) >= 0.005;
  const usd0 = (v) => fmt.usd(v, { cents: small(v) });
  const usdSigned0 = (v) => fmt.usdSigned(v, { cents: small(v) });

  // "Updated 3m ago" under a money page's headline, from the newest read of the connections, or
  // "Updating…" while a read runs. Drawn empty; freshness() fills it in, and app.js calls that on
  // every draw of the top bar, so it stays current between redraws of the page.
  const updatedLine = () => ((d()?.items || []).length ? '<p class="sub" data-updated></p>' : '');
  function freshness() {
    const els = document.querySelectorAll('[data-updated]');
    if (!els.length) return;
    const last = (d()?.items || []).filter((it) => !it.gone).map((it) => it.lastRefresh).filter(Boolean).sort().at(-1);
    const text = finance.busy ? 'Updating…' : last ? `Updated ${fmt.ago(last)}` : 'Not read yet';
    for (const el of els) if (el.textContent !== text) el.textContent = text;
  }
  // The gold stack's word on Net worth: Gold when every lot held is gold, else Metals.
  const metalWord = () => (store.summary.rows.filter((r) => r.qty > 0).every((r) => r.metal === 'gold') ? 'Gold' : 'Metals');

  // ---------------------------------------------------------------- shared states

  const AGAIN = '<div class="btns"><button class="btn solid" type="button" data-reload>Try again</button></div>';
  // A view that fails while it is drawn says so in its place, rather than leaving what stood there
  // before ("Reading your accounts…", for one). Net worth then shows the last figure kept.
  const guarded = (draw, more = () => '') => (el) => {
    try { draw(el); } catch (err) {
      console.error(err);
      el.innerHTML = `<div class="card empty" style="margin-top:40px"><h2>This page could not be shown</h2>
        ${more()}<p>Something in the app went wrong: ${esc(err.message)}. What you have saved was not changed.</p>${AGAIN}</div>`;
    }
  };
  const lastKept = () => { const p = d()?.networth?.at(-1); return p ? `<p>Your last saved net worth was <b>${fmt.usd(p.net)}</b>, on ${esc(fmt.date(p.date))}.</p>` : ''; };

  // What to show instead of a view while there is nothing to show: true when it drew that.
  function gate(el, need) {
    const data = d();
    if (!finance.loaded) { el.innerHTML = '<p class="muted" style="padding:40px 0">Reading your accounts…</p>'; return true; }
    if (!data) { el.innerHTML = `<div class="card empty" style="margin-top:40px"><h2>The accounts could not be read</h2><p>${esc(finance.error || 'The app’s server did not answer.')}</p>${AGAIN}</div>`; return true; }
    if (!data.configured) {
      el.innerHTML = `<div class="card empty" style="margin-top:40px"><h2>Plaid is not set up yet</h2><p>${esc(data.why || '').replace(/`([^`]+)`/g, '<code>$1</code>')}</p><p class="muted">The steps are in README.md, under "Set up Plaid".</p></div>`;
      return true;
    }
    if (need && !data.items.length) {
      el.innerHTML = `<div class="card empty" style="margin-top:40px"><h2>No banks or brokerages connected yet</h2>
        <p>${data.env === 'sandbox' ? 'This is Plaid’s Sandbox: connect one of its test banks to see this page filled with made-up data.' : `Each sign-in uses one of your ${data.limit} free connections, however many accounts it holds.`}</p>
        <div class="btns"><a class="btn solid" href="${CONNECT}">Add a bank or brokerage</a></div></div>`;
      return true;
    }
    return false;
  }

  // ---------------------------------------------------------------- net worth

  const short = (v, step) => shortMoney(v, step);
  const scaleOf = (lo, hi, n = 3) => {
    if (hi - lo < 1) { const m = Math.max(Math.abs(hi) * 0.05, 100); lo -= m; hi += m; }
    const step = niceStep((hi - lo) / n);
    lo = Math.floor(lo / step) * step;
    hi = Math.ceil(hi / step) * step;
    const ticks = [];
    for (let v = lo; v <= hi + step / 2; v += step) ticks.push(v);
    return { lo, hi, ticks, step };
  };
  const RANGES = [['1M', 30], ['3M', 91], ['YTD', 'ytd'], ['1Y', 365], ['All', null]];
  const rangeStart = (r, t) => (r[1] == null ? null : r[1] === 'ytd' ? `${t.slice(0, 4)}-01-01` : isoDaysAgo(r[1]));

  // One line, one series: net worth a day. 2px line, a 10% wash under it, the last day a dot; a
  // crosshair and a readout follow the pointer or the arrow keys. pins mark the round numbers first
  // crossed in the range: { point, label, long }, labelled above the chart, or beside the pin when
  // there is no room.
  function lineChart(box, points, pins = [], onPick = null) {
    const W = Math.max(280, Math.floor(box.clientWidth)), H = 260, L = 60, R = 18, T = pins.length ? 30 : 14, B = 30;
    const { lo, hi, ticks, step } = scaleOf(Math.min(...points.map((p) => p.net)), Math.max(...points.map((p) => p.net)));
    const t0 = Date.parse(points[0].date), span = Math.max(Date.parse(points.at(-1).date) - t0, 1);
    const x = (p) => (points.length === 1 ? (L + W - R) / 2 : L + ((Date.parse(p.date) - t0) / span) * (W - L - R));
    const y = (v) => T + ((hi - v) / (hi - lo)) * (H - T - B);
    const path = (arr) => arr.map((p, i) => `${i ? 'L' : 'M'}${x(p).toFixed(1)},${y(p.net).toFixed(1)}`).join('');
    const line = path(points);
    // the rebuilt days dashed, up to the first day kept; the days kept solid from there
    const cut = points.findIndex((p) => !p.rebuilt);
    const est = cut === -1 ? points : points.slice(0, cut + 1), kept = cut === -1 ? [] : points.slice(cut);
    const area = points.length > 1 ? `${line}L${x(points.at(-1)).toFixed(1)},${y(lo)}L${x(points[0]).toFixed(1)},${y(lo)}Z` : '';
    const dateLabel = (p) => fmt.date(p.date, { month: 'short', day: 'numeric', ...(p.date.slice(0, 4) !== today().slice(0, 4) ? { year: 'numeric' } : {}) });
    const xLabels = points.length === 1 ? [points[0]] : [points[0], points.at(-1)];
    const last = points.at(-1);
    let room = -Infinity;
    const pinMarks = pins.map((p) => {
      const px = x(p.point), py = y(p.point.net), text = `${p.label} · ${p.long}`, half = text.length * 3.4;
      const cx = Math.min(Math.max(px, L + half), W - R - half);
      const above = cx - half > room + 8;
      if (above) room = cx + half;
      return above
        ? `<line class="lead" x1="${px}" x2="${px}" y1="${py - 6}" y2="${T - 4}"/><circle class="pin" cx="${px}" cy="${py}" r="4"/><text class="lbl" x="${cx}" y="${T - 10}" text-anchor="middle">${esc(text)}</text>`
        : `<circle class="pin" cx="${px}" cy="${py}" r="4"/><text class="lbl" x="${px - 8}" y="${py - 7}" text-anchor="end">${esc(p.label)}</text>`;
    }).join('');
    box.innerHTML = `<svg class="chart" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" tabindex="0" role="img" data-focus="nw-chart"
        aria-label="Net worth, one value a day, from ${esc(fmt.date(points[0].date))} (${esc(fmt.usd(points[0].net, { cents: false }))}) to ${esc(fmt.date(last.date))} (${esc(fmt.usd(last.net, { cents: false }))})${est.length > 1 ? `; the days before ${esc(fmt.date(points[cut === -1 ? points.length - 1 : cut].date))} are rebuilt from your records` : ''}${pins.length ? `, passing ${esc(pins.map((p) => `${p.label} on ${p.long}`).join(', '))}` : ''}. Arrow keys step through the days.">
        ${ticks.map((v) => `<line class="grid" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text class="ax" x="${L - 8}" y="${y(v) + 4}" text-anchor="end">${esc(short(v, step))}</text>`).join('')}
        ${xLabels.map((p, i) => `<text class="ax" x="${x(p)}" y="${H - 8}" text-anchor="${points.length === 1 ? 'middle' : i ? 'end' : 'start'}">${esc(dateLabel(p))}</text>`).join('')}
        ${area ? `<path class="wash" d="${area}"/>` : ''}${est.length > 1 ? `<path class="line est" d="${path(est)}"/>` : ''}${kept.length > 1 ? `<path class="line" d="${path(kept)}"/>` : ''}
        ${pinMarks}
        <line class="cross" x1="0" x2="0" y1="${T}" y2="${H - B}" visibility="hidden"/>
        <circle class="end" cx="${x(last)}" cy="${y(last.net)}" r="4.5"/>
        <circle class="hover" cx="0" cy="0" r="4.5" visibility="hidden"/>
      </svg><div class="tip" hidden></div>`;
    const svg = box.querySelector('svg'), tip = box.querySelector('.tip'), cross = svg.querySelector('.cross'), dot = svg.querySelector('.hover');
    let at = null;
    const show = (i) => {
      at = Math.max(0, Math.min(points.length - 1, i));
      const p = points[at], px = x(p), py = y(p.net);
      cross.setAttribute('x1', px); cross.setAttribute('x2', px); cross.setAttribute('visibility', 'visible');
      dot.setAttribute('cx', px); dot.setAttribute('cy', py); dot.setAttribute('visibility', 'visible');
      tip.replaceChildren();
      const v = document.createElement('b'); v.textContent = fmt.usd(p.net);
      const s = document.createElement('span'); s.textContent = `${fmt.date(p.date)}${p.rebuilt ? ' · rebuilt' : ''}`;
      // what the day is made of, so a jump shows where it comes from
      const parts = document.createElement('span'); parts.className = 'parts';
      for (const k of Object.values(KINDS)) {
        const val = Number(p[k.key]);
        if (!Number.isFinite(val) || Math.abs(val) < 0.5) continue;
        const name = document.createElement('span'); name.textContent = k.key === 'gold' ? metalWord() : k.name;
        const amt = document.createElement('span'); amt.className = 'amt'; amt.textContent = fmt.usd(k.debt ? -val : val, { cents: false });
        parts.append(name, amt);
      }
      tip.append(v, s);
      if (parts.childElementCount) tip.append(parts);
      if (onPick) { const h = document.createElement('small'); h.className = 'hint'; h.textContent = 'Click for what moved'; tip.append(h); }
      tip.hidden = false;
      tip.style.left = `${Math.min(Math.max(px, 90), W - 90)}px`;
    };
    const hide = () => { at = null; cross.setAttribute('visibility', 'hidden'); dot.setAttribute('visibility', 'hidden'); tip.hidden = true; };
    svg.addEventListener('pointermove', (e) => {
      const r = svg.getBoundingClientRect(), px = e.clientX - r.left;
      let best = 0;
      points.forEach((p, i) => { if (Math.abs(x(p) - px) < Math.abs(x(points[best]) - px)) best = i; });
      show(best);
    });
    svg.addEventListener('pointerleave', hide);
    if (onPick) {
      svg.classList.add('pick');
      svg.addEventListener('click', (e) => {
        const r = svg.getBoundingClientRect(), px = e.clientX - r.left;
        let best = 0;
        points.forEach((p, i) => { if (Math.abs(x(p) - px) < Math.abs(x(points[best]) - px)) best = i; });
        onPick(points[best], points[best - 1] || null);
      });
    }
    svg.addEventListener('blur', hide);
    svg.addEventListener('focus', () => show(points.length - 1));
    svg.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); show((at ?? points.length - 1) + (e.key === 'ArrowLeft' ? -1 : 1)); }
      if (e.key === 'Home') { e.preventDefault(); show(0); }
      if (e.key === 'End') { e.preventDefault(); show(points.length - 1); }
      if (onPick && (e.key === 'Enter' || e.key === ' ') && at != null) { e.preventDefault(); onPick(points[at], points[at - 1] || null); }
    });
  }

  // The round numbers net worth passes for the first time in the range, the last three of them.
  function pinsOf(points) {
    if (points.length < 3) return [];
    const vals = points.map((p) => p.net);
    const step = niceStep((Math.max(...vals) - Math.min(...vals)) / 3 || 1);
    if (step < 1000) return [];
    const out = [];
    let top = points[0].net;
    for (const p of points.slice(1)) {
      if (p.net <= top) continue;
      const level = Math.floor(p.net / step) * step;
      if (level > top) out.push({ point: p, label: short(level, step), long: fmt.date(p.date, { month: 'short', day: 'numeric' }) });
      top = p.net;
    }
    return out.slice(-3);
  }

  // A small line for one kind over the range, for the figures under the chart.
  // cut: the first day kept (the days before it are rebuilt and dashed), -1 when all are rebuilt.
  function spark(vals, slot, cut = 0) {
    if (vals.length < 2) return '';
    const lo = Math.min(...vals), hi = Math.max(...vals);
    const sx = (i) => (i / (vals.length - 1)) * 200, sy = (v) => 31 - ((v - lo) / (hi - lo || 1)) * 28;
    const d = (a, b) => vals.slice(a, b).map((v, i) => `${i ? 'L' : 'M'}${sx(a + i).toFixed(1)},${sy(v).toFixed(1)}`).join('');
    const end = cut === -1 ? vals.length : cut + 1;
    return `<svg viewBox="0 0 200 34" preserveAspectRatio="none" aria-hidden="true">${end > 1 ? `<path class="est" d="${d(0, end)}" style="stroke:var(--${slot})"/>` : ''}${cut !== -1 && vals.length - cut > 1 ? `<path d="${d(cut, vals.length)}" style="stroke:var(--${slot})"/>` : ''}</svg>`;
  }

  let chartWatch = null;
  function drawNetWorth(el) {
    const data = d();
    // nothing is drawn from half the figures: the gold and the accounts both, or "Reading…"
    if (!store.loaded || !finance.loaded) { el.innerHTML = '<p class="muted" style="padding:40px 0">Reading your accounts…</p>'; return; }
    if (!data && finance.error) { gate(el, true); return; }
    const gold = goldMelt();
    const hasGold = gold != null && gold > 0;
    if (!hasGold && gate(el, true)) return;
    const accounts = data?.configured ? data.accounts : [];
    const parked = data?.configured ? parkedCash(data.holdings, data.securities, data.accounts) : null;
    const w = netWorth(accounts, gold, parked);
    const t = today();
    // the days before the app kept any, rebuilt from the records; every day kept; today from the live figures
    const live = { date: t, cash: w.cash, investments: w.investments, gold: w.gold, other: w.other, credit: w.credit, loans: w.loans, assets: w.assets, debts: w.debts, net: w.net };
    // a day kept before the newest connection was added lacks it: such days are rebuilt instead
    const { until, kept, anchor } = keptDays((data?.networth || []).filter((s) => s.date < t), data?.configured ? data.items : [], t);
    const lots = hasGold ? store.summary.rows.filter((r) => r.totalOz > 0).map((r) => ({ metal: r.metal, oz: r.totalOz, date: r.date })) : [];
    const prices = {};
    for (const m of METAL_KEYS) {
      const now = store.spot?.prices?.[m]?.price;
      const buys = store.summary.rows.filter((r) => r.metal === m && r.date && r.spotAtPurchase > 0).map((r) => ({ date: r.date, price: r.spotAtPurchase, source: r.spotAtPurchaseSource }));
      prices[m] = metalPrices({ ...finance.past[m], ...(now > 0 ? { [t]: now } : {}) }, buys);
    }
    const rebuilt = data?.configured ? rebuildHistory({ accounts, transactions: data.transactions, parked, lots, prices, until, anchor, today: t }) : [];
    if (rebuilt.length) for (const m of new Set(lots.map((l) => l.metal))) finance.loadPast(m, rebuilt[0].date, t);
    const days = rebuilt.concat(kept, accounts.length || hasGold ? [live] : []);
    const first = days[0]?.date;
    // a range is offered once the history reaches back to within a week of its start
    const usable = RANGES.filter((r) => { const s = rangeStart(r, t); return s == null || (first && Date.parse(first) - Date.parse(s) <= 7 * 86400_000); });
    const range = usable.find((r) => r[0] === fui.range) || usable.at(-1);
    const from = rangeStart(range, t);
    const shown = from ? days.filter((p) => p.date >= from) : days;
    const base = shown.length > 1 ? shown[0] : null;
    const change = base ? w.net - base.net : null;
    const delta = base
      ? `${pl(change, `${usdSigned0(change)}${base.net > 0 ? ` (${fmt.pct(change / base.net)})` : ''}`)}<span class="muted">since ${esc(fmt.date(base.date, { month: 'short', day: 'numeric', ...(base.date.slice(0, 4) !== t.slice(0, 4) ? { year: 'numeric' } : {}) }))}</span>`
      : `<span class="muted">${accounts.length ? 'History starts today: the app keeps one figure a day from now on.' : 'Your gold, at today’s spot price. Connect a bank or brokerage to add the rest.'}</span>`;
    const ranges = days.length > 1 ? `<div class="choice small ranges" role="group" aria-label="How far back">${RANGES.map((r) => {
      const ok = usable.includes(r);
      return `<button type="button" data-nw-range="${r[0]}" data-focus="nw-range:${r[0]}" aria-pressed="${r === range}"${ok ? '' : ' disabled title="Not enough history yet"'}>${r[0]}</button>`;
    }).join('')}</div>` : '';
    const count = (k) => w.kinds.find((x) => x.key === k)?.count || 0;
    const tiles = [
      ['Cash', 'cash', 'm1', `${plural(count('cash'), 'account')}${w.parked > 0 ? ` · ${usd0(w.parked)} in ${[...CASH_TICKERS].join(', ')}` : ''}`],
      ['Investments', 'investments', 'm2', plural(count('investments'), 'account')],
      [metalWord(), 'gold', 'm3', hasGold ? 'Melt value at spot now' : store.items.length ? 'Waiting for a spot price' : 'Nothing in the stack'],
      ['Debts', 'debts', 'grey', `${plural(count('credit'), 'card')} · ${plural(count('loans'), 'loan')}`],
    ].map(([label, key, slot, note]) => {
      const pts = shown.filter((p) => p[key] != null), vals = pts.map((p) => p[key]);
      const now = key === 'gold' && !hasGold ? null : w[key];
      const ch = base && vals.length > 1 && now != null ? now - vals[0] : null;
      const moved = ch == null || Math.abs(ch) < 0.5 ? '<span class="muted">No change</span>'
        : key === 'debts' ? `<span class="muted">${usd0(Math.abs(ch))} ${ch < 0 ? 'paid down' : 'more owed'}</span>` : pl(ch, usdSigned0(ch));
      return `<div class="stat"><p class="label">${esc(label)}</p><p class="v">${now == null ? fmt.DASH : fmt.usd(now)}</p>${base ? `<p class="n">${moved}</p>` : ''}${spark(vals, slot, pts.findIndex((p) => !p.rebuilt))}<p class="n2">${esc(note)}</p></div>`;
    }).join('');

    const kindName = (k) => (k.key === 'gold' ? metalWord() : k.name);
    const skipped = [...w.foreign.map((a) => `${a.name} (${a.balances?.iso_currency_code || a.balances?.unofficial_currency_code})`), ...w.unknown.map((a) => `${a.name} (no balance)`)];

    el.innerHTML = `
      <section class="lead"><div>
        <p class="label">Net worth</p>
        <p class="hero">${fmt.usd(w.net)}</p>
        <p class="delta">${delta}</p>
        ${data?.configured ? updatedLine() : ''}
        ${ranges}
      </div>${data?.configured ? `<a class="btn plain" href="${CONNECT}">Add a bank or brokerage</a>` : ''}</section>
      <section class="card trend"><div class="bd"><div class="plot" id="nw-chart"></div><div id="nw-day" class="day-moves" aria-live="polite"></div>
        ${shown.some((p) => p.rebuilt) ? `<p class="sub key"><svg width="22" height="8" aria-hidden="true"><line x1="1" x2="21" y1="4" y2="4"/></svg>Dashed: rebuilt from your records, up to ${esc(fmt.date((days.find((p) => !p.rebuilt) || live).date, { month: 'short', day: 'numeric' }))}. Cash and cards follow your transactions, gold the past prices; investments and loans are estimates.</p>` : ''}
        ${shown.length < 2 ? '<p class="sub">A point is added each day the app is opened.</p>' : `<details class="table-view" data-keep="nw-table"><summary>Show as a table</summary><table><thead><tr><th>Day</th><th>Net worth</th><th>Assets</th><th>Debts</th></tr></thead><tbody>${[...shown].reverse().map((p) => `<tr><td>${fmt.date(p.date)}${p.rebuilt ? ' <small class="muted">rebuilt</small>' : ''}</td><td>${fmt.usd(p.net)}</td><td>${fmt.usd(p.assets)}</td><td>${fmt.usd(p.debts)}</td></tr>`).join('')}</tbody></table></details>`}</div></section>
      <section class="card stats spark">${tiles}</section>
      ${skipped.length ? `<p class="sub">Left out of the sums: ${esc(skipped.join(', '))}.</p>` : ''}
      ${data?.configured && data.items.length ? savingsTiles(data) : ''}
      <div style="height:40px"></div>`;
    freshness();

    const box = $('nw-chart');
    const pins = pinsOf(shown);
    // a day picked on the chart: what its figure is made of next to the day before, and the money
    // that moved on bank and card accounts around it
    const dayBox = $('nw-day');
    const paintDay = () => {
      const i = shown.findIndex((p) => p.date === fui.nwDay);
      if (i === -1 || !data?.configured) { dayBox.innerHTML = ''; return; }
      const p = shown[i], prev = shown[i - 1] || days[days.indexOf(p) - 1] || null;
      const lo = new Date(Date.parse(p.date) - 3 * 86400_000).toISOString().slice(0, 10), hi = new Date(Date.parse(p.date) + 3 * 86400_000).toISOString().slice(0, 10);
      const changes = prev ? Object.values(KINDS).map((k) => [k, (Number(p[k.key]) || 0) - (Number(prev[k.key]) || 0)]).filter(([, dv]) => Math.abs(dv) >= 1) : [];
      const said = changes.map(([k, dv]) => `${esc(kindName(k))} ${k.debt ? `<span class="muted">${usd0(Math.abs(dv))} ${dv > 0 ? 'more owed' : 'paid down'}</span>` : pl(dv, usdSigned0(dv))}`).join(' · ');
      const list = movesNear(data.transactions, accounts, p.date);
      const rows = list.map(({ t, account: a }) => `<tr><td>${fmt.date(t.date, { month: 'short', day: 'numeric' })}</td>
        <td class="nm"><b>${esc(payee(t))}</b><small>${esc([categoryLine(t), a ? accountLabel(a) : ''].filter(Boolean).join(' · '))}</small></td>
        <td class="num">${fmt.usdSigned(signedAmount(t))}</td></tr>`).join('');
      dayBox.innerHTML = `<div class="dm-hd"><h3>${esc(fmt.date(p.date))}${p.rebuilt ? ' <small class="muted">rebuilt</small>' : ''}</h3><button type="button" class="btn plain" data-nw-day-close data-focus="nw-day-close">Close</button></div>
        <p class="sub">${prev ? (said ? `From ${esc(fmt.date(prev.date, { month: 'short', day: 'numeric' }))}: ${said}` : `No change from ${esc(fmt.date(prev.date, { month: 'short', day: 'numeric' }))}.`) : 'The first day drawn.'}</p>
        ${rows ? `<p class="sub">The biggest amounts on your bank and card accounts from ${esc(fmt.date(lo, { month: 'short', day: 'numeric' }))} to ${esc(fmt.date(hi, { month: 'short', day: 'numeric' }))}. Money in is +, money out −.</p>
        <table class="tx"><thead><tr><th>Date</th><th>Payee</th><th>Amount</th></tr></thead><tbody>${rows}</tbody></table>`
        : '<p class="sub">No bank or card transactions in the week around it.</p>'}`;
    };
    paintDay();
    const pick = (p) => { fui.nwDay = p.date; paintDay(); };
    const drawAll = () => { if (shown.length) lineChart(box, shown, pins, data?.configured ? pick : null); };
    drawAll();
    chartWatch?.disconnect();
    let width = box.clientWidth;
    chartWatch = new ResizeObserver(() => { if (Math.abs(box.clientWidth - width) > 4 && box.isConnected) { width = box.clientWidth; drawAll(); } });
    chartWatch.observe(box);
  }

  // ---------------------------------------------------------------- spending

  // On Net worth: pre-tax income, the savings rates and a
  // year of where the pay goes. The income stays hidden, and out of the page, until Show is pressed.
  function savingsTiles(data) {
    const x = income.data, r = x && preTaxRate(x), { pays, split, guessed, estimated, change } = paySplit();
    const p = savingsRates({ split, pays, income: x?.income, preTax: r }), unset = split.some((y) => !y.role);
    const pct = (v, digits = 1) => fmt.pct(v, { signed: false, digits });
    const btn = (attr, words, kind = 'plain') => `<button class="btn ${kind} compact" type="button" ${attr} data-focus="${attr}">${words}</button>`;
    const match = x?.match > 0 ? x.match / 100 : 0;
    const tile = (name, v, n, more = '') => `<div class="stat"><p class="label">${name}</p><p class="v">${v}</p><p class="n">${n}</p>${more}</div>`;
    // how the paycheck is split, in shares only: no amounts here
    const nameOf = (id) => { const a = data.accounts.find((y) => y.account_id === id); return a ? accountLabel(a) : 'an account no longer connected'; };
    const missing = !split.length ? 'Say where your pay goes, under Edit' : unset ? 'Say which account pays your cards, under Edit' : '';
    // the paychecks have changed since the income was typed in: offered, never done by itself
    const by = change && pct(Math.abs(change - 1));
    return `<section class="card" aria-label="Savings rates" id="savings"><div class="stats four">
      ${tile('Pre-tax income', !x?.income ? fmt.DASH : fui.showIncome ? fmt.usd(x.income) : '<span aria-label="Hidden">••••••</span>',
        income.error ? esc(income.error) : x?.income ? 'A year, before tax' : 'Not entered yet',
        x ? `<div class="btns">${x.income ? btn('data-income-show', fui.showIncome ? 'Hide' : 'Show') : ''}${btn('data-income-edit', x.income || x.contribution != null ? 'Edit' : 'Enter it')}</div>` : '')}
      ${tile('401(k) rate', pct(r), r == null ? 'Needs your 401(k) percent' : match ? `Your own part. With match: ${pct(r + match)}<br>A common goal for retirement is 15%, match included` : 'Your own part of pre-tax income, without any match')}
      ${tile('Take-home savings rate', pct(p.rate), missing || 'The part of your take-home pay that goes to accounts you save in')}
      ${tile('Total savings rate', pct(p.total), p.total != null ? `401(k) and saved pay in a year, over pre-tax income${match ? `<br>With match: ${pct(p.total + match)}` : ''}` : !x?.income ? 'Needs your pre-tax income' : r == null ? 'Needs your 401(k) percent' : missing || (!pays.length ? 'No paycheck found yet' : 'Needs two paychecks, to tell how often you are paid'))}
      </div>
      ${change ? `<div class="payline ask"><p>Your last two paychecks were about ${by} ${change > 1 ? 'higher' : 'lower'} than before. If your pay changed, ${change > 1 ? 'raise' : 'lower'} your pre-tax income by the same${fui.showIncome ? `, to ${fmt.usd(scaled(x.income, change), { cents: false })}` : ''}?</p><div class="btns">${btn('data-income-scale', `${change > 1 ? 'Raise' : 'Lower'} it ${by}`, 'solid')}${btn('data-income-keep', 'Keep it')}</div></div>` : ''}
      ${split.length ? payGoes(p, x, r, split, estimated, nameOf) + (guessed ? '<p class="payline">Guessed from your deposits. Check it under Edit, and add any account that is missing.</p>' : '') : ''}
      ${p.rate != null ? howWorkedOut(p, x, r, split, pays, estimated, nameOf) : ''}
    </section>`;
  }
  const ROLE = { saved: 'saved', spending: 'pays cards' };
  const PACE = { 52: 'every week', 26: 'every 2 weeks', 24: 'twice a month', 12: 'every month' };
  const share = (v) => `${v.toLocaleString('en-US', { maximumFractionDigits: 2 })}%`;
  // The paychecks found, the ones paid now, and where they go: what you said, else a guess from them.
  function paySplit() {
    const data = d(), x = income.data, checks = paychecksOf(data.transactions, data.accounts);
    const { pays, estimated, since } = payLevel(checks, { income: x?.income, was: x?.was, asOf: x?.asOf, perYear: x?.contribution != null && x.basis !== 'year' ? BASES[x.basis] : null, today: today() });
    const change = x?.income && since ? payChange(checks, since, today()) : null;
    const guessed = !x?.split;
    return { pays, estimated, change, guessed, split: guessed ? guessSplit(pays, { transactions: data.transactions, accounts: data.accounts, today: today() }) : x.split };
  }
  // A year of the pay: the 401(k) and each account, in percent and dollars
  function payGoes(p, x, r, split, estimated, nameOf) {
    const own = (v) => (fui.showIncome ? fmt.usd(v, { cents: false }) : '<span aria-label="Hidden">••••••</span>'); // these give the income away
    const row = (name, note, part, v, cls = '') => `<tr${cls ? ` class="${cls}"` : ''}><td>${name}${note ? ` <small class="muted">${note}</small>` : ''}</td><td>${part}</td><td>${v}</td></tr>`;
    const all = split.reduce((a, y) => a + y.percent, 0), contributed = x?.income && r != null ? r * x.income : null;
    return `<div class="how"><h3>Where a year of your pay goes${estimated ? ' <span class="badge">Estimated</span>' : ''}</h3>
      ${estimated ? '<p class="sub">Worked out from your new income. Your real paychecks take over once they come in at the new pay.</p>' : ''}
      <table class="goes"><thead><tr><th>Goes to</th><th>Percent</th><th>A year</th></tr></thead><tbody>
      ${r == null ? '' : row('401(k)', 'before tax, saved', `${fmt.pct(r, { signed: false, digits: 1 })} <small class="muted">of income</small>`, contributed == null ? fmt.DASH : own(contributed))}
      ${split.map((y) => row(esc(nameOf(y.accountId)), y.role ? ROLE[y.role] : 'not set yet', `${share(y.percent)} <small class="muted">of take-home</small>`, p.takeHome == null ? fmt.DASH : fmt.usd((p.takeHome * y.percent) / all, { cents: false }))).join('')}
      ${p.total == null ? '' : row('Saved in all', '', `${fmt.pct(p.total, { signed: false, digits: 1 })} <small class="muted">of income</small>`, own(contributed + p.saved), 'sum')}</tbody></table></div>`;
  }
  // Every figure behind the rates: the paycheck by account, then a year of it.
  function howWorkedOut(p, x, r, split, pays, estimated, nameOf) {
    const row = (name, v, cls = '') => `<tr${cls ? ` class="${cls}"` : ''}><td>${name}</td><td>${v}</td></tr>`;
    const table = (title, rows, note = '') => `<h3>${title}</h3>${note ? `<p class="sub">${note}</p>` : ''}<table><tbody>${rows.join('')}</tbody></table>`;
    const small = (words) => ` <small class="muted">${words}</small>`;
    const own = (v) => (fui.showIncome ? fmt.usd(v) : '<span aria-label="Hidden">••••••</span>'); // these give the income away
    const contributed = x?.income && r != null ? r * x.income : null;
    // one employer: a paycheck in dollars; more, or none found: shares only
    const of = (v) => (p.paycheck == null ? share(v * 100) : fmt.usd(p.paycheck * v));
    const names = [...new Set(pays.flatMap((y) => y.parts.map((z) => z.accountId)))].filter((id) => split.some((y) => y.accountId === id)).map((id) => esc(nameOf(id))).join(', ');
    const all = split.reduce((a, y) => a + y.percent, 0);
    return `<details class="table-view how" data-keep="savings-how"><summary data-focus="savings-how">How this is worked out</summary>
      <p class="sub">From where your pay goes. What you spend is not used.</p>
      ${table(p.paycheck == null ? 'Your take-home pay' : estimated ? 'Estimated paycheck' : `Paycheck of ${esc(fmt.date(pays[0].date))}`, [
        ...split.map((y) => row(`${esc(nameOf(y.accountId))}${small(`${share(y.percent)}, ${{ saved: 'saved', spending: 'pays cards, not counted as saved' }[y.role]}`)}`, of(y.percent / all))),
        row('Whole take-home paycheck', of(1), 'sum'), row('Saved from it', of(p.rate), 'sum')],
      estimated ? 'Your last paychecks, scaled to your new income.' : p.paycheck != null && p.share < 0.999 && names ? `${fmt.usd(p.seen)} was found in ${names}: ${share(p.share * 100)} of the paycheck by your percents. The rest is worked out from that.` : '')}
      ${p.takeHome == null ? '' : table('In a year', [
        row(`Take-home pay${small(`paid ${pays.map((y) => `${PACE[y.perYear]}, ${y.perYear} paychecks`).join(' and ')}`)}`, fmt.usd(p.takeHome)),
        row('Saved from take-home pay', fmt.usd(p.saved)),
        ...(contributed == null ? [] : [row('Your 401(k)', own(contributed)), row('Saved in all', own(contributed + p.saved), 'sum'), row('Pre-tax income', own(x.income))])],
      contributed != null && p.takeHome + contributed > x.income ? 'Your paychecks and 401(k) come to more than your pre-tax income: check the figures under Edit.' : '')}
    </details>`;
  }

  // The split in the form: rows you add and remove. fui.split holds them while it is open,
  // percent as typed.
  const readPercent = (v) => { const t = String(v).trim().replace(/\s*%$/, ''); return /^\d{1,3}(\.\d+)?$|^\.\d+$/.test(t) ? Number(t) : NaN; };
  function splitTotal() {
    const sum = Math.round(fui.split.reduce((a, r) => a + (readPercent(r.percent) || 0), 0) * 100) / 100, off = Math.round((100 - sum) * 100) / 100;
    const ok = addsUp([{ percent: sum }]);
    $('i-total').textContent = !fui.split.length ? '' : ok ? 'Total 100%' : `Total ${share(sum)}: ${off > 0 ? `${share(off)} left to place` : `${share(-off)} too much`}`;
    $('i-total').classList.toggle('off', !ok);
    return { ok, off };
  }
  function drawSplit() {
    const accounts = d().accounts, could = accounts.filter(takesPay);
    $('i-rows').innerHTML = fui.split.map((r, i) => {
      const free = could.filter((a) => a.account_id === r.accountId || !fui.split.some((y) => y.accountId === a.account_id));
      const known = accounts.find((a) => a.account_id === r.accountId), name = known ? accountLabel(known) : `account ${i + 1}`;
      const from = [...new Set(free.map((a) => a.institutionName))];
      return `<div class="splitrow" data-row="${i}">
        <span class="select"><select data-split="accountId" aria-label="Account ${i + 1}">${known ? '' : `<option value="">${r.accountId ? 'No longer connected: choose' : 'Choose an account'}</option>`}${known && !free.includes(known) ? `<option value="${esc(r.accountId)}" selected>${esc(accountLabel(known))}</option>` : ''}${from.map((nm) => `<optgroup label="${esc(nm || 'Accounts')}">${free.filter((a) => a.institutionName === nm).map((a) => `<option value="${esc(a.account_id)}"${a.account_id === r.accountId ? ' selected' : ''}>${esc(accountLabel(a))}</option>`).join('')}</optgroup>`).join('')}</select></span>
        <button class="btn plain compact" type="button" data-split-remove aria-label="Remove ${esc(name)}">Remove</button>
        <span class="affix after"><i aria-hidden="true">%</i><input data-split="percent" inputmode="decimal" autocomplete="off" value="${esc(r.percent)}" aria-label="Percent of take-home pay to ${esc(name)}" aria-describedby="i-total"></span>
        <span class="select"><select data-split="role" aria-label="What ${esc(name)} is for">${r.role ? '' : '<option value="">Choose what it is for</option>'}<option value="saved"${r.role === 'saved' ? ' selected' : ''}>Saved</option><option value="spending"${r.role === 'spending' ? ' selected' : ''}>Pays my cards</option></select></span></div>`;
    }).join('') || '<p class="sub">No account yet.</p>';
    $('i-add').disabled = could.every((a) => fui.split.some((r) => r.accountId === a.account_id));
    splitTotal();
  }
  const splitField = (i, key) => $('i-rows').querySelector(`[data-row="${i}"] [data-split="${key}"]`);
  $('i-rows').addEventListener('input', (e) => {
    const key = e.target.dataset.split, i = Number(e.target.closest('[data-row]')?.dataset.row);
    if (!key) return;
    fui.split[i][key] = e.target.value || (key === 'percent' ? '' : null);
    e.target.removeAttribute('aria-invalid');
    if (key === 'percent') splitTotal(); else { drawSplit(); splitField(i, key).focus(); } // the other rows offer what is left
  });
  $('i-rows').addEventListener('click', (e) => {
    if (!e.target.closest('[data-split-remove]')) return;
    const i = Number(e.target.closest('[data-row]').dataset.row);
    fui.split.splice(i, 1);
    drawSplit();
    ($('i-rows').querySelector(`[data-row="${Math.min(i, fui.split.length - 1)}"] [data-split-remove]`) || $('i-add')).focus();
  });
  $('i-add').addEventListener('click', () => {
    const { off } = splitTotal();
    fui.split.push({ accountId: null, percent: off > 0 ? String(off) : '', role: 'saved' });
    drawSplit();
    splitField(fui.split.length - 1, 'accountId').focus();
  });
  const scaled = (amount, ratio) => Math.round((amount * ratio) / 100) * 100;
  // yes to the changed pay (by its ratio), or no (1): either way paychecks are compared from today on
  function answerPay(ratio) {
    const { asOf, ...x } = income.data;
    const fail = (err) => toast(`Could not save: ${err.message}`);
    income.save({ ...x, income: ratio === 1 ? x.income : scaled(x.income, ratio), keep: true, was: null })
      .then(() => { if (ratio !== 1) toast('Pre-tax income updated.', 'Undo', () => income.save(x).catch(fail)); })
      .catch(fail);
  }

  function openIncome() {
    const x = income.data || {};
    $('i-income').value = x.income ?? '';
    $('i-contribution').value = x.contribution ?? '';
    $('i-basis').value = x.basis || 'percent';
    $('i-match').value = x.match ?? '';
    $('i-fix').checked = false;
    $('i-fix-row').hidden = true;
    fui.split = paySplit().split.map((y) => ({ ...y, percent: String(y.percent) }));
    drawSplit();
    nameContribution();
    $('i-show').checked = false;
    maskIncome();
    showIncomeErr('', null);
    $('income-dialog').showModal();
    $('i-income').focus();
  }
  // the 401(k) box says what it wants: a percent, or dollars a year or a paycheck
  function nameContribution() {
    const basis = $('i-basis').value, percent = basis === 'percent';
    $('i-contribution-name').textContent = percent ? 'Your 401(k) %' : `Your 401(k) per ${basis === 'year' ? 'year' : 'paycheck'}`;
    $('i-contribution-unit').classList.toggle('after', percent);
    $('i-contribution-unit').firstElementChild.textContent = percent ? '%' : '$';
    $('i-hint').textContent = percent ? 'The percent you set with your 401(k), without your employer’s match. It keeps up with raises: no dollar amount is needed.' : 'What you put in yourself, without your employer’s match. Update it when your pay changes.';
  }
  function maskIncome() { for (const id of ['i-income', 'i-contribution']) $(id).classList.toggle('masked', !$('i-show').checked); }
  function showIncomeErr(text, field) {
    $('ie-form').textContent = text;
    $('ie-form').hidden = !text;
    $('ie-split').hidden = true;
    for (const id of ['i-income', 'i-contribution', 'i-match']) $(id).setAttribute('aria-invalid', id === field ? 'true' : 'false');
    if (field) $(field).focus();
  }
  $('i-show').addEventListener('change', maskIncome);
  // a comma only between thousands, as in parseAmount(), but any number of decimals (6.125%)
  const read = (id) => { const s = $(id).value.trim().replace(/^\$\s*|\s*%$/g, ''); return s === '' ? null : /^(\d{1,3}(,\d{3})+|\d+)?(\.\d+)?$/.test(s) ? Number(s.replace(/,/g, '')) : NaN; };
  $('i-income').addEventListener('input', () => { const old = income.data?.income, now = read('i-income'); $('i-fix-row').hidden = !old || !now || now === old; });
  // The income the paychecks so far belong to, kept when a new one is typed in (payLevel()): none when
  // it is a correction, or when the paychecks have already moved that way.
  function incomeBefore(now) {
    const { income: old, was } = income.data || {};
    if (now === old) return was || null;
    if (!old || !now || $('i-fix').checked) return null;
    const { estimated, change } = paySplit();
    if (estimated) return now === was.income ? null : was;
    return change && (change > 1) === (now > old) ? null : { income: old, on: today() };
  }
  $('i-basis').addEventListener('change', () => { nameContribution(); showIncomeErr('', null); });
  // nothing typed stays in the page once the form is closed
  $('income-dialog').addEventListener('close', () => { $('i-income').value = ''; $('i-contribution').value = ''; });
  $('income-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const x = { income: read('i-income'), contribution: read('i-contribution'), basis: $('i-basis').value, match: read('i-match'), split: fui.split.map((y) => ({ ...y, percent: readPercent(y.percent) })) };
    if (Number.isNaN(x.income)) return showIncomeErr('Enter the income as a number of dollars, like 1,000.', 'i-income');
    if (Number.isNaN(x.contribution) || (x.basis === 'percent' && x.contribution > 100)) return showIncomeErr(x.basis === 'percent' ? 'Enter your 401(k) as a percent from 0 to 100.' : 'Enter your 401(k) as a number of dollars, like 1,000.', 'i-contribution');
    if (x.basis !== 'percent' && x.contribution != null && !x.income) return showIncomeErr('A 401(k) amount in dollars needs the income too.', 'i-income');
    const wrong = (text, i, key) => { showIncomeErr('', null); $('ie-split').textContent = text; $('ie-split').hidden = false; const f = splitField(i, key); f.setAttribute('aria-invalid', 'true'); f.focus(); };
    for (const [i, y] of x.split.entries()) {
      if (!d().accounts.some((a) => a.account_id === y.accountId)) return wrong('Choose the account, or remove the row.', i, 'accountId');
      if (!(y.percent > 0 && y.percent <= 100)) return wrong('Enter a percent above 0, up to 100, or remove the row.', i, 'percent');
      if (!y.role) return wrong('Say what this account is for.', i, 'role');
    }
    if (x.split.length && !addsUp(x.split)) return wrong(`Where your pay goes must add up to 100%. ${$('i-total').textContent}.`, x.split.length - 1, 'percent');
    if (Number.isNaN(x.match) || x.match > 100) return showIncomeErr('Enter the match as a percent of pay from 0 to 100.', 'i-match');
    x.was = incomeBefore(x.income);
    $('i-save').disabled = true;
    try {
      await income.save(x);
      $('income-dialog').close();
      toast('Saved.');
    } catch (err) {
      showIncomeErr(`Could not save: ${err.message}`, null);
    } finally {
      $('i-save').disabled = false;
    }
  });

  // The budgets of the card cycles (shared/budget.js): the main card's and, when there is one, the
  // second card's. They are about now: the month and the cardholder picked above do not change them.
  const dayOf = (s) => fmt.date(s, { month: 'short', day: 'numeric' });
  // Worked out again only when something it is made from changes, not on every letter typed in the
  // search. Each of those is a new object when it changes (finance.data, finance.budget, the list).
  const kept = new Map();
  function once(name, from, make) {
    const had = kept.get(name);
    if (had && had.from.every((x, i) => x === from[i])) return had.value;
    const value = make();
    kept.set(name, { from, value });
    return value;
  }
  const budgetId = (b) => (b.extra ? 'budget2' : 'budget');
  function budgetsNow(data) {
    const kinds = new Set(data.accounts.map(kindOf));
    if (!kinds.has('credit') || !kinds.has('cash')) return [];
    const t = today(), pays = payNow(paychecksOf(data.transactions, data.accounts), { today: t });
    return budgetsOf(data, finance.budget, { list: subscriptions.list, pays, today: t });
  }
  // The subscriptions of the budget picked (its Fixed panel), for the list: { name, ids, upcoming }, or null.
  function pickedSubs(budgets) {
    const b = fui.pick && budgets.find((x) => !x.missing && budgetId(x) === fui.pick);
    if (!b || !hasSubs(b)) return null;
    return { name: `Subscriptions, ${dayOf(b.cycle.start)} to ${dayOf(b.cycle.end)}${b.extra ? `, ${accountLabel(b.main)}` : ''}`, ids: new Set(b.chargedIds), upcoming: b.upcoming };
  }
  const hasSubs = (b) => b.chargedIds.length > 0 || b.upcoming.length > 0;
  // The money that is not spoken for by subscriptions: what is left of it, one bar, and the pace.
  function flexible(b) {
    const { flex, spent, left } = b, over = left < 0;
    const used = flex > 0 ? Math.max(0, spent / flex) : 1, state = used < 0.5 ? 'ok' : used < 1 ? 'near' : 'full';
    const weekly = b.days >= 7, pace = weekly ? left / (b.days / 7) : left / b.days, end = dayOf(b.cycle.end);
    const about = pace >= 1 ? usd0(Math.floor(pace)) : fmt.usd(pace);
    const amount = over ? `<b>Over by ${usd0(-left)}</b>${flex > 0 ? ` of ${usd0(flex)}` : ''}` : `<b>${usd0(left)} left</b> of ${usd0(flex)}`;
    return `<div class="flex">
      <div class="flexhd"><h3>Flexible</h3><p>${amount}</p></div>
      <div class="meter ${state}" role="meter" aria-label="Flexible money spent" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.min(100, Math.round(used * 100))}" aria-valuetext="${flex > 0 ? `${usd0(spent)} spent of ${usd0(flex)}` : 'All of it spent'}"><i style="width:${Math.min(100, used * 100).toFixed(1)}%"></i></div>
      <p class="sub">${left > 0 ? `About ${about} a ${weekly ? 'week' : 'day'} from here, until about ${end}` : `Nothing left until the cycle ends, about ${end}`}</p></div>`;
  }
  function budgetCard(b) {
    const id = budgetId(b), title = b.extra ? esc(finance.budget.extra?.name || 'Second budget') : 'Everyday spending', isSet = b.extra || finance.budget.payer;
    const edit = (words, kind = 'plain') => `<button class="btn ${kind} compact" type="button" data-budget-edit data-focus="${id}-edit"${b.extra ? ` aria-label="Edit ${title}"` : ''}>${words}</button>`;
    if (b.missing) {
      const which = b.extra ? 'second card' : 'main card', from = b.extra ? 'second funding account' : 'funding account';
      const why = { payer: isSet ? `Your ${from} is no longer connected.` : 'See what is left to spend before your main card’s next statement, with your subscriptions already set aside.', card: `Your ${which} is no longer connected.`, day: `The bank did not send your ${which}’s statement date.`, balance: `The bank sent no US dollar balance for your ${from}.` }[b.missing];
      return `<section class="card budget" id="${id}" aria-labelledby="${id}-h"><div class="hd"><h2 id="${id}-h">${title}</h2></div><div class="payline ask"><p>${why}</p><div class="btns">${edit(isSet ? 'Edit' : 'Set it up', 'solid')}</div></div></section>`;
    }
    const note = (words) => (words ? ` <small class="muted">${words}</small>` : '');
    const row = (name, v, cls = '') => `<tr${cls ? ` class="${cls}"` : ''}><td>${name}</td><td>${v}</td></tr>`;
    const pay = b.paydays.map((p) => `about ${usd0(p.amount)} around ${dayOf(p.on)}`).join(', ');
    const warn = [subscriptions.error && !b.extra ? 'Your subscriptions could not be read, so none are set aside.' : '', b.skipped.length ? `Not counted, no US dollar balance from the bank: ${b.skipped.map((a) => accountLabel(a)).join(', ')}.` : ''].filter(Boolean);
    const bill = (c) => (c.unpaid == null ? 'No statement from the bank' : c.unpaid <= 0 ? 'Statement paid' : `${fmt.usd(c.unpaid)}${c.due ? ` due ${dayOf(c.due)}` : ''}: ${c.covered ? 'covered' : '<b class="flag">short</b>'}`);
    const fixed = b.charged + b.subs, open = fui.pick === id;
    return `<section class="card budget" id="${id}" aria-labelledby="${id}-h">
      <div class="hd"><h2 id="${id}-h">${title}</h2><span>${esc(dayOf(b.cycle.start))} to about ${esc(dayOf(b.cycle.end))} · ${esc(accountLabel(b.main))}</span>${edit('Edit')}</div>
      ${flexible(b)}
      ${hasSubs(b) ? `<button class="fixed${open ? ' on' : ''}" type="button" data-fixed="${id}" data-focus="${id}-fixed" aria-pressed="${open}"><span>Fixed: subscriptions<small>${fmt.usd(b.charged)} charged, ${fmt.usd(b.subs)} to come</small></span><b>${fmt.usd(fixed)}</b></button>` : ''}
      ${warn.map((w) => `<p class="payline">${esc(w)}</p>`).join('')}
      <details class="table-view how" data-keep="${id}-how"><summary data-focus="${id}-how">Details</summary>
        ${pay ? `<p class="sub">Paycheck to this account: ${esc(pay)}. Not counted in what is left.</p>` : ''}
        <h3>${b.extra ? 'Statement' : 'Statements'}</h3>
        <table><tbody>${b.cards.map((c) => row(`${esc(accountLabel(c.account))}${note([bill(c), c.pending ? `${fmt.usd(c.pending)} pending` : '', c.paid ? `${fmt.usd(c.paid)} payment on its way taken off` : ''].filter(Boolean).join(' · '))}`, `${fmt.usd(c.owed)} <small class="muted">owed</small>`)).join('')}</tbody></table>
        <h3>How it adds up</h3>
        <table><tbody>${row(`Balance of ${esc(accountLabel(b.payer))}`, fmt.usd(b.money))}${b.before ? row(b.before > 0 ? 'Card charges from before this cycle' : 'Already paid of this cycle', `${b.before > 0 ? '−' : '+'}${fmt.usd(Math.abs(b.before))}`) : ''}${hasSubs(b) ? row('Subscriptions, charged and to come', `−${fmt.usd(fixed)}`) : ''}${row('Flexible', fmt.usd(b.flex), 'sum')}${row('Spent this cycle, pending included', b.spent < 0 ? `+${fmt.usd(-b.spent)}` : `−${fmt.usd(b.spent)}`)}${row(b.left < 0 ? 'Over by' : 'Left', fmt.usd(Math.abs(b.left)), 'sum')}</tbody></table>
        <p class="sub">${b.cycle.from === 'bank' ? 'The next statement is taken to close on the same day of the month as the last one, so it can be a day or two off.' : 'The cycle follows the statement day you typed in.'}${b.cards.length > 1 ? ' Your other cards count by what you owe on them, whatever their own dates are.' : ''}</p>
      </details></section>`;
  }
  function openBudget() {
    const data = d(), t = today(), set = finance.budget, extra = set.extra, has = (id) => data.accounts.some((a) => a.account_id === id);
    const pick = (id, list, first, none = '') => {
      const banks = [...new Set(list.map((a) => a.institutionName))], on = list.some((a) => a.account_id === first) ? first : '';
      $(id).innerHTML = `${none || !on ? `<option value="">${none || 'Choose'}</option>` : ''}${banks.map((nm) => `<optgroup label="${esc(nm || 'Accounts')}">${list.filter((a) => a.institutionName === nm).map((a) => `<option value="${esc(a.account_id)}"${a.account_id === on ? ' selected' : ''}>${esc(accountLabel(a))}</option>`).join('')}</optgroup>`).join('')}`;
    };
    const payer = has(set.payer) ? set.payer : income.data?.split?.find((x) => x.role === 'spending')?.accountId || cardPayer(data.transactions, data.accounts, t);
    const cash = data.accounts.filter((a) => kindOf(a) === 'cash'), credit = data.accounts.filter((a) => kindOf(a) === 'credit');
    pick('b-payer', cash, payer);
    pick('b-payer2', cash, extra?.payer, 'None');
    pick('b-card2', credit, extra?.card, 'None');
    pick('b-card', credit, has(set.card) ? set.card : busiestCard(data.transactions, data.accounts, t));
    $('b-day').value = set.day ?? '';
    $('b-day2').value = extra?.day ?? '';
    $('b-name2').value = extra?.name ?? '';
    askDay('');
    askDay('2');
    showBudgetErr('');
    $('budget-dialog').showModal();
  }
  const statementOf = (card) => liabilityRows(d().liabilities, d().accounts).cards.find((c) => c.accountId === card)?.statementDate || null;
  // The statement day is asked for when the bank sends no date for the card. When its last statement
  // was on the 28th or later it may be of a longer month's 29th, 30th or 31st: asked too, as a choice.
  function askDay(n) {
    const card = $(`b-card${n}`).value, on = statementOf(card), late = on && Number(on.slice(8)) >= 28, hint = $(n ? 'b-hint5' : 'b-hint3');
    $(`b-day${n}-row`).hidden = hint.hidden = !card || (Boolean(on) && !late);
    if (late && $(`b-day${n}`).value && !fitsStatement(on, Number($(`b-day${n}`).value))) $(`b-day${n}`).value = '';
    hint.textContent = late ? `Optional. The last statement closed on ${dayOf(on)}. If this card closes on the 29th, 30th or 31st, enter that day, so a shorter month does not move the budget’s dates.` : 'The bank did not send this card’s statement date. It is on any statement.';
  }
  function showBudgetErr(text, field) {
    $('be-form').textContent = text;
    $('be-form').hidden = !text;
    for (const id of ['b-payer', 'b-card', 'b-day', 'b-payer2', 'b-card2', 'b-day2']) $(id).setAttribute('aria-invalid', id === field ? 'true' : 'false');
    if (field) $(field).focus();
  }
  for (const n of ['', '2']) $(`b-card${n}`).addEventListener('change', () => { $(`b-day${n}`).value = ''; askDay(n); showBudgetErr(''); });
  $('budget-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const pair = (n) => {
      const typed = $(`b-day${n}`).value.trim();
      return { payer: $(`b-payer${n}`).value, card: $(`b-card${n}`).value, day: /^\d{1,2}$/.test(typed) ? Number(typed) : null };
    };
    // what is wrong with the day typed, or '' when it is fine (blank is, when the bank sent a date)
    const dayErr = (x, n) => {
      const on = statementOf(x.card);
      if ($(`b-day${n}-row`).hidden || (on && !$(`b-day${n}`).value.trim())) return '';
      if (!(x.day >= 1 && x.day <= 31)) return 'Enter the day as a number from 1 to 31.';
      return on && !fitsStatement(on, x.day) ? `That does not fit the last statement, which closed on ${dayOf(on)}. Leave it blank to use the bank’s date.` : '';
    };
    const main = pair(''), extra = pair('2'), both = extra.payer || extra.card;
    if (!main.payer) return showBudgetErr('Choose the funding account.', 'b-payer');
    if (!main.card) return showBudgetErr('Choose your main card.', 'b-card');
    if (dayErr(main, '')) return showBudgetErr(dayErr(main, ''), 'b-day');
    if (both && !extra.payer) return showBudgetErr('Choose the second funding account, or set the second card to None.', 'b-payer2');
    if (both && !extra.card) return showBudgetErr('Choose the second card, or set the second funding account to None.', 'b-card2');
    if (both && extra.payer === main.payer) return showBudgetErr('The second funding account must be a different one from the funding account.', 'b-payer2');
    if (both && extra.card === main.card) return showBudgetErr('The second card must be a different one from your main card.', 'b-card2');
    if (both && dayErr(extra, '2')) return showBudgetErr(dayErr(extra, '2'), 'b-day2');
    $('b-save').disabled = true;
    try {
      await finance.saveBudget({ ...main, extra: both ? { ...extra, name: $('b-name2').value.trim() } : null });
      $('budget-dialog').close();
      toast('Saved.');
    } catch (err) {
      showBudgetErr(`Could not save: ${err.message}`);
    } finally { $('b-save').disabled = false; }
  });

  function drawSpending(el) {
    if (gate(el, true)) return;
    const data = d();
    const months = monthsOf(data.transactions);
    if (!months.length) {
      el.innerHTML = `<div class="card empty" style="margin-top:40px"><h2>No transactions yet</h2><p>${importing().length ? 'Plaid is still importing them. They appear here as it finishes, usually within a few minutes.' : 'None of the connected accounts has any activity.'}</p></div>`;
      return;
    }
    if (!months.includes(fui.month)) fui.month = months[0];
    // whose spending: everyone, one cardholder, or the rows with no name (the bank names only some cards)
    // only accounts whose rows really differ count: some banks send the one card's number on every row
    const split = splitAccounts(data.transactions);
    const names = cardholders(data.transactions.filter((t) => split.has(t.account_id)));
    if (fui.who != null && fui.who !== '' && !names.includes(fui.who)) fui.who = null;
    if (!names.length) fui.who = null;
    const whose = (t) => fui.who == null || holderOf(t, split) === fui.who;
    const txs = fui.who == null ? data.transactions : data.transactions.filter(whose);
    const s = spending(txs, data.accounts, fui.month);
    const prevMonth = months[months.indexOf(fui.month) + 1];
    const prev = prevMonth ? spending(txs, data.accounts, prevMonth) : null;
    const acct = new Map(data.accounts.map((a) => [a.account_id, a]));
    const diff = prev ? s.spent - prev.spent : null;
    const most = Math.max(...s.categories.map((c) => c.amount), 0) || 1; // a refund-only category has a negative amount
    const cats = s.categories.map((c, i) => `<button class="r${fui.category === c.code ? ' on' : ''}" type="button" data-cat="${esc(c.code)}" data-focus="cat:${esc(c.code)}" aria-pressed="${fui.category === c.code}" style="--r:${i}">
        <span class="nm">${esc(c.name)}</span><span>${fmt.num(c.count)}</span><span><div class="bar m1" style="width:${Math.max(0, (c.amount / most) * 100).toFixed(1)}%"></div></span><span>${fmt.usd(c.amount)}</span><span class="muted">${fmt.pct(c.share, { signed: false, digits: 0 })}</span></button>`).join('');
    const q = fui.query.trim().toLowerCase();
    // an amount is found as the row shows it too: 12.50, 1,234, $40
    const qn = q.replace(/[$,\s]/g, '');
    const amountHit = (t) => /^\d*\.?\d+$|^\d+\.$/.test(qn) && Number.isFinite(t.amount) && [String(Math.abs(t.amount)), Math.abs(t.amount).toFixed(2)].some((v) => v.includes(qn));
    // spending counts cash and card accounts only (shared/finance.js spending())
    const kindAt = (t) => { const a = acct.get(t.account_id); return a ? kindOf(a) : null; };
    const counted = (t) => ['cash', 'credit'].includes(kindAt(t));
    const spends = (t) => counted(t) && !isTransfer(t, kindAt(t)) && !isIncome(t) && !isOtherIn(t, kindAt(t));
    // the rows that are charges of something on the Subscriptions page, labelled Subscription or Bill
    const charges = once('charges', [data, subscriptions.list], () => subscriptionCharges(subscriptions.list, data.transactions.filter(spends)));
    const subLabel = (t) => (charges.has(t.transaction_id) ? SUB_KINDS[charges.get(t.transaction_id).kind] || SUB_KINDS.subscription : '');
    // a budget's subscriptions picked: its charges in the cycle's dates, whatever month is chosen above
    const budgets = once('budgets', [data, subscriptions.list, finance.budget, today()], () => budgetsNow(data));
    const picked = pickedSubs(budgets);
    if (!picked) fui.pick = null;
    const list = (picked ? data.transactions.filter((t) => picked.ids.has(t.transaction_id)) : txs
      .filter((t) => String(t.date).startsWith(fui.month))
      .filter((t) => !fui.category || (categoryOf(t) === fui.category && spends(t))))
      .filter((t) => !q || amountHit(t) || [payee(t), t.name, t.original_description, categoryLine(t), subLabel(t), acct.get(t.account_id)?.name, acct.get(t.account_id)?.institutionName, holderLabel(holderOf(t, split)), String(Math.abs(t.amount))].some((v) => String(v || '').toLowerCase().includes(q)))
      .sort((a, b) => String(b.date).localeCompare(String(a.date)) || String(b.datetime || '').localeCompare(String(a.datetime || '')));
    // with the charges still to come first
    const toCome = (picked?.upcoming || []).filter((x) => !q || amountHit(x) || x.name.toLowerCase().includes(q));
    const rows = toCome.map((x) => `<tr><td>${dayOf(x.on)}<small>to come</small></td><td class="nm"><b>${esc(x.name)}</b> <span class="badge">${esc(SUB_KINDS[x.kind] || SUB_KINDS.subscription)}</span><small>${x.late ? 'Due, not seen on a card yet' : 'Set aside, not charged yet'}</small></td><td class="num">${fmt.usdSigned(-x.amount)}</td></tr>`).join('') + list.slice(0, fui.shown).map((t) => {
      const a = acct.get(t.account_id);
      const tag = isTransfer(t, kindAt(t)) ? 'transfer, not counted' : isIncome(t) ? 'income' : !counted(t) ? 'not counted' : isOtherIn(t, kindAt(t)) ? 'money in, not counted' : '';
      // Plaid's own confidence: a guess it is unsure of says so (TXN-006)
      const unsure = ['LOW', 'UNKNOWN'].includes(t.personal_finance_category?.confidence_level) ? ' (Plaid unsure)' : '';
      const cat = categoryLine(t) + unsure, sub = subLabel(t);
      return `<tr><td>${fmt.date(t.date, { month: 'short', day: 'numeric' })}${t.pending ? '<small>pending</small>' : ''}</td>
        <td class="nm"><b>${esc(payee(t))}</b>${sub ? ` <span class="badge">${esc(sub)}</span>` : ''}<small>${esc([cat, a ? accountLabel(a) : '', holderLabel(holderOf(t, split)), tag].filter(Boolean).join(' · '))}</small></td>
        <td class="num">${fmt.usdSigned(signedAmount(t))}</td></tr>`;
    }).join('');
    const busy = importing();
    const catName = picked ? picked.name : fui.category ? categoryName(fui.category) : '';

    if (!el.querySelector('#spend-search')) {
      el.innerHTML = `<div class="pagehd"><h1>Spending</h1><span class="meta" id="spend-meta"></span>
          <div class="tools"><div class="choice small" role="group" aria-label="Month" id="spend-months"></div><span id="spend-earlier"></span><span id="spend-who"></span></div></div>
        <div id="spend-top"></div>
        <div id="spend-budget"></div>
        <div class="grid">
          <section class="card"><div class="hd"><h2>By category</h2><span>Click one to list it</span></div><div class="bd rank cats" id="spend-cats"></div></section>
          <section class="card"><div class="hd"><h2>Transactions</h2><span id="spend-count"></span></div><div class="bd">
            <label class="search wide"><span class="sr">Search transactions</span><svg viewBox="0 0 14 14" aria-hidden="true"><circle cx="6" cy="6" r="4"/><path d="M9.2 9.2L12.5 12.5"/></svg>
              <input type="search" id="spend-search" placeholder="Search payee, category, account, amount…" autocomplete="off"></label>
            <div class="filters" id="spend-filter" hidden></div>
            <div class="tablewrap" id="spend-list"></div></div></section>
        </div><div style="height:40px"></div>`;
      $('spend-search').addEventListener('input', (e) => { fui.query = e.target.value; fui.shown = SHOW_STEP; drawSpending(el); });
    }
    $('spend-meta').textContent = busy.length ? `Still importing history from ${plural(busy.length, 'connection')}: older months fill in as Plaid finishes` : '';
    $('spend-months').innerHTML = months.slice(0, 6).map((m) => `<button type="button" data-month="${esc(m)}" data-focus="month:${esc(m)}" aria-pressed="${m === fui.month}">${esc(monthName(m, false))}</button>`).join('');
    // the six newest months as chips; the older ones in one compact list beside them
    const earlier = months.slice(6), onEarlier = earlier.includes(fui.month);
    $('spend-earlier').innerHTML = earlier.length ? `<span class="select compact"><select id="spend-earlier-pick" data-focus="month-earlier" aria-label="An earlier month"${onEarlier ? ' class="on"' : ''}>
        <option value=""${onEarlier ? '' : ' selected'}>Earlier</option>${earlier.map((m) => `<option value="${esc(m)}"${m === fui.month ? ' selected' : ''}>${esc(monthName(m))}</option>`).join('')}</select></span>` : '';
    if (earlier.length) $('spend-earlier-pick').onchange = (e) => {
      if (!e.target.value) return;
      fui.month = e.target.value; fui.category = null; fui.pick = null; fui.shown = SHOW_STEP;
      drawSpending(el);
      $('spend-earlier-pick')?.focus();
    };
    $('spend-who').innerHTML = names.length ? `<span class="select compact"><select id="spend-who-pick" data-focus="who" aria-label="Whose spending"${fui.who != null ? ' class="on"' : ''}>
        <option value="*"${fui.who == null ? ' selected' : ''}>Everyone</option>${names.map((nm) => `<option value="${esc(nm)}"${fui.who === nm ? ' selected' : ''}>${esc(holderLabel(nm))}</option>`).join('')}
        <option value=""${fui.who === '' ? ' selected' : ''}>No cardholder name</option></select></span>` : '';
    if (names.length) $('spend-who-pick').onchange = (e) => {
      fui.who = e.target.value === '*' ? null : e.target.value; fui.category = null; fui.pick = null; fui.shown = SHOW_STEP;
      drawSpending(el);
      $('spend-who-pick')?.focus();
    };
    $('spend-top').innerHTML = `<section class="lead"><div>
        <p class="label">${s.spent < 0 ? `Refunds outweighed spending in ${esc(monthName(fui.month))} by` : `Spent in ${esc(monthName(fui.month))}`}${fui.who == null ? '' : fui.who ? ` by ${esc(holderLabel(fui.who))}` : ', rows with no cardholder name'}</p>
        <p class="hero">${fmt.usd(Math.abs(s.spent))}</p>
        <p class="delta"><span class="muted">${esc([`${plural(s.count, 'transaction')}`, s.income ? `${usd0(s.income)} income` : '', s.otherIn > 0 ? `${usd0(s.otherIn)} other money in` : '', diff == null ? '' : `${usd0(Math.abs(diff))} ${diff >= 0 ? 'more' : 'less'} than ${monthName(prevMonth, false)}`].filter(Boolean).join(' · '))}</span></p>
        ${updatedLine()}
      </div></section>`;
    $('spend-budget').innerHTML = budgets.map(budgetCard).join('');
    $('spend-cats').innerHTML = cats || '<p class="sub">No spending this month.</p>';
    $('spend-filter').hidden = !catName;
    $('spend-filter').innerHTML = catName ? `<span class="muted">Showing only</span><button class="chip" type="button" data-cat-clear data-focus="cat-clear" aria-label="${esc(catName)}: show everything again">${esc(catName)}<svg viewBox="0 0 14 14" aria-hidden="true"><path d="M3.5 3.5l7 7M10.5 3.5l-7 7"/></svg></button>` : '';
    $('spend-count').textContent = picked ? `${plural(list.length, 'charge')} this cycle, ${fmt.num(toCome.length)} to come` : `${plural(list.length, 'transaction')} · transfers and card payments are listed, not counted`;
    $('spend-list').innerHTML = list.length || toCome.length
      ? `<table class="tx"><thead><tr><th>Date</th><th>Payee</th><th>Amount</th></tr></thead><tbody>${rows}</tbody></table>${list.length > fui.shown ? `<button class="btn plain more-btn" type="button" data-more data-focus="more">Show ${fmt.num(Math.min(SHOW_STEP, list.length - fui.shown))} more</button>` : ''}`
      : `<p class="sub" style="padding:12px 0">${q ? `Nothing matches “${esc(fui.query.trim())}”.` : 'Nothing here.'}</p>`;
    freshness();
  }

  // ---------------------------------------------------------------- investments

  function itemNotes(key) {
    const words = { importing: 'still being prepared by Plaid', consent: 'needs your consent: use Reconnect on the Accounts page', error: 'could not be read' };
    return (d()?.items || []).filter((it) => it[key] && words[it[key].state]).map((it) => `${it.institutionName}: ${words[it[key].state]}${it[key].message ? ` (${it[key].message})` : ''}`);
  }

  function drawInvestments(el) {
    if (gate(el, true)) return;
    const data = d();
    const rows = holdingRows(data.holdings, data.securities, data.accounts);
    // biggest first, unless you arranged them on Accounts
    const own = finance.order.items.length || finance.order.accounts.length;
    const groups = byOrder(holdingsByAccount(rows), own ? data.accounts.map((a) => a.account_id) : [], (g) => g.accountId);
    const invAccounts = data.accounts.filter((a) => kindOf(a) === 'investments');
    const notes = itemNotes('investments');
    if (!invAccounts.length) {
      el.innerHTML = `<div class="card empty" style="margin-top:40px"><h2>No investment accounts</h2><p>None of the connected institutions has a brokerage or retirement account. Connect one to see its holdings here.</p>
        <div class="btns"><a class="btn solid" href="${CONNECT}">Add a brokerage</a></div></div>`;
      return;
    }
    // what each account is worth without its cash funds, as net worth counts it
    const parkedBy = parkedCash(data.holdings, data.securities, data.accounts);
    const parked = [...parkedBy.values()].reduce((a, v) => a + v, 0);
    const worth = (a) => { const v = a.balances?.current || 0; return v - Math.min(Math.max(parkedBy.get(a.account_id) || 0, 0), Math.max(v, 0)); };
    const total = invAccounts.reduce((a, x) => a + worth(x), 0);
    const costed = rows.filter((r) => r.gain != null && !r.cashFund);
    const gain = costed.reduce((a, r) => a + r.gain, 0), cost = costed.reduce((a, r) => a + r.costBasis, 0);
    const delta = costed.length
      ? `${pl(gain, `${usdSigned0(gain)}${cost > 0 ? ` (${fmt.pct(gain / cost)})` : ''}`)}<span class="muted">against cost basis${costed.length < rows.length ? `, on the ${plural(costed.length, 'holding')} with one` : ''}</span>`
      : '<span class="muted">The brokers gave no cost basis, so there is no gain to show</span>';
    const parkedNote = parked > 0 ? `<p class="sub">${usd0(parked)} in ${esc([...CASH_TICKERS].join(', '))} is left out of these totals: it is counted as cash in net worth.</p>` : '';
    const table = (g) => {
      const acct = invAccounts.find((a) => a.account_id === g.accountId);
      const bal = acct?.balances?.current;
      // the balance holds the cash funds too, so they are added back to compare
      const off = bal != null && Math.abs(g.value + g.parked - bal) > Math.max(1, Math.abs(bal) * 0.005);
      return `<section class="card wide"><div class="hd"><h2>${esc(g.account)} ${g.mask && !String(g.account || '').includes(g.mask) ? `<span class="muted">••${esc(g.mask)}</span>` : ''}</h2><span>${esc(g.institutionName)}</span></div>
      <div class="tablewrap"><table class="hold"><thead><tr><th>Holding</th><th>Quantity</th><th>Price</th><th>Value</th><th>Cost basis</th><th>Gain or loss</th></tr></thead><tbody>
      ${g.rows.map((r) => `<tr><td class="nm"><b>${esc(r.name)}</b><small>${esc([r.ticker, r.cashFund ? 'counted as cash' : r.cash ? 'cash' : r.type, r.repeats > 1 ? `sent ${r.repeats} times by the institution, counted once` : ''].filter(Boolean).join(' · '))}</small></td>
        <td>${r.quantity == null ? fmt.DASH : r.quantity.toLocaleString('en-US', { maximumFractionDigits: 4 })}</td>
        <td>${fmt.usd(r.price)}<small>${r.priceAt ? `as of ${esc(fmt.date(String(r.priceAt).slice(0, 10), { month: 'short', day: 'numeric' }))}` : ''}</small></td>
        <td>${fmt.usd(r.value)}<small>${!r.cashFund && g.value > 0 && r.value != null ? fmt.pct(r.value / g.value, { signed: false, digits: 0 }) : ''}</small></td>
        <td>${fmt.usd(r.costBasis)}</td>
        <td>${r.gain == null ? fmt.DASH : pl(r.gain, fmt.usdSigned(r.gain))}<small>${r.gainPct == null ? '' : fmt.pct(r.gainPct)}</small></td></tr>`).join('')}</tbody>
      <tfoot><tr><td>Total<small>${plural(g.rows.length, 'holding')}</small></td><td></td><td></td><td>${fmt.usd(g.value)}</td><td>${g.costed ? fmt.usd(g.cost) : fmt.DASH}</td><td>${g.gain == null ? fmt.DASH : pl(g.gain, fmt.usdSigned(g.gain))}<small>${g.gainPct == null ? '' : fmt.pct(g.gainPct)}</small></td></tr></tfoot></table></div>
      ${g.foreign > 0 ? `<p class="sub holdnote">${plural(g.foreign, 'holding')} in another currency ${g.foreign === 1 ? 'is' : 'are'} listed but left out of the total.</p>` : ''}
      ${g.parked > 0 ? `<p class="sub holdnote">${usd0(g.parked)} in ${esc(g.parkedTickers.join(', '))} is counted as cash.</p>` : ''}
      ${off ? `<p class="sub holdnote">These holdings add up to ${usd0(g.value + g.parked)}; ${esc(g.institutionName || 'the institution')} gives the account’s balance as ${usd0(bal)}.</p>` : ''}</section>`;
    };
    const bareCard = (list) => (list.length ? `<section class="card wide"><div class="hd"><h2>Accounts with no holdings listed</h2><span>Balance only</span></div><div class="bd"><div class="rows nw" style="margin-top:0">${list.map((a) => `<div class="r"><span>${esc(a.name)} <span class="muted">${mask(a)} · ${esc(a.institutionName)}</span></span><span></span><span></span><span>${fmt.usd(a.balances?.current)}</span></div>`).join('')}</div></div></section>` : '');
    // retirement accounts apart from the rest; SGOV is in neither
    const sides = [['Retirement', invAccounts.filter(isRetirement)], ['Not retirement', invAccounts.filter((a) => !isRetirement(a))]]
      .map(([name, list]) => ({ name, list, value: list.reduce((a, x) => a + worth(x), 0) }));
    const tiles = sides.map((sd) => `<div class="stat"><p class="label">${esc(sd.name)}</p><p class="v">${fmt.usd(sd.value)}</p><p class="n"><span class="muted">${sd.list.length ? `${plural(sd.list.length, 'account')}${total > 0 ? ` · ${fmt.pct(sd.value / total, { signed: false, digits: 0 })}` : ''}` : 'None connected'}</span></p></div>`).join('');
    const section = (sd) => {
      if (!sd.list.length) return '';
      const ids = new Set(sd.list.map((a) => a.account_id));
      return `<div class="sechd"><h2>${esc(sd.name)}</h2><span class="muted">${fmt.usd(sd.value)}</span></div>
        <div class="grid">${groups.filter((g) => ids.has(g.accountId)).map(table).join('')}${bareCard(sd.list.filter((a) => !groups.some((g) => g.accountId === a.account_id)))}</div>`;
    };
    el.innerHTML = `<section class="lead"><div><p class="label">Investments</p><p class="hero">${fmt.usd(total)}</p><p class="delta">${delta}</p>${parkedNote}${updatedLine()}</div></section>
      ${notes.length ? `<p class="banner">${esc(notes.join(' · '))}</p>` : ''}
      <section class="card stats two">${tiles}</section>
      ${sides.map(section).join('')}<div style="height:40px"></div>`;
    freshness();
  }

  // ---------------------------------------------------------------- liabilities

  function drawLiabilities(el) {
    if (gate(el, true)) return;
    const data = d();
    const { cards, loans } = liabilityRows(data.liabilities, data.accounts);
    if (!cards.length && !loans.length) {
      el.innerHTML = `<div class="card empty" style="margin-top:40px"><h2>No cards or loans</h2><p>None of the connected institutions has a credit card or a loan.</p></div>`;
      return;
    }
    const w = netWorth(data.accounts, null);
    const t = today();
    const upcoming = [...cards, ...loans].filter((x) => x.due && x.due >= t).sort((a, b) => a.due.localeCompare(b.due)); // a past due date is not next
    const next = upcoming[0];
    const overdue = [...cards, ...loans].filter((x) => x.overdue);
    const delta = overdue.length
      ? `<span class="flag">Overdue</span><span>${esc(overdue.map((x) => x.name).join(', '))}</span>`
      : next ? `<span class="muted">Next due ${esc(fmt.date(next.due, { month: 'short', day: 'numeric' }))}: ${next.minimum != null ? `${esc(usd0(next.minimum))} minimum on ` : ''}${esc(next.name)}</span>` : '<span class="muted">No upcoming due dates from the institutions</span>';
    const notes = itemNotes('liabilities');
    const due = (x) => (x.due ? `${fmt.date(x.due, { month: 'short', day: 'numeric' })}${x.overdue ? '<small class="flag">Overdue</small>' : ''}` : fmt.DASH);
    const pct = (v) => (v == null ? fmt.DASH : `${fmt.num(v, 2)}%`);
    el.innerHTML = `<section class="lead"><div><p class="label">Debts</p><p class="hero">${fmt.usd(w.debts)}</p><p class="delta">${delta}</p>${updatedLine()}</div></section>
      ${notes.length ? `<p class="banner">${esc(notes.join(' · '))}</p>` : ''}
      <div class="grid">
      ${cards.length ? `<section class="card wide"><div class="hd"><h2>Credit cards</h2><span>${fmt.usd(w.credit)}</span></div><div class="tablewrap"><table class="cards">
        <thead><tr><th>Card</th><th>Balance</th><th>Limit</th><th>Purchase APR</th><th>Minimum</th><th>Due</th><th>Last statement</th></tr></thead><tbody>
        ${cards.map((c) => `<tr><td class="nm"><b>${esc(c.name)}</b><small>${esc(c.institutionName)} ${mask(c)}</small></td><td>${fmt.usd(c.balance)}</td>
          <td>${fmt.usd(c.limit)}<small>${c.used == null ? '' : `${fmt.pct(c.used, { signed: false, digits: 0 })} used`}</small></td><td>${pct(c.apr)}</td><td>${fmt.usd(c.minimum)}</td><td>${due(c)}</td>
          <td>${fmt.usd(c.statement)}<small>${c.statementDate ? esc(fmt.date(c.statementDate, { month: 'short', day: 'numeric' })) : ''}</small></td></tr>`).join('')}</tbody></table></div></section>` : ''}
      ${loans.length ? `<section class="card wide"><div class="hd"><h2>Loans</h2><span>${fmt.usd(w.loans)}</span></div><div class="tablewrap"><table class="loans">
        <thead><tr><th>Loan</th><th>Balance</th><th>Rate</th><th>Payment</th><th>Due</th><th>Paid off by</th><th>Borrowed</th></tr></thead><tbody>
        ${loans.map((l) => `<tr><td class="nm"><b>${esc(l.name)}</b><small>${esc([l.kind, l.lender, l.institutionName].filter(Boolean).join(' · '))} ${mask(l)}</small></td><td>${fmt.usd(l.balance)}</td>
          <td>${pct(l.rate)}<small>${esc(l.rateType || '')}</small></td><td>${fmt.usd(l.minimum)}</td><td>${due(l)}</td><td>${l.payoff ? esc(fmt.date(l.payoff, { month: 'short', year: 'numeric' })) : fmt.DASH}</td><td>${fmt.usd(l.original)}</td></tr>`).join('')}</tbody></table></div></section>` : ''}
      </div><div style="height:40px"></div>`;
    freshness();
  }

  // ---------------------------------------------------------------- subscriptions and bills

  // The calendar, the shares and the year ahead. Subscriptions wear --m1, bills --m2 and a dashed edge.
  const isoOf = localDay;
  const dateOf = (iso) => { const [y, m, d] = iso.split('-').map(Number); return new Date(y, m - 1, d); };
  const EVERY = { weekly: 'a week', monthly: 'a month', quarterly: 'every 3 months', yearly: 'a year' };
  const chargesIn = (list, from, to) => list.flatMap((x) => chargesBetween(x.next, x.cadence, from, to).map((on) => ({ ...x, on })))
    .sort((p, q) => p.on.localeCompare(q.on) || Number(p.kind === 'bill') - Number(q.kind === 'bill') || p.name.localeCompare(q.name));

  // Five weeks from this week's Sunday; days gone are dimmed and empty. A charge is a button that
  // opens it for editing. On a phone the same charges are a list instead (app.css).
  function subCalendar(list, t) {
    const now = dateOf(t);
    const days = Array.from({ length: 35 }, (_, i) => isoOf(new Date(now.getFullYear(), now.getMonth(), now.getDate() - now.getDay() + i)));
    const charges = chargesIn(list, t, days.at(-1));
    const byDay = new Map();
    for (const c of charges) byDay.set(c.on, [...(byDay.get(c.on) || []), c]);
    const chip = (c) => `<button class="cal-chip${c.kind === 'bill' ? ' bill' : ''}" type="button" data-sub-edit="${esc(c.id)}" data-focus="sub-chip:${esc(c.id)}:${esc(c.on)}" aria-label="${esc(`${c.name}${c.kind === 'bill' ? ', a bill' : ''}, ${fmt.usd(c.amount)}. Edit`)}"><span>${esc(c.name)}</span><b>${fmt.usd(c.amount)}</b></button>`;
    const cells = days.map((d, i) => {
      const dt = dateOf(d), gone = d < t, first = i === 0 || dt.getDate() === 1;
      const shown = first ? `<b>${esc(fmt.date(d, { month: 'short' }))}</b> ${dt.getDate()}` : dt.getDate();
      return `<li class="d${gone ? ' gone' : ''}${d === t ? ' today' : ''}"><span class="dn"><span class="sr">${esc(fmt.date(d, { weekday: 'long', month: 'long', day: 'numeric' }))}${d === t ? ', today' : ''}</span><span aria-hidden="true">${shown}${d === t ? ' · today' : ''}</span></span>${(byDay.get(d) || []).map(chip).join('')}</li>`;
    }).join('');
    const span = `${fmt.date(days[0], { month: 'short', day: 'numeric' })} to ${fmt.date(days.at(-1), { month: 'short', day: 'numeric' })}`;
    return { span, html: `<div class="cal-dow" aria-hidden="true">${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((x) => `<span>${x}</span>`).join('')}</div>
      <ol class="cal" aria-label="The next five weeks, ${esc(span)}">${cells}</ol>
      <div class="rows soon cal-list" style="margin-top:0">${charges.length ? charges.map((c) => `<button class="r" type="button" data-sub-edit="${esc(c.id)}" data-focus="sub-day:${esc(c.id)}:${esc(c.on)}" aria-label="${esc(`${fmt.date(c.on, { month: 'short', day: 'numeric' })}: ${c.name}, ${fmt.usd(c.amount)}. Edit`)}"><span>${esc(fmt.date(c.on, { month: 'short', day: 'numeric' }))}</span><span>${esc(c.name)}${c.kind === 'bill' ? ' <span class="muted">bill</span>' : ''}</span><span>${fmt.usd(c.amount)}</span></button>`).join('') : '<p class="sub">Nothing is charged in these five weeks.</p>'}</div>` };
  }

  // What will be charged in each of the next 12 months (from the first of next month), stacked:
  // subscriptions at the bottom, bills on top. Months well above the usual one carry their total.
  function yearAhead(subs, bills, t) {
    const now = dateOf(t);
    return Array.from({ length: 12 }, (_, k) => {
      const a = new Date(now.getFullYear(), now.getMonth() + 1 + k, 1), z = new Date(a.getFullYear(), a.getMonth() + 1, 0);
      const total = (list) => chargesIn(list, isoOf(a), isoOf(z)).reduce((n, c) => n + c.amount, 0);
      return { key: isoOf(a).slice(0, 7), short: fmt.date(isoOf(a), { month: 'short' }), long: fmt.date(isoOf(a), { month: 'long', year: 'numeric' }), subs: total(subs), bills: total(bills) };
    });
  }
  let yearWatch = null;
  function yearChart(box, months) {
    const W = Math.max(280, Math.floor(box.clientWidth)), H = 220, L = 48, R = 6, T = 24, B = 28;
    const tops = months.map((m) => m.subs + m.bills);
    const top = Math.max(...tops), most = Math.max(top, 1), step = niceStep(most / 3), hi = Math.ceil(most / step) * step; // most: at least $1, for the scale
    const ticks = []; for (let v = 0; v <= hi + step / 2; v += step) ticks.push(v);
    const slot = (W - L - R) / 12, bw = Math.min(26, slot * 0.6), y = (v) => T + ((hi - v) / hi) * (H - T - B);
    const usual = [...tops].sort((p, q) => p - q)[5];
    const cap = (x, top, h) => { const r = Math.min(4, bw / 2, h); return `M${x},${top + h}V${top + r}Q${x},${top} ${x + r},${top}H${x + bw - r}Q${x + bw},${top} ${x + bw},${top + r}V${top + h}Z`; };
    const cols = months.map((m, i) => {
      const x = L + slot * i + (slot - bw) / 2, mid = y(m.subs), top = y(m.subs + m.bills);
      const lower = m.bills > 0 ? `<rect class="s-sub" x="${x}" y="${mid}" width="${bw}" height="${Math.max(0, y(0) - mid)}"/>` : (m.subs > 0 ? `<path class="s-sub" d="${cap(x, mid, y(0) - mid)}"/>` : '');
      const upper = m.bills > 0 ? `<path class="s-bill" d="${cap(x, top, Math.max(0, mid - top - (m.subs > 0 ? 2 : 0)))}"/>` : '';
      const flag = tops[i] > usual * 1.15 ? `<text class="val" x="${x + bw / 2}" y="${top - 6}" text-anchor="middle">${esc(short(tops[i]))}</text>` : '';
      return `<rect class="slot" x="${L + slot * i}" y="${T}" width="${slot}" height="${H - T - B}" data-i="${i}"/>${lower}${upper}${flag}<text class="ax" x="${x + bw / 2}" y="${H - 8}" text-anchor="middle">${esc(slot < 30 ? m.short.slice(0, 1) : m.short)}</text>`;
    }).join('');
    box.innerHTML = `<svg class="chart year" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" tabindex="0" role="img" data-focus="subs-year-chart"
        aria-label="${esc(`What will be charged each month from ${months[0].long} to ${months.at(-1).long}; the most is ${fmt.usd(top)} in ${months[tops.indexOf(top)].long}. Arrow keys step through the months.`)}">
        ${ticks.map((v) => `<line class="grid" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text class="ax" x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${esc(short(v, step))}</text>`).join('')}
        ${cols}</svg><div class="tip" hidden></div>`;
    const svg = box.querySelector('svg'), tip = box.querySelector('.tip');
    let at = null;
    const show = (i) => {
      at = Math.max(0, Math.min(11, i));
      const m = months[at];
      svg.querySelectorAll('.slot').forEach((r) => r.classList.toggle('on', Number(r.dataset.i) === at));
      tip.replaceChildren();
      const v = document.createElement('b'); v.textContent = fmt.usd(m.subs + m.bills);
      const s1 = document.createElement('span'); s1.textContent = `${m.long} · subscriptions ${fmt.usd(m.subs)}${m.bills ? ` · bills ${fmt.usd(m.bills)}` : ''}`;
      tip.append(v, s1);
      tip.hidden = false;
      tip.style.left = `${Math.min(Math.max(L + slot * at + slot / 2, 110), W - 110)}px`;
    };
    const hide = () => { at = null; svg.querySelectorAll('.slot.on').forEach((r) => r.classList.remove('on')); tip.hidden = true; };
    svg.addEventListener('pointermove', (e) => { const r = svg.getBoundingClientRect(); show(Math.floor((e.clientX - r.left - L) / slot)); });
    svg.addEventListener('pointerleave', hide);
    svg.addEventListener('blur', hide);
    svg.addEventListener('focus', () => show(0));
    svg.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); show((at ?? 0) + (e.key === 'ArrowLeft' ? -1 : 1)); }
      if (e.key === 'Home') { e.preventDefault(); show(0); }
      if (e.key === 'End') { e.preventDefault(); show(11); }
    });
  }

  // Kept by hand (shared/subscriptions.js), not read from Plaid: kept by hand rather than through Plaid's
  // paid Recurring Transactions add-on. Subscriptions make the total; bills are listed apart.
  function drawSubscriptions(el) {
    if (!subscriptions.loaded) { el.innerHTML = '<p class="muted" style="padding:40px 0">Reading your subscriptions…</p>'; return; }
    const failed = subscriptions.error ? `<p class="banner">${esc(subscriptions.error)}</p>` : '';
    const add = (label = 'Add a subscription') => `<button class="btn solid" type="button" data-sub-add data-focus="sub-add">${esc(label)}</button>`;
    if (!subscriptions.list.length) {
      el.innerHTML = `${failed}<div class="card empty" style="margin-top:40px"><h2>No subscriptions yet</h2>
        <p>Add what you pay for on a schedule: streaming, the gym, software, your phone. Portfolio Tracker works out the monthly total and what is due next.</p>
        <div class="btns">${add()}</div></div>`;
      return;
    }
    const t = today();
    const r = subscriptionRows(subscriptions.list, t);
    const day = (iso) => (iso ? esc(fmt.date(iso, { month: 'short', day: 'numeric' })) : fmt.DASH);
    const delta = `<span class="muted">a month, about ${esc(fmt.usd(r.monthlySubs * 12, { cents: false }))} a year${r.next ? ` · next: ${esc(r.next.name)}, ${esc(fmt.usd(r.next.amount))} on ${day(r.next.due)}` : ''}</span>`;
    const cal = subCalendar(subscriptions.list, t);
    const year = yearAhead(r.subs, r.bills, t);
    const ranked = [...r.subs].filter((x) => x.monthly != null).sort((p, q) => q.monthly - p.monthly || p.name.localeCompare(q.name));
    const most = ranked[0]?.monthly || 0;
    const shares = ranked.map((x) => `<button class="r" type="button" data-sub-edit="${esc(x.id)}" data-focus="sub-share:${esc(x.id)}" aria-label="${esc(`${x.name}: ${fmt.usd(x.monthly)} a month, ${fmt.pct(r.monthlySubs > 0 ? x.monthly / r.monthlySubs : 0, { signed: false, digits: 0 })} of the total. Edit`)}">
        <span class="nm">${esc(x.name)}<small>${x.cadence === 'monthly' ? 'Monthly' : `${esc(fmt.usd(x.amount))} ${EVERY[x.cadence]}`}</small></span>
        <span><div class="bar m1" style="width:${most > 0 ? ((x.monthly / most) * 100).toFixed(1) : 0}%"></div></span><span>${fmt.usd(x.monthly)}</span>
        <span class="muted">${fmt.pct(r.monthlySubs > 0 ? x.monthly / r.monthlySubs : 0, { signed: false, digits: 0 })}</span></button>`).join('');
    const table = (list, total) => `<div class="tablewrap"><table class="subs">
        <thead><tr><th>Name</th><th>How often</th><th>Amount</th><th>A month</th><th>Next charge</th><th><span class="sr">Change</span></th></tr></thead><tbody>
        ${list.map((x) => `<tr><td class="nm"><b>${esc(x.name)}</b>${x.note ? `<small>${esc(x.note)}</small>` : ''}<small class="freq-inline">${esc(CADENCES[x.cadence])} · next ${day(x.due)}</small></td>
          <td>${esc(CADENCES[x.cadence])}</td><td>${fmt.usd(x.amount)}</td><td>${fmt.usd(x.monthly)}</td><td>${day(x.due)}</td>
          <td class="chg"><button class="btn plain compact" type="button" data-sub-edit="${esc(x.id)}" data-focus="sub-edit:${esc(x.id)}" aria-label="Edit ${esc(x.name)}">Edit</button><button class="btn plain compact" type="button" data-sub-remove="${esc(x.id)}" data-focus="sub-remove:${esc(x.id)}" aria-label="Remove ${esc(x.name)}">Remove</button></td></tr>`).join('')}</tbody>
        <tfoot><tr><td>Total<small>${plural(list.length, 'payment')}</small></td><td></td><td></td><td>${fmt.usd(total)}</td><td></td><td></td></tr></tfoot></table></div>`;
    el.innerHTML = `<section class="lead"><div><p class="label">Subscriptions</p><p class="hero">${fmt.usd(r.monthlySubs)}</p><p class="delta">${delta}</p></div>
        <div class="btns"><a class="btn plain" href="${subscriptions.exportUrl()}" download data-focus="sub-export">Export</a>${add('Add')}</div></section>
      ${failed}
      <div class="grid">
      <section class="card wide"><div class="hd"><h2>The next five weeks</h2><span>${esc(cal.span)}${r.bills.length ? ' · bills have a dashed edge' : ''}</span></div><div class="bd">${cal.html}</div></section>
      ${shares ? `<section class="card"><div class="hd"><h2>What each costs a month</h2><span>${r.subs.some((x) => x.cadence !== 'monthly') ? 'Weekly and yearly ones as a month' : 'Share of the total'}</span></div><div class="bd rank subshare">${shares}</div></section>` : ''}
      <section class="card${shares ? '' : ' wide'}"><div class="hd"><h2>The next 12 months</h2><span>${esc(year[0].key.slice(0, 4) === year.at(-1).key.slice(0, 4) ? `${year[0].short} to ${year.at(-1).short} ${year[0].key.slice(0, 4)}` : `${year[0].short} ${year[0].key.slice(0, 4)} to ${year.at(-1).short} ${year.at(-1).key.slice(0, 4)}`)}</span></div><div class="bd">
        <div class="legend"><span><i class="sw m1"></i>Subscriptions</span>${r.bills.length ? '<span><i class="sw m2"></i>Bills</span>' : ''}</div>
        <div class="plot" id="subs-year"></div>
        <details class="table-view" data-keep="subs-table"><summary>Show as a table</summary><table><thead><tr><th>Month</th><th>Subscriptions</th><th>Bills</th><th>Together</th></tr></thead><tbody>${year.map((m) => `<tr><td>${esc(m.long)}</td><td>${fmt.usd(m.subs)}</td><td>${fmt.usd(m.bills)}</td><td>${fmt.usd(m.subs + m.bills)}</td></tr>`).join('')}</tbody></table></details>
      </div></section>
      ${r.subs.length ? `<section class="card wide"><div class="hd"><h2>Subscriptions</h2><span>${fmt.usd(r.monthlySubs)} a month</span></div>${table(r.subs, r.monthlySubs)}</section>` : ''}
      ${r.bills.length ? `<section class="card wide"><div class="hd"><h2>Bills</h2><span>${fmt.usd(r.monthlyBills)} a month · not in the total above</span></div>${table(r.bills, r.monthlyBills)}</section>` : ''}
      </div><div style="height:40px"></div>`;
    const box = $('subs-year');
    yearChart(box, year);
    yearWatch?.disconnect();
    let width = box.clientWidth;
    yearWatch = new ResizeObserver(() => { if (Math.abs(box.clientWidth - width) > 4 && box.isConnected) { width = box.clientWidth; yearChart(box, year); } });
    yearWatch.observe(box);
  }

  // The add / edit form: a dialog in index.html. Errors are shown beside the field they are about.
  const subField = { name: 's-name', amount: 's-amount', next: 's-next' };
  function openSub(x = null) {
    fui.editingSub = x?.id || null;
    $('sub-title').textContent = x ? `Edit ${x.name}` : 'Add a subscription';
    $('s-name').value = x?.name || '';
    $('s-amount').value = x ? x.amount.toFixed(2) : '';
    $('s-cadence').value = x?.cadence || 'monthly';
    $('s-next').value = x?.next || today();
    $('s-kind').value = x?.kind || 'subscription';
    $('s-note').value = x?.note || '';
    for (const k of Object.keys(subField)) showSubErr(k, '');
    showSubErr('form', '');
    $('sub-dialog').showModal();
    $('s-name').focus();
  }
  function showSubErr(key, text) {
    const err = $(`se-${key}`);
    err.textContent = text;
    err.hidden = !text;
    if (subField[key]) $(subField[key]).setAttribute('aria-invalid', text ? 'true' : 'false');
  }
  async function saveSub(e) {
    e.preventDefault();
    const name = $('s-name').value.trim();
    const amount = parseAmount($('s-amount').value);
    const next = $('s-next').value;
    const errs = { name: name ? '' : 'Give it a name.', amount: amount != null ? '' : 'Enter the amount in dollars, like 9.99 or 1,250.00.', next: /^\d{4}-\d{2}-\d{2}$/.test(next) ? '' : 'Pick the date of a charge.' };
    for (const [k, v] of Object.entries(errs)) showSubErr(k, v);
    const bad = Object.keys(errs).find((k) => errs[k]);
    if (bad) { $(subField[bad]).focus(); return; }
    const input = { name, amount, next, cadence: $('s-cadence').value, kind: $('s-kind').value, note: $('s-note').value.trim() };
    const btn = $('s-save');
    btn.disabled = true; btn.setAttribute('aria-busy', 'true');
    try {
      const id = fui.editingSub;
      const x = id ? await subscriptions.update(id, input) : await subscriptions.add(input);
      $('sub-dialog').close();
      toast(`${id ? 'Saved' : 'Added'} ${x.name}.`);
    } catch (err) {
      showSubErr('form', `Could not save: ${err.message}`);
    } finally {
      btn.disabled = false; btn.removeAttribute('aria-busy');
    }
  }
  $('sub-form').addEventListener('submit', saveSub);

  // ---------------------------------------------------------------- accounts

  const STATUS = {
    NOT_READY: 'Importing transactions',
    INITIAL_UPDATE_COMPLETE: 'Importing older history',
    HISTORICAL_UPDATE_COMPLETE: '',
  };

  function itemStatus(it) {
    if (it.gone) return { words: 'Plaid no longer has this connection: disconnect it here, then connect it again if you want it back.', act: null, bad: true };
    if (it.error) {
      const login = ['ITEM_LOGIN_REQUIRED', 'INVALID_CREDENTIALS', 'ITEM_LOCKED', 'USER_SETUP_REQUIRED', 'ACCESS_NOT_GRANTED'].includes(it.error.code);
      return { words: login ? 'Needs you to sign in again' : it.error.message || 'Could not be read', act: login ? 'reconnect' : null, bad: true };
    }
    const soon = it.consentExpiration && Date.parse(it.consentExpiration) - Date.now() < 14 * 86400_000;
    if (soon) return { words: `Plaid’s access ends ${fmt.date(it.consentExpiration.slice(0, 10))}: reconnect before then`, act: 'reconnect', bad: true };
    const importingWords = STATUS[it.transactions] ?? '';
    return { words: [it.lastRefresh ? `Updated ${fmt.ago(it.lastRefresh)}` : 'Not read yet', importingWords].filter(Boolean).join(' · '), act: null, bad: false };
  }

  // Moving on Accounts: an institution by its heading, an account by its row, inside its own
  // institution. Press and hold it still, and it lifts to be dragged; a drag right away selects text
  // (or scrolls, with a finger). Buttons and links do their own thing. By keyboard: Alt and an arrow.
  const HOLD_MS = 350;
  const place = (what, id, to) => finance.place(what, id, to).catch((err) => toast(`Could not save the order: ${err.message}`));
  function handleOf(target) {
    if (target.closest?.('a, button, summary, input, select')) return null;
    const row = target.closest?.('table.acct.drags tr[data-sort-account]');
    const card = row ? null : target.closest?.('.inst-hd')?.closest('.inst-card.drags');
    const el = row || card;
    if (!el) return null;
    const siblings = [...el.parentElement.children].filter((x) => x.matches(row ? 'tr[data-sort-account]' : '.inst-card'));
    return { el, siblings, what: row ? 'account' : 'item', id: row ? row.dataset.sortAccount : card.dataset.sortItem };
  }
  document.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.ctrlKey || !e.isPrimary || fui.drag) return;
    const h = handleOf(e.target);
    if (!h) return;
    const { el, siblings, what, id } = h;
    const from = siblings.indexOf(el), page = el.parentElement;
    const grab = e.clientY - el.getBoundingClientRect().top;
    let y = e.clientY, to = from, tops = [], heights = [], step = 0, frame = 0;
    // a table row is moved by its cells: not every browser moves the row itself
    const shift = (x, by) => { for (const c of what === 'account' ? x.children : [x]) c.style.transform = by ? `translateY(${by}px)` : ''; };
    const start = () => {
      fui.drag = id;
      getSelection()?.removeAllRanges();
      document.documentElement.classList.add('dragging');
      // institutions fold to their headings (app.css), so none is a long way off; the folded list is
      // put where the one held is still under the pointer, and the page keeps its length
      const was = page.offsetHeight, topWas = el.offsetTop, scrolled = window.scrollY;
      page.classList.add(`sorting-${what}`);
      el.classList.add('dragged');
      if (what === 'item') {
        const down = topWas - el.offsetTop;
        page.style.marginBottom = `${was - page.offsetHeight - down}px`;
        page.style.marginTop = `${parseFloat(getComputedStyle(page).marginTop) + down}px`;
        window.scrollTo({ top: scrolled, behavior: 'instant' });
      }
      const rects = siblings.map((x) => x.getBoundingClientRect());
      tops = rects.map((r) => r.top + window.scrollY);
      heights = rects.map((r) => r.height);
      step = heights[from] + (rects.length > 1 ? rects[1].top - rects[0].bottom : 0);
      frame = requestAnimationFrame(follow);
    };
    const paint = () => {
      const last = siblings.length - 1;
      const top = Math.min(Math.max(y + window.scrollY - grab, tops[0]), tops[last] + heights[last] - heights[from]);
      // past the middle of a neighbour, that neighbour makes room
      to = from;
      while (to < last && top + heights[from] > tops[to + 1] + heights[to + 1] / 2) to += 1;
      while (to > 0 && top < tops[to - 1] + heights[to - 1] / 2) to -= 1;
      siblings.forEach((x, i) => shift(x, x === el ? top - tops[from] : i > from && i <= to ? -step : i < from && i >= to ? step : 0));
    };
    // near the top or bottom of the window the page scrolls along
    const follow = () => {
      const edge = 56, by = y < edge ? y - edge : y > innerHeight - edge ? y - (innerHeight - edge) : 0;
      if (by) window.scrollBy({ top: Math.max(-14, Math.min(14, by / 3)), behavior: 'instant' });
      paint();
      frame = requestAnimationFrame(follow);
    };
    const move = (ev) => {
      if (ev.pointerId !== e.pointerId) return;
      y = ev.clientY;
      // moved before it lifted: text is being selected, or the page scrolled
      if (!fui.drag && Math.hypot(y - e.clientY, ev.clientX - e.clientX) > 5) return end(false);
      if (fui.drag) ev.preventDefault();
    };
    const end = (keep) => {
      clearTimeout(hold);
      removeEventListener('pointermove', move);
      removeEventListener('pointerup', up);
      removeEventListener('pointercancel', cancel);
      removeEventListener('blur', cancel);
      removeEventListener('keydown', key, true);
      if (!fui.drag) return;
      cancelAnimationFrame(frame);
      if (keep) paint();
      fui.drag = null;
      document.documentElement.classList.remove('dragging');
      if (keep) place(what, id, to); // draws it, when that changed anything
      if (el.isConnected) finance._emit();
      // the institutions unfold: keep the one just moved where it was let go
      const now = what === 'item' && document.querySelector(`[data-sort-item="${CSS.escape(id)}"]`);
      if (now) window.scrollBy({ top: now.getBoundingClientRect().top - (y - grab), behavior: 'instant' });
    };
    const up = (ev) => { if (ev.pointerId === e.pointerId) end(true); };
    const cancel = () => end(false);
    const key = (ev) => { if (ev.key === 'Escape' && fui.drag) { ev.preventDefault(); ev.stopPropagation(); end(false); } };
    const hold = setTimeout(() => { if (el.isConnected) start(); else end(false); }, HOLD_MS);
    addEventListener('pointermove', move);
    addEventListener('pointerup', up);
    addEventListener('pointercancel', cancel);
    addEventListener('blur', cancel);
    addEventListener('keydown', key, true);
  });
  // a bank's logo is a picture, which a browser would drag by itself
  document.addEventListener('dragstart', (e) => { if (fui.drag || e.target.closest?.('.inst-card.drags .inst-hd')) e.preventDefault(); });
  // while one is held: no text selected, no menu from a long press, no page scrolled by the finger
  for (const type of ['selectstart', 'contextmenu']) document.addEventListener(type, (e) => { if (fui.drag) e.preventDefault(); });
  document.addEventListener('touchmove', (e) => { if (fui.drag) e.preventDefault(); }, { passive: false });
  document.addEventListener('keydown', (e) => {
    const by = { ArrowUp: -1, ArrowDown: 1 }[e.key];
    if (!by || !e.altKey || fui.drag || !e.target.matches?.('[data-move]')) return;
    e.preventDefault();
    const { what, id, siblings, el } = handleOf(e.target), key = e.target.dataset.focus;
    place(what, id, siblings.indexOf(el) + by);
    const now = document.querySelector(`[data-focus="${CSS.escape(key)}"]`);
    now?.focus({ preventScroll: true });
    now?.scrollIntoView({ block: 'nearest' });
  });

  function drawAccounts(el) {
    if (fui.drag) return; // a draw would take away what is being dragged: the drop draws it
    if (gate(el, false)) return;
    const data = d();
    const prod = data.env === 'production';
    const used = prod ? `${fmt.num(data.created)} of ${data.limit} connections used · disconnecting one does not free it` : 'Sandbox: Plaid’s test banks, free and unlimited';
    const exportsMenu = `<details class="menu" data-keep="export"><summary class="btn plain" data-focus="export">Export</summary><div class="menu-list">
        <a href="${finance.exportUrl('transactions')}" download>Transactions (CSV)</a><a href="${finance.exportUrl('holdings')}" download>Investment holdings (CSV)</a>
        <a href="${finance.exportUrl('accounts')}" download>Accounts and balances (CSV)</a><a href="${finance.exportUrl('liabilities')}" download>Debts (CSV)</a>
        <a href="${finance.exportUrl('networth')}" download>Net worth by day (CSV)</a><a href="${finance.exportUrl('all', 'json')}" download>Everything (JSON)</a></div></details>`;
    // a bank with no logo, or one the browser cannot draw, shows its first letter
    const initial = (name) => (String(name || '').match(/[A-Za-z0-9]/)?.[0] || '').toUpperCase();
    // whether a card's rows carry the cardholder's name (an authorized user's card on the same account)
    const holderNote = (it, a) => {
      if (!it.cardholders) return 'Cardholder names: read on the next refresh';
      const nm = cardholders(data.transactions, a.account_id);
      if (!nm.length) return 'No cardholder names sent';
      return splitAccounts(data.transactions.filter((t) => t.account_id === a.account_id)).size
        ? `Cardholders: ${nm.map(holderLabel).join(', ')}${nm.length === 1 ? ', and rows with none' : ''}`
        : `One cardholder on every row (${holderLabel(nm[0])}): nothing to split`;
    };
    // what a heading or a row needs to be moved by keyboard
    const movable = (id, i, count) => (count < 2 ? '' : ` tabindex="0" data-move data-focus="move:${esc(id)}" aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown" aria-description="${i + 1} of ${count}. To move it, press Alt and the up or down arrow."`);
    const card = (it, at) => {
      const st = itemStatus(it), going = fui.disconnecting.has(it.itemId);
      const accounts = data.accounts.filter((a) => a.itemId === it.itemId);
      return `<section class="card wide inst-card${data.items.length > 1 ? ' drags' : ''}" data-sort-item="${esc(it.itemId)}"><div class="hd inst-hd"${data.items.length > 1 ? ` role="group" aria-label="${esc(it.institutionName)}"` : ''}${movable(it.itemId, at, data.items.length)}>
          <span class="inst-name">${it.logo ? `<img class="inst-logo" src="${esc(it.logo)}" alt="" width="28" height="28" data-letter="${esc(initial(it.institutionName))}">` : `<span class="inst-dot" aria-hidden="true">${esc(initial(it.institutionName))}</span>`}<span><h2>${esc(it.institutionName)}</h2><small class="${st.bad ? 'flag' : ''}">${esc(st.words)}</small></span></span>
          <span class="acts">${going ? `<button class="btn plain compact" type="button" data-focus="disconnect:${esc(it.itemId)}" aria-busy="true" aria-disabled="true">Disconnecting…</button>` : `
            ${st.act === 'reconnect' ? `<a class="btn solid compact" href="${CONNECT}?item=${encodeURIComponent(it.itemId)}&mode=reconnect">Reconnect</a>` : ''}
            ${it.gone ? '' : `<a class="btn plain compact" href="${CONNECT}?item=${encodeURIComponent(it.itemId)}&mode=accounts" title="Choose which accounts Plaid shares. Same connection: nothing new is used.">Change accounts</a>`}
            <button class="btn plain compact" type="button" data-disconnect="${esc(it.itemId)}" data-focus="disconnect:${esc(it.itemId)}">Disconnect</button>`}
          </span></div>
        <div class="tablewrap">${accounts.length ? `<table class="acct${accounts.length > 1 ? ' drags' : ''}"><thead><tr><th>Account</th><th class="kind">Kind</th><th>Balance</th><th>Available</th></tr></thead><tbody>
          ${accounts.map((a, i) => `<tr data-sort-account="${esc(a.account_id)}"${movable(a.account_id, i, accounts.length)}><td class="nm"><b>${esc(a.name)}</b><small>${esc([a.official_name && a.official_name !== a.name ? a.official_name : '', a.mask && !hasMaskInName(a) ? `••${a.mask}` : ''].filter(Boolean).join(' · '))}</small>${kindOf(a) === 'credit' ? `<small class="holders">${esc(holderNote(it, a))}</small>` : ''}<small class="kind-inline">${esc(`${KINDS[kindOf(a)].name} · ${subtypeName(a.subtype || a.type)}`)}</small></td>
            <td class="kind">${esc(KINDS[kindOf(a)].name)}<small>${esc(subtypeName(a.subtype || a.type))}</small></td>
            <td>${fmt.usd(a.balances?.current)}${a.balances?.iso_currency_code && a.balances.iso_currency_code !== 'USD' ? `<small>${esc(a.balances.iso_currency_code)}</small>` : ''}</td>
            <td>${a.balances?.available != null ? fmt.usd(a.balances.available) : a.balances?.limit != null ? `${fmt.usd(a.balances.limit)}<small>limit</small>` : fmt.DASH}</td></tr>`).join('')}</tbody></table>`
          : '<p class="sub" style="padding:0 22px 18px">No accounts read yet.</p>'}</div></section>`;
    };
    el.innerHTML = `<div class="pagehd"><h1>Accounts</h1><span class="meta">${esc(used)}</span>
        <div class="tools">
          <button class="btn plain" type="button" data-fin-refresh data-focus="fin-refresh" ${finance.busy ? 'aria-busy="true" disabled' : ''}>${finance.busy ? 'Reading from Plaid…' : 'Refresh'}</button>
          ${data.items.length ? exportsMenu : ''}
          <a class="btn solid" href="${CONNECT}" ${prod && data.created >= data.limit ? 'aria-disabled="true" title="All of the free connections are used"' : ''}>Add a bank or brokerage</a>
        </div></div>
      ${finance.error ? `<p class="banner">${esc(finance.error)}</p>` : ''}
      ${fui.notice ? `<p class="banner">${esc(fui.notice)}</p>` : ''}
      <div class="grid">${data.items.length ? data.items.map(card).join('') : `<section class="card wide empty"><h2>Nothing connected yet</h2><p>${prod ? `One sign-in is one connection, however many accounts it holds: choose the ${data.limit} that cover the most.` : 'Try it with Plaid’s test banks: any bank, username user_good, password pass_good.'}</p></section>`}</div>
      <div style="height:40px"></div>`;
  }

  // ---------------------------------------------------------------- listening

  // A click the money views handle: true when it was theirs.
  let subRemoving = false, subRemoveHold = 0;
  function click(e, render) {
    const on = (sel) => e.target.closest(sel);
    let b;
    if ((b = on('[data-month]'))) { fui.month = b.dataset.month; fui.category = null; fui.pick = null; fui.shown = SHOW_STEP; render(); return true; }
    if ((b = on('[data-fixed]'))) {
      const again = fui.pick === b.dataset.fixed;
      // the budget is of every cardholder, so the list is too
      Object.assign(fui, { pick: again ? null : b.dataset.fixed, category: null, who: again ? fui.who : null, shown: SHOW_STEP });
      render();
      const card = $('spend-list').closest('.card');
      if (!again && card.getBoundingClientRect().top > innerHeight * 0.6) card.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
      return true;
    }
    if ((b = on('[data-cat]'))) { fui.pick = null; fui.category = fui.category === b.dataset.cat ? null : b.dataset.cat; fui.shown = SHOW_STEP; render(); return true; }
    if (on('[data-cat-clear]')) { fui.category = null; fui.pick = null; render(); $('spend-search')?.focus(); return true; }
    if (on('[data-income-show]')) { fui.showIncome = !fui.showIncome; render(); return true; }
    if (on('[data-income-scale]') || on('[data-income-keep]')) {
      const c = on('[data-income-keep]') ? 1 : paySplit().change;
      if (c) answerPay(c);
      return true;
    }
    if (on('[data-budget-edit]')) { openBudget(); return true; }
    if (on('[data-act="budget-cancel"]')) { $('budget-dialog').close(); return true; }
    if (on('[data-income-edit]')) { openIncome(); return true; }
    if (on('[data-act="income-cancel"]')) { $('income-dialog').close(); return true; }
    if (on('[data-more]')) { fui.shown += SHOW_STEP; render(); return true; }
    if (on('[data-reload]')) { location.reload(); return true; }
    if (on('[data-fin-refresh]')) { finance.refresh(true); return true; }
    if ((b = on('[data-disconnect]'))) {
      const it = d().items.find((x) => x.itemId === b.dataset.disconnect);
      if (!it || fui.disconnecting.has(it.itemId)) return true;
      fui.asking = it.itemId;
      $('disconnect-name').textContent = it.institutionName;
      $('disconnect-note').textContent = d().env === 'production'
        ? `Plaid stops reading ${it.institutionName}, and this app deletes its copy of the accounts and transactions. The connection still counts toward your ${d().limit}: connecting it again uses another one.`
        : `Plaid stops reading this test bank, and this app deletes its copy of the data. Sandbox connections are free.`;
      $('disconnect-dialog').showModal();
      return true;
    }
    if (on('[data-act="disconnect-yes"]')) {
      const id = fui.asking, name = d()?.items.find((x) => x.itemId === id)?.institutionName || 'The connection';
      $('disconnect-dialog').close();
      fui.asking = null;
      if (!id || fui.disconnecting.has(id)) return true;
      // the card says so while Plaid is asked, and a second Disconnect cannot be pressed
      fui.disconnecting.add(id);
      fui.notice = '';
      render();
      finance.disconnect(id)
        .then((res) => {
          // the saved access could not be opened, so Plaid was not told: only this app's copy went
          if (res?.localOnly) fui.notice = `${name} was removed from Portfolio Tracker, but Plaid still has the connection: it keeps counting toward your connections (and any billing) until you remove it in the Plaid Dashboard.`;
        })
        .catch((err) => { finance.error = `Could not disconnect: ${err.message}`; })
        .finally(() => { fui.disconnecting.delete(id); render(); });
      return true;
    }
    if (on('[data-act="disconnect-no"]')) { fui.asking = null; $('disconnect-dialog').close(); return true; }
    if ((b = on('[data-nw-range]'))) { fui.range = b.dataset.nwRange; render(); return true; }
    if ((b = on('[data-nw-day-close]'))) { fui.nwDay = null; $('nw-day').innerHTML = ''; document.querySelector('#nw-chart svg')?.focus(); return true; }
    if (on('[data-sub-add]')) { openSub(); return true; }
    if ((b = on('[data-sub-edit]'))) { openSub(subscriptions.list.find((x) => x.id === b.dataset.subEdit)); return true; }
    if (on('[data-act="sub-cancel"]')) { $('sub-dialog').close(); return true; }
    if ((b = on('[data-sub-remove]'))) {
      // as in Holdings: a double-click must not take the next row too
      if (subRemoving || Date.now() < subRemoveHold) return true;
      subRemoving = true;
      const row = b.closest('tr'), next = (row?.nextElementSibling || row?.previousElementSibling)?.querySelector('[data-sub-edit]')?.dataset.subEdit;
      subscriptions.remove(b.dataset.subRemove).then((gone) => {
        // the focus goes to the next row's Edit, not its Remove
        if (next) document.querySelector(`[data-focus="${CSS.escape(`sub-edit:${next}`)}"]`)?.focus();
        const { id, ...back } = gone;
        toast(`Removed ${gone.name}.`, 'Undo', async () => { await subscriptions.add(back); toast(`Put ${gone.name} back.`); });
      }).catch((err) => toast(`Could not remove it: ${err.message}`))
        .finally(() => { subRemoving = false; subRemoveHold = Date.now() + 500; });
      return true;
    }
    return false;
  }

  return { drawNetWorth: guarded(drawNetWorth, lastKept), drawSpending: guarded(drawSpending), drawInvestments: guarded(drawInvestments), drawLiabilities: guarded(drawLiabilities), drawSubscriptions: guarded(drawSubscriptions), drawAccounts: guarded(drawAccounts), click, freshness };
}

// ---------------------------------------------------------------- pure helpers (checked by node scripts)

// A chart's money label: $1.2M, $250k, $40. step: the distance between ticks (or the round number
// a pin marks), so neighbouring labels never read the same ("$1M, $1M, $1M" for ticks $2,000 apart).
export function shortMoney(v, step) {
  const a = Math.abs(v), s = v < 0 ? '−' : '';
  // the decimals that show step in this unit exactly, never fewer than the usual ones
  const places = (unit, usual) => {
    if (!(step > 0)) return usual;
    const k = step / unit;
    let p = 0;
    while (p < 6 && Math.abs(Math.round(k * 10 ** p) - k * 10 ** p) > 1e-6 * 10 ** p) p++;
    return Math.max(usual, p);
  };
  if (a >= 1e6) return `${s}$${+(a / 1e6).toFixed(places(1e6, 2))}M`;
  if (a >= 1e3) return `${s}$${+(a / 1e3).toFixed(places(1e3, a >= 1e5 ? 0 : 1))}k`;
  const p = places(1, 0);
  return `${s}$${p ? +a.toFixed(p) : Math.round(a)}`;
}

// A subscription's amount as typed: 9.99, 1,250.00, $40. A comma only between thousands, at most
// two decimals; "9,99" is not read as 999. null when it cannot be read.
export function parseAmount(text) {
  const t = String(text ?? '').trim().replace(/^\$\s*/, '');
  if (!/^\d{1,3}(,\d{3})*(\.\d{1,2})?$|^\d+(\.\d{1,2})?$/.test(t)) return null;
  return Number(t.replace(/,/g, ''));
}

// Which kept days are drawn as kept. A day kept before the newest connection was added holds only
// the accounts there were then, while the rebuilt days and today hold every one: such days are
// rebuilt instead. kept: the stored days before today, oldest first; items: the connections.
// -> { until: the first day drawn as kept (rebuilt days end the day before), kept, anchor: the
//    first kept day drawn, or null }
export function keptDays(kept, items, t) {
  const newest = (items || []).filter((it) => Number.isFinite(Date.parse(it.createdAt))).map((it) => localDay(new Date(it.createdAt))).sort().at(-1) || null;
  const first = kept[0]?.date;
  if (!first) return { until: t, kept: [], anchor: null };
  let until = newest && newest > first ? newest : first;
  if (until > t) until = t;
  const drawn = kept.filter((s) => s.date >= until);
  return { until, kept: drawn, anchor: drawn[0] || null };
}

function isoDaysAgo(days) {
  const t = new Date();
  t.setDate(t.getDate() - days);
  return localDay(t);
}
