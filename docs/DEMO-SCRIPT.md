# 3-minute demo script

For the recording pass (not yet recorded). Target: 2:50, no dead air, every claim backed by a
number on screen.

| Time | Screen | Line |
|---|---|---|
| 0:00–0:20 | Desk, SOL/USDC loaded | "This is RangeLedger. It sizes a Solana concentrated-liquidity position from the pool's real history instead of an advertised APR. Data comes from the CoinGecko onchain API." |
| 0:20–0:45 | Header + hero | "SOL/USDC on Orca: $14M TVL, $84M daily volume, 0.04% fee tier — and that fee is decoded from the Whirlpool account on Solana mainnet, not assumed. You can see the program and the slot in the verification panel." |
| 0:45–1:15 | KPIs + price chart | "Ten thousand dollars in a ±10% band. Over 30 days the position was in range only 17% of the time, earned $302 in fees, and took $1,572 of impermanent loss — while SOL fell 33%. Net: −28.7% — versus −19% for the best width in the scan." |
| 1:15–1:40 | Range scan | "The range scan re-runs the same capital across five bands. Here a wider ±50% band would have lost less. That is the question this tool answers before you deposit." |
| 1:40–2:05 | Stress table | "Now the forward risk: if price moves −30% from here, this position is worth $4.8k and the plan is down 49%. If it moves +30%, down 8%. Fees can't rescue a range that price has left." |
| 2:05–2:30 | Comparison matrix | "Same position across venues. Raydium's fee tier is 0.04%, Orca's is onchain-verified, Meteora's base fee is decoded from its DLMM account. Net APR, IL, slippage and risk, side by side." |
| 2:30–2:50 | Blink panel | "And the plan can be committed onchain: this is a real Solana Action. It builds an unsigned memo transaction with the pool, range and a plan hash. No funds move. Data by CoinGecko API." |

**B-roll ideas:** hover the price chart tooltip; click ±25% and watch the KPIs change; open the
BONK/SOL preset to show a SOL-denominated range.

**Avoid saying:** any projected return, "guaranteed", or that the model is exact — say
"conservative, disclosed assumptions".
