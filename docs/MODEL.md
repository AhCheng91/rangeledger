# RangeLedger model & data provenance

This document is the audit trail for every number the app shows. If a figure cannot be derived
from what is written here and the live API responses, it is a bug.

## 1. Inputs

| Input | Source | Notes |
|---|---|---|
| Pool identity, TVL, volume, price, age, tx count | CoinGecko `/onchain/networks/solana/pools/{pool}` | USD values as returned; no smoothing |
| Price + volume series | CoinGecko `/onchain/networks/solana/pools/{pool}/ohlcv/hour` (up to 1,000 bars), falling back to `/day` for young or quiet pools | Bars are `[t, o, h, l, c, volume_usd]`, sorted ascending |
| Recent trades | CoinGecko `/trades` | Sampled for data-quality context only, not used in PnL |
| Token decimals / supply / authorities | Solana RPC `getAccountInfo` (`jsonParsed`) + CoinGecko token endpoint as fallback | Token-2022 detected from the mint owner program |
| Pool program | Solana RPC `getAccountInfo` on the pool address | Mapped to Whirlpool / Raydium CLMM / Raydium AMM-CPMM / Meteora DLMM / DAMM |
| Orca fee rate | Whirlpool account bytes: `fee_rate` (u16 hundredths of a bip) at offset 45 | Cross-checked against the Orca pools API |
| Meteora base fee | DLMM `LbPair` account: `base_factor` (u16) at offset 8 | `base_fee = base_factor · bin_step · 10 · 10^power / 1e9` per the Meteora SDK; the dynamic variable fee is excluded (conservative) |
| Raydium fee rate | `https://api-v3.raydium.io/pools/info/ids` `feeRate` | Same number the program stores in `AmmConfig` |
| Slippage | Jupiter `lite-api.jup.ag/swap/v1/quote` | `priceImpactPct` on the entry and exit legs at the exact size |

If the RPC is unreachable the plan still builds, with `onchain.verified = false` and a warning —
never with invented onchain data.

## 2. Concentrated-liquidity math

With `x` base, `y` quote, price `P = y/x`, range `[Pa, Pb]` and liquidity `L`:

```
x(P) = L (1/√P − 1/√Pb)      Pa ≤ P ≤ Pb
y(P) = L (√P − √Pa)
V(P) = x·P + y = L (2√P − √Pa − P/√Pb)
```

At entry `P₀` with capital `C`:

```
L = C / (2√P₀ − √Pa − P₀/√Pb)
```

Outside the range:

```
P < Pa : V = L (1/√Pa − 1/√Pb) · P      (100% base)
P > Pb : V = L (√Pb − √Pa)              (100% quote)
```

Both limits are continuous at `Pa` and `Pb`; `tests/math.test.ts` asserts this.

**Density** (liquidity per dollar) is `d(P₀) = 1 / (2√P₀ − √Pa − P₀/√Pb)`. For a ±10% band
around `P₀` it is ~20× the full-range density, which is the usual concentrated-liquidity capital
efficiency.

## 3. Impermanent loss

```
IL(P) = V(P) − (x₀·P + y₀)
```

`x₀, y₀` are the entry amounts, so HODL keeps the same 50/50-ish basket rather than a USD balance.
For a full-range position this converges to `2√r/(1+r) − 1` with `r = P/P₀`; the test suite checks
the convergence to within 0.6%.

## 4. Fee accrual

Per bar:

```
fees_bar = volume_bar_usd × fee_tier × share × in_range_fraction
```

`in_range_fraction` is 1 if the bar's low/high are inside the range, 0 if it is entirely outside,
the fraction of the open→close path inside the range if it crosses, and 0.25 if only the wick
touched the range.

`share` is the position's slice of pool fees while it is in range:

```
share = min( capital / TVL × density(range) / density(realized range), 0.50 )
realized range = [min(low), max(high)] over the lookback
```

Why this form: the true fee share is `L_position / (L_position + L_others_in_range)`, and the
denominator is not observable from aggregate TVL. Using TVL as the denominator and scaling by the
ratio of the position's density to the density of the range the pool actually traded in is a
transparent, data-driven approximation that does not assume you out-compete other LPs. It is
deliberately conservative for very narrow bands and is exposed in the response as
`feeModel.densityMultiple` and `feeModel.feeShare`, so anyone can recompute it.

Known simplifications, all disclosed in the UI:

- TVL is held at its entry value.
- Fees are accumulated in USD and not compounded.
- No rebalancing; once price leaves the range, fee income drops to zero until it returns.
- Other LPs' positions are not modelled individually.

## 5. Slippage

Entry: half the capital is swapped quote → base through Jupiter; `cost = |priceImpactPct| × C/2`.
Exit: the base leg at the exit price is swapped base → quote; `cost = |priceImpactPct| × base·P_exit`.
Both costs are summed and subtracted once. If Jupiter returns no route, `slippage.available = false`,
the cost is not deducted, and the response carries the reason plus a UI warning.

## 6. PnL

```
price P&L = HODL(exit) − capital
IL        = V(exit) − HODL(exit)
gross fees= Σ fees_bar
slippage  = entry cost + exit cost
net PnL   = price P&L + IL + gross fees − slippage
net APR   = net PnL / capital × 365 / days_held
```

The identity `net = price + IL + fees − slippage` is asserted in the test suite and in the smoke
test, so the KPI row can always be reconciled with its parts.

`max drawdown` is measured on the mark-to-market equity curve (`V(t) + cumulative fees`).

## 7. Range scan

The same capital and fee model are re-run for ±5%, ±10%, ±25%, ±50% and full range over the same
bars. Slippage is excluded from the scan (it depends on the exit leg, measured for the chosen range
only) and the UI labels the column `Net APR*` with that caveat.

## 8. Risk grade

0–100, from five components: TVL depth (25), volume/TVL turnover (15), realized volatility (20),
time in range (25) and data quality (15: onchain fee + verified program + history length).
A ≥ 85, B ≥ 72, C ≥ 58, D ≥ 44, E ≥ 30, otherwise F. Structural red flags (thin TVL, low turnover,
high volatility, mostly out of range, modelled fee, short history) are listed next to the grade.

## 9. Data hygiene

- The API key lives only in the server process; it is never embedded in HTML/JS, never logged and
  never returned. The smoke and E2E suites scan every response body and the rendered DOM for it.
- Every rejection path returns a JSON error, never a stack trace or an upstream body that could
  echo headers.
- Pools with LP-token pairs, duplicate wraps or no real turnover are filtered out of discovery and
  comparison, so a $1.6B "TVL" ghost pool cannot dominate a screenshot.
