# RangeLedger

**A Solana concentrated-liquidity (CLMM) position planner and net-yield backtester.**
Pick a pool, choose a range, size the position — RangeLedger runs your position through the
pool's real price and volume history and shows fees, impermanent loss, slippage and a stress
test side by side. Every pool account is verified on Solana mainnet, every swap cost is quoted
by Jupiter, and every fee assumption is labelled with where the number came from.

> **Data by CoinGecko API.** Pool discovery, OHLCV, volume, TVL and trades come from the
> CoinGecko onchain API. See [attribution](#attribution).

**▶ Demo video (86s):** [YouTube](https://youtu.be/Vl8dYhfarko) · [X / Twitter](https://x.com/jaycee9178/status/2130220672714514755)
— pool discovery, a 7-day backtest, the range scan, the venue comparison and the Blink memo,
with English narration. Built for the Solana × CoinGecko *Long Tail: Trading & Financial Markets*
hackathon.

![RangeLedger desk](screenshots/01-overview.png)

---

## Why this exists

A concentrated LP position is easy to open and hard to size. The two numbers that decide the
outcome — how much fee income the range will earn, and what impermanent loss it takes if price
leaves — are usually hidden behind a single advertised APR. RangeLedger computes both from the
pool's own history and makes the risk explicit:

- **Fees** accrue only while price is inside your range, using the pool's real per-bar volume.
- **IL** is measured against simply holding the entry basket, not against a flat USD balance.
- **Slippage** is measured with live Jupiter routes for the exact position size, on entry *and*
  exit, and subtracted from net yield.
- **A range scan** shows what ±5 / ±10 / ±25 / ±50 / full range would each have returned over the
  same lookback, so the band is chosen with evidence rather than a guess.
- **A risk grade (A–F)** and a scenario table (−30% / −15% / 0% / +15% / +30%) show what happens
  if price moves from here.

The lens is simple: **are the numbers right, and is the risk visible?** No profit claims, no
fabricated data, no hidden assumptions.

## Features

| Area | What it does |
|---|---|
| Pool discovery | Searches all Solana pools by pair, token mint or pool address and ranks the deepest Orca / Raydium / Meteora venues. |
| Backtest | Runs a CLMM position over hourly (or daily) CoinGecko OHLCV for 7 / 14 / 30 days with real volume. |
| Range scan | Repeats the same capital across five standard range widths and marks the best net outcome. |
| Comparison matrix | Same pair, same capital, same range across Raydium, Orca and Meteora: TVL, volume, fee tier, gross fee APR, IL, time in range, slippage, net APR and risk grade. |
| Onchain verification | Reads the pool account from Solana mainnet RPC, confirms the owning program (Whirlpool / Raydium CLMM / Meteora DLMM) and decodes the fee rate where the program exposes it. |
| Slippage | Live Jupiter quote for the entry and exit legs of the position, priced at the real size. |
| Solana Action (Blink) | `GET/POST /api/actions/lp-plan` builds an unsigned, 0-value Memo transaction that timestamps the plan, its range and its SHA-256 plan hash. Nothing is spent. |
| Charts | Hand-built SVG price chart with the range band and an in/out-of-range timeline, plus cumulative fees vs. IL vs. net PnL. |

![A thin pool is flagged, not recommended](screenshots/02-pair-switch.png)

*JUP/USDC on a $180k Meteora pool: 99% time in range and $593 of fees, but a 5.6%-of-TVL position,
125% realized volatility and −17.8% price move drop the risk grade to D. The tool shows the trade-off
instead of an advertised APR.*

## Quick start

```bash
cp .env.example .env          # add your CoinGecko API key (Analyst plan or above)
npm install
npm start                     # http://localhost:8787
```

The key is read from `.env` on the server only. It is never sent to the browser, never logged,
and `.env` is git-ignored. The console works without a key only for the static shell — all pool
data requires `COINGECKO_API_KEY` (onchain endpoints are not available on the free Demo plan).

Requirements: Node.js 20+ (tested on 22). No build step: the frontend is plain ES modules served
by the same Express process.

### Verify it yourself

```bash
npm run typecheck   # TypeScript, strict
npm test            # 16 unit + live integration tests (node:test)
npm run smoke       # 35 HTTP checks against a running server, incl. key-leak scan
python3 scripts/e2e.py   # Playwright: 29 checks, bootstraps the server, writes screenshots
```

## How CoinGecko API is used

Everything about the pool comes from `https://pro-api.coingecko.com/api/v3` with the
`x-cg-pro-api-key` header (Analyst plan during the hackathon). No other market data source is used.

| Endpoint | Used for |
|---|---|
| `/onchain/networks/solana/pools/{pool}` | Pool identity, TVL, 24h/6h/1h volume, transaction counts, price, pool age. |
| `/onchain/search/pools?query=…&network=solana` | Resolving a pair label ("SOL/USDC"), symbol or token into real Solana pools. |
| `/onchain/networks/solana/tokens/{token}/pools` | All pools for a token mint, when the user pastes a mint. |
| `/onchain/pools/megafilter?networks=solana&dexes=…` | Deepest venues per DEX, used to rank and backfill discovery. |
| `/onchain/networks/solana/pools/{pool}/ohlcv/hour\|day` | The price and volume series the backtest runs on (up to 1,000 hourly bars). |
| `/onchain/networks/solana/pools/{pool}/trades` | Recent trades sampled for data-quality context. |
| `/onchain/networks/solana/tokens/{token}` | Token decimals, supply, symbol and icon. |

The numbers are used as-is: no smoothing, no synthetic candles, no "estimated" history. When a
pool has less history than the chosen lookback, the response says so and the UI shows a warning.

## How Solana is used

1. **Onchain pool verification (mainnet RPC).** `getAccountInfo` on the pool address gives the
   owning program, which is mapped to Orca Whirlpool (`whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc`),
   Raydium CLMM (`CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK`), Raydium AMM/CPMM, Meteora DLMM
   (`LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo`) or Meteora DAMM. For Orca Whirlpools the account's
   `fee_rate`, tick spacing and liquidity are decoded from the account bytes; for Meteora DLMM the
   static `base_factor` is decoded. The UI shows the slot the read came from.
2. **Mint verification.** `getAccountInfo` with `jsonParsed` on both mints returns decimals, supply,
   mint/freeze authority and whether the mint uses Token-2022.
3. **Jupiter quoting.** `https://lite-api.jup.ag/swap/v1/quote` prices the entry swap (half the
   capital, quote → base) and the exit swap (base → quote) at the exact size, returning
   `priceImpactPct`, which becomes a USD cost in the PnL.
4. **Solana Actions / Blink.** `GET /api/actions/lp-plan` returns Blink metadata (with typed
   parameters). `POST` takes the wallet's public key and builds a real, unsigned, base64
   `Transaction` containing a single SPL Memo instruction to
   `MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr`, with the fee payer set to the user's account and a
   live blockhash. The memo records the pool, pair, range, lookback, capital, net-APR estimate,
   fees, IL, risk grade and a 16-hex SHA-256 plan hash. It transfers nothing.

![Blink memo built from the plan](screenshots/03-blink.png)

## The model

All formulas are in the UI's *Method & assumptions* panel and in [docs/MODEL.md](docs/MODEL.md).
Short version, with `P` = quote per base and range `[Pa, Pb]`:

- Position value: `V(P) = L·(2√P − √Pa − P/√Pb)`, with `L = C / (2√P₀ − √Pa − P₀/√Pb)`.
- Out of range the position becomes single-sided (all base below `Pa`, all quote above `Pb`).
- Fee income per bar: `volume_bar × fee_tier × share × in_range_fraction`.
- `share = capital / TVL × density(range) / density(pool's realized range)`, capped at 50%.
- IL is `V(P) − (entry_base·P + entry_quote)`; net PnL is `price P&L + IL + fees − slippage`.

Fee tiers are resolved in this order: Orca onchain `fee_rate` → Raydium pools API `feeRate` →
protocol constants → a labelled assumption. The UI and the API both carry `feeSource`, so a
modelled fee is never mistaken for a measured one.

**Known limitations** (also shown in the app): TVL is held at its entry value, fees are not
compounded, there is no rebalancing, and fee share is a conservative pro-rata estimate rather than
a read of every other LP's position. The backtest is a planning tool, not a promise.

## API

| Route | Method | Description |
|---|---|---|
| `/api/health` | GET | Service, key presence, RPC reachability, slot. |
| `/api/presets` | GET | Pair presets, range widths, lookbacks. |
| `/api/discover?q=` | GET | Ranked pools for a pair, token mint or pool address. |
| `/api/pool/:address` | GET | Pool detail + onchain program, mints and fee resolution. |
| `/api/backtest` | POST | `{ pool, capitalUsd, rangePct, lookbackDays }` → full plan, curve, stress, range scan. |
| `/api/compare?q=&capitalUsd=&rangePct=&lookbackDays=` | GET | Venue comparison matrix. |
| `/api/actions/lp-plan` | GET | Blink metadata. |
| `/api/actions/lp-plan` | POST | `{ account, pool, rangePct, capitalUsd, lookbackDays }` → unsigned memo transaction. |
| `/actions.json` | GET | Blink rules for clients. |

## Project layout

```
src/
  config.ts            pair presets, DEX labels, program IDs, memo program
  server.ts            Express routes, static console, Actions endpoints
  services/
    coingecko.ts       authenticated onchain client, normalisation, discovery
    solana.ts          RPC reads, Whirlpool/DLMM account decoding, mint verification
    dex.ts             fee-tier resolution with explicit sources
    jupiter.ts         quote-based entry/exit slippage
    planner.ts         one position: pool → bars → range → fees → slippage → backtest
    compare.ts         same position across venues
  engine/
    range.ts           CLMM math (value, amounts, density, in-range fraction)
    backtest.ts        fee accrual, IL, curve, stress, range scan
    risk.ts            A–F risk scoring
  actions/blink.ts     Blink metadata + unsigned memo transaction
public/                index.html, styles.css, app.js (no build step)
tests/                 node:test — math + live integration
scripts/               smoke.ts (HTTP), e2e.py (Playwright)
```

## Tests

- `npm test` — 8 pure-math tests (entry value, single-sided behaviour, constant-product IL
  convergence, in-range fractions, fee gating) and 8 live integration tests (real Orca pool,
  onchain fee = 4 bps, discovery across three DEXes, accounting identity, full-range 50/50,
  comparison, Blink transaction decoding).
- `npm run smoke` — 30+ HTTP checks including the PnL identity, memo decoding and a scan proving
  the CoinGecko key never appears in a response.
- `python3 scripts/e2e.py` — 29 browser checks: load, range switch, venue switch, custom pair,
  Blink build, a non-USD quote pair (BONK/SOL), mobile layout, zero console errors, zero failed
  requests, zero key leaks.

## Attribution

Pool and token data is provided by the **CoinGecko API** (onchain / GeckoTerminal endpoints),
displayed with the "Data by CoinGecko API" mark in the header and footer of every screen and in
each API response that carries pool data. Solana account data is read from the public mainnet RPC
endpoint; swap price impact from Jupiter.

## Disclaimer

RangeLedger is an analysis tool. It does not execute trades, custody funds or guarantee returns.
Historical pool behaviour is not a forecast. Running the app and signing the memo transaction
spends no funds.

## License

MIT — see [LICENSE](LICENSE).
