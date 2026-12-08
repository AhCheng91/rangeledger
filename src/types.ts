export interface TokenMeta {
  address: string;
  symbol: string;
  name: string;
  decimals: number;
  imageUrl?: string | null;
  coingeckoId?: string | null;
  priceUsd?: number | null;
  totalSupply?: string | null;
}

export type FeeSource = 'onchain' | 'dex-api' | 'protocol-constant' | 'modeled' | 'unknown';

export interface PoolSnapshot {
  address: string;
  name: string;
  baseSymbol: string;
  quoteSymbol: string;
  baseAddress: string;
  quoteAddress: string;
  dexId: string;
  dexLabel: string;
  basePriceUsd: number;
  quotePriceUsd: number;
  /** Price of one base token expressed in quote-token units (whole tokens). */
  priceQuotePerBase: number;
  tvlUsd: number;
  volume24hUsd: number;
  volume6hUsd: number;
  volume1hUsd: number;
  tx24h: number;
  createdAt: string | null;
  priceChange24hPct: number | null;
  feeRate: number | null;
  feeSource: FeeSource;
  feeNote: string;
  base: TokenMeta;
  quote: TokenMeta;
  url: string;
}

export interface OhlcvBar {
  /** Unix seconds, bar start. */
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  /** Volume in USD for the bar (CoinGecko reports quote volume converted to USD). */
  v: number;
  /** Quote-token prices (quote per base) when the pool is not quoted in USD. */
  qo?: number;
  qh?: number;
  ql?: number;
  qc?: number;
  /** USD value of one quote token at this bar (1 for USD-stable quotes). */
  quoteUsd?: number;
}

export interface OnchainMint {
  mint: string;
  decimals: number;
  supply: string;
  mintAuthority: string | null;
  freezeAuthority: string | null;
  tokenProgram: string;
  isToken2022: boolean;
}

export interface OnchainPool {
  address: string;
  ownerProgram: string;
  programName: string | null;
  programKind: string | null;
  dataLength: number;
  lamports: number;
  slot: number;
  /** Orca Whirlpool fields decoded from the account. */
  whirlpool?: {
    feeRateBps: number;
    tickSpacing: number;
    liquidity: string;
    sqrtPriceX64: string;
    tickCurrentIndex: number;
  };
  /** Meteora DLMM fields decoded from the account header. */
  dlmm?: {
    baseFactor: number;
    binStep: number | null;
    baseFeePct: number | null;
  };
}

export interface SlippageEstimate {
  available: boolean;
  entryImpactPct: number | null;
  exitImpactPct: number | null;
  entryCostUsd: number | null;
  exitCostUsd: number | null;
  totalCostUsd: number | null;
  routes: string[];
  reason?: string;
}

export interface RangeSpec {
  mode: 'pct' | 'full' | 'custom';
  lower: number;
  upper: number;
  widthPct: number;
  label: string;
}

export interface FeeModel {
  /** Pool fee tier as a fraction (0.0004 = 4 bps). */
  feeRate: number;
  feeSource: FeeSource;
  /** Our notional / pool TVL at entry. */
  tvlShare: number;
  /** Density multiplier vs. the pool's own realized range. */
  densityMultiple: number;
  /** Effective fee share of pool volume while in range. */
  feeShare: number;
  referenceRange: { lower: number; upper: number; source: string };
  notes: string[];
}

export interface BacktestCurvePoint {
  t: number;
  price: number;
  positionValue: number;
  hodlValue: number;
  il: number;
  feesCum: number;
  equity: number;
  inRange: number;
}

export interface StressRow {
  movePct: number;
  price: number;
  positionValue: number;
  hodlValue: number;
  ilUsd: number;
  ilPct: number;
  feesUsd: number;
  slippageUsd: number;
  netPnlUsd: number;
  netPct: number;
}

export interface RangeScanRow {
  widthPct: number | null;
  label: string;
  lower: number;
  upper: number;
  feesUsd: number;
  ilUsd: number;
  positionValueUsd: number;
  netPnlUsd: number;
  netAprPct: number;
  timeInRangePct: number;
  feeShare: number;
  best: boolean;
}

export interface BacktestResult {
  pool: PoolSnapshot;
  params: {
    capitalUsd: number;
    lookbackDays: number;
    range: RangeSpec;
    entryPrice: number;
    exitPrice: number;
    bars: number;
    timeframe: 'hour' | 'day';
    enteredAt: number;
    exitedAt: number;
  };
  position: {
    liquidity: number;
    amountBase: number;
    amountQuote: number;
    initialBasePct: number;
  };
  metrics: {
    grossFeesUsd: number;
    grossFeeAprPct: number;
    ilUsd: number;
    ilPct: number;
    pricePnlUsd: number;
    positionValueUsd: number;
    hodlValueUsd: number;
    slippageUsd: number;
    slippageSource: string;
    netPnlUsd: number;
    netAprPct: number;
    totalReturnPct: number;
    timeInRangePct: number;
    rebalances: number;
    maxDrawdownPct: number;
    realizedVolAnnualPct: number;
    priceChangePct: number;
    daysHeld: number;
    riskScore: number;
    riskGrade: string;
    riskNotes: string[];
  };
  feeModel: FeeModel;
  curve: BacktestCurvePoint[];
  stress: StressRow[];
  rangeScan: RangeScanRow[];
  slippage: SlippageEstimate;
  onchain: {
    pool: OnchainPool | null;
    base: OnchainMint | null;
    quote: OnchainMint | null;
    verified: boolean;
    notes: string[];
  };
  data: {
    ohlcvBars: number;
    tradesSampled: number;
    source: string;
    fetchedAt: string;
    warnings: string[];
  };
}

export interface CompareRow {
  pool: PoolSnapshot;
  netAprPct: number;
  grossFeeAprPct: number;
  ilPct: number;
  timeInRangePct: number;
  tvlUsd: number;
  volume24hUsd: number;
  feeRate: number;
  feeSource: FeeSource;
  riskGrade: string;
  riskScore: number;
  slippageUsd: number;
  netPnlUsd: number;
  error?: string;
}
