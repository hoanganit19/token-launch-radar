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

- `dashboard/README.md` walks through the model and the page; `dashboard/model.js` is the whole model. `main.ts` runs it in Node to write `board.json`; the page runs the same file in the browser on the sealed snapshot (`data.js`) and checks the board's fingerprint against the one `main.ts` wrote, so the screens and the board always agree.
- **Lanes**: every one of the snapshot's protocols lands in one lane: ranked (no token on record), set aside (wrapped, staked, bridged, CEX or versioned products), traded with a market cap (the training set) or traded with none.
- **Value**: `fitModel()` regresses log(market cap) on log(TVL) over the traded tokens, so value scales as TVL^0.52 instead of a flat multiple (held-out miss x3.4 vs x4.9 for 0.25 x TVL). `testTerms()` tries category, 7-day growth, maturity, chain reach and a noise control on two held-out folds and keeps a term only if it cuts the miss in both. A family rule halves a row a traded sibling or a DefiLlama parent may already own.
- **Odds**: `launchOdds()` turns the share of protocols carrying a token at each age (isotonic) into the odds of a token within 12 months, given none so far.
- **Farm**: `farmPlan()` picks the cheapest main chain, prices every step (cost and time) and gives a verdict (Farm, Marginal, Skip) from odds x the deposit's share of an 8% community pool, net of costs, per hour of your time.

The implied value is a model estimate from one snapshot. It is not a forecast that any token will launch, and not financial advice.

## Develop

```sh
SNAPSHOT=/path/to/snapshot.json node --test test/radar.test.ts   # model unit tests + end-to-end gate checks
tools/shoot.sh /path/to/snapshot.json                           # rebuild out/ and re-capture the four screenshots with headless Chrome
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=pyazkyp5&utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
