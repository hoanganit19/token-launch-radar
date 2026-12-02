# token-launch-radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/hoanganit19/token-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/hoanganit19/token-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

Launch Radar ranks every DefiLlama protocol that records no token yet by what its launch would be worth, pricing each one against the market-cap-to-TVL multiples of the traded tokens in its own category, and gives each a costed, timed farm plan in a static, offline dashboard.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input /path/to/snapshot.json
```

Then open `out/dashboard/index.html` in a browser. Node.js 22.18 or later, standard library only, no install.

## How it works

- `dashboard/model.js` is the whole model. `main.ts` runs it in Node to write `board.json`; the page runs the same file in the browser on the sealed snapshot (`data.js`), so the screens and the board always agree.
- **Split**: pre-token means no CoinGecko id and no symbol on record. Wrapped, staked, bridged, CEX and versioned products are set aside with the reason; protocols whose token trades become the calibration set.
- **Price**: `peerMultiples()` takes each category's median mcap/TVL among traded tokens, shrunk in log space toward its family and the global median, so a category with one outlier peer cannot set its own price.
- **Value**: `impliedValue()` = TVL × peer multiple × growth (7-day TVL change) × durability (days tracked with no token) × reach (chains) × family (0.5 when a traded sibling or a DefiLlama parent may already own the value).
- **Farm**: `farmPlan()` picks the cheapest of the main chains, sizes the deposit to the gas, sets the hold by age and prices every step (cost and time), plus the expected share of an 8% community pool on that deposit.

The implied value is a model estimate from one snapshot. It is not a forecast that any token will launch, and not financial advice.

## Develop

```sh
SNAPSHOT=/path/to/snapshot.json node --test test/radar.test.ts   # model unit tests + end-to-end gate checks
tools/shoot.sh /path/to/snapshot.json                           # rebuild out/ and re-capture screenshots/ with headless Chrome
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=pyazkyp5&utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
