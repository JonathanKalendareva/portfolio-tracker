// Portfolio Tracker: everything under the interface. The interface (ui/wada) only draws and
// listens; the data, the maths and the talking to the server all live here.
//
//   import { store, compute, fmt, METALS, FORMS, PRESETS } from '/shared/core.js';
//
//   store.subscribe(() => render(store));   // called after every change
//   await store.load();                     // inventory + spot, then keeps spot fresh
//   store.summary                           // compute(store.items, store.spot), see below
//   await store.add({ name, metal, form, qty, weight, weightUnit, costPerUnit, date, dealer, mint, storage, serial, sealed, year, notes });
//   await store.update(id, { qty: 2 });
//   await store.remove(id);                 // resolves to the removed item (for an undo: store.add(it))
//   await store.refreshSpot(true);          // force a new price
//   await store.importData(json, 'merge' | 'replace');   // a Portfolio Tracker export or a MyOunces backup
//   store.exportUrl                         // GET it to download the inventory as JSON
//
// An item (one purchase of one product):
//   { id, name, metal: 'gold'|'silver'|'platinum'|'palladium', form: 'bar'|'coin'|'round'|'other',
//     qty, weight, weightUnit: 'oz'|'g'|'kg', unitOz, costPerUnit, date: 'YYYY-MM-DD', gift,
//     dealer, mint, storage, serial, sealed, year, notes,
//     spotAtPurchase, spotAtPurchaseSource: 'history'|'live'|'manual', createdAt }
//   weight is the fine metal in ONE piece, in weightUnit; unitOz is the same in troy ounces.
//   storage is where it is kept; serial and sealed (still in its assay card) are a bar's; year is
//   the year on a coin, or null. gift: true for metal that was given, not bought: it has no cost
//   (costPerUnit 0), no date and no purchase-day spot.
//   spotAtPurchase is the spot price per ounce on the day it was bought. The server looks it up;
//   send { spotAtPurchase, spotAtPurchaseSource: 'manual' } to set it by hand, or
//   { spotAtPurchaseSource: 'auto' } to have it looked up again.

import { call, localDay, realDay } from './common.js';

export const OZ_PER = { oz: 1, g: 1 / 31.1034768, kg: 1000 / 31.1034768 };
export const GRAMS_PER_OZ = 31.1034768;

export const METALS = {
  gold: { key: 'gold', name: 'Gold', symbol: 'Au', color: '#D4A017' },
  silver: { key: 'silver', name: 'Silver', symbol: 'Ag', color: '#A8B0BA' },
  platinum: { key: 'platinum', name: 'Platinum', symbol: 'Pt', color: '#6FA8DC' },
  palladium: { key: 'palladium', name: 'Palladium', symbol: 'Pd', color: '#5FB89A' },
};
export const METAL_KEYS = Object.keys(METALS);

export const FORMS = {
  bar: { key: 'bar', name: 'Bar', plural: 'Bars' },
  coin: { key: 'coin', name: 'Coin', plural: 'Coins' },
  round: { key: 'round', name: 'Round', plural: 'Rounds' },
  other: { key: 'other', name: 'Other', plural: 'Other' },
};
export const FORM_KEYS = Object.keys(FORMS);

// Common products, to fill the add form in one pick. Weight is fine metal.
const p = (name, metal, form, weight, weightUnit, mint = '') => ({ name, metal, form, weight, weightUnit, mint });
export const PRESETS = [
  p('Gold Bar 1 gram', 'gold', 'bar', 1, 'g'),
  p('Gold Bar 2.5 gram', 'gold', 'bar', 2.5, 'g'),
  p('Gold Bar 5 gram', 'gold', 'bar', 5, 'g'),
  p('Gold Bar 10 gram', 'gold', 'bar', 10, 'g'),
  p('Gold Bar 20 gram', 'gold', 'bar', 20, 'g'),
  p('Gold Bar 1 oz', 'gold', 'bar', 1, 'oz'),
  p('Gold Bar 50 gram', 'gold', 'bar', 50, 'g'),
  p('Gold Bar 100 gram', 'gold', 'bar', 100, 'g'),
  p('Gold Bar 10 oz', 'gold', 'bar', 10, 'oz'),
  p('Gold Bar 1 kilo', 'gold', 'bar', 1, 'kg'),
  p('American Gold Eagle 1 oz', 'gold', 'coin', 1, 'oz', 'U.S. Mint'),
  p('American Gold Eagle 1/2 oz', 'gold', 'coin', 0.5, 'oz', 'U.S. Mint'),
  p('American Gold Eagle 1/4 oz', 'gold', 'coin', 0.25, 'oz', 'U.S. Mint'),
  p('American Gold Eagle 1/10 oz', 'gold', 'coin', 0.1, 'oz', 'U.S. Mint'),
  p('American Gold Buffalo 1 oz', 'gold', 'coin', 1, 'oz', 'U.S. Mint'),
  p('Canadian Gold Maple Leaf 1 oz', 'gold', 'coin', 1, 'oz', 'Royal Canadian Mint'),
  p('South African Krugerrand 1 oz', 'gold', 'coin', 1, 'oz', 'South African Mint'),
  p('British Gold Britannia 1 oz', 'gold', 'coin', 1, 'oz', 'The Royal Mint'),
  p('Austrian Gold Philharmonic 1 oz', 'gold', 'coin', 1, 'oz', 'Austrian Mint'),
  p('Australian Gold Kangaroo 1 oz', 'gold', 'coin', 1, 'oz', 'Perth Mint'),
  p('Chinese Gold Panda 30 gram', 'gold', 'coin', 30, 'g', 'China Mint'),
  p('American Silver Eagle 1 oz', 'silver', 'coin', 1, 'oz', 'U.S. Mint'),
  p('Canadian Silver Maple Leaf 1 oz', 'silver', 'coin', 1, 'oz', 'Royal Canadian Mint'),
  p('Silver Round 1 oz', 'silver', 'round', 1, 'oz'),
  p('Silver Bar 10 oz', 'silver', 'bar', 10, 'oz'),
  p('Silver Bar 100 oz', 'silver', 'bar', 100, 'oz'),
  p('Platinum Bar 1 oz', 'platinum', 'bar', 1, 'oz'),
  p('American Platinum Eagle 1 oz', 'platinum', 'coin', 1, 'oz', 'U.S. Mint'),
];

export function toOz(weight, unit = 'oz') {
  return Number(weight) * (OZ_PER[unit] || 1);
}

export const today = () => localDay();

// A blank item for an add form.
export function blankItem() {
  return { name: '', metal: 'gold', form: 'bar', qty: 1, weight: 1, weightUnit: 'oz', costPerUnit: '', date: today(), gift: false, dealer: '', mint: '', storage: '', serial: '', sealed: false, year: null, notes: '' };
}

// ---------------------------------------------------------------- the maths

// compute(items, spot) -> {
//   hasSpot,                       false until a price has arrived: money values below are then null
//   rows:   [{ ...item, spot, spotThen, totalOz, cost, basis, melt, meltPerUnit, pl, plPct, plPaid, plPaidPct,
//              premium, premiumPct, share, premiumPerOz }],
//   totals: { lots, qty, cost, melt, basis, pl, plPct, plPaid, plPaidPct, premium, premiumPct, undated, unpriced, uncosted, gifts },
//   metals: [{ key, name, symbol, color, spot, held, lots, qty, oz, cost, melt, basis, pl, plPct, plPaid, plPaidPct,
//              avgPaidPerOz, avgSpotThenPerOz, share }],  all four, in order
//   gold:   the gold entry of metals
//   forms:  [{ key, metal, form, label: 'Gold Bars', lots, qty, oz, melt, cost, share }],  held ones, biggest first
//   top:    rows, most valuable first
//   recent: rows, newest purchase first
// }
// plPct and share are ratios (0.104 is 10.4%). melt is ounces times spot now. basis is ounces
// times spotThen, the spot price on the day of purchase: what the metal was worth that day.
//   pl      = melt - basis   THE gain or loss: spot now against spot on the day it was bought
//   plPaid  = melt - cost    the same against what was actually paid
//   premium = cost - basis   what was paid above the metal's worth that day (null where no cost is recorded)
// A row with no spotThen has basis and pl null; totals and metals then leave it out of basis and
// pl, and totals.undated says how many were left out. premiumPerOz is what was paid per ounce
// above TODAY's spot.
// A row with no cost (0: no price paid entered) has plPaid and premiumPerOz null; plPaid, plPaidPct
// and avgPaidPerOz are worked over the rows with a cost, and totals.uncosted counts the held lots
// left out. A gift (row.gift) is held: it counts in the ounces and the melt value, but it has no
// purchase to measure from, so it has no cost, basis, pl, plPaid or premium, and it is in neither
// totals.undated nor totals.uncosted (nothing is missing): totals.gifts counts the held ones.
// A metal with no spot price: its rows have melt, pl and plPaid null; totals.cost and
// totals.melt are summed over the rows that have a price (both over the same lots), the gains
// skip the rest, and totals.unpriced counts the held lots without a price.
export function compute(items = [], spot = null) {
  const priceOf = (metal) => {
    const v = spot?.prices?.[metal]?.price;
    return Number.isFinite(v) ? v : null;
  };
  const hasSpot = METAL_KEYS.some((m) => priceOf(m) != null);

  const rows = items.map((it) => {
    const price = priceOf(it.metal);
    const qty = Number(it.qty) || 0;
    const unitOz = Number.isFinite(it.unitOz) ? it.unitOz : toOz(it.weight, it.weightUnit);
    const totalOz = unitOz * qty;
    const gift = it.gift === true; // given, not bought: nothing paid, no day to measure from
    const cost = gift ? 0 : (Number(it.costPerUnit) || 0) * qty;
    const melt = price == null ? null : totalOz * price;
    const spotThen = !gift && Number.isFinite(it.spotAtPurchase) && it.spotAtPurchase > 0 ? it.spotAtPurchase : null;
    const basis = spotThen == null ? null : totalOz * spotThen;
    const pl = melt == null || basis == null ? null : melt - basis;
    const plPaid = melt == null || cost <= 0 ? null : melt - cost;
    const premium = basis == null || cost <= 0 ? null : cost - basis;
    return {
      ...it,
      gift,
      qty,
      unitOz,
      spot: price,
      spotThen,
      totalOz,
      cost,
      basis,
      melt,
      meltPerUnit: price == null ? null : unitOz * price,
      pl,
      plPct: pl == null || basis <= 0 ? null : pl / basis,
      plPaid,
      plPaidPct: plPaid == null || cost <= 0 ? null : plPaid / cost,
      premium,
      premiumPct: premium == null || basis <= 0 ? null : premium / basis,
      premiumPerOz: price == null || totalOz <= 0 || cost <= 0 ? null : cost / totalOz - price,
      share: 0,
    };
  });

  const sum = (list, key) => list.reduce((a, r) => a + (r[key] || 0), 0);
  const ratio = (a, b) => (b > 0 ? a / b : null);

  // The gain is taken over the rows that have a purchase-day price and a spot price now; the
  // premium over those that have a purchase-day price and a cost.
  const gainOf = (list) => {
    const dated = list.filter((r) => r.basis != null);
    const live = dated.filter((r) => r.melt != null);
    const priced = dated.filter((r) => r.cost > 0);
    const basis = dated.length ? sum(dated, 'basis') : null;
    const pl = !hasSpot || !live.length ? null : sum(live, 'melt') - sum(live, 'basis');
    const premium = priced.length ? sum(priced, 'cost') - sum(priced, 'basis') : null;
    return {
      basis,
      pl,
      plPct: pl == null ? null : ratio(pl, sum(live, 'basis')),
      premium,
      premiumPct: premium == null ? null : ratio(premium, sum(priced, 'basis')),
      undated: list.filter((r) => !r.gift && r.basis == null).length, // a gift is not missing its day
      ozDated: sum(dated, 'totalOz'),
    };
  };

  // Against what was paid: melt less cost over the rows that have both a spot price and a cost.
  const paidOf = (list) => {
    const both = list.filter((r) => r.melt != null && r.cost > 0);
    if (!both.length) return { plPaid: null, plPaidPct: null };
    const cost = sum(both, 'cost'), plPaid = sum(both, 'melt') - cost;
    return { plPaid, plPaidPct: ratio(plPaid, cost) };
  };

  const pricedRows = rows.filter((r) => r.melt != null);
  const totalMelt = hasSpot ? sum(pricedRows, 'melt') : null;
  const totalCost = hasSpot ? sum(pricedRows, 'cost') : sum(rows, 'cost');
  const { ozDated: _oz, ...totalGain } = gainOf(rows);
  const totals = {
    lots: rows.length,
    qty: sum(rows, 'qty'),
    cost: totalCost,
    melt: totalMelt,
    ...totalGain,
    ...(hasSpot ? paidOf(rows) : { plPaid: null, plPaidPct: null }),
    unpriced: rows.filter((r) => r.qty > 0 && r.spot == null).length,
    uncosted: rows.filter((r) => r.qty > 0 && !r.gift && !(r.cost > 0)).length,
    gifts: rows.filter((r) => r.qty > 0 && r.gift).length,
  };
  for (const r of rows) r.share = totalMelt > 0 && r.melt != null ? r.melt / totalMelt : 0;

  const metals = METAL_KEYS.map((key) => {
    const mine = rows.filter((r) => r.metal === key);
    const price = priceOf(key);
    const oz = sum(mine, 'totalOz');
    const cost = sum(mine, 'cost');
    const melt = price == null ? null : oz * price;
    const gain = gainOf(mine);
    const costed = mine.filter((r) => r.cost > 0);
    return {
      ...METALS[key],
      spot: price,
      spotUpdatedAt: spot?.prices?.[key]?.updatedAt || null,
      held: mine.length > 0,
      lots: mine.length,
      qty: sum(mine, 'qty'),
      oz,
      cost,
      melt,
      basis: gain.basis,
      pl: price == null ? null : gain.pl,
      plPct: price == null ? null : gain.plPct,
      ...(price == null ? { plPaid: null, plPaidPct: null } : paidOf(mine)),
      avgPaidPerOz: ratio(sum(costed, 'cost'), sum(costed, 'totalOz')),
      avgSpotThenPerOz: gain.basis == null ? null : ratio(gain.basis, gain.ozDated),
      share: totalMelt > 0 && melt != null ? melt / totalMelt : 0,
    };
  });

  const groups = new Map();
  for (const r of rows) {
    const key = `${r.metal}:${r.form}`;
    const g = groups.get(key) || {
      key,
      metal: r.metal,
      form: r.form,
      label: `${METALS[r.metal]?.name || r.metal} ${FORMS[r.form]?.plural || r.form}`.trim(),
      lots: 0,
      qty: 0,
      oz: 0,
      melt: 0,
      cost: 0,
      share: 0,
    };
    g.lots += 1;
    g.qty += r.qty;
    g.oz += r.totalOz;
    g.melt += r.melt || 0;
    g.cost += r.cost;
    groups.set(key, g);
  }
  const forms = [...groups.values()]
    .map((g) => ({ ...g, share: totalMelt > 0 ? g.melt / totalMelt : 0 }))
    .sort((a, b) => b.melt - a.melt || b.oz - a.oz);

  return {
    hasSpot,
    rows,
    totals,
    metals,
    gold: metals[0],
    forms,
    top: sortRows(rows, 'melt', 'desc'),
    recent: sortRows(rows, 'date', 'desc'),
  };
}

// Sorts a copy. key is any row field: 'name', 'metal', 'qty', 'totalOz', 'cost', 'melt', 'pl', 'plPct', 'date'...
export function sortRows(rows, key = 'melt', dir = 'desc') {
  const sign = dir === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    const x = a[key];
    const y = b[key];
    if (x == null && y == null) return 0;
    if (x == null) return 1; // unknowns last, either way
    if (y == null) return -1;
    if (typeof x === 'string' || typeof y === 'string') return sign * String(x).localeCompare(String(y)) || String(a.createdAt).localeCompare(String(b.createdAt));
    return sign * (x - y) || String(a.name).localeCompare(String(b.name));
  });
}

// Case-blind search over the words a person would type.
export function filterRows(rows, query = '') {
  const q = query.trim().toLowerCase();
  if (!q) return rows;
  return rows.filter((r) => [r.name, r.metal, r.form, r.dealer, r.mint, r.storage, r.serial, r.year, r.notes, r.date, r.gift ? 'gift' : ''].some((v) => String(v || '').toLowerCase().includes(q)));
}

// What the stack as it is now has gained or lost on the spot price since a past day: the price
// moving, not purchases made since. `past` is one window of store.change: { date, prices: { gold } }.
// -> { date, amount, pct, metals: [{ key, name, then, now, amount, pct }], missing: ['Silver'] }
// or null when there is no price to compare. A held metal with no price for that day is left out
// and named in `missing`.
export function changeOver(summary, past) {
  if (!past || !summary?.hasSpot) return null;
  const held = summary.metals.filter((m) => m.held);
  const known = held.filter((m) => m.spot != null && past.prices?.[m.key] > 0);
  if (!known.length) return null;
  const metals = known.map((m) => {
    const then = past.prices[m.key];
    return { key: m.key, name: m.name, then, now: m.spot, amount: m.oz * (m.spot - then), pct: m.spot / then - 1 };
  });
  const amount = metals.reduce((a, m) => a + m.amount, 0);
  const was = known.reduce((a, m) => a + m.oz * past.prices[m.key], 0);
  return { date: past.date, amount, pct: was > 0 ? amount / was : null, metals, missing: held.filter((m) => !known.includes(m)).map((m) => m.name) };
}

// ---------------------------------------------------------------- formatting

const MINUS = '−'; // a real minus sign, the width of a plus
const usd2 = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 });
const usd0 = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
const DASH = '—';
// The sign is taken from the figure as shown: an amount that rounds to zero has none.
const shownNonZero = (s) => /[1-9]/.test(s);

export const fmt = {
  DASH,
  // $10,964.80   (null -> a dash)
  usd(n, { cents = true } = {}) {
    if (n == null || !Number.isFinite(n)) return DASH;
    const s = (cents ? usd2 : usd0).format(Math.abs(n));
    return n < 0 && shownNonZero(s) ? MINUS + s : s;
  },
  // +$302.79 / −$1,266.20
  usdSigned(n, opts) {
    if (n == null || !Number.isFinite(n)) return DASH;
    const s = fmt.usd(n, opts);
    return (n > 0 && shownNonZero(s) ? '+' : '') + s;
  },
  // +10.4% / −10.4% from a ratio; signed: false drops the plus
  pct(ratio, { signed = true, digits = 1 } = {}) {
    if (ratio == null || !Number.isFinite(ratio)) return DASH;
    const v = Math.abs(ratio * 100);
    const s = v.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits }) + '%';
    if (!shownNonZero(s)) return s;
    return ratio < 0 ? MINUS + s : signed && ratio > 0 ? '+' + s : s;
  },
  // 2.90 oz
  oz(n, digits = 2) {
    if (n == null || !Number.isFinite(n)) return DASH;
    return n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits }) + ' oz';
  },
  num(n, digits = 0) {
    if (n == null || !Number.isFinite(n)) return DASH;
    return n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  },
  // An item's own weight as entered: "10 g", "1 oz", "0.5 oz"
  weight(item) {
    const w = Number(item.weight);
    if (!Number.isFinite(w)) return fmt.oz(item.unitOz, 4);
    return `${w.toLocaleString('en-US', { maximumFractionDigits: 4 })} ${item.weightUnit || 'oz'}`;
  },
  // Jul 24, 2026
  date(iso, opts = { month: 'short', day: 'numeric', year: 'numeric' }) {
    if (!iso) return DASH;
    const [y, m, d] = String(iso).slice(0, 10).split('-').map(Number);
    const date = new Date(y, (m || 1) - 1, d || 1);
    // a day that does not exist (31 February, month 13) is a dash, not the day it rolls over to
    if (Number.isNaN(date.getTime()) || date.getMonth() !== (m || 1) - 1 || date.getDate() !== (d || 1)) return DASH;
    return date.toLocaleDateString('en-US', opts);
  },
  // "just now", "4m ago", "2h ago", "3d ago"
  ago(iso) {
    if (!iso) return DASH;
    const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
    if (s < 45) return 'just now';
    // the unit is chosen by the rounded figure, so 59.6 minutes reads "1h ago", not "60m ago"
    const m = Math.round(s / 60);
    if (m < 60) return `${m}m ago`;
    const h = Math.round(s / 3600);
    if (h < 24) return `${h}h ago`;
    return `${Math.round(s / 86400)}d ago`;
  },
  // 'up' | 'down' | 'flat', for colouring a profit or a loss
  trend(n) {
    return n == null || !Number.isFinite(n) || Math.abs(n) < 0.005 ? 'flat' : n > 0 ? 'up' : 'down';
  },
};

// ---------------------------------------------------------------- import

function guessForm(category, name) {
  if (FORMS[category]) return category;
  if (/\bbar\b|ingot/i.test(name)) return 'bar';
  if (/\bround\b/i.test(name)) return 'round';
  if (/coin|eagle|buffalo|maple|krugerrand|britannia|philharmonic|kangaroo|panda|sovereign|libertad/i.test(name)) return 'coin';
  return 'other';
}

// Weight units a MyOunces custom product may name, as [unit the app keeps, factor]: a pennyweight
// is 0.05 troy oz and is kept in ounces. Anything else (a pound: troy or not?) is skipped.
const IMPORT_UNITS = {
  oz: ['oz', 1], ozt: ['oz', 1], 'troy oz': ['oz', 1], 'oz t': ['oz', 1],
  g: ['g', 1], gram: ['g', 1], grams: ['g', 1],
  kg: ['kg', 1], kilo: ['kg', 1], kilos: ['kg', 1], kilogram: ['kg', 1], kilograms: ['kg', 1],
  dwt: ['oz', 0.05],
};

// Reads the dates of one file: a function from a date as written to YYYY-MM-DD, or undefined when it
// is not one. Besides that form: a time stamp, 2020/3/4, 3/4/2020, "Mar 4, 2020", "4 March 2020", or
// milliseconds. 3/4/2020 is the month first, unless another date in the file can only be day first.
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const SHORT = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/;
function dateReader(written) {
  const short = written.map((v) => SHORT.exec(String(v ?? '').trim())).filter(Boolean);
  const dayFirst = short.some((m) => m[1] > 12) && !short.some((m) => m[2] > 12);
  const made = (y, m, d) => { const day = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`; return realDay(day) ? day : undefined; };
  const moment = (v) => { const d = new Date(v); return Number.isNaN(d.getTime()) ? undefined : localDay(d); };
  return (v) => {
    if (typeof v === 'number') return v > 1e11 ? moment(v) : undefined;
    const s = String(v ?? '').trim();
    let m = /^(\d{4})[/.-](\d{1,2})[/.-](\d{1,2})$/.exec(s);
    if (m) return made(m[1], m[2], m[3]);
    if ((m = SHORT.exec(s))) return dayFirst ? made(m[3], m[2], m[1]) : made(m[3], m[1], m[2]);
    // midnight is how a day alone is written as a time: that day, whatever the time zone
    if ((m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}:\d{2})(:00(\.0+)?)?(Z|[+-]\d{2}:?\d{2})?$/.exec(s)) && m[4] === '00:00') return made(m[1], m[2], m[3]);
    if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:/.test(s)) return moment(s);
    const month = MONTHS.indexOf((/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/i.exec(s)?.[1] || '').toLowerCase()) + 1;
    const day = /\b(\d{1,2})(st|nd|rd|th)?\b/i.exec(s)?.[1], year = /\b(\d{4})\b/.exec(s)?.[1];
    return month && day && year ? made(year, month, day) : undefined;
  };
}

// Accepts a Portfolio Tracker export ({ items }) or a MyOunces backup
// ({ holdings, transactions, customProducts, dealers }) and returns items: an array, which also
// carries skipped: [{ name, qty, why }] for what a MyOunces backup held that the app cannot take
// (a metal other than the four, a weight in a unit it does not know), and undated: the items, gifts
// aside, with no date that can be read. The server dates those today.
export function parseBackup(json) {
  if (!json || typeof json !== 'object') throw new Error('That file is not a backup this app can read.');
  const done = (items, skipped) => Object.assign(items, { skipped, undated: items.filter((x) => x && typeof x === 'object' && !x.date && x.gift !== true && x.gift !== 'true') });
  const own = Array.isArray(json.items) ? json.items : Array.isArray(json) ? json : null;
  if (own) {
    const dateOf = dateReader(own.map((x) => x?.date));
    return done(own.map((x) => (x && typeof x === 'object' && !Array.isArray(x) ? { ...x, date: dateOf(x.date) } : x)), []);
  }
  if (!Array.isArray(json.holdings)) throw new Error('That file is not a backup this app can read.');

  const list = (v) => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);
  const holdingList = list(json.holdings);
  const holdings = new Map(holdingList.map((h) => [h.productId, h]));
  const customs = new Map(list(json.customProducts).map((c) => [c.id, c]));
  const dealers = new Map(list(json.dealers).map((d) => [d.id, d.name]));

  // -> a product's { name, metal, form, weight, weightUnit }, or { name, why } when it cannot be taken
  const describe = (productId) => {
    const h = holdings.get(productId) || {};
    const c = customs.get(productId);
    const name = h.name || c?.name || productId;
    // the metal as given, else one named in the product's name ("American Gold Eagle")
    const given = h.metal || c?.metal;
    const metal = given ? String(given).trim().toLowerCase() : /\b(gold|silver|platinum|palladium)\b/i.exec(name)?.[1].toLowerCase();
    if (!METALS[metal]) return { name, why: given ? `the metal is ${given}, not gold, silver, platinum or palladium` : 'no metal is given' };
    let weight = Number(h.unitWeight ?? c?.weight ?? 1);
    let weightUnit = 'oz';
    // MyOunces keeps "10 gram" as 0.3215 oz; take the exact weight from the name.
    const grams = /(\d+(?:\.\d+)?)\s*(?:grams?|g)\b/i.exec(name);
    const kilos = /(\d+(?:\.\d+)?)\s*(?:kilos?|kg)\b/i.exec(name);
    if (c && c.weightUnit != null && c.weightUnit !== '') {
      const unit = IMPORT_UNITS[String(c.weightUnit).trim().toLowerCase()];
      if (!unit) return { name, why: `the weight unit ${c.weightUnit} is not one the app knows` };
      weight = Number(c.weight) * unit[1];
      weightUnit = unit[0];
    } else if (kilos && Math.abs(toOz(kilos[1], 'kg') - weight) < 0.01 * weight) {
      weight = Number(kilos[1]);
      weightUnit = 'kg';
    } else if (grams && Math.abs(toOz(grams[1], 'g') - weight) < 0.01 * weight) {
      weight = Number(grams[1]);
      weightUnit = 'g';
    }
    return { name, metal, form: guessForm(h.category || c?.category, name), weight, weightUnit };
  };

  const skipped = [];
  const txs = list(json.transactions).sort((a, b) => String(a.date).localeCompare(String(b.date)));
  const dateOf = dateReader(txs.map((t) => t.date));
  const lots = [];
  for (const t of txs) {
    if (t.type !== 'buy') continue;
    const what = describe(t.productId);
    if (what.why) { skipped.push({ name: what.name, qty: Number(t.qty) || 1, why: what.why }); continue; }
    lots.push({
      id: t.id,
      productId: t.productId,
      ...what,
      qty: Number(t.qty) || 1,
      costPerUnit: t.costUnknown ? 0 : Number(t.costPerUnit ?? (t.costTotal || 0) / (Number(t.qty) || 1)) || 0,
      date: t.dateUnknown ? undefined : dateOf(t.date),
      dealer: dealers.get(t.dealerId) || '',
      mint: t.mint || '',
      notes: t.notes || '',
    });
  }
  // What was sold comes off the oldest purchases of that product.
  for (const t of txs) {
    if (t.type !== 'sell') continue;
    let left = Number(t.qty) || 0;
    for (const lot of lots) {
      if (left <= 0) break;
      if (lot.productId !== t.productId) continue;
      const take = Math.min(lot.qty, left);
      lot.qty -= take;
      left -= take;
    }
  }
  // A holding with no purchase on record still counts, at no cost.
  const bought = new Set([...lots.map((l) => l.productId), ...txs.filter((t) => t.type === 'buy').map((t) => t.productId)]);
  for (const h of holdingList) {
    if (bought.has(h.productId)) continue;
    const what = describe(h.productId);
    if (what.why) { skipped.push({ name: what.name, qty: Number(h.qty) || 1, why: what.why }); continue; }
    lots.push({ id: `holding-${h.id ?? h.productId}`, productId: h.productId, ...what, qty: Number(h.qty) || 1, costPerUnit: 0, date: dateOf(h.addedAt), dealer: '', mint: '', notes: '' });
  }
  return done(lots.filter((l) => l.qty > 0).map(({ productId, ...item }) => item), skipped);
}

// ---------------------------------------------------------------- the store

const listeners = new Set();
let timer = null;

export const store = {
  items: [],
  spot: null, // { prices: { gold: { price, updatedAt }, ... }, fetchedAt, source, stale, error }
  summary: compute([], null),
  loaded: false, // true once the first load has finished
  busy: false, // true while a spot refresh is running
  error: null, // the last thing that went wrong, as words for the person
  change: null, // { day, windows: { 1: { date, prices: { gold } }, 7: ..., 30: ... } }: spot on past days
  outdated: false, // true: the server answering is older than these pages (it was not restarted)
  exportUrl: '/api/export',

  subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },

  _emit() {
    this.summary = compute(this.items, this.spot);
    for (const fn of listeners) {
      try {
        fn(this);
      } catch (err) {
        console.error(err);
      }
    }
  },

  // Inventory and spot together; then a new price every minute while the page is in view.
  async load() {
    const [items, spot] = await Promise.allSettled([call('GET', '/api/items'), call('GET', '/api/spot')]);
    if (items.status === 'fulfilled') this.items = items.value.items;
    if (spot.status === 'fulfilled') this.spot = spot.value;
    this.error = items.status === 'rejected' ? `Could not read the inventory: ${items.reason.message}` : spot.status === 'rejected' ? `Could not get a spot price: ${spot.reason.message}` : null;
    this.loaded = true;
    this._emit();
    this.loadChange();
    if (!timer && typeof document !== 'undefined') {
      timer = setInterval(() => {
        if (!document.hidden) this.refreshSpot();
      }, 60_000);
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden) this.refreshSpot();
      });
    }
    return this;
  },

  async refreshSpot(force = false) {
    if (this.busy) return this.spot;
    this.busy = true;
    this._emit();
    try {
      this.spot = await call('GET', force ? '/api/spot?force=1' : '/api/spot');
      this.error = null;
    } catch (err) {
      this.error = `Could not get a spot price: ${err.message}`;
    } finally {
      this.busy = false;
      this._emit();
    }
    this._freshChange();
    return this.spot;
  },

  // Spot a day, a week and thirty days ago, for the metals held. Asked for again when the day
  // turns or a metal is held that it has no price for; quiet when it cannot be had.
  async loadChange() {
    try {
      this.change = await call('GET', '/api/change');
      this._emit();
    } catch (err) {
      if (err.status === 404 && !this.outdated) {
        this.outdated = true;
        this._emit();
      }
    }
  },

  _freshChange() {
    if (this.outdated) return;
    const have = this.change?.windows?.[1]?.prices || {};
    if (this.change?.day !== today() || this.items.some((it) => !(it.metal in have))) this.loadChange();
  },

  async add(item) {
    const saved = await call('POST', '/api/items', item);
    this.items = [...this.items, saved];
    this._emit();
    this._freshChange();
    return saved;
  },

  async update(id, patch) {
    const saved = await call('PUT', `/api/items/${encodeURIComponent(id)}`, patch);
    this.items = this.items.map((it) => (it.id === id ? saved : it));
    this._emit();
    this._freshChange();
    return saved;
  },

  async remove(id) {
    const removed = await call('DELETE', `/api/items/${encodeURIComponent(id)}`);
    this.items = this.items.filter((it) => it.id !== id);
    this._emit();
    return removed;
  },

  // json: a parsed backup. mode 'merge' adds what is not there yet, 'replace' swaps everything.
  async importData(json, mode = 'merge') {
    const items = parseBackup(json);
    if (!items.length) throw new Error('That backup holds no items.');
    const res = await call('POST', '/api/import', { items, mode });
    this.items = res.items;
    this._emit();
    this._freshChange();
    return items.length;
  },
};
