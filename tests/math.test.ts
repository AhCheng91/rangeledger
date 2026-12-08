import test from 'node:test';
import assert from 'node:assert/strict';
import {
  fullRangeBounds,
  hodlValue,
  impermanentLoss,
  inRangeFraction,
  liquidityDensity,
  liquidityForCapital,
  positionAmounts,
  positionValue,
  symmetricBounds,
} from '../src/engine/range.js';

const P0 = 100;
const near = (a: number, b: number, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol, `${a} != ${b}`);

test('entry amounts sum to the capital at the entry price', () => {
  for (const pct of [5, 10, 25, 50]) {
    const { lower, upper } = symmetricBounds(P0, pct);
    const L = liquidityForCapital(10_000, P0, lower, upper);
    const { base, quote } = positionAmounts(L, P0, lower, upper);
    near(base * P0 + quote, 10_000, 1e-6);
    near(positionValue(L, P0, lower, upper), 10_000, 1e-6);
  }
});

test('narrower ranges put more liquidity behind each dollar', () => {
  const d10 = liquidityDensity(P0, 90, 110);
  const d25 = liquidityDensity(P0, 75, 125);
  const dFull = liquidityDensity(P0, ...Object.values(fullRangeBounds(P0)) as [number, number]);
  assert.ok(d10 > d25 && d25 > dFull);
  assert.ok(d10 / dFull > 15, 'a ±10% range should be ~20x denser than full range');
});

test('full range starts at 50/50 and matches the constant-product IL curve', () => {
  const { lower, upper } = fullRangeBounds(P0);
  const L = liquidityForCapital(10_000, P0, lower, upper);
  const { base, quote } = positionAmounts(L, P0, lower, upper);
  near((base * P0) / 10_000, 0.5, 1e-3);

  for (const r of [0.5, 0.7, 0.9, 1.1, 1.3, 2]) {
    const price = P0 * r;
    const il = impermanentLoss(L, price, lower, upper, base, quote);
    const hodl = hodlValue(base, quote, price);
    const expected = (2 * Math.sqrt(r)) / (1 + r) - 1;
    near(il / hodl, expected, 6e-3);
  }
});

test('out of range positions become single-sided', () => {
  const lower = 90;
  const upper = 110;
  const L = liquidityForCapital(10_000, P0, lower, upper);

  const below = positionAmounts(L, 80, lower, upper);
  near(below.quote, 0);
  near(below.base, L * (1 / Math.sqrt(lower) - 1 / Math.sqrt(upper)));
  near(positionValue(L, 80, lower, upper), below.base * 80);

  const above = positionAmounts(L, 120, lower, upper);
  near(above.base, 0);
  near(above.quote, L * (Math.sqrt(upper) - Math.sqrt(lower)));
  near(positionValue(L, 120, lower, upper), above.quote);
});

test('position value is continuous across the range edges', () => {
  const lower = 90;
  const upper = 110;
  const L = liquidityForCapital(10_000, P0, lower, upper);
  const atLowerInside = positionValue(L, lower + 1e-9, lower, upper);
  const atLowerOutside = positionValue(L, lower - 1e-9, lower, upper);
  near(atLowerInside, atLowerOutside, 1e-4);
  const atUpperInside = positionValue(L, upper - 1e-9, lower, upper);
  const atUpperOutside = positionValue(L, upper + 1e-9, lower, upper);
  near(atUpperInside, atUpperOutside, 1e-4);
});

test('in-range fraction is bounded and sensible', () => {
  assert.equal(inRangeFraction({ o: 100, h: 105, l: 95, c: 101 }, 90, 110), 1);
  assert.equal(inRangeFraction({ o: 120, h: 125, l: 115, c: 121 }, 90, 110), 0);
  const crossing = inRangeFraction({ o: 100, h: 120, l: 95, c: 115 }, 90, 110);
  assert.ok(crossing > 0 && crossing < 1);
  const wick = inRangeFraction({ o: 120, h: 130, l: 100, c: 125 }, 90, 110);
  assert.equal(wick, 0.25);
});

test('quoted ranges reject impossible inputs', () => {
  assert.throws(() => liquidityForCapital(1000, 100, 110, 120));
  assert.throws(() => liquidityForCapital(1000, 0, 0, 0));
});

test('backtest credits fees only while price is inside the range', async () => {
  const { runBacktest } = await import('../src/engine/backtest.js');
  const bars = Array.from({ length: 48 }, (_, i) => ({
    t: 1_700_000_000 + i * 3600,
    o: i === 0 ? 100 : 120,
    h: i === 0 ? 101 : 121,
    l: i === 0 ? 99 : 119,
    c: i === 0 ? 100 : 120,
    v: 1_000_000,
  }));
  const plan = runBacktest({
    pool: {
      address: 'test', name: 'T / USD', baseSymbol: 'T', quoteSymbol: 'USD', baseAddress: 'a', quoteAddress: 'b',
      dexId: 'orca', dexLabel: 'Orca', basePriceUsd: 120, quotePriceUsd: 1, priceQuotePerBase: 120,
      tvlUsd: 10_000_000, volume24hUsd: 5_000_000, volume6hUsd: 1_000_000, volume1hUsd: 100_000,
      tx24h: 1000, createdAt: '2026-01-01T00:00:00Z', priceChange24hPct: 0, feeRate: 0.0004, feeSource: 'onchain',
      feeNote: '', base: { address: 'a', symbol: 'T', name: 'T', decimals: 6 }, quote: { address: 'b', symbol: 'USD', name: 'USD', decimals: 6 },
      url: '',
    },
    bars,
    timeframe: 'hour' as const,
    capitalUsd: 10_000,
    range: { mode: 'pct', lower: 90, upper: 110, widthPct: 10, label: '±10%' },
    lookbackDays: 7,
    feeRate: 0.0004,
    feeSource: 'onchain',
    feeNotes: [],
    slippage: { available: false, entryImpactPct: null, exitImpactPct: null, entryCostUsd: null, exitCostUsd: null, totalCostUsd: null, routes: [], reason: 'test' },
    onchain: { pool: null, base: null, quote: null, verified: false, notes: [] },
    warnings: [],
    tradesSampled: 0,
    fetchedAt: new Date().toISOString(),
  });
  assert.ok(Math.abs(plan.metrics.timeInRangePct - 100 / 48) < 1e-6);
  assert.ok(plan.metrics.grossFeesUsd > 0 && plan.metrics.grossFeesUsd < 1);
  assert.ok(plan.metrics.ilPct < 0, 'all-quote position loses vs 50/50 HODL when price rises');

  const inside = runBacktest({
    pool: { ...plan.pool },
    bars: bars.map((b) => ({ ...b, o: 100, h: 101, l: 99, c: 100 })),
    timeframe: 'hour' as const,
    capitalUsd: 10_000,
    range: { mode: 'pct', lower: 90, upper: 110, widthPct: 10, label: '±10%' },
    lookbackDays: 7,
    feeRate: 0.0004,
    feeSource: 'onchain',
    feeNotes: [],
    slippage: { available: false, entryImpactPct: null, exitImpactPct: null, entryCostUsd: null, exitCostUsd: null, totalCostUsd: null, routes: [], reason: 'test' },
    onchain: { pool: null, base: null, quote: null, verified: false, notes: [] },
    warnings: [],
    tradesSampled: 0,
    fetchedAt: new Date().toISOString(),
  });
  assert.ok(inside.metrics.grossFeesUsd > 0);
  assert.equal(inside.metrics.timeInRangePct, 100);
});
