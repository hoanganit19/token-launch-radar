/*
 * Launch Radar page. Runs RadarModel.buildRadar() (model.js) on window.RADAR_SNAPSHOT (data.js, the
 * sealed snapshot main.ts copies beside the page), so the board on screen is the board in board.json.
 * Views: Board (sortable, filterable, a value map and a detail drawer per protocol), Live tokens (the
 * traded peers that price the model), Set aside (wrapped, staked, bridged and CEX products) and Method.
 * All view state lives in the URL hash, e.g. #fam=trading&grow=1 or #p=<slug>, so any view can be linked.
 */
(function () {
  'use strict';
  var M = window.RadarModel;
  var R = M.buildRadar(window.RADAR_SNAPSHOT);
  var usd = M.usd;
  var BY_SLUG = {};
  R.board.forEach(function (r) { BY_SLUG[r.slug] = r; });

  var FAMILIES = {
    curation: ['Vault curators', '#6aa8ff'], lending: ['Lending', '#3ee0a1'], stable: ['Stablecoins and CDPs', '#f7b955'],
    trading: ['DEX and derivatives', '#ff7a7a'], yield: ['Yield', '#b59cff'], staking: ['Staking', '#ff9ad5'],
    rwa: ['Real-world assets', '#4fd1c5'], infra: ['Chains and infra', '#9fb3c8'], other: ['Other', '#6b7a8c'],
  };
  var DEFAULTS = { tab: 'board', q: '', fam: '', chain: '', tier: 'all', min: '0', grow: '', young: '', clean: '', sort: 'rank', dir: 'asc', p: '' };
  var S = readHash();

  // ------------------------------------------------------------ small helpers
  var $ = function (id) { return document.getElementById(id); };
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function pct(x) { if (x === null) return '<span class="flat">n/a</span>'; var c = x > 0.05 ? 'up' : x < -0.05 ? 'down' : 'flat'; return '<span class="' + c + '">' + (x > 0 ? '+' : '') + x.toFixed(1) + '%</span>'; }
  function age(d) { return d === null ? 'n/a' : d >= 365 ? (d / 365).toFixed(1) + 'y' : d + 'd'; }
  function mult(m) { return m.toFixed(m < 0.1 ? 3 : 2) + '×'; }
  function famLabel(f) { return (FAMILIES[f] || FAMILIES.other)[0]; }
  function famColor(f) { return (FAMILIES[f] || FAMILIES.other)[1]; }

  function readHash() {
    var s = Object.assign({}, DEFAULTS);
    location.hash.replace(/^#/, '').split('&').forEach(function (kv) {
      var i = kv.indexOf('='); if (i < 1) return;
      var k = decodeURIComponent(kv.slice(0, i)); if (k in s) s[k] = decodeURIComponent(kv.slice(i + 1));
    });
    return s;
  }
  function writeHash() {
    var parts = Object.keys(DEFAULTS).filter(function (k) { return S[k] !== DEFAULTS[k]; }).map(function (k) { return k + '=' + encodeURIComponent(S[k]); });
    history.replaceState(null, '', parts.length ? '#' + parts.join('&') : location.pathname + location.search);
  }
  function set(patch) { Object.assign(S, patch); writeHash(); render(); }

  // ------------------------------------------------------------ filtering and sorting
  function filtered() {
    var q = S.q.trim().toLowerCase(), min = Number(S.min) || 0;
    return R.board.filter(function (r) {
      if (q && (r.name + ' ' + (r.category || '') + ' ' + r.chains.join(' ')).toLowerCase().indexOf(q) < 0) return false;
      if (S.fam && r.family !== S.fam) return false;
      if (S.chain && r.chains.indexOf(S.chain) < 0) return false;
      if (S.tier !== 'all' && r.tier !== S.tier) return false;
      if (r.tvl_usd < min) return false;
      if (S.grow && !(r.change_7d > 0)) return false;
      if (S.young && !(r.age_days !== null && r.age_days < 365)) return false;
      if (S.clean && r.flags.length > 0) return false;
      return true;
    });
  }
  function sorted(rows) {
    var k = S.sort, d = S.dir === 'desc' ? -1 : 1;
    var key = function (r) { return k === 'name' ? r.name.toLowerCase() : k === 'plan' ? r.farm.net_usd : k === 'flags' ? r.flags.length : r[k]; };
    return rows.slice().sort(function (a, b) {
      var x = key(a), y = key(b);
      if (x === null || x === undefined) return 1;
      if (y === null || y === undefined) return -1;
      return (x < y ? -1 : x > y ? 1 : 0) * d || a.rank - b.rank;
    });
  }

  // ------------------------------------------------------------ header, intro, value map
  function renderTop() {
    var st = R.stats;
    $('meta').innerHTML = ['Snapshot <b>' + esc(R.as_of) + '</b>', 'DefiLlama, <b>' + st.protocols + '</b> protocols', 'Model <b>' + esc(R.model) + '</b>']
      .map(function (h) { return '<span class="chip">' + h + '</span>'; }).join('');
    $('intro').innerHTML =
      '<h1><em>' + st.ranked + '</em> protocols with no token yet, ranked by launch value</h1>' +
      '<p>Each implied value is TVL times the market-cap-to-TVL multiple that <b>' + st.priced_peers + '</b> traded tokens in the same category carry today, then adjusted for seven-day growth, time with no token and chain reach. The ' + st.watchlist +
      '-protocol watchlist (TVL at or above ' + usd(R.floor_usd) + ') is the floor: ' + st.early + ' earlier protocols below it are ranked too. A model, not a forecast or advice.</p>' +
      '<div class="kpis">' +
      kpi(st.watchlist_covered + '/' + st.watchlist, 'Watchlist covered', true) + kpi(st.ranked, 'Pre-token ranked') +
      kpi(usd(st.total_implied_usd), 'Implied value, all rows') + kpi(mult(st.global_multiple), 'Median peer mcap/TVL') +
      kpi(st.set_aside, 'Wrapped, staked, CEX set aside') + '</div>';
  }
  function kpi(v, l, ok) { return '<div class="kpi"><div class="v' + (ok ? ' ok' : '') + '">' + v + '</div><div class="l">' + l + '</div></div>'; }

  /** Log-log map of TVL against implied value; dashed bands are 0.1x, 0.3x and 1x of TVL. */
  function renderMap(shown) {
    var W = 520, H = 178, L = 34, B = 18, T = 6, Rt = 8;
    var vals = R.board.map(function (r) { return r.implied_value_usd; });
    var x0 = Math.log10(5e6), x1 = Math.log10(4e9), y0 = Math.floor(Math.log10(Math.min.apply(null, vals))), y1 = Math.ceil(Math.log10(Math.max.apply(null, vals)));
    var X = function (v) { return L + (Math.log10(v) - x0) / (x1 - x0) * (W - L - Rt); };
    var Y = function (v) { return H - B - (Math.log10(v) - y0) / (y1 - y0) * (H - B - T); };
    var on = {}; shown.forEach(function (r) { on[r.slug] = true; });
    var g = '';
    [1e7, 1e8, 1e9].forEach(function (v) { g += '<line class="grid" x1="' + X(v) + '" x2="' + X(v) + '" y1="' + T + '" y2="' + (H - B) + '"/><text x="' + X(v) + '" y="' + (H - 4) + '" text-anchor="middle">' + usd(v).replace('.00', '').replace('.0', '') + '</text>'; });
    for (var e = y0; e <= y1; e++) g += '<text x="' + (L - 4) + '" y="' + (Y(Math.pow(10, e)) + 3) + '" text-anchor="end">' + usd(Math.pow(10, e)).replace('.00', '').replace('.0', '') + '</text>';
    [0.1, 0.3, 1].forEach(function (m) {
      var a = Math.max(Math.pow(10, x0), Math.pow(10, y0) / m), b = Math.min(Math.pow(10, x1), Math.pow(10, y1) / m);
      if (b > a) g += '<line class="band" x1="' + X(a) + '" y1="' + Y(a * m) + '" x2="' + X(b) + '" y2="' + Y(b * m) + '"/><text x="' + (X(b) - 2) + '" y="' + (Y(b * m) + 11) + '" text-anchor="end">' + m + '×</text>';
    });
    var dots = R.board.slice().reverse().map(function (r) {
      var lit = on[r.slug];
      return '<circle data-slug="' + esc(r.slug) + '" cx="' + X(r.tvl_usd).toFixed(1) + '" cy="' + Y(r.implied_value_usd).toFixed(1) + '" r="' + (lit ? 3.6 : 2.4) + '" fill="' + famColor(r.family) + '" fill-opacity="' + (lit ? 0.95 : 0.16) + '"><title>' + esc(r.name) + ': ' + usd(r.implied_value_usd) + '</title></circle>';
    }).join('');
    var used = [];
    var labels = shown.slice(0, 3).map(function (r) {
      var y = Y(r.implied_value_usd) + 4;
      while (used.some(function (u) { return Math.abs(u - y) < 12; })) y += 12;
      used.push(y);
      return '<text class="lbl" x="' + (X(r.tvl_usd) - 7) + '" y="' + y.toFixed(1) + '" text-anchor="end">' + esc(r.name) + '</text>';
    }).join('');
    var fams = {}; R.board.forEach(function (r) { fams[r.family] = true; });
    $('map').innerHTML = '<figcaption><span><b>Value map</b> TVL (x) against implied value (y), log scales</span><span>' + shown.length + ' lit</span></figcaption>' +
      '<svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Scatter of TVL against implied value">' + g + dots + labels + '</svg>' +
      '<div class="legend">' + Object.keys(FAMILIES).filter(function (f) { return fams[f]; }).map(function (f) { return '<span><i style="background:' + famColor(f) + '"></i>' + famLabel(f) + '</span>'; }).join('') + '</div>';
  }

  // ------------------------------------------------------------ tabs
  function renderTabs() {
    var tabs = [['board', 'Board', R.board.length], ['live', 'Live tokens', R.live.length], ['aside', 'Set aside', R.aside.length], ['method', 'Method', null]];
    $('tabs').innerHTML = tabs.map(function (t) {
      return '<button class="tab" role="tab" data-tab="' + t[0] + '" aria-selected="' + (S.tab === t[0]) + '">' + t[1] + (t[2] === null ? '' : '<span class="count">' + t[2] + '</span>') + '</button>';
    }).join('');
  }

  // ------------------------------------------------------------ board
  var COLS = [
    ['rank', '#', 1], ['name', 'Protocol', 0], ['tvl_usd', 'TVL', 1], ['change_7d', '7d', 1], ['age_days', 'No token for', 1],
    ['peer_multiple', 'Peer ×', 1], ['implied_value_usd', 'Implied value', 1], ['per_1k_usd', 'Drop / $1k', 1], ['plan', 'Farm plan', 0], ['flags', 'Flags', 0],
  ];
  function filterBar(count) {
    var chains = {};
    R.board.forEach(function (r) { r.chains.forEach(function (c) { chains[c] = (chains[c] || 0) + 1; }); });
    var chainOpts = Object.keys(chains).filter(function (c) { return chains[c] >= 3; }).sort(function (a, b) { return chains[b] - chains[a] || (a < b ? -1 : 1); });
    var fams = {}; R.board.forEach(function (r) { fams[r.family] = (fams[r.family] || 0) + 1; });
    var opt = function (v, label, cur) { return '<option value="' + esc(v) + '"' + (v === cur ? ' selected' : '') + '>' + esc(label) + '</option>'; };
    var seg = [['all', 'All'], ['watchlist', 'Watchlist'], ['over-floor', 'Over floor'], ['early', 'Early']].map(function (t) {
      return '<button data-tier="' + t[0] + '" aria-pressed="' + (S.tier === t[0]) + '">' + t[1] + '</button>';
    }).join('');
    var tog = function (k, label) { return '<button class="toggle" data-toggle="' + k + '" aria-pressed="' + Boolean(S[k]) + '">' + label + '</button>'; };
    return '<div class="filters">' +
      '<label class="field"><span>Search</span><input type="search" id="q" placeholder="Name, category or chain" value="' + esc(S.q) + '"></label>' +
      '<label class="field"><span>Family</span><select id="fam">' + opt('', 'All families', S.fam) + Object.keys(FAMILIES).filter(function (f) { return fams[f]; }).map(function (f) { return opt(f, famLabel(f) + ' (' + fams[f] + ')', S.fam); }).join('') + '</select></label>' +
      '<label class="field"><span>Chain</span><select id="chain">' + opt('', 'All chains', S.chain) + chainOpts.map(function (c) { return opt(c, c + ' (' + chains[c] + ')', S.chain); }).join('') + '</select></label>' +
      '<label class="field"><span>Min TVL</span><select id="min">' + [['0', 'Any'], ['10000000', '$10M+'], ['25000000', '$25M+'], ['50000000', '$50M+'], ['100000000', '$100M+']].map(function (o) { return opt(o[0], o[1], S.min); }).join('') + '</select></label>' +
      '<div class="field"><span>Tier</span><div class="seg">' + seg + '</div></div>' +
      '<div class="field"><span>Signals</span><div style="display:flex;gap:6px">' + tog('grow', 'Growing 7d') + tog('young', 'Under 1 year') + tog('clean', 'No flags') + '</div></div>' +
      '<div class="result"><b>' + count + '</b> of ' + R.board.length + ' shown<br><button class="linkish" id="reset">Reset filters</button></div></div>';
  }
  function boardRow(r, maxV) {
    var w = Math.max(2, Math.sqrt(r.implied_value_usd / maxV) * 100);
    var flags = r.flags.length ? r.flags.map(function (f) { return '<span class="flag' + (f.id === 'outflow' || f.id === 'parent' || f.id === 'sibling' ? ' red' : '') + '" title="' + esc(f.note) + '">' + esc(f.label) + '</span>'; }).join('') : '<span class="flag none">none</span>';
    return '<tr tabindex="0" data-slug="' + esc(r.slug) + '"' + (S.p === r.slug ? ' class="sel"' : '') + '>' +
      '<td class="rank">' + r.rank + '</td>' +
      '<td><div class="pname">' + esc(r.name) + '<span class="tier ' + r.tier + '">' + r.tier.replace('-', ' ') + '</span></div><div class="psub">' + esc(r.category || 'Uncategorised') + ' · ' + esc(r.chains.slice(0, 2).join(', ')) + (r.chains.length > 2 ? ' +' + (r.chains.length - 2) : '') + '</div></td>' +
      '<td class="n">' + usd(r.tvl_usd) + '</td><td class="n">' + pct(r.change_7d) + '</td><td class="n">' + age(r.age_days) + '</td>' +
      '<td class="n">' + mult(r.peer_multiple) + '</td>' +
      '<td class="n"><div class="vbar"><div class="track"><div class="fill" style="width:' + w.toFixed(1) + '%"></div></div><b>' + usd(r.implied_value_usd) + '</b></div></td>' +
      '<td class="n">' + usd(r.per_1k_usd) + '</td>' +
      '<td><div class="plan"><b>' + esc(r.farm.chain) + '</b> · ' + usd(r.farm.deposit_usd) + ' · ' + r.farm.hold_days + 'd<br>cost ' + usd(r.farm.cost_usd) + ', net ' + usd(r.farm.net_usd) + '</div></td>' +
      '<td><div class="flags">' + flags + '</div></td></tr>';
  }
  function renderBoard() {
    var rows = sorted(filtered());
    var maxV = R.board[0].implied_value_usd;
    var head = COLS.map(function (c) {
      var sort = S.sort === c[0] ? ' aria-sort="' + (S.dir === 'asc' ? 'ascending' : 'descending') + '"' : '';
      return '<th' + (c[2] ? ' class="n"' : '') + sort + '><button data-sort="' + c[0] + '">' + c[1] + '</button></th>';
    }).join('');
    $('panel').innerHTML = filterBar(rows.length) + '<div class="table"><table id="rows"><thead><tr>' + head + '</tr></thead><tbody>' +
      (rows.length ? rows.map(function (r) { return boardRow(r, maxV); }).join('') : '<tr><td colspan="10" class="empty">No protocol matches these filters.</td></tr>') + '</tbody></table></div>';
    renderMap(rows);
  }

  // ------------------------------------------------------------ the other views
  function simpleTable(head, rows) {
    return '<div class="table" style="margin-top:12px"><table><thead><tr>' + head.map(function (h) { return '<th' + (h[1] ? ' class="n"' : '') + '>' + h[0] + '</th>'; }).join('') + '</tr></thead><tbody>' + rows.join('') + '</tbody></table></div>';
  }
  function renderLive() {
    var q = S.q.trim().toLowerCase();
    var rows = R.live.filter(function (p) { return !q || (p.name + ' ' + p.symbol + ' ' + p.category).toLowerCase().indexOf(q) >= 0; });
    $('panel').innerHTML = '<div class="filters"><label class="field"><span>Search</span><input type="search" id="q" value="' + esc(S.q) + '" placeholder="Name, ticker or category"></label>' +
      '<div class="result">Tokens that already trade. Their market cap over TVL prices the board; they are never ranked on it.</div></div>' +
      simpleTable([['Token'], ['Category'], ['TVL', 1], ['Market cap', 1], ['mcap / TVL', 1], ['Category multiple used', 1]], rows.map(function (p) {
        return '<tr><td><span class="pname">' + esc(p.name) + '</span> <span class="psub mono">' + esc(p.symbol || '') + '</span></td><td class="psub">' + esc(p.category || 'Uncategorised') + '</td><td class="n">' + usd(p.tvl_usd) + '</td><td class="n">' + usd(p.mcap_usd) + '</td><td class="n">' + mult(p.ratio) + '</td><td class="n">' + mult(p.model_multiple) + '</td></tr>';
      }));
    renderMap(filtered());
  }
  function renderAside() {
    $('panel').innerHTML = '<div class="filters"><div class="result" style="margin-left:0;text-align:left">Pre-token by DefiLlama\'s record, but a wrapped, staked, bridged, exchange or versioned product of an asset that already trades: not a launch still to come.</div></div>' +
      simpleTable([['Protocol'], ['Category'], ['TVL', 1], ['Why it is not ranked']], R.aside.map(function (p) {
        return '<tr><td class="pname">' + esc(p.name) + '</td><td class="psub">' + esc(p.category || 'Uncategorised') + '</td><td class="n">' + usd(p.tvl_usd) + '</td><td class="psub">' + esc(p.reason) + '</td></tr>';
      }));
    renderMap(filtered());
  }
  function renderMethod() {
    var k = R.constants;
    var gas = Object.keys(M.GAS).slice(0, 12).map(function (c) { return c + ' ' + usd(M.GAS[c]); }).join(', ');
    $('panel').innerHTML = '<div class="method">' +
      card('1. Split', '<p>Pre-token means DefiLlama records neither a CoinGecko id nor a symbol. Of ' + R.stats.protocols + ' protocols, ' + (R.stats.ranked + R.stats.set_aside) + ' record no token; ' + R.stats.set_aside + ' wrapped, staked, bridged, CEX or versioned products are set aside, and ' + R.stats.live_tokens + ' with a token form the Live tokens view.</p>') +
      card('2. Price', '<p><code>peerMultiples()</code> takes the median mcap/TVL of the ' + R.stats.priced_peers + ' traded tokens per category (winsorised to ' + k.ratioMin + ' to ' + k.ratioMax + '), shrunk in log space toward the category\'s family and then the global median ' + mult(R.stats.global_multiple) + ' with weight k = ' + k.shrink + ', and clamped to ' + k.multipleMin + ' to ' + k.multipleMax + '.</p>') +
      card('3. Adjust', '<p><code>impliedValue()</code> = TVL × peer multiple × growth × durability × reach × family.</p><ul><li>growth = 1 + ' + k.growthWeight + ' × log2(1 + 7d%, clamped ' + k.growthFloor + ' to ' + k.growthCap + ')</li><li>durability = ' + k.durabilityFloor + ' + 0.3 × min(days with no token, ' + k.durabilityDays + ') / ' + k.durabilityDays + '</li><li>reach = 1 + ' + k.reachStep + ' per extra chain, up to ' + k.reachMaxChains + '</li><li>family = ' + k.familyDiscount + ' when a traded sibling or a DefiLlama parent may already own the value</li></ul>') +
      card('4. Farm', '<p><code>farmPlan()</code> farms on the cheapest of the first three listed chains, sizes the deposit so gas stays small ($1,000, or $3,000 where gas is $1+ a transaction), holds 60 to 120 days by age, and prices every step. Expected drop = ' + (k.communityShare * 100) + '% community pool × deposit / TVL. Gas per transaction: ' + gas + '.</p>') +
      card('What it is not', '<p>Not a prediction that a token will launch, nor when. DefiLlama\'s record is not proof: a protocol here records no token, which is not the same as having none. Nothing here is financial advice.</p>') +
      card('Reproduce', '<p>main.ts runs this same model.js in Node and writes board.json; this page recomputes every row from data.js, the sealed snapshot of ' + esc(R.as_of) + ', so the two always match.</p>') + '</div>';
    renderMap(filtered());
  }
  function card(h, body) { return '<div class="card"><h3>' + h + '</h3>' + body + '</div>'; }

  // ------------------------------------------------------------ detail drawer
  function renderDrawer() {
    var r = BY_SLUG[S.p], d = $('drawer'), scrim = $('scrim');
    if (!r) { d.hidden = true; scrim.hidden = true; return; }
    var c = R.categories[r.category || 'Uncategorised'], f = r.factors, fp = r.farm;
    var famWhy = f.family < 1 ? r.flags.filter(function (x) { return x.id === 'parent' || x.id === 'sibling'; }).map(function (x) { return x.note; }).join(' ') : 'No traded sibling or parent found in the snapshot.';
    var wf = [
      ['', 'TVL', 'DefiLlama, ' + R.as_of, usd(r.tvl_usd)],
      ['×', 'Peer multiple', (r.category || 'Uncategorised') + ': ' + c.n_category + ' traded peer' + (c.n_category === 1 ? '' : 's') + ', shrunk toward ' + famLabel(c.family).toLowerCase() + ' (' + c.n_family + ') and all ' + R.stats.priced_peers, mult(r.peer_multiple)],
      ['×', 'Growth', 'Seven-day TVL change ' + (r.change_7d === null ? 'not reported' : (r.change_7d > 0 ? '+' : '') + r.change_7d.toFixed(2) + '%'), f.growth.toFixed(3)],
      ['×', 'Durability', r.age_days === null ? 'No listing date: midpoint' : r.age_days + ' days tracked with no token', f.durability.toFixed(3)],
      ['×', 'Reach', r.chains.length + ' chain' + (r.chains.length === 1 ? '' : 's'), f.reach.toFixed(3)],
      ['×', 'Family', famWhy, f.family.toFixed(2)],
    ];
    d.innerHTML = '<div class="d-head"><div><div class="d-kicker">Rank ' + r.rank + ' of ' + R.board.length + ' · ' + esc(famLabel(r.family)) + '</div><h2 id="d-title">' + esc(r.name) + '<span class="tier ' + r.tier + '">' + r.tier.replace('-', ' ') + '</span></h2>' +
      '<div class="psub">' + esc(r.category || 'Uncategorised') + ' on ' + esc(r.chains.join(', ')) + '</div></div><button class="close" id="close">Close</button></div>' +
      '<div class="d-stats"><div><b class="hi">' + usd(r.implied_value_usd) + '</b><span>Implied value</span></div><div><b>' + usd(r.airdrop_pool_usd) + '</b><span>' + (R.constants.communityShare * 100) + '% community pool</span></div><div><b>' + usd(r.per_1k_usd) + '</b><span>Drop per $1k deposited</span></div><div><b>' + r.apr_equiv_pct.toFixed(1) + '%</b><span>APR-equivalent, 6 months</span></div></div>' +
      '<h3>How the value is built</h3><table class="wf">' + wf.map(function (w) { return '<tr><td>' + w[0] + '</td><td>' + w[1] + '</td><td class="why">' + esc(w[2]) + '</td><td class="n">' + w[3] + '</td></tr>'; }).join('') +
      '<tr class="total"><td>=</td><td>Implied value</td><td class="why">Same number as board.json</td><td class="n">' + usd(r.implied_value_usd) + '</td></tr></table>' +
      '<h3>Farm plan on ' + esc(fp.chain) + '</h3><div class="econ"><div><b>' + usd(fp.deposit_usd) + '</b><span>Deposit</span></div><div><b>' + usd(fp.cost_usd) + '</b><span>All-in cost (' + fp.transactions + ' tx + bridge)</span></div><div><b>' + fp.hold_days + ' days</b><span>Hold</span></div>' +
      '<div><b>' + usd(fp.expected_usd) + '</b><span>Expected drop on deposit</span></div><div><b class="' + (fp.net_usd >= 0 ? 'up' : 'down') + '">' + usd(fp.net_usd) + '</b><span>Net after costs</span></div><div><b>' + usd(fp.gas_per_tx_usd) + '</b><span>Gas per transaction</span></div></div>' +
      '<ol class="steps">' + fp.steps.map(function (s) { return '<li>' + esc(s.text) + '<div class="cost"><span>Cost: ' + esc(s.cost) + '</span><span>Time: ' + esc(s.time) + '</span></div></li>'; }).join('') + '</ol>' +
      (r.flags.length ? '<h3>Flags</h3><ul class="steps" style="list-style:disc;padding-left:18px">' + r.flags.map(function (x) { return '<li style="padding-left:0"><b>' + esc(x.label) + ':</b> <span class="psub">' + esc(x.note) + '</span></li>'; }).join('') + '</ul>' : '') +
      '<h3>Traded peers behind the multiple</h3><table class="wf peers">' + c.peers.map(function (p) { return '<tr><td></td><td>' + esc(p.name) + ' <span class="psub mono">' + esc(p.symbol || '') + '</span></td><td class="n">' + usd(p.tvl_usd) + ' TVL</td><td class="n">' + usd(p.mcap_usd) + ' mcap</td><td class="n">' + mult(p.ratio) + '</td></tr>'; }).join('') + '</table>' +
      '<p class="note">An estimate from the snapshot alone, not a price or a promise that a token will launch.</p>';
    d.hidden = false; scrim.hidden = false;
  }

  // ------------------------------------------------------------ render and events
  function render() {
    renderTabs();
    if (S.tab === 'live') renderLive(); else if (S.tab === 'aside') renderAside(); else if (S.tab === 'method') renderMethod(); else renderBoard();
    renderDrawer();
  }
  document.addEventListener('click', function (e) {
    var t = e.target.closest('[data-tab],[data-sort],[data-tier],[data-toggle],[data-slug],#reset,#close,#scrim');
    if (!t) return;
    if (t.dataset.tab) set({ tab: t.dataset.tab });
    else if (t.dataset.sort) { var k = t.dataset.sort; set({ sort: k, dir: S.sort === k ? (S.dir === 'asc' ? 'desc' : 'asc') : (k === 'rank' || k === 'name' ? 'asc' : 'desc') }); }
    else if (t.dataset.tier) set({ tier: t.dataset.tier });
    else if (t.dataset.toggle) { var p = {}; p[t.dataset.toggle] = S[t.dataset.toggle] ? '' : '1'; set(p); }
    else if (t.dataset.slug) set({ p: t.dataset.slug });
    else if (t.id === 'reset') set({ q: '', fam: '', chain: '', tier: 'all', min: '0', grow: '', young: '', clean: '' });
    else set({ p: '' });
  });
  document.addEventListener('change', function (e) { if (['fam', 'chain', 'min'].indexOf(e.target.id) >= 0) { var p = {}; p[e.target.id] = e.target.value; set(p); } });
  document.addEventListener('input', function (e) {
    if (e.target.id !== 'q') return;
    S.q = e.target.value; writeHash(); render();
    var q = $('q'); if (q) { q.focus(); q.setSelectionRange(q.value.length, q.value.length); }
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && S.p) set({ p: '' });
    if (e.key === 'Enter' && e.target.dataset && e.target.dataset.slug) set({ p: e.target.dataset.slug });
  });
  window.addEventListener('hashchange', function () { S = readHash(); render(); });

  renderTop();
  render();
})();
