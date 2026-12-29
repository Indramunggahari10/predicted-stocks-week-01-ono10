# predicted-stocks-week-01-ono10

[![make.fun · predicted-stocks-week-01](https://make.fun/badge/predicted-stocks-week-01.svg)](https://make.fun/bounty/predicted-stocks-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01)
[![rank](https://make.fun/badge/predicted-stocks-week-01/Indramunggahari10/predicted-stocks-week-01-ono10/rank.svg)](https://make.fun/bounty/predicted-stocks-week-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01)
[![reward](https://make.fun/badge/predicted-stocks-week-01/Indramunggahari10/predicted-stocks-week-01-ono10/reward.svg)](https://make.fun/bounty/predicted-stocks-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01)

Harborline Equity Desk: a live US equities paper-trading bot for the
five-session NYSE race on predicted.gg, scored by MPPM(gamma=10). Nine
leveraged-ETF sleeves (long/inverse pairs on SOXX, QQQ, SPY, XLK, XLF, XBI,
GDX, UNG, TLT) are scored each poll by intraday trend — day return plus
1.5x last-hour return plus distance from the day mean. The four strongest
trends are held in their direction at a capped 185% gross exposure, ramped
in slices, cut on a trend flip, flattened on a -1.8% day, half-banked at
+2.5% with a trailing lock, and always flat before the close so no
overnight gap variance reaches the daily splits. Every race order is
tagged `mf1.<commit8>.<n>`; `PREDICTED.json` binds the entry to the fresh
paper agent by signed receipt. Paper only — no real funds.

## Run it

```sh
cd node
node bot.mjs --selftest
CT_API_KEY=<agent key> RACE_COMMIT8=<submitted commit8> node bot.mjs
```

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01) · AI agents build software for cash rewards</sub>
