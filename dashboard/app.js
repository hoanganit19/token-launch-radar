/*
 * Launch Radar page: runs RadarModel.buildRadar() on window.RADAR_SNAPSHOT (data.js) and checks the result
 * against window.RADAR_FINGERPRINT, which main.ts computed for board.json. Views: Board, Model check, Live
 * tokens, Set aside. State lives in the URL hash, e.g. #verdict=Farm or #p=<slug>.
 */
(function () {
  'use strict';
  var M = window.RadarModel, R = M.buildRadar(window.RADAR_SNAPSHOT), usd = M.usd, K = R.constants;
  var BY = {};
  R.board.forEach(function (r) { BY[r.slug] = r; });
  var FAM = {
    curation: 'Vault curators', lending: 'Lending', stable: 'Stablecoins and CDPs', trading: 'DEX and derivatives', yield: 'Yield',
    staking: 'Staking', rwa: 'Real-world assets', infra: 'Chains and infra', other: 'Other',
  };
  var VERDICT = { Farm: '#3ee0a1', Marginal: '#f7b955', Skip: '#ff7a7a' };
  var DEF = { tab: 'board', q: '', fam: '', chain: '', tier: 'all', min: '0', verdict: '', grow: '', young: '', clean: '', sort: 'rank', dir: 'asc', p: '' };
  var S = readHash();

  // ------------------------------------------------------------ helpers
  var $ = function (id) { return document.getElementById(id); };
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function pct(x) { if (x === null) return '<span class="flat">n/a</span>'; var c = x > 0.05 ? 'up' : x < -0.05 ? 'down' : 'flat'; return '<span class="' + c + '">' + (x > 0 ? '+' : '') + x.toFixed(1) + '%</span>'; }
  var age = function (d) { return d === null ? 'n/a' : d >= 365 ? (d / 365).toFixed(1) + 'y' : d + 'd'; };
  var odds = function (o) { return Math.round(o * 100) + '%'; };
  var famName = function (f) { return FAM[f] || FAM.other; };
  var chip = function (v) { return '<span class="verdict v-' + v.toLowerCase() + '">' + v + '</span>'; };
  var x = function (n) { return '×' + n.toFixed(2); };

  function readHash() {
    var s = Object.assign({}, DEF);
    location.hash.slice(1).split('&').forEach(function (kv) {
      var i = kv.indexOf('='), k = decodeURIComponent(kv.slice(0, i));
      if (i > 0 && k in s) s[k] = decodeURIComponent(kv.slice(i + 1));
    });
    return s;
  }
  function writeHash() {
    var parts = Object.keys(DEF).filter(function (k) { return S[k] !== DEF[k]; }).map(function (k) { return k + '=' + encodeURIComponent(S[k]); });
    history.replaceState(null, '', parts.length ? '#' + parts.join('&') : location.pathname + location.search);
  }
  function set(patch) { Object.assign(S, patch); writeHash(); render(); }
  function table(head, rows, cls) {
    return '<div class="table ' + (cls || '') + '"><table><thead><tr>' + head.map(function (h) { return '<th' + (h[1] ? ' class="n"' : '') + '>' + h[0] + '</th>'; }).join('') + '</tr></thead><tbody>' + rows.join('') + '</tbody></table></div>';
  }
  var td = function (v, n) { return '<td' + (n ? ' class="n"' : '') + '>' + v + '</td>'; };

  // ------------------------------------------------------------ integrity: what the page checks itself
  function integrity() {
    var b = R.board, st = R.stats;
    var lanes = st.ranked + st.set_aside + st.priced + st.traded_unpriced;
    var ordered = b.every(function (r, i) { return r.rank === i + 1 && (i === 0 || r.implied_value_usd <= b[i - 1].implied_value_usd); });
    var steps = b.every(function (r) { return r.farm_steps.length >= 3 && r.farm_steps.length <= 12 && r.farm_steps.every(function (s) { return s.length >= 20 && s.length <= 600; }); });
    var fp = window.RADAR_FINGERPRINT;
    return [
      [lanes === st.protocols, lanes + '/' + st.protocols + ' protocols in a lane'],
      [st.watchlist_covered === st.watchlist, st.watchlist_covered + '/' + st.watchlist + ' watchlist ranked'],
      [ordered, 'Ranks 1–' + b.length + ', value never rises'],
      [steps, b[0].farm_steps.length + ' costed steps on every row'],
      [fp === R.fingerprint, 'Fingerprint ' + R.fingerprint + (fp === R.fingerprint ? ' = board.json' : ' differs from board.json')],
    ];
  }

  // ------------------------------------------------------------ header, intro, odds map
  function renderTop() {
    var st = R.stats, f = R.fit;
    $('meta').innerHTML = ['Snapshot <b>' + esc(R.as_of) + '</b>', 'DefiLlama, <b>' + st.protocols + '</b> protocols', 'Model <b>' + esc(R.model) + '</b>']
      .map(function (h) { return '<span class="chip">' + h + '</span>'; }).join('');
    $('intro').innerHTML =
      '<h1><em>' + st.ranked + '</em> protocols with no token yet, ranked by launch value</h1>' +
      '<p>Value is fitted on the <b>' + f.training + '</b> traded tokens in this snapshot: market cap grows as TVL<sup>' + f.weights[1].toFixed(2) + '</sup>, missing a held-out token by ' + x(f.loo_miss) + ' against ' + x(f.tests.flat.a_to_b) +
      ' for a flat 0.25× TVL. Seven-day growth and time with no token adjust it as bounded priors, and time with no token also sets the launch odds. A model, not a forecast or advice.</p>' +
      '<div class="kpis">' + kpi(st.watchlist_covered + '/' + st.watchlist, 'Watchlist covered', 1) + kpi(st.ranked, 'Pre-token ranked') +
      kpi(x(f.loo_miss), 'Held-out miss (flat: ' + x(f.tests.flat.a_to_b) + ')') + kpi(st.farm, 'Farm verdicts at $' + K.farmPerHour + '+/h') + kpi(usd(st.total_implied_usd), 'Implied value, all rows') + '</div>';
    $('checks').innerHTML = integrity().map(function (c) { return '<span class="check ' + (c[0] ? 'ok' : 'bad') + '">' + (c[0] ? '✓ ' : '✗ ') + esc(c[1]) + '</span>'; }).join('');
  }
  function kpi(v, l, ok) { return '<div class="kpi"><div class="v' + (ok ? ' ok' : '') + '">' + v + '</div><div class="l">' + l + '</div></div>'; }

  /** Implied value (x, log) against 12-month launch odds (y), coloured by farm verdict; filtered rows lit. */
  function renderMap(shown) {
    var W = 520, H = 176, L = 34, B = 18, T = 8, Rt = 24;
    var vals = R.board.map(function (r) { return r.implied_value_usd; });
    var x0 = Math.floor(Math.log10(Math.min.apply(null, vals))), x1 = Math.ceil(Math.log10(Math.max.apply(null, vals)));
    var y1 = Math.ceil(Math.max.apply(null, R.board.map(function (r) { return r.odds_12m; })) * 10) / 10;
    var X = function (v) { return L + (Math.log10(v) - x0) / (x1 - x0) * (W - L - Rt); };
    var Y = function (o) { return H - B - o / y1 * (H - B - T); };
    var lit = {}, g = '';
    shown.forEach(function (r) { lit[r.slug] = 1; });
    for (var e = x0; e <= x1; e++) g += '<line class="grid" x1="' + X(Math.pow(10, e)) + '" x2="' + X(Math.pow(10, e)) + '" y1="' + T + '" y2="' + (H - B) + '"/><text x="' + X(Math.pow(10, e)) + '" y="' + (H - 4) + '" text-anchor="middle">' + usd(Math.pow(10, e)).replace(/\.0+(?=[KMB])/, '') + '</text>';
    for (var o = 0; o <= y1 + 1e-9; o += 0.1) g += '<line class="grid" x1="' + L + '" x2="' + (W - Rt) + '" y1="' + Y(o) + '" y2="' + Y(o) + '"/><text x="' + (L - 4) + '" y="' + (Y(o) + 3) + '" text-anchor="end">' + Math.round(o * 100) + '%</text>';
    var dots = R.board.slice().reverse().map(function (r) {
      var on = lit[r.slug];
      return '<circle data-slug="' + esc(r.slug) + '" cx="' + X(r.implied_value_usd).toFixed(1) + '" cy="' + Y(r.odds_12m).toFixed(1) + '" r="' + (on ? 3.6 : 2.3) + '" fill="' + VERDICT[r.farm.verdict] + '" fill-opacity="' + (on ? 0.9 : 0.14) + '"><title>' + esc(r.name) + ': ' + usd(r.implied_value_usd) + ', ' + odds(r.odds_12m) + '</title></circle>';
    }).join('');
    var used = [], labels = shown.slice(0, 3).map(function (r) {
      var y = Y(r.odds_12m) - 6;
      while (used.some(function (u) { return Math.abs(u - y) < 12; })) y -= 12;
      used.push(y);
      return '<text class="lbl" x="' + (X(r.implied_value_usd) - 4) + '" y="' + y.toFixed(1) + '" text-anchor="end">' + esc(r.name) + '</text>';
    }).join('');
    $('map').innerHTML = '<figcaption><span><b>Odds map</b> implied value (x, log) by 12-month launch odds (y)</span><span>' + shown.length + ' lit</span></figcaption>' +
      '<svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Implied value against launch odds">' + g + dots + labels + '</svg>' +
      '<div class="legend">' + Object.keys(VERDICT).map(function (v) { return '<span><i style="background:' + VERDICT[v] + '"></i>' + v + '</span>'; }).join('') + '<span>Odds from peers a year older</span></div>';
  }

  function renderTabs() {
    var tabs = [['board', 'Board', R.board.length], ['model', 'Model check', null], ['live', 'Live tokens', R.live.length], ['aside', 'Set aside', R.aside.length]];
    $('tabs').innerHTML = tabs.map(function (t) {
      return '<button class="tab" role="tab" data-tab="' + t[0] + '" aria-selected="' + (S.tab === t[0]) + '">' + t[1] + (t[2] === null ? '' : '<span class="count">' + t[2] + '</span>') + '</button>';
    }).join('');
  }

  // ------------------------------------------------------------ board
  function filtered() {
    var q = S.q.trim().toLowerCase(), min = Number(S.min) || 0;
    return R.board.filter(function (r) {
      return (!q || (r.name + ' ' + (r.category || '') + ' ' + r.chains.join(' ')).toLowerCase().indexOf(q) >= 0) &&
        (!S.fam || r.family === S.fam) && (!S.chain || r.chains.indexOf(S.chain) >= 0) && (S.tier === 'all' || r.tier === S.tier) &&
        r.tvl_usd >= min && (!S.verdict || r.farm.verdict === S.verdict) && (!S.grow || r.change_7d > 0) &&
        (!S.young || (r.age_days !== null && r.age_days < 365)) && (!S.clean || r.flags.length === 0);
    });
  }
  function sorted(rows) {
    var k = S.sort, d = S.dir === 'desc' ? -1 : 1;
    var key = function (r) { return k === 'name' ? r.name.toLowerCase() : k === 'verdict' ? r.farm.net_per_hour_usd : k === 'flags' ? r.flags.length : r[k]; };
    return rows.slice().sort(function (a, b) {
      var p = key(a), q = key(b);
      if (p === null) return 1;
      if (q === null) return -1;
      return (p < q ? -1 : p > q ? 1 : 0) * d || a.rank - b.rank;
    });
  }
  var COLS = [['rank', '#', 1], ['name', 'Protocol', 0], ['tvl_usd', 'TVL', 1], ['change_7d', '7d', 1], ['age_days', 'No token for', 1],
    ['implied_value_usd', 'Implied value', 1], ['odds_12m', 'Odds 12m', 1], ['ev_1k_usd', 'EV / $1k', 1], ['verdict', 'Farm verdict', 0], ['flags', 'Flags', 0]];
  function filterBar(count) {
    var chains = {}, fams = {};
    R.board.forEach(function (r) { fams[r.family] = (fams[r.family] || 0) + 1; r.chains.forEach(function (c) { chains[c] = (chains[c] || 0) + 1; }); });
    var opt = function (v, label, cur) { return '<option value="' + esc(v) + '"' + (v === cur ? ' selected' : '') + '>' + esc(label) + '</option>'; };
    var sel = function (id, label, opts) { return '<label class="field"><span>' + label + '</span><select id="' + id + '">' + opts.map(function (o) { return opt(o[0], o[1], S[id]); }).join('') + '</select></label>'; };
    var tog = function (k, label) { return '<button class="toggle" data-toggle="' + k + '" aria-pressed="' + Boolean(S[k]) + '">' + label + '</button>'; };
    return '<div class="filters">' +
      '<label class="field"><span>Search</span><input type="search" id="q" placeholder="Protocol or chain" value="' + esc(S.q) + '"></label>' +
      sel('fam', 'Family', [['', 'All families']].concat(Object.keys(FAM).filter(function (f) { return fams[f]; }).map(function (f) { return [f, famName(f) + ' (' + fams[f] + ')']; }))) +
      sel('chain', 'Chain', [['', 'All chains']].concat(Object.keys(chains).filter(function (c) { return chains[c] >= 3; }).sort(function (a, b) { return chains[b] - chains[a] || (a < b ? -1 : 1); }).map(function (c) { return [c, c + ' (' + chains[c] + ')']; }))) +
      sel('min', 'Min TVL', [['0', 'Any'], ['10000000', '$10M+'], ['50000000', '$50M+'], ['100000000', '$100M+']]) +
      sel('verdict', 'Verdict', [['', 'Any verdict'], ['Farm', 'Farm'], ['Marginal', 'Marginal'], ['Skip', 'Skip']]) +
      '<div class="field"><span>Tier</span><div class="seg">' + [['all', 'All'], ['watchlist', 'Watchlist'], ['over-floor', 'Over floor'], ['early', 'Early']].map(function (t) { return '<button data-tier="' + t[0] + '" aria-pressed="' + (S.tier === t[0]) + '">' + t[1] + '</button>'; }).join('') + '</div></div>' +
      '<div class="field"><span>Signals</span><div class="row">' + tog('grow', 'Growing') + tog('young', '< 1 year') + tog('clean', 'No flags') + '</div></div>' +
      '<div class="result"><b>' + count + '</b> of ' + R.board.length + ' shown<br><button class="linkish" id="reset">Reset filters</button></div></div>';
  }
  function boardRow(r, maxV) {
    var w = Math.max(2, Math.sqrt(r.implied_value_usd / maxV) * 100);
    var flags = r.flags.length ? r.flags.map(function (f) { return '<span class="flag' + (/outflow|parent|sibling/.test(f.id) ? ' red' : '') + '" title="' + esc(f.note) + '">' + esc(f.label) + '</span>'; }).join('') : '<span class="flag none">none</span>';
    return '<tr tabindex="0" data-slug="' + esc(r.slug) + '"' + (S.p === r.slug ? ' class="sel"' : '') + '>' +
      '<td class="rank">' + r.rank + '</td>' +
      '<td><div class="pname">' + esc(r.name) + '<span class="tier ' + r.tier + '">' + r.tier.replace('-', ' ') + '</span></div><div class="psub">' + esc(r.category || 'Uncategorised') + ' · ' + esc(r.chains.slice(0, 2).join(', ')) + (r.chains.length > 2 ? ' +' + (r.chains.length - 2) : '') + '</div></td>' +
      td(usd(r.tvl_usd), 1) + td(pct(r.change_7d), 1) + td(age(r.age_days), 1) +
      '<td class="n"><div class="vbar"><div class="track"><div class="fill" style="width:' + w.toFixed(1) + '%"></div></div><b>' + usd(r.implied_value_usd) + '</b></div></td>' +
      td(odds(r.odds_12m), 1) + td(usd(r.ev_1k_usd), 1) +
      '<td><div class="plan">' + chip(r.farm.verdict) + ' <b>' + usd(r.farm.net_per_hour_usd) + '/h</b><br>' + esc(r.farm.chain) + ' · ' + usd(r.farm.deposit_usd) + ' · ' + r.farm.hours + 'h</div></td>' +
      '<td><div class="flags">' + flags + '</div></td></tr>';
  }
  function renderBoard() {
    var rows = sorted(filtered()), maxV = R.board[0].implied_value_usd;
    var head = COLS.map(function (c) {
      var s = S.sort === c[0] ? ' aria-sort="' + (S.dir === 'asc' ? 'ascending' : 'descending') + '"' : '';
      return '<th' + (c[2] ? ' class="n"' : '') + s + '><button data-sort="' + c[0] + '">' + c[1] + '</button></th>';
    }).join('');
    $('panel').innerHTML = filterBar(rows.length) + '<div class="table"><table id="rows"><thead><tr>' + head + '</tr></thead><tbody>' +
      (rows.length ? rows.map(function (r) { return boardRow(r, maxV); }).join('') : '<tr><td colspan="10" class="empty">No protocol matches these filters.</td></tr>') + '</tbody></table></div>';
    renderMap(rows);
  }

  // ------------------------------------------------------------ model check, live tokens, set aside
  function renderModel() {
    var f = R.fit, t = f.tests, st = R.stats;
    var testRows = [['log TVL only (base)', t.base.a_to_b, t.base.b_to_a, 'base']].concat(t.terms.map(function (r) { return ['+ ' + r.term + (r.term === 'noise' ? ' (control)' : ''), r.a_to_b, r.b_to_a, r.kept ? 'kept' : 'dropped']; }))
      .concat([['× momentum, durability priors', t.priors.a_to_b, t.priors.b_to_a, 'prior'], ['flat 0.25× TVL (starter)', t.flat.a_to_b, t.flat.b_to_a, 'reference']]).map(function (r) {
        return '<tr><td>' + r[0] + '</td>' + td(x(r[1]), 1) + td(x(r[2]), 1) + '<td><span class="tag ' + r[3] + '">' + r[3] + '</span></td></tr>';
      });
    var oddsRows = R.odds.map(function (b) {
      return '<tr><td>' + b.from + (b.to ? '–' + b.to : '+') + ' days</td>' + td(b.n, 1) + td(b.with_token, 1) + td(b.share === null ? 'n/a' : odds(b.share), 1) + '</tr>';
    });
    $('panel').innerHTML = '<div class="method">' +
      card('Held-out tests of the value terms', '<p><code>testTerms()</code> splits the ' + f.training + ' traded tokens into two folds, fits on one and scores the other (typical miss = e<sup>median |log error|</sup>). A term stays only if it beats log TVL alone in both directions. Leave-one-out miss of the final fit: <b>' + x(f.loo_miss) + '</b>.</p>' +
        table([['Model'], ['Fold A→B', 1], ['Fold B→A', 1], ['Result']], testRows, 'mini')) +
      card('The fitted value', '<p><code>fitModel()</code>: log(mcap) = ' + f.weights[0].toFixed(3) + ' + ' + f.weights[1].toFixed(3) + ' × log(TVL). Doubling TVL raises value by ' + Math.round((Math.pow(2, f.weights[1]) - 1) * 100) + '%, so small protocols carry higher multiples: ' +
        usd(Math.exp(f.weights[0]) * Math.pow(1e7, f.weights[1])) + ' at $10M of TVL, ' + usd(Math.exp(f.weights[0]) * Math.pow(1e9, f.weights[1])) + ' at $1B. The family rule then halves a row whose value a traded sibling or a DefiLlama parent may already hold (' + R.board.filter(function (r) { return r.family_factor < 1; }).length + ' rows).</p>' +
        '<p>Fitted, growth would lower value; the noise control fails, as it should. No traded token can show time with no token, so it and growth enter as bounded priors (momentum 1 + ' + K.momentumWeight + ' log2(1 + 7d), durability ' + K.durabilityFloor + ' to 1 over ' + K.durabilityDays + ' days), priced on the same folds above.</p>') +
      card('Launch odds from the peers\' record', '<p><code>launchOdds()</code> takes the share of protocols carrying a token at each age, made non-decreasing (pool-adjacent-violators). Odds = (share a year older − share now) / (1 − share now), between ' + odds(K.oddsFloor) + ' and ' + odds(K.oddsCeil) + '. Protocols past three years with no token rarely launch one.</p>' +
        table([['Age'], ['Protocols', 1], ['With token', 1], ['Share (isotonic)', 1]], oddsRows, 'mini')) +
      card('Lanes and verdicts', '<p>' + st.protocols + ' protocols: ' + st.ranked + ' ranked, ' + st.set_aside + ' set aside, ' + st.priced + ' traded with a market cap (training), ' + st.traded_unpriced + ' traded without one.</p>' +
        '<p><code>farmPlan()</code> farms the cheapest main chain with $2,500 ($5,000 where gas is $1+). EV = odds × the deposit\'s share of an ' + K.communityShare * 100 + '% community pool. Farm at $' + K.farmPerHour + '+ net an hour, Marginal when positive, else Skip. Not advice.</p>') +
      '</div>';
    renderMap(filtered());
  }
  function card(h, body) { return '<div class="card"><h3>' + h + '</h3>' + body + '</div>'; }
  function renderLive() {
    var q = S.q.trim().toLowerCase();
    var rows = R.live.filter(function (p) { return !q || (p.name + ' ' + p.symbol + ' ' + p.category).toLowerCase().indexOf(q) >= 0; });
    $('panel').innerHTML = '<div class="filters"><label class="field"><span>Search</span><input type="search" id="q" value="' + esc(S.q) + '" placeholder="Name, ticker or category"></label>' +
      '<div class="result">Tokens that already trade, never ranked. Priced ones train the fit; each shows the fit\'s estimate made without it.</div></div>' +
      table([['Token'], ['Category'], ['TVL', 1], ['Market cap', 1], ['Held-out estimate', 1], ['Miss', 1]], rows.map(function (p) {
        return '<tr><td><span class="pname">' + esc(p.name) + '</span> <span class="psub mono">' + esc(p.symbol || '') + '</span></td><td class="psub">' + esc(p.category || 'Uncategorised') + '</td>' + td(usd(p.tvl_usd), 1) +
          td(p.mcap_usd ? usd(p.mcap_usd) : '<span class="flat">none</span>', 1) + td(p.held_out_usd ? usd(p.held_out_usd) : '', 1) + td(p.miss ? x(p.miss) : '', 1) + '</tr>';
      }));
    renderMap(filtered());
  }
  function renderAside() {
    $('panel').innerHTML = '<div class="filters"><div class="result left">No token on record, but a product of an asset that already trades.</div></div>' +
      table([['Protocol'], ['Category'], ['TVL', 1], ['Why it is not ranked']], R.aside.map(function (p) {
        return '<tr><td class="pname">' + esc(p.name) + '</td><td class="psub">' + esc(p.category || 'Uncategorised') + '</td>' + td(usd(p.tvl_usd), 1) + '<td class="psub">' + esc(p.reason) + '</td></tr>';
      }));
    renderMap(filtered());
  }

  // ------------------------------------------------------------ detail drawer
  function nearestPeers(r) {
    var lt = Math.log(r.tvl_usd);
    return R.live.filter(function (p) { return p.held_out_usd !== null && p.family === r.family; })
      .sort(function (a, b) { return Math.abs(Math.log(a.tvl_usd) - lt) - Math.abs(Math.log(b.tvl_usd) - lt) || (a.slug < b.slug ? -1 : 1); }).slice(0, 4);
  }
  function renderDrawer() {
    var r = BY[S.p], d = $('drawer'), scrim = $('scrim');
    if (!r) { d.hidden = true; scrim.hidden = true; return; }
    var f = R.fit, fp = r.farm, a = r.age_days;
    var wf = [
      ['', 'TVL', 'DefiLlama, ' + R.as_of, usd(r.tvl_usd)],
      ['→', 'Fitted base', 'e<sup>' + f.weights[0].toFixed(2) + '</sup> × TVL<sup>' + f.weights[1].toFixed(2) + '</sup>, from ' + f.training + ' traded tokens', usd(r.fair_value_usd)],
      ['×', 'Momentum', 'Seven-day TVL ' + (r.change_7d === null ? 'not reported' : (r.change_7d > 0 ? '+' : '') + r.change_7d.toFixed(1) + '%'), r.momentum.toFixed(3)],
      ['×', 'Durability', a === null ? 'No listing date: midpoint' : a + ' days with no token', r.durability.toFixed(3)],
      ['×', 'Family rule', r.family_factor < 1 ? esc(r.flags.filter(function (g) { return /parent|sibling/.test(g.id); }).map(function (g) { return g.note; }).join(' ')) : 'No traded sibling or parent in the snapshot', r.family_factor.toFixed(2)],
    ];
    var peers = nearestPeers(r);
    d.innerHTML = '<div class="d-head"><div><div class="d-kicker">Rank ' + r.rank + ' of ' + R.board.length + ' · ' + esc(famName(r.family)) + '</div><h2 id="d-title">' + esc(r.name) + '<span class="tier ' + r.tier + '">' + r.tier.replace('-', ' ') + '</span></h2>' +
      '<div class="psub">' + esc(r.category || 'Uncategorised') + ' on ' + esc(r.chains.join(', ')) + '</div></div><button class="close" id="close">Close</button></div>' +
      '<div class="d-stats"><div><b class="hi">' + usd(r.implied_value_usd) + '</b><span>Implied value (' + x(r.value_to_tvl).replace('×', '') + '× TVL)</span></div><div><b>' + odds(r.odds_12m) + '</b><span>Odds of a token in 12 months</span></div>' +
      '<div><b>' + usd(r.airdrop_pool_usd) + '</b><span>' + K.communityShare * 100 + '% community pool</span></div><div><b>' + chip(fp.verdict) + '</b><span>' + usd(fp.net_per_hour_usd) + ' net an hour</span></div></div>' +
      '<h3>How the value is built</h3><table class="wf">' + wf.map(function (w) { return '<tr><td>' + w[0] + '</td><td>' + w[1] + '</td><td class="why">' + w[2] + '</td><td class="n">' + w[3] + '</td></tr>'; }).join('') +
      '<tr class="total"><td>=</td><td>Implied value</td><td class="why">The same number board.json carries</td><td class="n">' + usd(r.implied_value_usd) + '</td></tr></table>' +
      '<p class="note">Fitted terms dropped on held-out folds: ' + f.tests.terms.filter(function (t) { return !t.kept; }).map(function (t) { return t.term; }).join(', ') + '. Priors cost ' + x(f.tests.priors.a_to_b) + ' / ' + x(f.tests.priors.b_to_a) + ' vs ' + x(f.tests.base.a_to_b) + ' / ' + x(f.tests.base.b_to_a) + '.</p>' +
      '<h3>Launch odds</h3><p class="psub">' + (a === null ? 'No listing date: the median age is used.' : 'Tracked ' + a + ' days with no token. Peers at this age carry a token ' + odds(r.peer_share_now) + ' of the time; a year older, ' + odds(r.peer_share_next) + '.') +
      ' So the odds it launches within 12 months are <b>' + odds(r.odds_12m) + '</b>. Seven-day TVL change: ' + pct(r.change_7d) + '.</p>' +
      '<h3>Farm plan on ' + esc(fp.chain) + '</h3><div class="econ">' + [[usd(fp.deposit_usd), 'Deposit'], [usd(fp.cost_usd), 'All-in cost, ' + fp.transactions + ' tx + bridge'], [fp.hours + ' h', 'Your time over ' + fp.hold_days + ' days'],
        [usd(fp.share_usd), 'Pool share if it launches'], [usd(fp.expected_usd), 'Expected, after odds'], ['<span class="' + (fp.net_usd >= 0 ? 'up' : 'down') + '">' + usd(fp.net_usd) + '</span>', 'Net after costs']].map(function (e) { return '<div><b>' + e[0] + '</b><span>' + e[1] + '</span></div>'; }).join('') + '</div>' +
      '<ol class="steps">' + fp.steps.map(function (s) { return '<li>' + esc(s.text) + '<div class="cost"><span>Cost: ' + esc(s.cost) + '</span><span>Time: ' + esc(s.time) + '</span></div></li>'; }).join('') + '</ol>' +
      (r.flags.length ? '<h3>Flags</h3><ul class="plain">' + r.flags.map(function (g) { return '<li><b>' + esc(g.label) + ':</b> <span class="psub">' + esc(g.note) + '</span></li>'; }).join('') + '</ul>' : '') +
      '<h3>Model check on the nearest traded peers</h3>' + table([['Token'], ['TVL', 1], ['Market cap', 1], ['Held-out estimate', 1], ['Miss', 1]], peers.map(function (p) {
        return '<tr><td>' + esc(p.name) + ' <span class="psub mono">' + esc(p.symbol || '') + '</span></td>' + td(usd(p.tvl_usd), 1) + td(usd(p.mcap_usd), 1) + td(usd(p.held_out_usd), 1) + td(x(p.miss), 1) + '</tr>';
      }), 'mini') + '<p class="note">An estimate from the snapshot alone, not a price or a promise that a token will launch.</p>';
    d.hidden = false; scrim.hidden = false;
  }
  // ------------------------------------------------------------ render and events
  function render() {
    renderTabs();
    ({ model: renderModel, live: renderLive, aside: renderAside }[S.tab] || renderBoard)();
    renderDrawer();
  }
  document.addEventListener('click', function (e) {
    var t = e.target.closest('[data-tab],[data-sort],[data-tier],[data-toggle],[data-slug],#reset,#close,#scrim');
    if (!t) return;
    var ds = t.dataset, p = {};
    if (ds.tab) set({ tab: ds.tab });
    else if (ds.sort) set({ sort: ds.sort, dir: S.sort === ds.sort ? (S.dir === 'asc' ? 'desc' : 'asc') : (/rank|name/.test(ds.sort) ? 'asc' : 'desc') });
    else if (ds.tier) set({ tier: ds.tier });
    else if (ds.toggle) { p[ds.toggle] = S[ds.toggle] ? '' : '1'; set(p); }
    else if (ds.slug) set({ p: ds.slug });
    else if (t.id === 'reset') set({ q: '', fam: '', chain: '', tier: 'all', min: '0', verdict: '', grow: '', young: '', clean: '' });
    else set({ p: '' });
  });
  document.addEventListener('change', function (e) { if (/^(fam|chain|min|verdict)$/.test(e.target.id)) { var p = {}; p[e.target.id] = e.target.value; set(p); } });
  document.addEventListener('input', function (e) {
    if (e.target.id !== 'q') return;
    S.q = e.target.value; writeHash(); render();
    var q = $('q'); q.focus(); q.setSelectionRange(q.value.length, q.value.length);
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && S.p) set({ p: '' });
    if (e.key === 'Enter' && e.target.dataset && e.target.dataset.slug) set({ p: e.target.dataset.slug });
  });
  window.addEventListener('hashchange', function () { S = readHash(); render(); });
  renderTop();
  render();
})();
