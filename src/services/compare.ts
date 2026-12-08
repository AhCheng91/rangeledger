import type { CompareRow } from '../types.js';
import { discoverPools, hydratePools } from './coingecko.js';
import { buildPlan } from './planner.js';

export interface CompareParams {
  query: string;
  capitalUsd: number;
  rangePct: number | null;
  lookbackDays: number;
}

/**
 * Same pair, different venues: run the identical position through each major DEX's best pool,
 * so the fee / IL / slippage trade-off is visible side by side.
 */
export async function compareQuery(params: CompareParams): Promise<{ query: string; rows: CompareRow[]; candidates: number }> {
  const hits = await discoverPools(params.query, 12);
  if (!hits.length) return { query: params.query, rows: [], candidates: 0 };

  // Best pool per DEX family, then fill with the next deepest venues.
  const byFamily = new Map<string, (typeof hits)[number]>();
  const majors = hits.filter((h) => h.family === 'orca' || h.family === 'raydium' || h.family === 'meteora');
  for (const hit of majors) {
    const current = byFamily.get(hit.family);
    if (!current || hit.pool.volume24hUsd > current.pool.volume24hUsd) byFamily.set(hit.family, hit);
  }
  const picked = [...byFamily.values()];

  await hydratePools(picked.map((p) => p.pool));

  const settled = await Promise.allSettled(
    picked.map((hit) =>
      buildPlan({
        pool: hit.pool.address,
        capitalUsd: params.capitalUsd,
        rangePct: params.rangePct,
        lookbackDays: params.lookbackDays,
      }),
    ),
  );

  const rows: CompareRow[] = settled.map((res, i) => {
    const pool = picked[i].pool;
    if (res.status === 'rejected') {
      return {
        pool,
        netAprPct: 0,
        grossFeeAprPct: 0,
        ilPct: 0,
        timeInRangePct: 0,
        tvlUsd: pool.tvlUsd,
        volume24hUsd: pool.volume24hUsd,
        feeRate: pool.feeRate ?? 0,
        feeSource: 'unknown',
        riskGrade: '–',
        riskScore: 0,
        slippageUsd: 0,
        netPnlUsd: 0,
        error: res.reason instanceof Error ? res.reason.message : 'Backtest failed',
      };
    }
    const r = res.value;
    return {
      pool: r.pool,
      netAprPct: r.metrics.netAprPct,
      grossFeeAprPct: r.metrics.grossFeeAprPct,
      ilPct: r.metrics.ilPct,
      timeInRangePct: r.metrics.timeInRangePct,
      tvlUsd: r.pool.tvlUsd,
      volume24hUsd: r.pool.volume24hUsd,
      feeRate: r.feeModel.feeRate,
      feeSource: r.feeModel.feeSource,
      riskGrade: r.metrics.riskGrade,
      riskScore: r.metrics.riskScore,
      slippageUsd: r.metrics.slippageUsd,
      netPnlUsd: r.metrics.netPnlUsd,
    };
  });

  // Deepest, correctly-paired venue first, failed rows last.
  rows.sort((a, b) => {
    if (a.error && !b.error) return 1;
    if (!a.error && b.error) return -1;
    return b.netAprPct - a.netAprPct;
  });

  return { query: params.query, rows, candidates: hits.length };
}
