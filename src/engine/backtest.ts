import type {
  BacktestCurvePoint,
  BacktestResult,
  FeeModel,
  OhlcvBar,
  PoolSnapshot,
  RangeScanRow,
  RangeSpec,
  SlippageEstimate,
  StressRow,
} from '../types.js';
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
} from './range.js';
import { gradeRisk } from './risk.js';

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export class BacktestError extends Error {
  status: number;
  constructor(message: string, status = 422) {
    super(message);
    this.name = 'BacktestError';
    this.status = status;
  }
}

export interface BacktestInput {
  pool: PoolSnapshot;
  bars: OhlcvBar[];
  timeframe: 'hour' | 'day';
  capitalUsd: number;
  range: RangeSpec;
  lookbackDays: number;
  feeRate: number;
  feeSource: FeeModel['feeSource'];
  feeNotes: string[];
  slippage: SlippageEstimate;
  onchain: BacktestResult['onchain'];
  warnings: string[];
  tradesSampled: number;
  fetchedAt: string;
}

function downSample<T>(points: T[], max = 220): T[] {
  if (points.length <= max) return points;
  const stride = Math.ceil(points.length / max);
  const out: T[] = [];
  for (let i = 0; i < points.length; i += stride) out.push(points[i]);
  if (out[out.length - 1] !== points[points.length - 1]) out.push(points[points.length - 1]);
  return out;
}

function realizedVolPct(bars: OhlcvBar[], barsPerYear: number): number {
  if (bars.length < 3) return 0;
  const rets: number[] = [];
  for (let i = 1; i < bars.length; i++) {
    const prev = bars[i - 1].c;
    const cur = bars[i].c;
    if (prev > 0 && cur > 0) rets.push(Math.log(cur / prev));
  }
  if (rets.length < 2) return 0;
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const variance = rets.reduce((a, b) => a + (b - mean) ** 2, 0) / (rets.length - 1);
  return Math.sqrt(variance) * Math.sqrt(barsPerYear) * 100;
}

/** Quote-token price of a bar (falls back to the USD price when the quote is USD-stable). */
export function barPrice(bar: OhlcvBar, which: 'o' | 'h' | 'l' | 'c' = 'c'): number {
  if (which === 'o') return bar.qo ?? bar.o;
  if (which === 'h') return bar.qh ?? bar.h;
  if (which === 'l') return bar.ql ?? bar.l;
  return bar.qc ?? bar.c;
}

/**
 * Compare the same capital across standard range widths using the same fee model.
 * Slippage is excluded here and shown once in the main plan, because it is measured
 * against the exact entry/exit legs of the chosen range.
 */
function scanRanges(args: {
  bars: OhlcvBar[];
  capitalQuote: number;
  capitalUsd: number;
  entry: number;
  quoteUsdEntry: number;
  quoteUsdExit: number;
  tvlUsd: number;
  feeRate: number;
  refLower: number;
  refUpper: number;
  daysHeld: number;
}): RangeScanRow[] {
  const { bars, capitalQuote, capitalUsd, entry, quoteUsdEntry, quoteUsdExit, tvlUsd, feeRate, refLower, refUpper, daysHeld } = args;
  const refDensity = liquidityDensity(entry, refLower, refUpper);
  const annualize = 365 / Math.max(daysHeld, 1 / 24);
  const exit = barPrice(bars[bars.length - 1], 'c');

  const rows = [5, 10, 25, 50, null].map((widthPct) => {
    const bounds = widthPct === null ? fullRangeBounds(entry) : symmetricBounds(entry, widthPct);
    const L = liquidityForCapital(capitalQuote, entry, bounds.lower, bounds.upper);
    const amounts = positionAmounts(L, entry, bounds.lower, bounds.upper);
    const densityMultiple = refDensity > 0 ? clamp(liquidityDensity(entry, bounds.lower, bounds.upper) / refDensity, 0.02, 25) : 1;
    const rawShare = (tvlUsd > 0 ? capitalUsd / tvlUsd : 0) * densityMultiple;
    const share = clamp(rawShare / (1 + rawShare), 0, 0.5);

    let fees = 0;
    let inRangeSum = 0;
    for (const bar of bars) {
      const frac = inRangeFraction({ o: barPrice(bar, 'o'), h: barPrice(bar, 'h'), l: barPrice(bar, 'l'), c: barPrice(bar, 'c') }, bounds.lower, bounds.upper);
      inRangeSum += frac;
      fees += bar.v * feeRate * share * frac;
    }
    const finalQuote = positionValue(L, exit, bounds.lower, bounds.upper);
    const hodlQuote = hodlValue(amounts.base, amounts.quote, exit);
    const net = finalQuote * quoteUsdExit + fees - capitalUsd;
    return {
      widthPct,
      label: widthPct === null ? 'Full range' : `±${widthPct}%`,
      lower: bounds.lower,
      upper: bounds.upper,
      feesUsd: fees,
      ilUsd: (finalQuote - hodlQuote) * quoteUsdExit,
      positionValueUsd: finalQuote * quoteUsdExit,
      netPnlUsd: net,
      netAprPct: (net / capitalUsd) * annualize * 100,
      timeInRangePct: (inRangeSum / bars.length) * 100,
      feeShare: share,
      best: false,
    };
  });

  const best = rows.reduce((a, b) => (b.netAprPct > a.netAprPct ? b : a), rows[0]);
  best.best = true;
  void quoteUsdEntry;
  return rows;
}

/**
 * Backtest one concentrated-liquidity position over real pool OHLCV.
 *
 * Fee income per bar = bar volume (USD) × fee tier × effective fee share × in-range fraction.
 * The effective fee share is the position's share of pool TVL scaled by how much denser its
 * range is than the pool's own realized range over the lookback (both disclosed in feeModel).
 */
export function runBacktest(input: BacktestInput): BacktestResult {
  const { pool, bars, timeframe, capitalUsd, range, lookbackDays, feeRate, slippage } = input;
  if (bars.length < 8) throw new BacktestError('Not enough price history for this pool (need at least 8 bars)');

  const entry = barPrice(bars[0], 'o') || barPrice(bars[0], 'c');
  const quoteUsdEntry = bars[0].quoteUsd ?? 1;
  const capitalQuote = capitalUsd / (quoteUsdEntry > 0 ? quoteUsdEntry : 1);
  const { lower, upper } = range;

  const L = liquidityForCapital(capitalQuote, entry, lower, upper);
  const entryAmounts = positionAmounts(L, entry, lower, upper);

  // Reference range: where the pool actually traded over the lookback (quote-token terms).
  const lows = bars.map((b) => barPrice(b, 'l')).filter((v) => v > 0);
  const highs = bars.map((b) => barPrice(b, 'h')).filter((v) => v > 0);
  const refLower = Math.max(Math.min(...lows), entry * 0.01);
  const refUpper = Math.max(Math.max(...highs), entry * 1.01);
  const refDensity = liquidityDensity(entry, refLower, refUpper);
  const rangeDensity = liquidityDensity(entry, lower, upper);
  const densityMultiple = refDensity > 0 ? clamp(rangeDensity / refDensity, 0.02, 25) : 1;

  const tvlShare = pool.tvlUsd > 0 ? capitalUsd / pool.tvlUsd : 0;
  const rawShare = tvlShare * densityMultiple;
  const feeShare = clamp(rawShare / (1 + rawShare), 0, 0.5);

  // Bar span includes the final bar's own duration.
  const n = bars.length;
  const step = n > 1 ? (bars[n - 1].t - bars[0].t) / (n - 1) : 3600;
  const daysHeld = Math.max((bars[n - 1].t - bars[0].t + step) / 86_400, 1 / 24);
  const annualize = 365 / daysHeld;

  const exitBar = bars[n - 1];
  const exit = barPrice(exitBar, 'c');
  const quoteUsdExit = exitBar.quoteUsd ?? quoteUsdEntry;

  const rangeScan = scanRanges({
    bars,
    capitalQuote,
    capitalUsd,
    entry,
    quoteUsdEntry,
    quoteUsdExit,
    tvlUsd: pool.tvlUsd,
    feeRate,
    refLower,
    refUpper,
    daysHeld,
  });

  let feesCum = 0;
  let inRangeSum = 0;
  const curve: BacktestCurvePoint[] = [];

  for (const bar of bars) {
    const price = barPrice(bar, 'c');
    const quoteUsd = bar.quoteUsd ?? quoteUsdEntry;
    const fraction = inRangeFraction(
      { o: barPrice(bar, 'o'), h: barPrice(bar, 'h'), l: barPrice(bar, 'l'), c: price },
      lower,
      upper,
    );
    inRangeSum += fraction;
    feesCum += bar.v * feeRate * feeShare * fraction;

    const posQuote = positionValue(L, price, lower, upper);
    const hodlQuote = hodlValue(entryAmounts.base, entryAmounts.quote, price);
    curve.push({
      t: bar.t,
      price,
      positionValue: posQuote * quoteUsd,
      hodlValue: hodlQuote * quoteUsd,
      il: (posQuote - hodlQuote) * quoteUsd,
      feesCum,
      equity: posQuote * quoteUsd + feesCum,
      inRange: fraction,
    });
  }

  const finalQuote = positionValue(L, exit, lower, upper);
  const hodlQuote = hodlValue(entryAmounts.base, entryAmounts.quote, exit);
  const finalPosValue = finalQuote * quoteUsdExit;
  const finalHodl = hodlQuote * quoteUsdExit;
  const ilUsd = finalPosValue - finalHodl;
  const ilPct = finalHodl > 0 ? (ilUsd / finalHodl) * 100 : 0;
  const slippageUsd = slippage.available ? slippage.totalCostUsd ?? 0 : 0;
  const netPnl = finalPosValue + feesCum - capitalUsd - slippageUsd;

  let peak = capitalUsd;
  let maxDd = 0;
  for (const pt of curve) {
    peak = Math.max(peak, pt.equity);
    if (peak > 0) maxDd = Math.max(maxDd, ((peak - pt.equity) / peak) * 100);
  }

  const volAnnual = realizedVolPct(bars, timeframe === 'hour' ? 24 * 365 : 365);
  const timeInRangePct = (inRangeSum / n) * 100;

  const feeModel: FeeModel = {
    feeRate,
    feeSource: input.feeSource,
    tvlShare,
    densityMultiple,
    feeShare,
    referenceRange: { lower: refLower, upper: refUpper, source: 'Min/max pool price over the lookback' },
    notes: [
      'Fees are credited only while the pool price trades inside the chosen range.',
      'Position share = capital / TVL, scaled by range density vs. the pool’s own realized range, then diluted as share/(1+share) (capped at 50%).',
      'TVL is held at its entry value; fees are accumulated in USD without compounding.',
      ...input.feeNotes,
    ],
  };

  const poolAgeDays = pool.createdAt ? Math.max(0, (Date.now() - new Date(pool.createdAt).getTime()) / 86_400_000) : null;
  const risk = gradeRisk({
    tvlUsd: pool.tvlUsd,
    volume24hUsd: pool.volume24hUsd,
    volAnnualPct: volAnnual,
    timeInRangePct,
    feeSource: input.feeSource,
    onchainVerified: input.onchain.verified,
    bars: n,
    poolAgeDays,
    baseMintAuthority: input.onchain.base ? Boolean(input.onchain.base.mintAuthority) : null,
    baseFreezeAuthority: input.onchain.base ? Boolean(input.onchain.base.freezeAuthority) : null,
    isToken2022: Boolean(input.onchain.base?.isToken2022 || input.onchain.quote?.isToken2022),
    positionShareOfTvl: tvlShare,
    slippagePct: capitalUsd > 0 ? (slippageUsd / capitalUsd) * 100 : 0,
    maxDrawdownPct: maxDd,
  });

  const stress: StressRow[] = [-30, -15, 0, 15, 30].map((movePct) => {
    const price = exit * (1 + movePct / 100);
    const posQuote = positionValue(L, price, lower, upper);
    const hodlQ = hodlValue(entryAmounts.base, entryAmounts.quote, price);
    const posValue = posQuote * quoteUsdExit;
    const hodl = hodlQ * quoteUsdExit;
    const il = posValue - hodl;
    const net = posValue + feesCum - capitalUsd - slippageUsd;
    return {
      movePct,
      price,
      positionValue: posValue,
      hodlValue: hodl,
      ilUsd: il,
      ilPct: hodl > 0 ? (il / hodl) * 100 : 0,
      feesUsd: feesCum,
      slippageUsd,
      netPnlUsd: net,
      netPct: (net / capitalUsd) * 100,
    };
  });

  return {
    pool,
    params: {
      capitalUsd,
      lookbackDays,
      range,
      entryPrice: entry,
      exitPrice: exit,
      bars: n,
      timeframe,
      enteredAt: bars[0].t,
      exitedAt: bars[n - 1].t,
    },
    position: {
      liquidity: L,
      amountBase: entryAmounts.base,
      amountQuote: entryAmounts.quote,
      initialBasePct: capitalUsd > 0 ? ((entryAmounts.base * entry * quoteUsdEntry) / capitalUsd) * 100 : 0,
    },
    metrics: {
      grossFeesUsd: feesCum,
      grossFeeAprPct: (feesCum / capitalUsd) * annualize * 100,
      ilUsd,
      ilPct,
      pricePnlUsd: finalHodl - capitalUsd,
      positionValueUsd: finalPosValue,
      hodlValueUsd: finalHodl,
      slippageUsd,
      slippageSource: slippage.available ? `Jupiter (${slippage.routes.join(', ') || 'route'})` : 'Unavailable',
      netPnlUsd: netPnl,
      netAprPct: (netPnl / capitalUsd) * annualize * 100,
      totalReturnPct: (netPnl / capitalUsd) * 100,
      timeInRangePct,
      rebalances: 0,
      maxDrawdownPct: maxDd,
      realizedVolAnnualPct: volAnnual,
      priceChangePct: ((exit / entry) - 1) * 100,
      daysHeld,
      riskScore: risk.score,
      riskGrade: risk.grade,
      riskNotes: risk.notes,
    },
    feeModel,
    curve: downSample(curve),
    stress,
    rangeScan,
    slippage,
    onchain: input.onchain,
    data: {
      ohlcvBars: n,
      tradesSampled: input.tradesSampled,
      source: 'CoinGecko onchain API (GeckoTerminal pools OHLCV)',
      fetchedAt: input.fetchedAt,
      warnings: input.warnings,
    },
  };
}

/** Impermanent loss at a set of price moves, independent of fees (for the risk panel). */
export function ilCurve(capitalUsd: number, entry: number, lower: number, upper: number, moves: number[]): Array<{ movePct: number; price: number; ilPct: number; ilUsd: number }> {
  const L = liquidityForCapital(capitalUsd, entry, lower, upper);
  const a = positionAmounts(L, entry, lower, upper);
  return moves.map((m) => {
    const price = entry * (1 + m / 100);
    const il = impermanentLoss(L, price, lower, upper, a.base, a.quote);
    const hodl = hodlValue(a.base, a.quote, price);
    return { movePct: m, price, ilPct: hodl > 0 ? (il / hodl) * 100 : 0, ilUsd: il };
  });
}
