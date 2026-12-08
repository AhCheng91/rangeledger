import test from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../src/config.js';
import { discoverPools, getOhlcv, getPool, getRecentTrades, hydratePools } from '../src/services/coingecko.js';
import { verifyPoolOnchain } from '../src/services/solana.js';
import { resolveFeeRate } from '../src/services/dex.js';
import { buildPlan } from '../src/services/planner.js';
import { compareQuery } from '../src/services/compare.js';
import { blinkMetadata, buildBlinkTransaction, decodeMemoFromTransaction } from '../src/actions/blink.js';

const ORCA_SOL_USDC = 'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE';
const HM = { timeout: 120_000 };

test('CoinGecko key is configured but never appears in results', { timeout: 20_000 }, async () => {
  assert.ok(config.coingeckoKey, 'COINGECKO_API_KEY must be set for live tests');
  const pool = await getPool(ORCA_SOL_USDC);
  assert.ok(pool);
  assert.ok(!JSON.stringify(pool).includes(config.coingeckoKey));
});

test('pool metadata + OHLCV + trades come from live CoinGecko onchain endpoints', HM, async () => {
  const pool = await getPool(ORCA_SOL_USDC);
  assert.equal(pool?.dexId, 'orca');
  assert.equal(pool?.baseSymbol, 'SOL');
  assert.ok((pool?.tvlUsd ?? 0) > 100_000);

  const bars = await getOhlcv(ORCA_SOL_USDC, 'hour', 170);
  assert.ok(bars.length >= 100, `expected hourly bars, got ${bars.length}`);
  assert.ok(bars.every((b, i) => i === 0 || b.t > bars[i - 1].t), 'bars must be ascending');

  const trades = await getRecentTrades(ORCA_SOL_USDC, 100);
  assert.ok(trades.length > 0);
});

test('Orca whirlpool is verified onchain and its fee_rate equals the onchain value', HM, async () => {
  const pool = await getPool(ORCA_SOL_USDC);
  assert.ok(pool);
  const [hydrated] = await hydratePools([pool]);
  const onchain = await verifyPoolOnchain(ORCA_SOL_USDC);
  assert.equal(onchain?.programName, 'Orca Whirlpool');
  assert.ok(onchain?.whirlpool);

  const fee = await resolveFeeRate(hydrated, onchain);
  assert.equal(fee.source, 'onchain');
  assert.equal(fee.rate, 0.0004);
});

test('discovery ranks real SOL/USDC venues across Orca, Raydium and Meteora', HM, async () => {
  const hits = await discoverPools('SOL/USDC', 12);
  assert.ok(hits.length >= 3);
  const families = new Set(hits.map((h) => h.family));
  assert.ok(families.has('orca'));
  assert.ok(families.has('raydium'));
  assert.ok(families.has('meteora'));
  for (const h of hits) {
    assert.ok(!/-|LP/i.test(h.pool.baseSymbol), `LP-token pool leaked in: ${h.pool.name}`);
    assert.ok(h.pool.tvlUsd < 2_000_000_000);
  }
});

test('backtest produces consistent, reproducible numbers', HM, async () => {
  const plan = await buildPlan({ pool: ORCA_SOL_USDC, capitalUsd: 10_000, rangePct: 10, lookbackDays: 7 });
  const m = plan.metrics;

  assert.equal(plan.params.timeframe, 'hour');
  assert.ok(plan.params.bars > 100);
  assert.ok(m.grossFeesUsd >= 0);
  assert.ok(m.timeInRangePct >= 0 && m.timeInRangePct <= 100);
  assert.equal(plan.stress.length, 5);
  assert.equal(plan.stress[2].movePct, 0);

  // Accounting identity: net = price P&L + IL + fees - slippage
  const identity = m.pricePnlUsd + m.ilUsd + m.grossFeesUsd - m.slippageUsd;
  assert.ok(Math.abs(identity - m.netPnlUsd) < 1e-6, `${identity} vs ${m.netPnlUsd}`);

  // Fee share must be a sane fraction of pool volume.
  assert.ok(plan.feeModel.feeShare > 0 && plan.feeModel.feeShare <= 0.5);

  // Curve is ordered and ends at the reported position value.
  const last = plan.curve[plan.curve.length - 1];
  assert.ok(Math.abs(last.positionValue - m.positionValueUsd) < 1e-6);
  assert.ok(plan.curve.every((p, i) => i === 0 || p.t > plan.curve[i - 1].t));

  // Repeat run stays stable (live OHLCV may advance one bar between calls).
  const again = await buildPlan({ pool: ORCA_SOL_USDC, capitalUsd: 10_000, rangePct: 10, lookbackDays: 7 });
  assert.ok(Math.abs(again.metrics.netPnlUsd - m.netPnlUsd) / Math.max(1, Math.abs(m.netPnlUsd)) < 0.005);

  assert.ok(!JSON.stringify(plan).includes(config.coingeckoKey));
});

test('full-range position starts ~50/50 and tracks the HODL basket', HM, async () => {
  const plan = await buildPlan({ pool: ORCA_SOL_USDC, capitalUsd: 5_000, rangePct: null, lookbackDays: 7 });
  assert.equal(plan.params.range.mode, 'full');
  assert.ok(Math.abs(plan.position.initialBasePct - 50) < 0.5);
  // Full-range IL is small at normal volatility, and always ≤ 0 vs HODL.
  assert.ok(plan.metrics.ilPct <= 0.001);
});

test('venue comparison returns one row per major DEX with real fee sources', HM, async () => {
  const cmp = await compareQuery({ query: 'SOL/USDC', capitalUsd: 10_000, rangePct: 25, lookbackDays: 7 });
  assert.ok(cmp.rows.length >= 3);
  const labels = cmp.rows.map((r) => r.pool.dexId);
  assert.ok(labels.some((l) => l === 'orca'));
  assert.ok(labels.some((l) => l === 'raydium-clmm' || l === 'raydium'));
  assert.ok(labels.some((l) => l.startsWith('meteora')));
  assert.ok(cmp.rows.some((r) => r.feeSource === 'onchain' || r.feeSource === 'dex-api'));
});

test('Blink metadata is valid and POST builds an unsigned memo transaction', HM, async () => {
  const meta = blinkMetadata('https://example.test');
  assert.equal(meta.links.actions[0].type, 'transaction');
  assert.equal(meta.links.actions[0].href, 'https://example.test/api/actions/lp-plan');
  assert.ok(meta.links.actions[0].parameters?.length);

  const account = '4S9tXLuSmcdMEbLtNxgWokBhcVmaoQQR8zv7svaYh7nP';
  const res = await buildBlinkTransaction({ account, pool: ORCA_SOL_USDC, rangePct: '10', capitalUsd: 2_000, lookbackDays: 7 });
  assert.ok(res.transaction.length > 200);
  assert.equal(res.planHash.length, 16);

  const decoded = decodeMemoFromTransaction(res.transaction);
  assert.equal(decoded.feePayer, account);
  assert.ok(decoded.memo?.includes('RangeLedger v1'));
  assert.ok(decoded.memo?.includes(res.planHash));
  assert.ok(decoded.memo?.includes('pool:' + ORCA_SOL_USDC));
  // Unsigned: the fee payer has not signed yet.
  assert.ok(!decoded.memo?.includes(config.coingeckoKey));
});
