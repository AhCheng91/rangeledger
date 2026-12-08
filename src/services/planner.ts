import type { BacktestResult, FeeSource, OhlcvBar, OnchainMint, OnchainPool, PoolSnapshot, RangeSpec } from '../types.js';
import { MINTS } from '../config.js';
import { getOhlcv, getPool, getRecentTrades, getTokenMeta, hydratePools } from '../services/coingecko.js';
import { resolveFeeRate } from '../services/dex.js';
import { estimateSlippage } from '../services/jupiter.js';
import { verifyMint, verifyPoolOnchain } from '../services/solana.js';
import { fullRangeBounds, liquidityForCapital, positionAmounts, rangeLabel, symmetricBounds } from '../engine/range.js';
import { runBacktest } from '../engine/backtest.js';

export interface PlanParams {
  pool: string;
  capitalUsd: number;
  /** Symmetric range width in percent, or null for full range. */
  rangePct: number | null;
  lookbackDays: number;
}

export class PlanError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

async function loadBars(pool: string, lookbackDays: number): Promise<{ bars: OhlcvBar[]; warnings: string[]; timeframe: 'hour' | 'day' }> {
  const warnings: string[] = [];
  const hourLimit = Math.min(1000, lookbackDays * 24 + 2);
  const hourly = await getOhlcv(pool, 'hour', hourLimit);
  const desiredSeconds = lookbackDays * 86_400;
  const hourlySpan = hourly.length > 1 ? hourly[hourly.length - 1].t - hourly[0].t : 0;

  if (hourlySpan >= desiredSeconds * 0.6) return { bars: hourly, warnings, timeframe: 'hour' };

  const daily = await getOhlcv(pool, 'day', lookbackDays + 2);
  const dailySpan = daily.length > 1 ? daily[daily.length - 1].t - daily[0].t : 0;
  if (daily.length >= 8 && dailySpan > hourlySpan) {
    warnings.push(`Hourly history covers ${(hourlySpan / 86_400).toFixed(1)}d; switched to daily bars.`);
    return { bars: daily, warnings, timeframe: 'day' };
  }
  if (hourly.length >= 8) {
    warnings.push(`Only ${(hourlySpan / 86_400).toFixed(1)}d of hourly history is available for this pool.`);
    return { bars: hourly, warnings, timeframe: 'hour' };
  }
  throw new PlanError('This pool has too little price history to backtest', 422);
}

const USD_STABLES = new Set<string>([MINTS.USDC, MINTS.USDT]);

/**
 * CoinGecko prices pool bars in USD by default. A CLMM range is set in quote tokens, so for a
 * non-USD quote (BONK/SOL, WETH/SOL…) we also fetch quote-denominated bars and derive the quote's
 * USD value per bar: the range, in-range time and IL stay in pool terms while PnL stays in USD.
 */
async function attachQuotePrices(bars: OhlcvBar[], pool: PoolSnapshot, lookbackDays: number, timeframe: 'hour' | 'day'): Promise<boolean> {
  if (USD_STABLES.has(pool.quoteAddress)) {
    for (const bar of bars) bar.quoteUsd = 1;
    return true;
  }

  const limit = timeframe === 'hour' ? Math.min(1000, lookbackDays * 24 + 2) : lookbackDays + 2;
  const tokenBars = await getOhlcv(pool.address, timeframe, limit, 'token').catch(() => []);
  const byTime = new Map(tokenBars.map((b) => [b.t, b]));
  let matched = 0;
  for (const bar of bars) {
    const tb = byTime.get(bar.t);
    if (!tb || !(tb.c > 0) || !(bar.c > 0)) { bar.quoteUsd = 1; continue; }
    bar.qo = tb.o;
    bar.qh = tb.h;
    bar.ql = tb.l;
    bar.qc = tb.c;
    bar.quoteUsd = bar.c / tb.c;
    matched++;
  }
  if (matched === 0) {
    for (const bar of bars) bar.quoteUsd = 1;
    return false;
  }
  return true;
}

const AMM_DEXES = new Set(['raydium', 'raydium-cpmm', 'meteora-damm-v2', 'pumpswap', 'pump-fun', 'fluxbeam', 'saros-amm']);

export async function buildPlan(params: PlanParams): Promise<BacktestResult> {
  const { pool: poolAddress, capitalUsd, rangePct, lookbackDays } = params;

  if (!poolAddress || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(poolAddress)) throw new PlanError('Invalid pool address');
  if (!(capitalUsd >= 50) || capitalUsd > 100_000_000) throw new PlanError('Capital must be between $50 and $100M');
  if (![7, 14, 30].includes(lookbackDays)) throw new PlanError('Lookback must be 7, 14 or 30 days');

  const rawPool = await getPool(poolAddress);
  if (!rawPool) throw new PlanError('Pool not found on CoinGecko for Solana', 404);
  const [pool] = await hydratePools([rawPool]);

  const warnings: string[] = [];
  const [onchainPool, barsResult, onchainBase, onchainQuote] = await Promise.all([
    verifyPoolOnchain(poolAddress),
    loadBars(poolAddress, lookbackDays),
    verifyMint(pool.baseAddress),
    verifyMint(pool.quoteAddress),
  ]);
  const bars = barsResult.bars;
  warnings.push(...barsResult.warnings);

  if (pool.base.decimals === 0 || pool.quote.decimals === 0) {
    if (onchainBase) pool.base.decimals = onchainBase.decimals;
    if (onchainQuote) pool.quote.decimals = onchainQuote.decimals;
    if (pool.base.decimals === 0 || pool.quote.decimals === 0) {
      const [b, q] = await Promise.all([getTokenMeta(pool.baseAddress), getTokenMeta(pool.quoteAddress)]);
      if (b && pool.base.decimals === 0) pool.base.decimals = b.decimals;
      if (q && pool.quote.decimals === 0) pool.quote.decimals = q.decimals;
    }
  }

  const priced = await attachQuotePrices(bars, pool, lookbackDays, barsResult.timeframe);
  if (!priced && !USD_STABLES.has(pool.quoteAddress)) {
    warnings.push('Quote-token price history unavailable; the range is treated in USD terms.');
  }

  const entryBar = bars[0];
  const entry = (entryBar.qo && entryBar.qo > 0 ? entryBar.qo : entryBar.o) || entryBar.c;
  const quoteUsdAtEntry = entryBar.quoteUsd ?? 1;

  // A constant-product pool (Raydium AMM v4 / CPMM, Meteora DAMM, PumpSwap) has no CLMM range.
  const isAmm = AMM_DEXES.has(pool.dexId) || onchainPool?.programKind === 'amm';
  const wantsNarrow = rangePct !== null && rangePct < 95;
  const isFull = isAmm || !wantsNarrow;
  if (isAmm && wantsNarrow) {
    warnings.push(`${pool.dexLabel} is a constant-product pool — ranges are not supported, so the plan uses the full range.`);
  }

  const bounds = isFull ? fullRangeBounds(entry) : symmetricBounds(entry, rangePct as number);
  const range: RangeSpec = {
    mode: isFull ? 'full' : 'pct',
    lower: bounds.lower,
    upper: bounds.upper,
    widthPct: isFull ? 0 : (rangePct as number),
    label: isFull ? 'Full range' : `±${rangePct}% (${rangeLabel(bounds.lower, bounds.upper, entry)})`,
  };

  const fee = await resolveFeeRate(pool, onchainPool);

  const capitalQuote = capitalUsd / quoteUsdAtEntry;
  const L = liquidityForCapital(capitalQuote, entry, bounds.lower, bounds.upper);
  const entryAmounts = positionAmounts(L, entry, bounds.lower, bounds.upper);
  const exitBar = bars[bars.length - 1];
  const exitPrice = (exitBar.qc && exitBar.qc > 0 ? exitBar.qc : exitBar.c) || exitBar.c;
  const exitAmounts = positionAmounts(L, exitPrice, bounds.lower, bounds.upper);

  const [slippage, trades] = await Promise.all([
    estimateSlippage({
      baseMint: pool.baseAddress,
      quoteMint: pool.quoteAddress,
      baseDecimals: pool.base.decimals || 9,
      quoteDecimals: pool.quote.decimals || 6,
      capitalUsd,
      entryNotionalUsd: entryAmounts.base * entry * quoteUsdAtEntry,
      entryPrice: entry,
      amountBaseFinal: exitAmounts.base,
      exitPrice,
      quotePriceUsd: pool.quotePriceUsd || quoteUsdAtEntry,
    }),
    getRecentTrades(poolAddress, Math.max(50, capitalUsd / 100), 60).catch(() => []),
  ]);

  if (!slippage.available) warnings.push(`Slippage not measured: ${slippage.reason ?? 'no route'}`);
  if (fee.source === 'modeled') warnings.push(`Fee tier is an assumption: ${fee.note}`);
  if (!onchainPool) warnings.push('Pool account was not verified on Solana RPC (degraded mode)');
  if (pool.tvlUsd > 0 && capitalUsd / pool.tvlUsd > 0.05) {
    warnings.push('Position exceeds 5% of pool TVL — fee share is capped at 50% and exit slippage will grow');
  }

  const onchainNotes: string[] = [];
  if (onchainPool?.programName) {
    onchainNotes.push(`Pool owned by ${onchainPool.programName} (${onchainPool.programKind}) at slot ${onchainPool.slot}`);
  }
  if (onchainBase && onchainQuote) {
    onchainNotes.push(
      `Mints verified: ${onchainBase.decimals}/${onchainQuote.decimals} decimals, Token-2022 ${onchainBase.isToken2022 || onchainQuote.isToken2022 ? 'yes' : 'no'}`,
    );
  }
  if (onchainPool?.whirlpool) {
    onchainNotes.push(`Onchain fee_rate ${onchainPool.whirlpool.feeRateBps} bps, tick spacing ${onchainPool.whirlpool.tickSpacing}`);
  }
  if (onchainPool?.dlmm) {
    onchainNotes.push(`DLMM base factor ${onchainPool.dlmm.baseFactor}, bin step ${onchainPool.dlmm.binStep ?? 'n/a'}`);
  }

  return runBacktest({
    pool,
    bars,
    timeframe: barsResult.timeframe,
    capitalUsd,
    range,
    lookbackDays,
    feeRate: fee.rate,
    feeSource: fee.source as FeeSource,
    feeNotes: [fee.note],
    slippage,
    onchain: {
      pool: onchainPool,
      base: onchainBase,
      quote: onchainQuote,
      verified: Boolean(onchainPool?.programName) && Boolean(onchainBase) && Boolean(onchainQuote),
      notes: onchainNotes,
    },
    warnings,
    tradesSampled: trades.length,
    fetchedAt: new Date().toISOString(),
  });
}

export async function getPoolDetail(address: string): Promise<{
  pool: PoolSnapshot;
  onchain: OnchainPool | null;
  baseOnchain: OnchainMint | null;
  quoteOnchain: OnchainMint | null;
  fee: { rate: number; source: FeeSource; note: string };
}> {
  const raw = await getPool(address);
  if (!raw) throw new PlanError('Pool not found on CoinGecko for Solana', 404);
  const [pool] = await hydratePools([raw]);
  const [onchain, baseOnchain, quoteOnchain] = await Promise.all([
    verifyPoolOnchain(address),
    verifyMint(pool.baseAddress),
    verifyMint(pool.quoteAddress),
  ]);
  const fee = await resolveFeeRate(pool, onchain);
  return { pool, onchain, baseOnchain, quoteOnchain, fee };
}
