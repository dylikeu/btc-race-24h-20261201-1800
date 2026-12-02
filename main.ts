// Breakout Rider — entrypoint. Speaks agent-fun/bars-replay/v1 through the
// kit's SDK shim (vendor/makefun-bars.ts, byte-identical to the kit's
// sdk/makefun-bars.ts) and hands every batch to the strategy in strategy.ts:
// the strategy reads one JSON line per minute (a 1-minute cbBTC bar) and
// answers with buy and sell orders. See strategy.ts for the rules.

import { runBars } from './vendor/makefun-bars.ts';
import { BreakoutRider } from './strategy.ts';

const rider = new BreakoutRider();

await runBars({
  onBatch(state, batch) {
    return rider.decide(state, batch);
  },
});
