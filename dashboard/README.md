# Launch Radar: how this dashboard works

`model.js` holds the whole model. main.ts runs it in Node for `board.json`; this page runs the same file on the sealed snapshot (`../data.js`), so no number on screen is typed in.

## 1. A working radar
- 758 protocols, each in one lane: 198 pre-token and ranked; 144 pre-token but wrapped, staked, bridged, CEX or versioned (set aside with the reason); 416 whose token trades (kept off the board, 128 with a market cap train the model).
- All 40 watchlist protocols are ranked, with 138 early ones below the $50M floor and 20 over it that DefiLlama files under a parent.
- `integrity()` (app.js) checks lanes, watchlist, ranks 1 to 198 with value never rising, steps per row, and that `fingerprint()` matches main.ts's for board.json.

## 2. The value model
Implied value = fitted base x momentum x durability x family, from the snapshot's own fields only.
- `fitModel()`: log(market cap) on log(TVL) over 128 traded tokens, so value grows as TVL^0.52; held-out miss x3.40 against x4.91 for a flat 0.25 x TVL.
- `testTerms()`: category, growth, maturity, reach and a noise control, each kept only if it cuts the miss on both held-out folds. None does.
- Momentum (7-day growth, 0.85 to 1.24) and durability (days with no token, 0.85 to 1.00) are bounded priors, as no traded token shows time without one; `priorCost()` prices them on the same folds.
- `launchOdds()`: odds of a token within 12 months from the share of peers with one at each age; `testOdds()` beats the base rate on both folds (Brier 0.205 vs 0.249, 0.207 vs 0.248).

## 3. Farm plans
`farmPlan()` writes 10 steps per row, each with cost and time: verdict, sizing with break-even deposit, wallet, bridge, core action, weekly action, points log, hold, exit rule, claim. Odds x the deposit's share of an 8% pool, net of gas and bridge, per hour of work gives Farm (6), Marginal (151) or Skip (41).

## 4. The page
Sortable columns, seven filters, an odds map of the filtered rows, a detail view per row, and Model check, Live tokens and Set aside tabs. Own palette and CSS, no framework, no network.
