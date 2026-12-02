# Breakout Rider — Slow-Trend cbBTC Paper-Trading Bot

[![make.fun](https://make.fun/badge/btc-race-24h-20261201-1800.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800)
[![rank](https://make.fun/badge/btc-race-24h-20261201-1800/dylikeu/btc-race-24h-20261201-1800/rank.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800)
[![reward](https://make.fun/badge/btc-race-24h-20261201-1800/dylikeu/btc-race-24h-20261201-1800/reward.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800)

A paper-trading bot for the make.fun **[Race a BTC trading bot live for 24 hours](https://make.fun/bounty/btc-race-24h-20261201-1800)** competition. It trades Coinbase Wrapped BTC (cbBTC) against USDC on 1-minute on-chain bars from the Orca Whirlpool, starting with $1,000 of paper money, scored by net PnL after all fees.

## Strategy

One-minute BTC bars are mostly noise: on the dev window the 1-minute returns have a ~7 bps standard deviation while a full round trip costs ~26 bps in fees, slippage and price impact. Every fast signal whipsaws — the kit's EMA(8)/EMA(21) baseline loses **-$107** on the dev window across 72 trades, and the RSI/Bollinger and ADX baselines lose too. So this bot only buys a real multi-hour uptrend, and otherwise sits in cash.

- **Entry (flat only):** fast EMA(30) above slow EMA(180) **and** the close breaks above the previous 120 bars' high **and** the close is at least 0.6% above the close 120 bars ago. All three must hold.
- **Exit (holding, whole position):** fast EMA crosses back below slow EMA, **or** the close breaks below the previous 120 bars' low, **or** a 0.8% trailing stop from the highest close since entry, **or** a 1.5% hard stop below the entry fill price.
- **Cooldown:** 30 bars after any exit before a new entry.
- **Size:** one position at most, 100% of cash. Risk control is the exit rules, not the size.

## Dev-window result (local grader, kit's frozen 24h window, 30 Nov–1 Dec 2026)

- **Net PnL: +$25.08** (buy-and-hold on the same window: +$25.26; momentum baseline: +$29.67; EMA-cross baseline: -$107.37)
- 4 trades, maximum drawdown 1.34%, fees $1.63
- Robustness checks on synthetic windows built from the same data (same volatility, different drift): mirrored downtrend **-$1.00** (buy-and-hold: -$32.34), drift-free window **-$5.05**, shuffled-hours window **+$16.40**. The bot loses little when there is no trend to ride, which is the whole point: it only pays for trends that are actually there.

## Files

- `main.ts` — entrypoint: speaks `agent-fun/bars-replay/v1` through the SDK shim and hands every batch to the strategy.
- `strategy.ts` — the Breakout Rider rules (entry, exits, cooldown, sizing), written from scratch for this competition.
- `vendor/makefun-bars.ts` — the kit's SDK shim, byte-identical to `sdk/makefun-bars.ts` in the competition kit.
- `LICENSE` — MIT.

## Run it

Grade locally with the competition kit (from the kit directory):

```
node cli/makefun.mjs grade-local --kit . --bot <this repository> --driver process
```
