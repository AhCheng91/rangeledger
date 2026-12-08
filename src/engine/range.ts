/**
 * Concentrated-liquidity (CLMM) position math, in whole-token units.
 * Price P is quote-token per base-token. Liquidity L has units sqrt(base) * quote.
 *
 *   x(P) = L (1/sqrt(P) - 1/sqrt(Pb))     base held
 *   y(P) = L (sqrt(P) - sqrt(Pa))         quote held
 *   V(P) = L (2 sqrt(P) - sqrt(Pa) - P/sqrt(Pb))
 *
 * The entry liquidity for a position of value C at P0 is L = C / (2 sqrt(P0) - sqrt(Pa) - P0/sqrt(Pb)).
 */

export interface Bounds {
  lower: number;
  upper: number;
}

export function assertBounds(lower: number, upper: number): void {
  if (!(lower > 0) || !(upper > lower)) throw new Error(`Invalid range: ${lower}..${upper}`);
}

/** Liquidity per USD of position value — the density used for fee-share comparisons. */
export function liquidityDensity(price: number, lower: number, upper: number): number {
  const denom = 2 * Math.sqrt(price) - Math.sqrt(lower) - price / Math.sqrt(upper);
  return denom > 0 ? 1 / denom : 0;
}

export function liquidityForCapital(capital: number, price: number, lower: number, upper: number): number {
  if (!(price >= lower && price <= upper)) throw new Error('Entry price must be inside the range');
  const denom = 2 * Math.sqrt(price) - Math.sqrt(lower) - price / Math.sqrt(upper);
  if (!(denom > 0)) throw new Error('Range does not contain the entry price');
  return capital / denom;
}

export function positionAmounts(L: number, price: number, lower: number, upper: number): { base: number; quote: number } {
  const sqrtP = Math.sqrt(price);
  const sqrtA = Math.sqrt(lower);
  const sqrtB = Math.sqrt(upper);
  if (price <= lower) return { base: L * (1 / sqrtA - 1 / sqrtB), quote: 0 };
  if (price >= upper) return { base: 0, quote: L * (sqrtB - sqrtA) };
  return { base: L * (1 / sqrtP - 1 / sqrtB), quote: L * (sqrtP - sqrtA) };
}

export function positionValue(L: number, price: number, lower: number, upper: number): number {
  const sqrtP = Math.sqrt(price);
  if (price <= lower) {
    const base = L * (1 / Math.sqrt(lower) - 1 / Math.sqrt(upper));
    return base * price;
  }
  if (price >= upper) {
    return L * (Math.sqrt(upper) - Math.sqrt(lower));
  }
  return L * (2 * sqrtP - Math.sqrt(lower) - price / Math.sqrt(upper));
}

/** Value of simply holding the entry amounts (the IL benchmark). */
export function hodlValue(amountBase: number, amountQuote: number, price: number): number {
  return amountBase * price + amountQuote;
}

/** Impermanent loss in USD (negative = loss vs. holding). */
export function impermanentLoss(L: number, price: number, lower: number, upper: number, amountBase: number, amountQuote: number): number {
  return positionValue(L, price, lower, upper) - hodlValue(amountBase, amountQuote, price);
}

/** Relative IL as a percentage of the HODL value. */
export function impermanentLossPct(L: number, price: number, lower: number, upper: number, amountBase: number, amountQuote: number): number {
  const hodl = hodlValue(amountBase, amountQuote, price);
  if (hodl <= 0) return 0;
  return (impermanentLoss(L, price, lower, upper, amountBase, amountQuote) / hodl) * 100;
}

/** Bounds for a symmetric ±pct range around an entry price. */
export function symmetricBounds(entryPrice: number, widthPct: number): Bounds {
  const w = Math.max(0, Math.min(widthPct, 95)) / 100;
  return { lower: entryPrice * (1 - w), upper: entryPrice * (1 + w) };
}

/**
 * Full range keeps every price reachable; a tiny epsilon on both sides reproduces the
 * v2-style constant-product position (50/50 at entry) while staying numerically finite.
 */
export function fullRangeBounds(entryPrice: number): Bounds {
  return { lower: entryPrice * 1e-6, upper: entryPrice * 1e6 };
}

export function rangeLabel(lower: number, upper: number, entryPrice: number): string {
  const down = ((lower / entryPrice - 1) * 100).toFixed(0);
  const up = ((upper / entryPrice - 1) * 100).toFixed(0);
  return `${down}% / +${up}%`;
}

/** Fraction of a bar whose price path sits inside the range (fees only accrue while in range). */
export function inRangeFraction(bar: { o: number; h: number; l: number; c: number }, lower: number, upper: number): number {
  if (bar.l >= lower && bar.h <= upper) return 1;
  if (bar.h < lower || bar.l > upper) return 0;
  const lo = Math.min(bar.o, bar.c);
  const hi = Math.max(bar.o, bar.c);
  if (hi > lo) {
    const inter = Math.max(0, Math.min(hi, upper) - Math.max(lo, lower));
    const frac = inter / (hi - lo);
    if (frac > 0) return Math.min(1, frac);
  }
  // The bar wicked through the range but opened and closed outside it.
  return 0.25;
}
