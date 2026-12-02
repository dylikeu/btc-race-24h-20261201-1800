// Breakout Rider — a slow-trend cbBTC paper-trading bot for make.fun's
// "Race a BTC trading bot live for 24 hours" (btc-race-24h-20261201-1800).
//
// The idea, in one line: only buy a real multi-hour uptrend, then get out the
// moment it breaks, and otherwise sit in cash. One-minute BTC bars are mostly
// noise (the dev window's 1-minute returns have a ~7 bps standard deviation
// while a full round trip costs ~26 bps in fees, slippage and impact), so
// every fast signal whipsaws: the kit's EMA(8)/EMA(21) baseline loses
// -$107 on the dev window across 72 trades, and the RSI/Bollinger and
// ADX baselines lose too. The only thing that survives is a slow filter.
//
// Entry (flat only): the fast EMA sits above the slow EMA, the close breaks
// above the previous 120 bars' high, and the close is at least 0.6% above
// the close 120 bars ago. All three must hold, so a flat or choppy market
// produces no entry at all — the bot would rather hold cash than churn.
//
// Exit (holding): the whole position goes the moment any of these holds:
//   - the fast EMA crosses back below the slow EMA, or
//   - the close breaks below the previous 120 bars' low, or
//   - the close falls 2.0% below the highest close since entry (trailing stop), or
//   - the close falls 1.5% below the entry fill price (hard stop).
// After any exit the bot waits 30 bars before it may enter again, so a
// choppy breakdown cannot make it re-buy the same falling knife.
//
// Sizing: one position at most, 100% of cash on entry. The risk control is
// the exit rules, not the size: the worst single trade is bounded by the
// 1.5% hard stop plus the round-trip cost, and the dev window's maximum
// drawdown stays near 1%.
//
// Determinism: every decision is a pure function of the bars and fills the
// harness has sent. No clock, no environment, no randomness. EMAs run in
// float64 (IEEE 754, correctly rounded, identical on every run); every
// price comparison that decides money is exact bigint arithmetic.

import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

export const SYMBOL = 'CBBTC';

/** Fast EMA span, in bars. */
export const FAST_SPAN = 30;
/** Slow EMA span, in bars. */
export const SLOW_SPAN = 180;
/** Donchian lookback, in bars (2 hours). */
export const DONCHIAN_BARS = 120;
/** Trailing stop: exit when the close falls this far below the peak since entry (bps). */
export const TRAIL_BPS = 200;
/** Hard stop: exit when the close falls this far below the entry fill price (bps). */
export const STOP_BPS = 150;
/** Bars to wait after an exit before a new entry. */
export const COOLDOWN_BARS = 30;
/** Entry confirmation: the close must beat the close DONCHIAN_BARS ago by this much (bps). */
export const RET_BPS = 60;
/** Buy slippage cap: the fill may be at most this far above the close it was decided on (bps). */
export const MAX_SLIPPAGE_BUY_BPS = 200;
/** Sell slippage cap: exits must almost never be blocked, so this is wide (bps). */
export const MAX_SLIPPAGE_SELL_BPS = 1000;

/** One EMA: the closes it has seen until it starts, then its value. */
interface Ema {
  span: number;
  warm: number[];
  value: number | null;
}

function newEma(span: number): Ema {
  return { span, warm: [], value: null };
}

function emaPush(e: Ema, close: number): void {
  if (e.value !== null) {
    e.value += (2 / (e.span + 1)) * (close - e.value);
    return;
  }
  e.warm.push(close);
  if (e.warm.length === e.span) {
    let sum = 0;
    for (const c of e.warm) sum += c;
    e.value = sum / e.span;
  }
}

/** The bot's whole state, built bar by bar from what the harness sends. */
export class BreakoutRider {
  private readonly fast = newEma(FAST_SPAN);
  private readonly slow = newEma(SLOW_SPAN);
  /** Raw closes, oldest first (bigint, exact). */
  private readonly closes: bigint[] = [];
  /** Raw highs and lows, oldest first. */
  private readonly highs: bigint[] = [];
  private readonly lows: bigint[] = [];
  /** Entry fill price (bigint raw units), once a buy has filled. */
  private entryPx: bigint | null = null;
  /** Highest close since entry (bigint raw units). */
  private peak: bigint = 0n;
  /** The close of the bar a buy was decided on, until its fill is reported. */
  private pendingBuy: { clientId: string; decideClose: bigint } | null = null;
  /** First seq at which a new entry is allowed again. */
  private coolUntil = -1;

  /** Fold a batch's fills in first: a buy fill sets the entry price and peak. */
  private applyFills(batch: Batch, close: bigint): void {
    if (this.pendingBuy !== null) {
      for (const f of batch.fills) {
        if (f.client_id !== this.pendingBuy.clientId) continue;
        if (f.status === 'filled') {
          this.entryPx = BigInt(f.price);
          this.peak = this.pendingBuy.decideClose > close ? this.pendingBuy.decideClose : close;
        }
        this.pendingBuy = null;
      }
    }
  }

  /** Decide this batch's orders. Returns at most one order. */
  decide(state: BarsState, batch: Batch): OrderInput[] {
    const bar = batch.bars.find((b) => b.symbol === SYMBOL);
    if (bar === undefined) return [];
    if (state.warmingUp) return [];
    const close = BigInt(bar.c);
    this.applyFills(batch, close);

    // Bookkeeping: indicators see only fresh bars; a gap adds nothing.
    emaPush(this.fast, Number(bar.c));
    emaPush(this.slow, Number(bar.c));
    this.closes.push(close);
    this.highs.push(BigInt(bar.h));
    this.lows.push(BigInt(bar.l));
    const k = this.closes.length - 1;

    const held = state.positions.get(SYMBOL);
    const qty = held === undefined ? 0n : held.qty;
    if (qty > 0n) {
      if (close > this.peak) this.peak = close;
      const fastV = this.fast.value;
      const slowV = this.slow.value;
      const crossedDown = fastV !== null && slowV !== null && fastV < slowV;
      let brokeDown = false;
      if (k >= DONCHIAN_BARS) {
        let prevLow = this.lows[k - DONCHIAN_BARS];
        for (let i = k - DONCHIAN_BARS + 1; i < k; i++) {
          if (this.lows[i] < prevLow) prevLow = this.lows[i];
        }
        brokeDown = close < prevLow;
      }
      const hardStop = this.entryPx !== null && close * 10000n < this.entryPx * BigInt(10000 - STOP_BPS);
      const trailStop = this.peak > 0n && close * 10000n < this.peak * BigInt(10000 - TRAIL_BPS);
      if (crossedDown || brokeDown || hardStop || trailStop) {
        this.entryPx = null;
        this.peak = 0n;
        this.coolUntil = batch.seq + COOLDOWN_BARS;
        return [{ side: 'sell', symbol: SYMBOL, qty, max_slippage_bps: MAX_SLIPPAGE_SELL_BPS }];
      }
      return [];
    }

    // Flat: no position to protect, and no entry price to track.
    this.entryPx = null;
    this.peak = 0n;
    if (batch.seq <= this.coolUntil) return [];
    const fastV = this.fast.value;
    const slowV = this.slow.value;
    if (fastV === null || slowV === null) return [];
    if (fastV <= slowV) return [];
    if (k < DONCHIAN_BARS) return [];
    let prevHigh = this.highs[k - DONCHIAN_BARS];
    for (let i = k - DONCHIAN_BARS + 1; i < k; i++) {
      if (this.highs[i] > prevHigh) prevHigh = this.highs[i];
    }
    if (close <= prevHigh) return [];
    if (close * 10000n <= this.closes[k - DONCHIAN_BARS] * BigInt(10000 + RET_BPS)) return [];
    const cash = state.cash;
    if (cash < BigInt(state.hello.fees.min_notional_quote_units)) return [];
    const clientId = `b${batch.seq}`;
    this.pendingBuy = { clientId, decideClose: close };
    return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: cash, max_slippage_bps: MAX_SLIPPAGE_BUY_BPS, client_id: clientId }];
  }
}
