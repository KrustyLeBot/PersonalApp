// Past value of the stock holdings (bourse accounts only), for the "Historique" panel.
// Quantities are today's: the data files keep no buy/sell history, so the curve answers
// "what were my current positions worth then", not "what did my account hold then".
import { getState } from './store.js';
import { HttpError } from './errors.js';
import { fetchCloses, mapLimited } from './yahoo.js';
import { TYPE_BOURSE } from './portfolio.js';

export const RANGES = {
  '1S': { range: '5d', interval: '1h', step: 'hour' },
  '1M': { range: '1mo', interval: '1d', step: 'day' },
  '3M': { range: '3mo', interval: '1d', step: 'day' },
  '1A': { range: '1y', interval: '1d', step: 'day' },
  '5A': { range: '5y', interval: '1wk', step: 'day' },
};

const CACHE_MS = 10 * 60 * 1000;
const cache = new Map(); // range -> { at, key, data }

// Holdings of the bourse accounts, shares summed per ticker, grouped like the summary's
// categories (a ticker's category, or the ticker itself).
export function bourseGroups(portfolio) {
  const shares = {};
  for (const a of portfolio.assets) {
    if (a.type !== TYPE_BOURSE) continue;
    for (const h of a.holdings) {
      if (!h.ticker || !(h.shares > 0)) continue;
      shares[h.ticker] = (shares[h.ticker] || 0) + h.shares;
    }
  }
  const groups = {};
  for (const [ticker, n] of Object.entries(shares)) {
    const label = portfolio.ticker_categories[ticker] || ticker;
    (groups[label] ||= []).push({ ticker, shares: n });
  }
  return Object.entries(groups)
    .map(([label, holdings]) => ({ label, holdings: holdings.sort((x, y) => x.ticker.localeCompare(y.ticker)) }))
    .sort((x, y) => x.label.localeCompare(y.label));
}

// Time slot of a quote: its day in the exchange's calendar (Paris and New York close the same
// day at different UTC times), or its hour for intraday ranges. Returned as epoch milliseconds.
function slot(ts, gmtoffset, step) {
  if (step === 'hour') return Math.floor(ts / 3600) * 3600 * 1000;
  const local = new Date((ts + gmtoffset) * 1000);
  return Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate());
}

// Pure: aligns every ticker on the union of their time slots and sums shares x close.
// A ticker with no quote in a slot (holiday on its exchange, market closed) keeps its last
// close; before its first quote it takes that first close, so a line never drops to zero.
export function buildHistory(groups, quotes, step) {
  const perTicker = {};
  const slots = new Set();
  for (const q of quotes) {
    const bySlot = new Map();
    q.timestamps.forEach((ts, i) => {
      const c = q.closes[i];
      if (c == null || !(c > 0)) return;
      const s = slot(ts, q.gmtoffset, step);
      bySlot.set(s, c); // the last quote of a slot wins
      slots.add(s);
    });
    if (bySlot.size > 0) perTicker[q.ticker] = bySlot;
  }
  const x = [...slots].sort((a, b) => a - b);

  const filled = {};
  for (const [ticker, bySlot] of Object.entries(perTicker)) {
    const first = bySlot.get(x.find((s) => bySlot.has(s)));
    let last = first;
    filled[ticker] = x.map((s) => (bySlot.has(s) ? (last = bySlot.get(s)) : last));
  }

  const series = [];
  for (const g of groups) {
    const known = g.holdings.filter((h) => filled[h.ticker]);
    if (known.length === 0) continue;
    series.push({
      label: g.label,
      tickers: known.map((h) => h.ticker),
      values: x.map((_, i) => known.reduce((sum, h) => sum + h.shares * filled[h.ticker][i], 0)),
    });
  }
  const total = x.map((_, i) => series.reduce((sum, s) => sum + s.values[i], 0));
  const missing = groups.flatMap((g) => g.holdings.map((h) => h.ticker)).filter((t) => !filled[t]);
  return { x, total, series, missing };
}

export async function history(rangeKey) {
  const spec = RANGES[rangeKey];
  if (!spec) throw new HttpError(400, `période inconnue : ${rangeKey}`);
  const groups = bourseGroups(getState().portfolio);
  if (groups.length === 0) return { range: rangeKey, x: [], total: [], series: [], missing: [] };

  // The cache is dropped as soon as a position changes.
  const key = JSON.stringify(groups);
  const hit = cache.get(rangeKey);
  if (hit && hit.key === key && Date.now() - hit.at < CACHE_MS) return hit.data;

  const tickers = groups.flatMap((g) => g.holdings.map((h) => h.ticker));
  const results = await mapLimited(tickers, (t) => fetchCloses(t, spec.range, spec.interval));
  const quotes = results.filter((r) => r.status === 'fulfilled').map((r) => r.value);
  if (quotes.length === 0) {
    const first = results.find((r) => r.status === 'rejected');
    throw new HttpError(502, `historique indisponible : ${first?.reason?.message ?? 'réseau indisponible'}`);
  }
  const data = { range: rangeKey, ...buildHistory(groups, quotes, spec.step) };
  cache.set(rangeKey, { at: Date.now(), key, data });
  return data;
}
