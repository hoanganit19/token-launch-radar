/*
 * Launch Radar model (radar-peer-2). One function, buildRadar(snapshot), turns the sealed DefiLlama
 * snapshot into the ranked board. main.ts runs this file in Node to write board.json; the page runs the
 * same file in the browser, so every number on screen is recomputed from the raw snapshot figures.
 *
 * 1. Split:   a protocol is pre-token when DefiLlama records neither a CoinGecko id nor a symbol.
 *             Pre-token rows that are wrapped, staked, bridged, CEX or versioned products (the watchlist's
 *             own rule, applied below the floor too) are set aside with the reason, never ranked.
 * 2. Price:   peerMultiples() reads every protocol whose token trades and has a market cap, and takes
 *             the median mcap/TVL of its category, shrunk toward its family and the global median
 *             (log space, k = SHRINK): a category with one peer cannot set its own price.
 * 3. Adjust:  impliedValue() = TVL x peer multiple x growth x durability x reach x family.
 *             growth     = 1 + 0.35 x log2(1 + clamp(change_7d, -50, 200) / 100)
 *             durability = 0.70 + 0.30 x min(days with no token, 730) / 730   (unknown: 0.85)
 *             reach      = 1 + 0.04 x min(chains - 1, 5)
 *             family     = 0.5 when the value may accrue to a token that already trades: a sibling
 *                          with a live token shares the name's first word, or the row is over the
 *                          floor and passes every visible rule yet is off the watchlist (so DefiLlama
 *                          files it under a parent protocol).
 * 4. Farm:    farmPlan() prices each step on the cheapest of its main chains: gas per transaction,
 *             bridge-in cost, deposit size, hold time by age, and the expected share of an 8%
 *             community pool on that deposit, pro-rata to TVL. No protocol name is special-cased.
 */
(function (root) {
  'use strict';

  var MODEL_VERSION = 'radar-peer-2';
  var K = {
    shrink: 3, multipleMin: 0.03, multipleMax: 1.2, ratioMin: 0.01, ratioMax: 5,
    growthWeight: 0.35, growthFloor: -50, growthCap: 200,
    durabilityFloor: 0.7, durabilityDays: 730, unknownDurability: 0.85,
    reachStep: 0.04, reachMaxChains: 5, familyDiscount: 0.5,
    communityShare: 0.08, farmMonths: 6,
  };

  /** Category -> family, used to borrow peers when a category has few traded tokens. */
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

  /** USD per ordinary transaction on each chain at the snapshot date (estimates; unknown chains 0.25). */
  var GAS = {
    Ethereum: 1.5, Bitcoin: 2, Tron: 1.2, Binance: 0.05, Avalanche: 0.05, Polygon: 0.01, Base: 0.02,
    Arbitrum: 0.03, Optimism: 0.02, Solana: 0.01, Sui: 0.01, Aptos: 0.01, Monad: 0.01, 'Hyperliquid L1': 0.05,
    Berachain: 0.02, Sonic: 0.01, Plasma: 0.01, Stellar: 0.01, Unichain: 0.02, Linea: 0.03, Mantle: 0.02,
    Ink: 0.02, Katana: 0.02, Scroll: 0.03, Starknet: 0.03, Sei: 0.01, Flare: 0.02, Celo: 0.01, Ripple: 0.01,
  };
  var UNKNOWN_GAS = 0.25;

  var SET_ASIDE = ['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX'];
  var VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
  var WRAPPED = /\b(wrapped|staked|staking)\b/i;
  var EXCHANGE = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)/;

  // ------------------------------------------------------------ helpers
  var clamp = function (x, lo, hi) { return Math.min(hi, Math.max(lo, x)); };
  var round = function (x, d) { var p = Math.pow(10, d); return Math.round(x * p) / p; };
  function median(xs) {
    if (xs.length === 0) return null;
    var s = xs.slice().sort(function (a, b) { return a - b; });
    var m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }
  /** $2.75B, $543.6M, $12.3K, $950: locale-free so Node and the browser print the same bytes. */
  function usd(n) {
    var a = Math.abs(n), sign = n < 0 ? '-' : '';
    if (a >= 1e9) return sign + '$' + (a / 1e9).toFixed(2) + 'B';
    if (a >= 1e6) return sign + '$' + (a / 1e6).toFixed(1) + 'M';
    if (a >= 1e4) return sign + '$' + (a / 1e3).toFixed(1) + 'K';
    if (a >= 100) return sign + '$' + String(Math.round(a)).replace(/\B(?=(\d{3})+$)/g, ',');
    return sign + '$' + a.toFixed(2);
  }
  var isPreToken = function (p) { return p.gecko_id === null && p.symbol === null; };
  var firstWord = function (name) { return (name.toLowerCase().match(/[a-z0-9]+/) || [''])[0]; };
  function ageDays(p, asOf) {
    if (!p.listed_at) return null;
    return Math.max(0, Math.round((Date.parse(asOf + 'T00:00:00Z') - Date.parse(p.listed_at + 'T00:00:00Z')) / 864e5));
  }

  /** Why a pre-token protocol is set aside rather than ranked, or null when it is rankable. */
  function setAsideReason(p) {
    if (SET_ASIDE.indexOf(p.category) >= 0) return p.category + ': a product of an asset that already trades';
    if (VERSIONED.test(p.name)) return 'Versioned name: a later version of a protocol already listed';
    if (WRAPPED.test(p.name)) return 'Wrapped or staked product named as such';
    if (EXCHANGE.test(p.name)) return 'Exchange product: the exchange token already trades';
    return null;
  }

  // ------------------------------------------------------------ 2. peer multiples
  /**
   * mcap/TVL of every protocol whose token trades, by category, shrunk toward its family and the
   * global median in log space. Ratios are winsorised to [0.01, 5] so one outlier cannot dominate.
   */
  function peerMultiples(protocols) {
    var priced = protocols.filter(function (p) { return !isPreToken(p) && p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0; });
    var logs = function (ps) { return ps.map(function (p) { return Math.log(clamp(p.mcap_usd / p.tvl_usd, K.ratioMin, K.ratioMax)); }); };
    var globalLog = median(logs(priced));
    var byCat = {}, byFam = {};
    priced.forEach(function (p) {
      var c = p.category || 'Uncategorised', f = familyOf(p.category);
      (byCat[c] = byCat[c] || []).push(p);
      (byFam[f] = byFam[f] || []).push(p);
    });
    var shrunk = function (ps, prior) {
      var n = ps.length;
      return n === 0 ? prior : (n * median(logs(ps)) + K.shrink * prior) / (n + K.shrink);
    };
    var cache = {};
    function multipleFor(category) {
      var c = category || 'Uncategorised';
      if (cache[c]) return cache[c];
      var f = familyOf(category), cat = byCat[c] || [], fam = byFam[f] || [];
      var famLog = shrunk(fam, globalLog);
      var m = clamp(Math.exp(shrunk(cat, famLog)), K.multipleMin, K.multipleMax);
      var peers = cat.concat(fam.filter(function (p) { return cat.indexOf(p) < 0; }))
        .sort(function (a, b) { return b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : 1); })
        .slice(0, 5)
        .map(function (p) { return { slug: p.slug, name: p.name, symbol: p.symbol, tvl_usd: p.tvl_usd, mcap_usd: p.mcap_usd, ratio: round(p.mcap_usd / p.tvl_usd, 3) }; });
      cache[c] = { multiple: round(m, 4), family: f, n_category: cat.length, n_family: fam.length, peers: peers };
      return cache[c];
    }
    return { multipleFor: multipleFor, global: round(Math.exp(globalLog), 4), priced: priced };
  }

  // ------------------------------------------------------------ 3. implied value
  function impliedValue(p, peer, age, familyRisk) {
    var g = p.change_7d === null ? 0 : clamp(p.change_7d, K.growthFloor, K.growthCap);
    var growth = 1 + K.growthWeight * Math.log2(1 + g / 100);
    var durability = age === null ? K.unknownDurability : K.durabilityFloor + (1 - K.durabilityFloor) * Math.min(age, K.durabilityDays) / K.durabilityDays;
    var reach = 1 + K.reachStep * Math.min(p.chains.length - 1, K.reachMaxChains);
    var family = familyRisk ? K.familyDiscount : 1;
    var value = Math.max(1, Math.round(p.tvl_usd * peer.multiple * growth * durability * reach * family));
    return { value: value, factors: { growth: round(growth, 4), durability: round(durability, 4), reach: round(reach, 4), family: family } };
  }

  // ------------------------------------------------------------ 4. farm plan
  var gasOn = function (c) { return GAS[c] === undefined ? UNKNOWN_GAS : GAS[c]; };
  /** The cheapest of the first three chains DefiLlama lists (its main deployments), so gas stays small. */
  function farmChain(chains) {
    var best = chains[0] || 'Ethereum';
    chains.slice(0, 3).forEach(function (c) { if (gasOn(c) < gasOn(best)) best = c; });
    return best;
  }

  /** The family's core action: what to deposit or do, and the weekly action that keeps the wallet active. */
  function playbook(p, fam, chain, dep) {
    var n = p.name, d = usd(dep), cat = p.category || '';
    if (fam === 'curation') return ['Deposit ' + d + ' of USDC into the largest USDC vault ' + n + ' curates on ' + chain + '; read its market list and caps before you sign.', 'Check the vault allocation weekly; move to another ' + n + ' vault if one market takes over half the deposits.'];
    if (fam === 'lending') return ['Supply ' + d + ' of USDC to ' + n + ' on ' + chain + ', then borrow 25% of it in a blue-chip asset so both sides of the book count.', 'Repay and re-borrow about $50 each week so the account shows recurring use; keep loan-to-value under 35%.'];
    if (fam === 'stable') return ['Mint or buy ' + d + ' of ' + n + "'s stablecoin on " + chain + " and park it in the protocol's savings or stability module.", 'Check weekly that the stablecoin trades within 0.5% of $1 on its deepest pool; exit if it holds under $0.98 for a day.'];
    if (fam === 'trading' && /Derivatives|Options|Prediction|Interest Rate/.test(cat)) return ['Deposit ' + usd(Math.round(dep / 2)) + ' of USDC margin on ' + n + ' (' + chain + ') and keep the rest in reserve; never run more than 2x leverage.', 'Trade about $2,000 of notional a week in liquid markets at 2x or less; at about 0.05% fees that is near $1 a week.'];
    if (fam === 'trading') return ['Add ' + d + ' of liquidity to the deepest stable or ETH pair on ' + n + ' (' + chain + '); use a wide range so it stays in range.', 'Swap about $100 through ' + n + ' twice a week and re-centre the LP range when price leaves it.'];
    if (fam === 'yield') return ['Deposit ' + d + " into the largest vault " + n + ' runs on ' + chain + ', with auto-compounding on if it offers it.', 'Check the vault APY and TVL weekly; leave if TVL falls by more than a quarter in a week or the strategy changes.'];
    if (fam === 'staking') return ['Stake ' + d + ' of the base asset through ' + n + ' on ' + chain + ' and choose an operator with a clean slashing record.', 'Check the operator set and any slashing weekly; keep rewards staked so the position grows.'];
    if (fam === 'rwa') return ['Check ' + n + "'s minimum and KYC terms; if you qualify, subscribe " + d + ' on ' + chain + ', or buy its vault token on a DEX if one trades.', 'Read the fund NAV or attestation report each month and confirm redemptions are being honoured on time.'];
    return ['Bridge ' + d + ' to ' + chain + ' and use ' + n + "'s core action (a transfer, swap, bridge or stake) twice with small amounts.", 'Use ' + n + ' twice a week with $20 to $50 so the wallet shows steady, organic use.'];
  }

  function farmPlan(p, fam, age, pool) {
    var chain = farmChain(p.chains);
    var gas = gasOn(chain);
    var dep = gas >= 1 ? 3000 : 1000;
    var bridge = chain === 'Ethereum' ? 3 : gas >= 1 ? 2 : 1;
    var hold = age === null ? 90 : age < 180 ? 120 : age < 540 ? 90 : 60;
    var weeks = Math.ceil(hold / 7);
    var txs = 2 + weeks * 2 + 2 + 1;
    var gasTotal = round(txs * gas, 2);
    var expected = Math.round(pool * dep / p.tvl_usd);
    var cost = round(gasTotal + bridge, 2);
    var why = age === null ? 'DefiLlama gives no listing date, so assume a standard season' : age < 180 ? 'it is ' + age + ' days old, so an early points season is likely still open' : age < 540 ? 'it has run ' + age + ' days with no token, so a season may be mid-way' : 'it has run ' + age + ' days with no token, so loyalty and duration usually weigh most';
    var act = playbook(p, fam, chain, dep);
    var steps = [
      { text: 'Make a fresh wallet for ' + chain + ' that holds only this farm; write the seed down offline and never sign unknown approvals.', cost: '$0', time: '10 min' },
      { text: 'Move ' + usd(dep + Math.ceil(gasTotal) + bridge) + ' to ' + chain + ' through its canonical bridge or a direct exchange withdrawal.', cost: 'about ' + usd(bridge) + ' in fees', time: '15 to 30 min' },
      { text: act[0], cost: usd(dep) + ' of capital plus about ' + usd(gas * 2) + ' of gas', time: '15 min' },
      { text: act[1], cost: 'about ' + usd(gas * 2) + ' of gas a week', time: '10 min a week for ' + weeks + ' weeks' },
      { text: 'Open ' + p.name + "'s own app or docs and confirm a points or rewards program; log your points weekly. No program: keep the deposit only if the base yield alone pays.", cost: '$0', time: '5 min a week' },
      { text: 'Hold for at least ' + hold + ' days: ' + why + '.', cost: usd(dep) + ' of capital at risk', time: hold + ' days' },
      { text: 'Exit if TVL falls more than 25% in a week, contracts change without notice, or costs pass ' + usd(Math.max(5, expected / 4)) + ' (a quarter of the model\'s expected ' + usd(expected) + ' on this deposit).', cost: 'about ' + usd(gas * 2) + ' of gas to withdraw', time: '10 min' },
      { text: 'If a token launches, claim only from the link ' + p.name + ' publishes on its own site and socials, decide beforehand how much to sell, and keep farming only if TVL holds 30 days.', cost: 'about ' + usd(gas) + ' of gas to claim', time: '15 min' },
    ];
    return {
      chain: chain, gas_per_tx_usd: gas, deposit_usd: dep, bridge_usd: bridge, hold_days: hold, transactions: txs,
      gas_usd: gasTotal, cost_usd: cost, expected_usd: expected, net_usd: round(expected - cost, 2),
      steps: steps,
    };
  }

  function riskFlags(p, age, fam, plan) {
    var f = [];
    if (fam.parent) f.push({ id: 'parent', label: 'Parent listed', note: 'Over the floor and passes every visible rule, yet off the watchlist: DefiLlama files it under a parent protocol.' });
    if (fam.sibling) f.push({ id: 'sibling', label: 'Sibling token', note: 'Shares its first word with ' + fam.sibling + ', whose token already trades; value may accrue there.' });
    if (age !== null && age < 120) f.push({ id: 'young', label: 'Under 4 months', note: 'Listed ' + age + ' days ago: contracts and TVL are still new.' });
    if (age === null) f.push({ id: 'undated', label: 'No listing date', note: 'DefiLlama reports no listing date; durability uses the midpoint.' });
    if (p.change_7d !== null && p.change_7d <= -15) f.push({ id: 'outflow', label: 'Outflows', note: 'TVL fell ' + Math.abs(p.change_7d).toFixed(1) + '% in seven days.' });
    if (p.change_7d !== null && p.change_7d >= 50) f.push({ id: 'surge', label: 'TVL surge', note: 'TVL rose ' + p.change_7d.toFixed(0) + '% in seven days; it may be a single depositor.' });
    if (plan.chain === 'Ethereum') f.push({ id: 'gas', label: 'Mainnet gas', note: 'Runs only on Ethereum: gas makes small deposits uneconomic, so the plan sizes up.' });
    return f;
  }

  // ------------------------------------------------------------ 1-4. the radar
  function buildRadar(snapshot) {
    var asOf = snapshot.as_of, floor = snapshot.floor_usd;
    var watch = {};
    snapshot.watchlist.forEach(function (s) { watch[s] = true; });
    var peers = peerMultiples(snapshot.protocols);
    var liveByWord = {};
    snapshot.protocols.forEach(function (p) {
      var w = firstWord(p.name);
      if (!isPreToken(p) && w.length >= 4 && !liveByWord[w]) liveByWord[w] = p.name;
    });

    var ranked = [], aside = [];
    snapshot.protocols.forEach(function (p) {
      if (!isPreToken(p)) return;
      var reason = setAsideReason(p);
      if (reason !== null) { aside.push({ slug: p.slug, name: p.name, category: p.category, tvl_usd: p.tvl_usd, reason: reason }); return; }
      var age = ageDays(p, asOf);
      var peer = peers.multipleFor(p.category);
      var fam = { sibling: liveByWord[firstWord(p.name)] || null, parent: p.tvl_usd >= floor && !watch[p.slug] };
      var iv = impliedValue(p, peer, age, Boolean(fam.sibling || fam.parent));
      var pool = Math.round(iv.value * K.communityShare);
      var plan = farmPlan(p, peer.family, age, pool);
      ranked.push({
        slug: p.slug, name: p.name, category: p.category, family: peer.family, chains: p.chains,
        tvl_usd: p.tvl_usd, change_7d: p.change_7d, listed_at: p.listed_at, age_days: age,
        watchlist: Boolean(watch[p.slug]), tier: watch[p.slug] ? 'watchlist' : p.tvl_usd >= floor ? 'over-floor' : 'early',
        peer_multiple: peer.multiple, peer_n: peer.n_category, factors: iv.factors,
        implied_value_usd: iv.value, airdrop_pool_usd: pool,
        per_1k_usd: round(pool * 1000 / p.tvl_usd, 2),
        apr_equiv_pct: round(pool / p.tvl_usd * (12 / K.farmMonths) * 100, 2),
        farm: plan, flags: riskFlags(p, age, fam, plan),
        farm_steps: plan.steps.map(function (s) { return s.text + ' Cost: ' + s.cost + '. Time: ' + s.time + '.'; }),
      });
    });
    ranked.sort(function (a, b) { return b.implied_value_usd - a.implied_value_usd || b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : 1); });
    ranked.forEach(function (r, i) { r.rank = i + 1; });
    aside.sort(function (a, b) { return b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : 1); });

    var live = peers.priced.map(function (p) {
      return { slug: p.slug, name: p.name, symbol: p.symbol, category: p.category, tvl_usd: p.tvl_usd, mcap_usd: p.mcap_usd, ratio: round(p.mcap_usd / p.tvl_usd, 3), model_multiple: peers.multipleFor(p.category).multiple };
    }).sort(function (a, b) { return b.mcap_usd - a.mcap_usd || (a.slug < b.slug ? -1 : 1); });

    var categories = {};
    ranked.forEach(function (r) { var c = r.category || 'Uncategorised'; if (!categories[c]) categories[c] = peers.multipleFor(r.category); });
    var total = ranked.reduce(function (s, r) { return s + r.implied_value_usd; }, 0);
    return {
      model: MODEL_VERSION, constants: K, as_of: asOf, source: snapshot.source, floor_usd: floor,
      stats: {
        protocols: snapshot.protocols.length, watchlist: snapshot.watchlist.length,
        watchlist_covered: ranked.filter(function (r) { return r.watchlist; }).length,
        ranked: ranked.length, early: ranked.filter(function (r) { return r.tier === 'early'; }).length,
        set_aside: aside.length, live_tokens: snapshot.protocols.length - ranked.length - aside.length,
        priced_peers: live.length, global_multiple: peers.global, total_implied_usd: total,
      },
      board: ranked, aside: aside, live: live, categories: categories,
    };
  }

  var api = { MODEL_VERSION: MODEL_VERSION, CONSTANTS: K, GAS: GAS, familyOf: familyOf, usd: usd, peerMultiples: peerMultiples, impliedValue: impliedValue, farmPlan: farmPlan, buildRadar: buildRadar };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.RadarModel = api;
})(typeof self !== 'undefined' ? self : this);
