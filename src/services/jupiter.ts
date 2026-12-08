import { config } from '../config.js';
import { fetchJson, withQuery } from '../lib/http.js';
import type { SlippageEstimate } from '../types.js';

interface QuoteResponse {
  inAmount: string;
  outAmount: string;
  priceImpactPct?: string;
  otherAmountThreshold?: string;
  routePlan?: Array<{ swapInfo?: { label?: string } }>;
}

const LAMPORTS_PER_SOL = 1e9;

export async function jupiterQuote(inputMint: string, outputMint: string, amountRaw: bigint, slippageBps = 50): Promise<QuoteResponse | null> {
  try {
    const url = withQuery(`${config.jupiterUrl}/quote`, {
      inputMint,
      outputMint,
      amount: amountRaw.toString(),
      slippageBps,
    });
    return await fetchJson<QuoteResponse>(url, { timeoutMs: 10_000, retries: 1, headers: { 'user-agent': 'RangeLedger/1.0' } });
  } catch {
    return null;
  }
}

function toRaw(amountWhole: number, decimals: number): bigint {
  const scaled = amountWhole * Math.pow(10, decimals);
  if (!Number.isFinite(scaled) || scaled < 1) return 0n;
  return BigInt(Math.round(scaled));
}

function labels(q: QuoteResponse | null): string[] {
  if (!q?.routePlan) return [];
  return [...new Set(q.routePlan.map((p) => p.swapInfo?.label).filter((x): x is string => Boolean(x)))];
}

/**
 * Real entry/exit price impact for the position size, measured with live Jupiter routes.
 * Entry swaps half the capital from quote to base; exit swaps the final base leg back to quote.
 */
export async function estimateSlippage(args: {
  baseMint: string;
  quoteMint: string;
  baseDecimals: number;
  quoteDecimals: number;
  capitalUsd: number;
  entryNotionalUsd?: number;
  entryPrice: number;
  amountBaseFinal: number;
  exitPrice: number;
  quotePriceUsd: number;
}): Promise<SlippageEstimate> {
  const { baseMint, quoteMint, baseDecimals, quoteDecimals, capitalUsd, entryNotionalUsd, entryPrice, amountBaseFinal, exitPrice, quotePriceUsd } = args;
  const empty: SlippageEstimate = {
    available: false,
    entryImpactPct: null,
    exitImpactPct: null,
    entryCostUsd: null,
    exitCostUsd: null,
    totalCostUsd: null,
    routes: [],
  };

  if (!(entryPrice > 0) || !(quotePriceUsd > 0)) return { ...empty, reason: 'Price unavailable for slippage sizing' };

  const entryNotional = entryNotionalUsd && entryNotionalUsd > 0 ? entryNotionalUsd : capitalUsd / 2;
  const entryAmountQuote = entryNotional / quotePriceUsd;
  const entryRaw = toRaw(entryAmountQuote, quoteDecimals);
  if (entryRaw === 0n) return { ...empty, reason: 'Position too small to quote' };

  const entryQuote = await jupiterQuote(quoteMint, baseMint, entryRaw);
  const exitRaw = toRaw(amountBaseFinal, baseDecimals);
  const exitQuote = exitRaw > 0n ? await jupiterQuote(baseMint, quoteMint, exitRaw) : null;

  const entryImpact = entryQuote?.priceImpactPct != null ? Number(entryQuote.priceImpactPct) : null;
  const exitImpact = exitQuote?.priceImpactPct != null ? Number(exitQuote.priceImpactPct) : null;

  if (entryImpact === null && exitImpact === null) {
    return { ...empty, reason: 'Jupiter returned no route for this pair' };
  }

  const entryCostUsd = entryImpact !== null ? Math.abs(entryImpact) * entryNotional : 0;
  const exitNotionalUsd = amountBaseFinal * exitPrice;
  const exitCostUsd = exitImpact !== null ? Math.abs(exitImpact) * exitNotionalUsd : 0;

  return {
    available: true,
    entryImpactPct: entryImpact !== null ? entryImpact * 100 : null,
    exitImpactPct: exitImpact !== null ? exitImpact * 100 : null,
    entryCostUsd,
    exitCostUsd,
    totalCostUsd: entryCostUsd + exitCostUsd,
    routes: [...new Set([...labels(entryQuote), ...labels(exitQuote)])],
    reason: entryImpact === null || exitImpact === null ? 'One leg had no route; cost uses the quoted leg only' : undefined,
  };
}

export { LAMPORTS_PER_SOL };
