// The money views: Net worth, Spending, Investments, Debts (#/liabilities), Subscriptions and Accounts. They draw what
// shared/finance.js holds and work out; app.js calls them from its render() and passes the little
// helpers they share with the gold views.
import { subscriptions, subscriptionRows, chargesBetween, CADENCES } from '/shared/subscriptions.js';
import { finance, netWorth, parkedCash, CASH_TICKERS, spending, monthsOf, holdingRows, holdingsByAccount, liabilityRows, KINDS, kindOf, categoryName, subtypeName, payee, signedAmount, primaryOf, detailedOf, isTransfer, isIncome, isOtherIn, isRetirement, rebuildHistory, metalPrices, movesNear, accountLabel, hasMaskInName, cardholderOf, cardholders, holderLabel, splitAccounts, holderOf } from '/shared/finance.js';
import { fmt, today, METAL_KEYS } from '/shared/core.js';

const CONNECT = '/ui/connect/';
const SHOW_STEP = 100; // transactions listed at a time

export function financeViews({ $, esc, pl, plural, store, toast }) {
  const fui = { month: null, category: null, query: '', shown: SHOW_STEP, asking: null, editingSub: null, range: '1Y', nwDay: null, who: null, disconnecting: new Set(), notice: '' };
  const d = () => finance.data;
  // a bank logo the browser cannot draw becomes the letter tile (no inline handlers: the page's CSP)
  document.addEventListener('error', (e) => {
    const img = e.target;
    if (!(img instanceof HTMLImageElement) || !img.classList.contains('inst-logo')) return;
    const tile = document.createElement('span');
    tile.className = 'inst-dot'; tile.setAttribute('aria-hidden', 'true'); tile.textContent = img.dataset.letter || '';
    img.replaceWith(tile);
  }, true);
  const kindSlot = { cash: 'm1', investments: 'm2', gold: 'm3', other: 'm4' }; // colour follows the kind, never its rank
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

  // What to show instead of a view while there is nothing to show: true when it drew that.
  function gate(el, need) {
    const data = d();
    if (!finance.loaded) { el.innerHTML = '<p class="muted" style="padding:40px 0">Reading your accounts…</p>'; return true; }
    if (!data) { el.innerHTML = `<div class="card empty" style="margin-top:40px"><h2>The accounts could not be read</h2><p>${esc(finance.error || 'The server did not answer.')}</p></div>`; return true; }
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

  const niceStep = (x) => { const p = 10 ** Math.floor(Math.log10(x)); const f = x / p; return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p; };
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

    const assetKinds = w.kinds.filter((k) => !k.debt && k.value > 0);
    const debtKinds = w.kinds.filter((k) => k.debt && k.count);
    const route = { cash: '#/accounts', investments: '#/investments', gold: '#/dashboard', other: '#/accounts', credit: '#/liabilities', loans: '#/liabilities' };
    const share = (v) => (w.assets > 0 ? fmt.pct(v / w.assets, { signed: false, digits: 0 }) : fmt.DASH);
    const kindName = (k) => (k.key === 'gold' ? metalWord() : k.name);
    const kindRow = (k) => `<a class="r" href="${route[k.key]}" data-focus="nw:${k.key}"><span>${k.debt ? '' : `<i class="sw ${kindSlot[k.key]}"></i>`}${esc(kindName(k))}</span><span>${k.debt ? '' : share(k.value)}</span><span>${k.key === 'gold' ? '' : plural(k.count, 'account')}</span><span>${fmt.usd(k.value)}</span></a>`;
    const split = `<div class="seg" role="img" aria-label="${esc(assetKinds.map((k) => `${kindName(k)} ${share(k.value)}`).join(', '))}">${assetKinds.map((k) => `<div class="${kindSlot[k.key]}" style="flex:${k.value}"></div>`).join('')}</div>
      <div class="rows nw"><div class="r h"><span>What you have</span><span>Share</span><span></span><span>Value</span></div>${assetKinds.map(kindRow).join('')}</div>
      ${debtKinds.length ? `<div class="rows nw"><div class="r h"><span>What you owe</span><span></span><span></span><span>Balance</span></div>${debtKinds.map(kindRow).join('')}</div>` : ''}`;
    const inst = w.institutions.map((i) => `<a class="r" href="#/accounts" data-focus="inst:${esc(i.itemId)}"><span class="nm">${esc(i.name)}</span><span>${fmt.usd(i.assets)}</span><span>${i.debts ? fmt.usd(i.debts) : fmt.DASH}</span><span>${fmt.usd(i.net)}</span></a>`).join('');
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
      <div class="grid">
        <section class="card"><div class="hd"><h2>Assets and debts</h2><span>Share of what you have</span></div><div class="bd">${split}</div></section>
        ${inst ? `<section class="card"><div class="hd"><h2>By institution</h2><a href="#/accounts">Accounts</a></div><div class="bd"><div class="rows inst" style="margin-top:0"><div class="r h"><span>Institution</span><span>Assets</span><span>Debts</span><span>Net</span></div>${inst}</div>
          ${skipped.length ? `<p class="sub">Left out of the sums: ${esc(skipped.join(', '))}.</p>` : ''}</div></section>` : ''}
      </div><div style="height:40px"></div>`;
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
        <td class="nm"><b>${esc(payee(t))}</b><small>${esc([[categoryName(primaryOf(t)), detailedOf(t) && detailedOf(t) !== primaryOf(t) ? categoryName(detailedOf(t), primaryOf(t)) : ''].filter(Boolean).join(': '), a ? accountLabel(a) : ''].filter(Boolean).join(' · '))}</small></td>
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
    const list = txs
      .filter((t) => String(t.date).startsWith(fui.month))
      .filter((t) => !fui.category || (primaryOf(t) === fui.category && counted(t) && !isTransfer(t, kindAt(t)) && !isIncome(t) && !isOtherIn(t, kindAt(t))))
      .filter((t) => !q || amountHit(t) || [payee(t), t.name, t.original_description, categoryName(primaryOf(t)), acct.get(t.account_id)?.name, acct.get(t.account_id)?.institutionName, holderLabel(holderOf(t, split)), String(Math.abs(t.amount))].some((v) => String(v || '').toLowerCase().includes(q)))
      .sort((a, b) => String(b.date).localeCompare(String(a.date)) || String(b.datetime || '').localeCompare(String(a.datetime || '')));
    const rows = list.slice(0, fui.shown).map((t) => {
      const a = acct.get(t.account_id);
      const tag = isTransfer(t, kindAt(t)) ? 'transfer, not counted' : isIncome(t) ? 'income' : !counted(t) ? 'not counted' : isOtherIn(t, kindAt(t)) ? 'money in, not counted' : '';
      const prim = categoryName(primaryOf(t)), det = detailedOf(t) ? categoryName(detailedOf(t), primaryOf(t)) : '';
      // Plaid's own confidence: a guess it is unsure of says so (TXN-006)
      const unsure = ['LOW', 'UNKNOWN'].includes(t.personal_finance_category?.confidence_level) ? ' (Plaid unsure)' : '';
      // the detail in lower case after the colon, but an acronym stays as it is: "Bank fees: ATM fees"
      const lowerFirst = (x) => (/^[A-Z]{2,}\b/.test(x) ? x : x.charAt(0).toLowerCase() + x.slice(1));
      const cat = (det && det.toLowerCase() !== prim.toLowerCase() ? `${prim}: ${lowerFirst(det)}` : prim) + unsure;
      return `<tr><td>${fmt.date(t.date, { month: 'short', day: 'numeric' })}${t.pending ? '<small>pending</small>' : ''}</td>
        <td class="nm"><b>${esc(payee(t))}</b><small>${esc([cat, a ? accountLabel(a) : '', holderLabel(holderOf(t, split)), tag].filter(Boolean).join(' · '))}</small></td>
        <td class="num">${fmt.usdSigned(signedAmount(t))}</td></tr>`;
    }).join('');
    const busy = importing();
    const catName = fui.category ? categoryName(fui.category) : '';

    if (!el.querySelector('#spend-search')) {
      el.innerHTML = `<div class="pagehd"><h1>Spending</h1><span class="meta" id="spend-meta"></span>
          <div class="tools"><div class="choice small" role="group" aria-label="Month" id="spend-months"></div><span id="spend-earlier"></span><span id="spend-who"></span></div></div>
        <div id="spend-top"></div>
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
      fui.month = e.target.value; fui.category = null; fui.shown = SHOW_STEP;
      drawSpending(el);
      $('spend-earlier-pick')?.focus();
    };
    $('spend-who').innerHTML = names.length ? `<span class="select compact"><select id="spend-who-pick" data-focus="who" aria-label="Whose spending"${fui.who != null ? ' class="on"' : ''}>
        <option value="*"${fui.who == null ? ' selected' : ''}>Everyone</option>${names.map((nm) => `<option value="${esc(nm)}"${fui.who === nm ? ' selected' : ''}>${esc(holderLabel(nm))}</option>`).join('')}
        <option value=""${fui.who === '' ? ' selected' : ''}>No cardholder name</option></select></span>` : '';
    if (names.length) $('spend-who-pick').onchange = (e) => {
      fui.who = e.target.value === '*' ? null : e.target.value; fui.category = null; fui.shown = SHOW_STEP;
      drawSpending(el);
      $('spend-who-pick')?.focus();
    };
    $('spend-top').innerHTML = `<section class="lead"><div>
        <p class="label">${s.spent < 0 ? `Refunds outweighed spending in ${esc(monthName(fui.month))} by` : `Spent in ${esc(monthName(fui.month))}`}${fui.who == null ? '' : fui.who ? ` by ${esc(holderLabel(fui.who))}` : ', rows with no cardholder name'}</p>
        <p class="hero">${fmt.usd(Math.abs(s.spent))}</p>
        <p class="delta"><span class="muted">${esc([`${plural(s.count, 'transaction')}`, s.income ? `${usd0(s.income)} income` : '', s.otherIn > 0 ? `${usd0(s.otherIn)} other money in` : '', diff == null ? '' : `${usd0(Math.abs(diff))} ${diff >= 0 ? 'more' : 'less'} than ${monthName(prevMonth, false)}`].filter(Boolean).join(' · '))}</span></p>
        ${updatedLine()}
      </div></section>`;
    $('spend-cats').innerHTML = cats || '<p class="sub">No spending this month.</p>';
    $('spend-filter').hidden = !fui.category;
    $('spend-filter').innerHTML = fui.category ? `<span class="muted">Showing only</span><button class="chip" type="button" data-cat-clear data-focus="cat-clear" aria-label="${esc(catName)}: show everything again">${esc(catName)}<svg viewBox="0 0 14 14" aria-hidden="true"><path d="M3.5 3.5l7 7M10.5 3.5l-7 7"/></svg></button>` : '';
    $('spend-count').textContent = `${plural(list.length, 'transaction')} · transfers and card payments are listed, not counted`;
    $('spend-list').innerHTML = list.length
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
    const groups = holdingsByAccount(rows);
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
  const isoOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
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

  function drawAccounts(el) {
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
    const card = (it) => {
      const st = itemStatus(it), going = fui.disconnecting.has(it.itemId);
      const accounts = data.accounts.filter((a) => a.itemId === it.itemId);
      return `<section class="card wide inst-card"><div class="hd inst-hd">
          <span class="inst-name">${it.logo ? `<img class="inst-logo" src="${esc(it.logo)}" alt="" width="28" height="28" data-letter="${esc(initial(it.institutionName))}">` : `<span class="inst-dot" aria-hidden="true">${esc(initial(it.institutionName))}</span>`}<span><h2>${esc(it.institutionName)}</h2><small class="${st.bad ? 'flag' : ''}">${esc(st.words)}</small></span></span>
          <span class="acts">${going ? `<button class="btn plain compact" type="button" data-focus="disconnect:${esc(it.itemId)}" aria-busy="true" aria-disabled="true">Disconnecting…</button>` : `
            ${st.act === 'reconnect' ? `<a class="btn solid compact" href="${CONNECT}?item=${encodeURIComponent(it.itemId)}&mode=reconnect">Reconnect</a>` : ''}
            ${it.gone ? '' : `<a class="btn plain compact" href="${CONNECT}?item=${encodeURIComponent(it.itemId)}&mode=accounts" title="Choose which accounts Plaid shares. Same connection: nothing new is used.">Change accounts</a>`}
            <button class="btn plain compact" type="button" data-disconnect="${esc(it.itemId)}" data-focus="disconnect:${esc(it.itemId)}">Disconnect</button>`}
          </span></div>
        <div class="tablewrap">${accounts.length ? `<table class="acct"><thead><tr><th>Account</th><th class="kind">Kind</th><th>Balance</th><th>Available</th></tr></thead><tbody>
          ${accounts.map((a) => `<tr><td class="nm"><b>${esc(a.name)}</b><small>${esc([a.official_name && a.official_name !== a.name ? a.official_name : '', a.mask && !hasMaskInName(a) ? `••${a.mask}` : ''].filter(Boolean).join(' · '))}</small>${kindOf(a) === 'credit' ? `<small class="holders">${esc(holderNote(it, a))}</small>` : ''}<small class="kind-inline">${esc(`${KINDS[kindOf(a)].name} · ${subtypeName(a.subtype || a.type)}`)}</small></td>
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
    if ((b = on('[data-month]'))) { fui.month = b.dataset.month; fui.category = null; fui.shown = SHOW_STEP; render(); return true; }
    if ((b = on('[data-cat]'))) { fui.category = fui.category === b.dataset.cat ? null : b.dataset.cat; fui.shown = SHOW_STEP; render(); return true; }
    if (on('[data-cat-clear]')) { fui.category = null; render(); $('spend-search')?.focus(); return true; }
    if (on('[data-more]')) { fui.shown += SHOW_STEP; render(); return true; }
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

  return { drawNetWorth, drawSpending, drawInvestments, drawLiabilities, drawSubscriptions, drawAccounts, click, freshness };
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

// The local day (YYYY-MM-DD) of a moment, or null.
export function localDay(iso) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return null;
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// Which kept days are drawn as kept. A day kept before the newest connection was added holds only
// the accounts there were then, while the rebuilt days and today hold every one: such days are
// rebuilt instead. kept: the stored days before today, oldest first; items: the connections.
// -> { until: the first day drawn as kept (rebuilt days end the day before), kept, anchor: the
//    first kept day drawn, or null }
export function keptDays(kept, items, t) {
  const newest = (items || []).map((it) => localDay(it.createdAt)).filter(Boolean).sort().at(-1) || null;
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
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
}
