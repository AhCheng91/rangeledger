import type { FeeSource } from '../types.js';

export interface RiskInput {
  tvlUsd: number;
  volume24hUsd: number;
  volAnnualPct: number;
  timeInRangePct: number;
  feeSource: FeeSource;
  onchainVerified: boolean;
  bars: number;
  poolAgeDays: number | null;
  baseMintAuthority?: boolean | null;
  baseFreezeAuthority?: boolean | null;
  isToken2022?: boolean;
  positionShareOfTvl?: number;
  slippagePct?: number;
  maxDrawdownPct?: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/**
 * A–F risk grade. It scores what a position actually depends on: exit liquidity, fee
 * sustainability, price risk, how often the position is earning, and data quality — then
 * subtracts for token-level hazards (mint/freeze authority, Token-2022), position size relative
 * to the pool, measured slippage and drawdown.
 */
export function gradeRisk(input: RiskInput): { score: number; grade: string; notes: string[] } {
  const notes: string[] = [];
  let penalties = 0;

  const depth = clamp((Math.log10(Math.max(input.tvlUsd, 1)) - 4) / 4, 0, 1) * 25;
  if (input.tvlUsd < 100_000) notes.push(`Thin pool: TVL $${Math.round(input.tvlUsd).toLocaleString('en-US')}`);

  const turnover = input.tvlUsd > 0 ? input.volume24hUsd / input.tvlUsd : 0;
  const activity = clamp(turnover / 2, 0, 1) * 15;
  if (turnover < 0.05) notes.push('Low turnover: fee income may not cover IL');

  const vol = input.bars < 48 ? 5 : clamp(1 - (input.volAnnualPct - 40) / 160, 0, 1) * 20;
  if (input.volAnnualPct > 120) notes.push(`High realized volatility (${input.volAnnualPct.toFixed(0)}% annualized)`);
  if (input.volAnnualPct === 0) {
    notes.push('No measurable volatility in this window');
    penalties += 3;
  }

  const inRange = clamp(input.timeInRangePct / 100, 0, 1) * 25;
  if (input.timeInRangePct < 50) notes.push('Price spent less than half the lookback inside the range');

  let data = 0;
  if (input.feeSource === 'onchain') data += 8;
  else if (input.feeSource === 'dex-api') data += 6;
  else if (input.feeSource === 'protocol-constant') data += 4;
  else data += 1;
  if (input.onchainVerified) data += 7;
  else notes.push('Pool program could not be verified onchain');
  data = clamp(data, 0, 15);

  if (input.bars < 48) {
    notes.push('Short price history — results are indicative only');
    penalties += 5;
  }
  if (input.poolAgeDays !== null && input.poolAgeDays < 7) {
    notes.push('Pool is younger than 7 days');
    penalties += 5;
  }

  if (input.baseMintAuthority === true) {
    notes.push('Base mint authority is still active — supply can be inflated');
    penalties += 15;
  }
  if (input.baseFreezeAuthority === true) {
    notes.push('Base freeze authority is active — your tokens can be frozen');
    penalties += 12;
  }
  if (input.isToken2022) {
    notes.push('Token-2022 mint: transfer fees or hooks may change the economics');
    penalties += 4;
  }

  const share = input.positionShareOfTvl ?? 0;
  if (share > 0.02) {
    notes.push(`Position is ${(share * 100).toFixed(1)}% of pool TVL — exit liquidity is thin`);
    penalties += share > 0.1 ? 14 : 8;
  }

  const slip = input.slippagePct ?? 0;
  if (slip > 1) {
    notes.push(`Measured round-trip slippage ${slip.toFixed(2)}% of capital`);
    penalties += 8;
  } else if (slip > 0.3) {
    notes.push(`Measured round-trip slippage ${slip.toFixed(2)}% of capital`);
    penalties += 4;
  }

  const dd = input.maxDrawdownPct ?? 0;
  if (dd > 35) {
    notes.push(`Mark-to-market drawdown reached ${dd.toFixed(0)}%`);
    penalties += 8;
  } else if (dd > 20) {
    notes.push(`Mark-to-market drawdown reached ${dd.toFixed(0)}%`);
    penalties += 4;
  }

  const score = Math.round(clamp(depth + activity + vol + inRange + data - penalties, 0, 100));
  const grade = score >= 85 ? 'A' : score >= 72 ? 'B' : score >= 58 ? 'C' : score >= 44 ? 'D' : score >= 30 ? 'E' : 'F';
  return { score, grade, notes };
}
