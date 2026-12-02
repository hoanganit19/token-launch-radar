/*
 * Launch Radar model (radar-fit-4). buildRadar(snapshot) turns the sealed DefiLlama snapshot into the
 * ranked board; main.ts runs this file for board.json and the page runs it again in the browser.
 *
 * 1. Lanes: every protocol lands in one: pre-token (no CoinGecko id, no symbol) and ranked; pre-token
 *    but a wrapped, staked, bridged, CEX or versioned product (set aside); traded with a market cap (the
 *    training set); traded with none.
 * 2. Value = fitted base x momentum x durability x family.
 *    Base: fitModel() regresses log(mcap) on log(TVL) over the traded tokens, so value scales as TVL^beta.
 *    testTerms() tries category, growth, maturity, reach and a noise control on two held-out folds and
 *    keeps a fitted term only if it cuts the miss in both. Momentum (7-day growth) and durability (days
 *    with no token, which no traded token can show) are bounded priors; priorCost() reports what they
 *    cost on the same folds. Family halves a row a traded sibling or a DefiLlama parent may own.
 * 3. Odds: launchOdds() turns the share of protocols with a token at each age (isotonic) into
 *    P(token within 12 months | none yet); testOdds() scores it against the base rate on two folds.
 * 4. Farm: farmPlan() prices each step on the cheapest main chain; odds x an 8% community pool share
 *    gives a verdict per hour of work. No protocol name is special-cased.
 */
(function (root) {
  'use strict';

  var MODEL_VERSION = 'radar-fit-4';
  var K = {
    shrink: 3, residualClamp: 2.5, familyDiscount: 0.5, communityShare: 0.08, momentumWeight: 0.15, durabilityFloor: 0.85, durabilityDays: 730,
    oddsFloor: 0.03, oddsCeil: 0.9, oddsHorizonDays: 365, farmPerHour: 10, flatMultiple: 0.25,
  };
  var AGE_EDGES = [0, 90, 180, 365, 730, 1095, 1825];

  var FAMILY = {
    curation: ['Risk Curators', 'Onchain Capital Allocator'],
    lending: ['Lending', 'Uncollateralized Lending', 'Collateral Markets', 'CDP Manager', 'Collateral Management'],
    stable: ['CDP', 'Stablecoin Wrapper', 'Dual-Token Stablecoin', 'Algo-Stables', 'Stablecoin Issuer', 'Reserve Currency', 'CeDeFi'],
    trading: ['Dexs', 'Derivatives', 'Options', 'Prediction Market', 'Interest Rate Derivatives', 'Synthetics', 'OTC Marketplace', 'NFT Marketplace', 'Launchpad'],
    yield: ['Yield', 'Yield Aggregator', 'Basis Trading', 'Leveraged Farming', 'Farm', 'Liquidity Manager', 'Options Vault', 'Indexes', 'Governance Incentives'],
    staking: ['Liquid Staking', 'Liquid Restaking', 'Restaking', 'Staking Pool', 'Restaked BTC', 'Anchor BTC', 'Decentralized BTC'],
    rwa: ['RWA'],
    infra: ['Bridge', 'Canonical Bridge', 'Cross Chain Bridge', 'Chain', 'Payments', 'Privacy', 'Insurance', 'DOR', 'Crypto Card Issuer', 'Token Locker', 'AI Agents', 'Decentralized AI'],
    cex: ['CEX'],
  };
  var FAMILY_OF = {};
  Object.keys(FAMILY).forEach(function (f) { FAMILY[f].forEach(function (c) { FAMILY_OF[c] = f; }); });
  var familyOf = function (category) { return FAMILY_OF[category] || 'other'; };

  /** USD per transaction at the snapshot date (estimates; unknown chains 0.25). */
  var GAS = {
    Ethereum: 1.5, Bitcoin: 2, Tron: 1.2, Binance: 0.05, Avalanche: 0.05, Polygon: 0.01, Base: 0.02,
    Arbitrum: 0.03, Optimism: 0.02, Solana: 0.01, Sui: 0.01, Aptos: 0.01, Monad: 0.01, 'Hyperliquid L1': 0.05,
    Berachain: 0.02, Sonic: 0.01, Plasma: 0.01, Stellar: 0.01, Linea: 0.03, Mantle: 0.02,
    Ink: 0.02, Katana: 0.02, Starknet: 0.03, Sei: 0.01, Flare: 0.02, Celo: 0.01, Ripple: 0.01,
  };
  var gasOn = function (c) { return GAS[c] === undefined ? 0.25 : GAS[c]; };

  var SET_ASIDE = ['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX'];

  // ------------------------------------------------------------ helpers
  var clamp = function (x, lo, hi) { return Math.min(hi, Math.max(lo, x)); };
  var round = function (x, d) { var p = Math.pow(10, d); return Math.round(x * p) / p; };
  function median(xs) {
    if (xs.length === 0) return 0;
    var s = xs.slice().sort(function (a, b) { return a - b; }), m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }
  /** $2.75B, $543.6M, $12.3K, $1,002, $0.02: locale-free so Node and the browser print the same bytes. */
  function usd(n) {
    var a = Math.abs(n), s = n < 0 ? '-$' : '$';
    if (a >= 1e9) return s + (a / 1e9).toFixed(2) + 'B';
    if (a >= 1e6) return s + (a / 1e6).toFixed(1) + 'M';
    if (a >= 1e4) return s + (a / 1e3).toFixed(1) + 'K';
    if (a >= 100) return s + String(Math.round(a)).replace(/\B(?=(\d{3})+$)/g, ',');
    return s + a.toFixed(2);
  }
  /** FNV-1a, 32 bits, hex: the board's fingerprint and the noise control's seed. */
  function fnv(str) {
    var h = 0x811c9dc5;
    for (var i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return ('0000000' + h.toString(16)).slice(-8);
  }
  var isPreToken = function (p) { return p.gecko_id === null && p.symbol === null; };
  var firstWord = function (name) { return (name.toLowerCase().match(/[a-z0-9]+/) || [''])[0]; };
  function ageDays(p, asOf) {
    if (!p.listed_at) return null;
    return Math.max(0, Math.round((Date.parse(asOf + 'T00:00:00Z') - Date.parse(p.listed_at + 'T00:00:00Z')) / 864e5));
  }
  function setAsideReason(p) {
    if (SET_ASIDE.indexOf(p.category) >= 0) return p.category + ': a product of a traded asset';
    if (/\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/.test(p.name)) return 'Versioned name: a later version';
    if (/\b(wrapped|staked|staking)\b/i.test(p.name)) return 'Wrapped or staked product named as such';
    if (/^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)/.test(p.name)) return 'Exchange product: its token trades';
    return null;
  }

  // ------------------------------------------------------------ 2. value: fit, test, predict
  /** The candidate terms, each a number from the snapshot's own fields. 'category' is a shrunk residual. */
  var TERMS = {
    growth: function (p) { return Math.log2(1 + clamp(p.change_7d === null ? 0 : p.change_7d, -50, 200) / 100); },
    maturity: function (p) { return p.age === null ? 0.5 : Math.min(p.age, 1095) / 1095; },
    reach: function (p) { return Math.min(p.chains.length - 1, 5) / 5; },
    noise: function (p) { return parseInt(fnv(p.slug).slice(0, 4), 16) / 65535; },
  };
  var CANDIDATES = ['category', 'growth', 'maturity', 'reach', 'noise'];

  /** Least squares by the normal equations (Gauss-Jordan); X rows start with 1. */
  function ols(X, y) {
    var k = X[0].length, A = [], b = [], i, r, c;
    for (r = 0; r < k; r++) { A.push(new Array(k).fill(0)); b.push(0); }
    X.forEach(function (x, n) { for (r = 0; r < k; r++) { b[r] += x[r] * y[n]; for (c = 0; c < k; c++) A[r][c] += x[r] * x[c]; } });
    for (i = 0; i < k; i++) {
      for (r = 0; r < k; r++) {
        if (r === i) continue;
        var f = A[r][i] / A[i][i];
        for (c = i; c < k; c++) A[r][c] -= f * A[i][c];
        b[r] -= f * b[i];
      }
    }
    return b.map(function (v, j) { return v / A[j][j]; });
  }

  /** Fit log(mcap) = a + beta*log(TVL) + w*terms on `train`; returns predict(p) in log dollars. */
  function fitModel(train, terms) {
    var cols = terms.filter(function (t) { return t !== 'category'; });
    var row = function (p) { return [1, Math.log(p.tvl_usd)].concat(cols.map(function (t) { return TERMS[t](p); })); };
    var w = ols(train.map(row), train.map(function (p) { return Math.log(p.mcap_usd); }));
    var lin = function (p) { return row(p).reduce(function (s, v, j) { return s + v * w[j]; }, 0); };
    var byCat = {}, byFam = {};
    if (terms.indexOf('category') >= 0) train.forEach(function (p) {
      var e = clamp(Math.log(p.mcap_usd) - lin(p), -K.residualClamp, K.residualClamp);
      (byCat[p.category] = byCat[p.category] || []).push(e);
      (byFam[familyOf(p.category)] = byFam[familyOf(p.category)] || []).push(e);
    });
    var shrunk = function (xs, prior) { return xs ? (xs.length * median(xs) + K.shrink * prior) / (xs.length + K.shrink) : prior; };
    var predict = function (p) { return lin(p) + shrunk(byCat[p.category], shrunk(byFam[familyOf(p.category)], 0)); };
    return { predict: predict, weights: w, columns: ['intercept', 'log TVL'].concat(cols) };
  }

  /** Typical miss: exp(median |log error|), so 3.4 means the median estimate is off by a factor of 3.4. */
  function miss(predict, test) {
    return round(Math.exp(median(test.map(function (p) { return Math.abs(predict(p) - Math.log(p.mcap_usd)); }))), 2);
  }

  /** Two folds (alternate slugs); a term is kept only when adding it to log TVL cuts the miss in both. */
  function testTerms(train) {
    var A = train.filter(function (_, i) { return i % 2 === 0; }), B = train.filter(function (_, i) { return i % 2 === 1; });
    var both = function (terms) { return [miss(fitModel(A, terms).predict, B), miss(fitModel(B, terms).predict, A)]; };
    var base = both([]);
    var flat = function (p) { return Math.log(K.flatMultiple * p.tvl_usd); };
    var rows = CANDIDATES.map(function (t) {
      var m = both([t]);
      return { term: t, a_to_b: m[0], b_to_a: m[1], kept: m[0] < base[0] && m[1] < base[1] };
    });
    return { base: { a_to_b: base[0], b_to_a: base[1] }, flat: { a_to_b: miss(flat, B), b_to_a: miss(flat, A) }, terms: rows, kept: rows.filter(function (r) { return r.kept; }).map(function (r) { return r.term; }) };
  }

  /** Bounded priors: momentum 1 + 0.15 log2(1 + 7d growth), durability 0.85 to 1 over two years with no token. */
  function priors(p) {
    var age = p.age === null ? K.durabilityDays / 2 : Math.min(p.age, K.durabilityDays);
    return { momentum: round(1 + K.momentumWeight * TERMS.growth(p), 4), durability: round(K.durabilityFloor + (1 - K.durabilityFloor) * age / K.durabilityDays, 4) };
  }
  /** The priors' price on the same two folds: the fit with and without them applied on top. */
  function priorCost(train) {
    var A = train.filter(function (_, i) { return i % 2 === 0; }), B = train.filter(function (_, i) { return i % 2 === 1; });
    var withP = function (f) { return function (p) { var q = priors(p); return f.predict(p) + Math.log(q.momentum * q.durability); }; };
    var fa = fitModel(A, []), fb = fitModel(B, []);
    return { a_to_b: miss(withP(fa), B), b_to_a: miss(withP(fb), A) };
  }

  // ------------------------------------------------------------ 3. launch odds from the peers' record
  /**
   * Share of protocols carrying a token per age bucket (set-aside categories excluded), made
   * non-decreasing by pool-adjacent-violators, read off by linear interpolation between bucket mid-ages.
   */
  function launchOdds(protocols) {
    var buckets = AGE_EDGES.map(function (lo, i) { var hi = AGE_EDGES[i + 1] || 2555; return { mid: (lo + hi) / 2, n: 0, k: 0 }; });
    protocols.forEach(function (p) {
      if (p.age === null || SET_ASIDE.indexOf(p.category) >= 0) return;
      var i = AGE_EDGES.length - 1;
      while (p.age < AGE_EDGES[i]) i--;
      buckets[i].n++;
      if (!isPreToken(p)) buckets[i].k++;
    });
    var blocks = buckets.filter(function (b) { return b.n > 0; }).map(function (b) { return { n: b.n, k: b.k, items: [b] }; });
    for (var i = 0; i < blocks.length - 1;) {
      if (blocks[i].k / blocks[i].n > blocks[i + 1].k / blocks[i + 1].n) {
        blocks.splice(i, 2, { n: blocks[i].n + blocks[i + 1].n, k: blocks[i].k + blocks[i + 1].k, items: blocks[i].items.concat(blocks[i + 1].items) });
        if (i > 0) i--;
      } else i++;
    }
    blocks.forEach(function (bl) { bl.items.forEach(function (b) { b.share = round(bl.k / bl.n, 4); }); });
    var pts = buckets.filter(function (b) { return b.n > 0; });
    function share(age) {
      if (age <= pts[0].mid) return pts[0].share;
      for (var j = 1; j < pts.length; j++) if (age <= pts[j].mid) return pts[j - 1].share + (pts[j].share - pts[j - 1].share) * (age - pts[j - 1].mid) / (pts[j].mid - pts[j - 1].mid);
      return pts[pts.length - 1].share;
    }
    var medianAge = median(protocols.filter(function (p) { return p.age !== null; }).map(function (p) { return p.age; }));
    /** [share at this age, share a year older, P(token within 12 months)]; an unknown age reads the median. */
    function within12(age) {
      var a = age === null ? medianAge : age, f = share(a), g = share(a + K.oddsHorizonDays);
      return [round(f, 4), round(g, 4), round(clamp((g - f) / (1 - f), K.oddsFloor, K.oddsCeil), 4)];
    }
    return { buckets: buckets.map(function (b, j) { return { from: AGE_EDGES[j], to: AGE_EDGES[j + 1] || null, n: b.n, with_token: b.k, share: b.share === undefined ? null : b.share }; }), within12: within12 };
  }

  /** The odds model on two held-out folds: Brier score of the share-by-age fit against the base rate. */
  function testOdds(protocols) {
    var ps = protocols.filter(function (p) { return p.age !== null && SET_ASIDE.indexOf(p.category) < 0; }).sort(function (a, b) { return a.slug < b.slug ? -1 : 1; });
    var A = ps.filter(function (_, i) { return i % 2 === 0; }), B = ps.filter(function (_, i) { return i % 2 === 1; });
    function score(train, test) {
      var o = launchOdds(train), base = train.filter(function (p) { return !isPreToken(p); }).length / train.length, bm = 0, bb = 0;
      test.forEach(function (p) { var y = isPreToken(p) ? 0 : 1; bm += Math.pow(o.within12(p.age)[0] - y, 2); bb += Math.pow(base - y, 2); });
      return { model: round(bm / test.length, 3), base: round(bb / test.length, 3) };
    }
    return { a_to_b: score(A, B), b_to_a: score(B, A) };
  }

  // ------------------------------------------------------------ 4. farm plan and verdict
  /** The cheapest of the first three chains DefiLlama lists (its main deployments). */
  function farmChain(chains) {
    var best = chains[0] || 'Ethereum';
    chains.slice(0, 3).forEach(function (c) { if (gasOn(c) < gasOn(best)) best = c; });
    return best;
  }

  /** The family's core action and the weekly action that keeps the wallet active. */
  function playbook(p, fam, chain, dep) {
    var n = p.name, d = usd(dep), cat = p.category || '';
    if (fam === 'curation') return ['Deposit ' + d + ' of USDC into the largest USDC vault ' + n + ' curates on ' + chain + '; read its market list and caps before you sign.', 'Check the vault allocation weekly; move to another ' + n + ' vault if one market takes over half the deposits.'];
    if (fam === 'lending') return ['Supply ' + d + ' of USDC to ' + n + ' on ' + chain + ', then borrow 25% of it in a blue-chip asset so both sides of the book count.', 'Repay and re-borrow about $50 each week so the account shows recurring use; keep loan-to-value under 35%.'];
    if (fam === 'stable') return ['Mint or buy ' + d + ' of ' + n + "'s stablecoin on " + chain + " and park it in the protocol's savings or stability module.", 'Check weekly that the stablecoin trades within 0.5% of $1 on its deepest pool; exit if it holds under $0.98 for a day.'];
    if (fam === 'trading' && /Derivatives|Options|Prediction|Interest Rate/.test(cat)) return ['Deposit ' + usd(Math.round(dep / 2)) + ' of USDC margin on ' + n + ' (' + chain + ') and keep the rest in reserve; never run more than 2x leverage.', 'Trade about $2,000 of notional a week in liquid markets at 2x or less; at about 0.05% fees that is near $1 a week.'];
    if (fam === 'trading') return ['Add ' + d + ' of liquidity to the deepest stable or ETH pair on ' + n + ' (' + chain + '); use a wide range so it stays in range.', 'Swap about $100 through ' + n + ' twice a week and re-centre the LP range when price leaves it.'];
    if (fam === 'yield') return ['Deposit ' + d + ' into the largest vault ' + n + ' runs on ' + chain + ', with auto-compounding on if it offers it.', 'Check the vault APY and TVL weekly; leave if TVL falls by more than a quarter in a week or the strategy changes.'];
    if (fam === 'staking') return ['Stake ' + d + ' of the base asset through ' + n + ' on ' + chain + ' and choose an operator with a clean slashing record.', 'Check the operator set and any slashing weekly; keep rewards staked so the position grows.'];
    if (fam === 'rwa') return ['Check ' + n + "'s minimum and KYC terms; if you qualify, subscribe " + d + ' on ' + chain + ', or buy its vault token on a DEX if one trades.', 'Read the fund NAV or attestation report each month and confirm redemptions are being honoured on time.'];
    return ['Bridge ' + d + ' to ' + chain + ' and use ' + n + "'s core action (a transfer, swap, bridge or stake) twice with small amounts.", 'Use ' + n + ' twice a week with $20 to $50 so the wallet shows steady, organic use.'];
  }

  function farmPlan(p, fam, pool, odds) {
    var chain = farmChain(p.chains), gas = gasOn(chain);
    var dep = gas >= 1 ? 5000 : 2500, bridge = chain === 'Ethereum' ? 3 : gas >= 1 ? 2 : 1;
    var hold = p.age === null ? 90 : p.age < 180 ? 120 : p.age < 540 ? 90 : 60, weeks = Math.ceil(hold / 7);
    var txs = weeks * 2 + 5, cost = round(txs * gas + bridge, 2);
    var share = Math.round(pool * dep / p.tvl_usd), ev = Math.round(share * odds), net = round(ev - cost, 2);
    var hours = round(1.5 + weeks * 0.25, 1), perHour = round(net / hours, 2);
    var per1k = pool * 1000 / p.tvl_usd * odds, breakEven = per1k > 0 ? Math.ceil(cost * 1000 / per1k / 50) * 50 : 0;
    var verdict = net <= 0 ? 'Skip' : perHour >= K.farmPerHour ? 'Farm' : 'Marginal';
    var why = p.age === null ? 'no listing date, so assume a standard season' : p.age < 180 ? p.age + ' days old, so an early points season is likely open' : p.age < 540 ? p.age + ' days with no token, so a season may be mid-way' : p.age + ' days with no token, so loyalty and duration weigh most';
    var act = playbook(p, fam, chain, dep), pct = Math.round(odds * 100) + '%';
    var steps = [
      { text: 'Verdict: ' + verdict + '. At ' + pct + ' odds of a token within 12 months, the ' + usd(dep) + " deposit's share of an 8% community pool is " + usd(share) + ', worth ' + usd(ev) + ' after odds: ' + usd(net) + ' net, ' + usd(perHour) + ' an hour.', cost: usd(cost) + ' all-in', time: hours + ' hours in total' },
      { text: 'Size it: each $1,000 adds about ' + usd(per1k) + ' of expected drop at these odds, so costs are covered from about ' + usd(breakEven) + ' deposited; add only what can stay put for the whole hold.', cost: 'no extra gas', time: '5 min' },
      { text: 'Make a fresh wallet for ' + chain + ' that holds only this farm; write the seed down offline and never sign unknown approvals.', cost: '$0', time: '10 min' },
      { text: 'Move ' + usd(dep + Math.ceil(cost)) + ' to ' + chain + ' through its canonical bridge or a direct exchange withdrawal.', cost: 'about ' + usd(bridge) + ' in fees', time: '15 to 30 min' },
      { text: act[0], cost: usd(dep) + ' of capital plus about ' + usd(gas * 2) + ' of gas', time: '15 min' },
      { text: act[1], cost: 'about ' + usd(gas * 2) + ' of gas a week', time: '15 min a week for ' + weeks + ' weeks' },
      { text: 'Open ' + p.name + "'s own app or docs and confirm a points or rewards program; log your points weekly. No program: keep the deposit only if the base yield alone pays.", cost: '$0', time: '5 min a week' },
      { text: 'Hold for at least ' + hold + ' days: ' + why + '.', cost: usd(dep) + ' of capital at risk', time: hold + ' days' },
      { text: 'Exit if TVL falls more than 25% in a week, contracts change without notice, or costs pass ' + usd(Math.max(5, ev / 4)) + ' (a quarter of the expected ' + usd(ev) + ').', cost: 'about ' + usd(gas * 2) + ' of gas to withdraw', time: '10 min' },
      { text: 'If a token launches, claim only from the link ' + p.name + ' publishes on its own site and socials, decide beforehand how much to sell, and keep farming only if TVL holds 30 days.', cost: 'about ' + usd(gas) + ' of gas to claim', time: '15 min' },
    ];
    return { chain: chain, gas_per_tx_usd: gas, deposit_usd: dep, bridge_usd: bridge, hold_days: hold, transactions: txs, cost_usd: cost, share_usd: share, expected_usd: ev, net_usd: net, hours: hours, net_per_hour_usd: perHour, break_even_usd: breakEven, verdict: verdict, steps: steps };
  }

  function riskFlags(p, fam, plan) {
    var f = [], add = function (id, label, note) { f.push({ id: id, label: label, note: note }); };
    if (fam.parent) add('parent', 'Parent listed', 'Over the floor and passes every visible rule yet off the watchlist, so DefiLlama files it under a parent.');
    if (fam.sibling) add('sibling', 'Sibling token', 'Shares its first word with ' + fam.sibling + ', whose token already trades; value may accrue there.');
    if (p.age !== null && p.age < 120) add('young', 'Under 4 months', 'Listed ' + p.age + ' days ago: contracts and TVL are still new.');
    if (p.age === null) add('undated', 'No listing date', 'No listing date; odds use the median age.');
    if (p.change_7d !== null && p.change_7d <= -15) add('outflow', 'Outflows', 'TVL fell ' + Math.abs(p.change_7d).toFixed(1) + '% in seven days.');
    if (p.change_7d !== null && p.change_7d >= 50) add('surge', 'TVL surge', 'TVL rose ' + p.change_7d.toFixed(0) + '% in seven days; it may be a single depositor.');
    if (plan.chain === 'Ethereum') add('gas', 'Mainnet gas', 'Ethereum only: gas makes small deposits uneconomic, so the plan sizes up.');
    return f;
  }

  // ------------------------------------------------------------ the radar
  function buildRadar(snapshot) {
    var asOf = snapshot.as_of, floor = snapshot.floor_usd, watch = {};
    snapshot.watchlist.forEach(function (s) { watch[s] = true; });
    var all = snapshot.protocols.map(function (p) { return Object.assign({ age: ageDays(p, asOf) }, p); });
    var train = all.filter(function (p) { return !isPreToken(p) && p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0; })
      .sort(function (a, b) { return a.slug < b.slug ? -1 : 1; });
    var test = testTerms(train), model = fitModel(train, test.kept), odds = launchOdds(all);
    test.priors = priorCost(train);
    test.odds = testOdds(all);
    var loo = train.map(function (p, i) { return fitModel(train.filter(function (_, j) { return j !== i; }), test.kept).predict(p); });
    var liveWord = {};
    all.forEach(function (p) { var w = firstWord(p.name); if (!isPreToken(p) && w.length >= 4 && !liveWord[w]) liveWord[w] = p.name; });

    var board = [], aside = [];
    all.forEach(function (p) {
      if (!isPreToken(p)) return;
      var reason = setAsideReason(p);
      if (reason !== null) { aside.push({ slug: p.slug, name: p.name, category: p.category, tvl_usd: p.tvl_usd, reason: reason }); return; }
      var fam = { sibling: liveWord[firstWord(p.name)] || null, parent: p.tvl_usd >= floor && !watch[p.slug] };
      var fair = Math.exp(model.predict(p)), pr = priors(p), family = fam.sibling || fam.parent ? K.familyDiscount : 1;
      var value = Math.max(1, Math.round(fair * pr.momentum * pr.durability * family)), pool = Math.round(value * K.communityShare);
      var od = odds.within12(p.age), o12 = od[2], plan = farmPlan(p, familyOf(p.category), pool, o12);
      board.push({
        slug: p.slug, name: p.name, category: p.category, family: familyOf(p.category), chains: p.chains,
        tvl_usd: p.tvl_usd, change_7d: p.change_7d, listed_at: p.listed_at, age_days: p.age,
        watchlist: Boolean(watch[p.slug]), tier: watch[p.slug] ? 'watchlist' : p.tvl_usd >= floor ? 'over-floor' : 'early',
        fair_value_usd: Math.round(fair), momentum: pr.momentum, durability: pr.durability, family_factor: family, implied_value_usd: value, value_to_tvl: round(value / p.tvl_usd, 4),
        airdrop_pool_usd: pool, per_1k_usd: round(pool * 1000 / p.tvl_usd, 2), peer_share_now: od[0], peer_share_next: od[1], odds_12m: o12, ev_1k_usd: round(pool * 1000 / p.tvl_usd * o12, 2),
        farm: plan, flags: riskFlags(p, fam, plan),
        farm_steps: plan.steps.map(function (s) { return s.text + ' Cost: ' + s.cost + '. Time: ' + s.time + '.'; }),
      });
    });
    board.sort(function (a, b) { return b.implied_value_usd - a.implied_value_usd || b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : 1); });
    board.forEach(function (r, i) { r.rank = i + 1; });
    aside.sort(function (a, b) { return b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : 1); });

    var held = {};
    train.forEach(function (p, i) { held[p.slug] = Math.round(Math.exp(loo[i])); });
    var live = all.filter(function (p) { return !isPreToken(p); }).map(function (p) {
      var h = held[p.slug];
      return { slug: p.slug, name: p.name, symbol: p.symbol, category: p.category, family: familyOf(p.category), tvl_usd: p.tvl_usd, mcap_usd: p.mcap_usd, held_out_usd: h === undefined ? null : h, miss: h === undefined ? null : round(Math.max(h, p.mcap_usd) / Math.min(h, p.mcap_usd), 2) };
    }).sort(function (a, b) { return (b.mcap_usd || 0) - (a.mcap_usd || 0) || b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : 1); });

    var priced = live.filter(function (p) { return p.mcap_usd !== null && p.mcap_usd > 0; }).length;
    return {
      model: MODEL_VERSION, constants: K, as_of: asOf, source: snapshot.source, floor_usd: floor,
      fit: { columns: model.columns, weights: model.weights.map(function (w) { return round(w, 4); }), kept: test.kept, tests: test, loo_miss: round(Math.exp(median(train.map(function (p, i) { return Math.abs(loo[i] - Math.log(p.mcap_usd)); }))), 2), training: train.length },
      odds: odds.buckets,
      stats: {
        protocols: all.length, watchlist: snapshot.watchlist.length, watchlist_covered: board.filter(function (r) { return r.watchlist; }).length,
        ranked: board.length, early: board.filter(function (r) { return r.tier === 'early'; }).length, set_aside: aside.length,
        priced: priced, traded_unpriced: live.length - priced, total_implied_usd: board.reduce(function (s, r) { return s + r.implied_value_usd; }, 0),
        farm: board.filter(function (r) { return r.farm.verdict === 'Farm'; }).length,
      },
      fingerprint: fingerprint(board), board: board, aside: aside, live: live,
    };
  }

  /** The board's fingerprint: FNV-1a of every rank, slug and value. main.ts stores it beside the data. */
  function fingerprint(board) { return fnv(board.map(function (r) { return r.rank + ':' + r.slug + ':' + r.implied_value_usd; }).join(';')); }

  var api = { MODEL_VERSION: MODEL_VERSION, CONSTANTS: K, usd: usd, fingerprint: fingerprint, fitModel: fitModel, testTerms: testTerms, priors: priors, launchOdds: launchOdds, testOdds: testOdds, farmPlan: farmPlan, buildRadar: buildRadar };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.RadarModel = api;
})(typeof self !== 'undefined' ? self : this);
