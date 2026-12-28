// Small helpers used on both sides: by the pages and by the server.

const two = (x) => String(x).padStart(2, '0');

// The day of a Date as YYYY-MM-DD by this machine's clock, not UTC.
export const localDay = (d = new Date()) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;

// A YYYY-MM-DD that is a day on the calendar (not 2026-02-30, not year 0000).
export function realDay(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

// Text made safe to put in HTML.
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// The round step (1, 2, 2.5, 5 times a power of ten) at or above x, for a chart's scale.
export const niceStep = (x) => { const p = 10 ** Math.floor(Math.log10(x)), f = x / p; return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p; };

// Asks this app's own server; an answer that is not OK is thrown with its reason, status and data.
// A read is given up on after 20 seconds, so no page waits for ever; wait sets another limit (ms).
// A save has none unless it is given one: giving up would not tell whether it was saved.
export async function call(method, url, body, { wait = method === 'GET' ? 20_000 : 0 } = {}) {
  const signal = wait ? AbortSignal.timeout(wait) : undefined;
  let res, data = null;
  try {
    res = await fetch(url, { method, signal, headers: body === undefined ? {} : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    try { data = await res.json(); } catch (err) { if (signal?.aborted) throw err; /* else an empty answer */ }
  } catch (err) {
    if (signal?.aborted) throw new Error(`the app’s server did not answer within ${Math.max(1, Math.round(wait / 1000))} seconds`);
    throw err;
  }
  if (!res.ok) throw Object.assign(new Error(data?.error || `The server answered ${res.status}`), { status: res.status, data });
  return data;
}
