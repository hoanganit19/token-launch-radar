// Tests for the Launch Radar model and program. Run: node --test test/radar.test.ts
// The end-to-end block needs the sealed snapshot: SNAPSHOT=<path to snapshot.json> (skipped without it).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildDossier } from '../vendor/makefun-board.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const M = createRequire(import.meta.url)('../dashboard/model.js');

type P = { slug: string; name: string; category: string | null; chains: string[]; tvl_usd: number; change_7d: number | null; mcap_usd: number | null; listed_at: string | null; gecko_id: string | null; symbol: string | null; age?: number | null };
const pre = (slug: string, o: Partial<P> = {}): P => ({ slug, name: slug, category: 'Lending', chains: ['Base'], tvl_usd: 20e6, change_7d: 0, mcap_usd: null, listed_at: '2025-11-14', gecko_id: null, symbol: null, ...o });
const live = (slug: string, o: Partial<P> = {}): P => ({ ...pre(slug), gecko_id: slug, symbol: slug.toUpperCase(), mcap_usd: 10e6, ...o });
/** Traded tokens whose market cap is exactly 2 x TVL^0.5, spread over TVL and categories. */
const exact = (n: number): P[] => Array.from({ length: n }, (_, i) => {
  const tvl = 5e6 * Math.pow(1.15, i);
  return live(`t${String(i).padStart(3, '0')}`, { tvl_usd: tvl, mcap_usd: 2 * Math.sqrt(tvl), category: i % 2 ? 'Lending' : 'Dexs', change_7d: (i % 9) - 4 });
});
const snapshot = (protocols: P[], watchlist: string[] = []) => ({ as_of: '2026-11-14', source: 'test', floor_usd: 50e6, protocols, watchlist });
type Row = { slug: string; rank: number; implied_value_usd: number; family_factor: number; tier: string; flags: { id: string }[]; farm_steps: string[]; farm: { deposit_usd: number; hold_days: number; verdict: string; net_usd: number; hours: number; net_per_hour_usd: number }; odds_12m: number };

describe('model', () => {
  it('puts every protocol in exactly one lane', () => {
    const r = M.buildRadar(snapshot([
      ...exact(6), pre('alpha'), pre('wrapped-x', { name: 'Wrapped X' }), pre('cex-y', { category: 'CEX' }), pre('beta-v2', { name: 'Beta V2' }),
      pre('binance-earn', { name: 'Binance Earn' }), live('nocap', { mcap_usd: null }),
    ]));
    assert.deepEqual(r.board.map((b: Row) => b.slug), ['alpha']);
    assert.deepEqual(r.aside.map((a: { slug: string }) => a.slug).sort(), ['beta-v2', 'binance-earn', 'cex-y', 'wrapped-x']);
    assert.equal(r.stats.priced, 6);
    assert.equal(r.stats.traded_unpriced, 1);
    assert.equal(r.stats.ranked + r.stats.set_aside + r.stats.priced + r.stats.traded_unpriced, r.stats.protocols);
  });

  it('recovers a known TVL elasticity by least squares', () => {
    const train = exact(40).map((p) => ({ ...p, age: 400 }));
    const fit = M.fitModel(train, []);
    assert.ok(Math.abs(fit.weights[1] - 0.5) < 1e-6, `beta ${fit.weights[1]}`);
    assert.ok(Math.abs(fit.weights[0] - Math.log(2)) < 1e-4, `alpha ${fit.weights[0]}`);
  });

  it('keeps a term only when it cuts the held-out miss in both folds, and rejects noise', () => {
    const train = exact(60).map((p, i) => ({ ...p, age: 400, mcap_usd: p.mcap_usd! * (i % 3 === 0 ? 1.8 : 0.7) }));
    const t = M.testTerms(train);
    assert.equal(t.terms.find((x: { term: string }) => x.term === 'noise').kept, false);
    assert.ok(t.base.a_to_b < t.flat.a_to_b, 'the fit beats a flat multiple');
    for (const row of t.terms) assert.equal(row.kept, row.a_to_b < t.base.a_to_b && row.b_to_a < t.base.b_to_a);
  });

  it('reads launch odds off a non-decreasing share by age', () => {
    const ps: P[] = [];
    for (let i = 0; i < 20; i++) ps.push((i < 8 ? live : pre)(`young${i}`, { listed_at: '2026-10-01', mcap_usd: i < 8 ? 1e6 : null }));
    for (let i = 0; i < 20; i++) ps.push((i < 4 ? live : pre)(`mid${i}`, { listed_at: '2026-06-01', mcap_usd: i < 4 ? 1e6 : null }));
    for (let i = 0; i < 20; i++) ps.push((i < 16 ? live : pre)(`old${i}`, { listed_at: '2023-06-01', mcap_usd: i < 16 ? 1e6 : null }));
    const odds = M.launchOdds(ps.map((p) => ({ ...p, age: Math.round((Date.parse('2026-11-14') - Date.parse(p.listed_at!)) / 864e5) })));
    const shares = odds.buckets.filter((b: { n: number }) => b.n > 0).map((b: { share: number }) => b.share);
    shares.forEach((s: number, i: number) => i > 0 && assert.ok(s >= shares[i - 1], `isotonic: ${shares}`));
    const [now, next, p12] = odds.within12(60);
    assert.ok(next >= now && p12 > 0 && p12 <= 0.9);
    assert.equal(odds.within12(4000)[2], M.CONSTANTS.oddsFloor);
    const held = M.testOdds(ps.map((p) => ({ ...p, age: Math.round((Date.parse('2026-11-14') - Date.parse(p.listed_at!)) / 864e5) })));
    assert.ok(held.a_to_b.model < held.a_to_b.base && held.b_to_a.model < held.b_to_a.base, 'age beats the base rate on both folds');
  });

  it('values grow with TVL and halve for a traded sibling or an inferred parent', () => {
    const r = M.buildRadar(snapshot([
      ...exact(30), pre('small', { tvl_usd: 10e6 }), pre('big', { tvl_usd: 40e6 }), pre('acme-earn', { name: 'Acme Earn', tvl_usd: 40e6 }), live('acme', { name: 'Acme Lend' }),
      pre('on-list', { tvl_usd: 60e6 }), pre('off-list', { tvl_usd: 60e6 }),
    ], ['on-list']));
    const by = Object.fromEntries(r.board.map((b: Row) => [b.slug, b]));
    assert.ok(by.big.implied_value_usd > by.small.implied_value_usd);
    assert.equal(Math.round(by['acme-earn'].implied_value_usd / by.big.implied_value_usd * 100), 50);
    assert.ok(by['acme-earn'].flags.some((f: { id: string }) => f.id === 'sibling'));
    assert.equal(by['off-list'].family_factor, 0.5);
    assert.equal(by['off-list'].tier, 'over-floor');
    assert.equal(by['on-list'].family_factor, 1);
  });

  it('writes 10 costed steps led by a verdict that matches its numbers', () => {
    const r = M.buildRadar(snapshot([...exact(30), pre('l2', { chains: ['Arbitrum'] }), pre('l1', { chains: ['Ethereum'] }), pre('young', { listed_at: '2026-10-01' })]));
    for (const b of r.board as Row[]) {
      assert.equal(b.farm_steps.length, 10);
      for (const s of b.farm_steps) assert.ok(s.length >= 20 && s.length <= 600 && /Cost: .+\. Time: .+\.$/.test(s), s);
      assert.ok(b.farm_steps[0].startsWith(`Verdict: ${b.farm.verdict}.`));
      const want = b.farm.net_usd <= 0 ? 'Skip' : b.farm.net_per_hour_usd >= M.CONSTANTS.farmPerHour ? 'Farm' : 'Marginal';
      assert.equal(b.farm.verdict, want);
    }
    const by = Object.fromEntries(r.board.map((b: Row) => [b.slug, b]));
    assert.equal(by.l1.farm.deposit_usd, 5000);
    assert.equal(by.l2.farm.deposit_usd, 2500);
    assert.equal(by.young.farm.hold_days, 120);
  });

  it('is deterministic, ranks by value and fingerprints the board', () => {
    const s = snapshot([...exact(30), ...Array.from({ length: 30 }, (_, i) => pre(`p${i}`, { tvl_usd: 5e6 + i * 1e6 }))]);
    const a = M.buildRadar(s), b = M.buildRadar(s);
    assert.deepEqual(a, b);
    a.board.forEach((r: Row, i: number) => {
      assert.equal(r.rank, i + 1);
      if (i > 0) assert.ok(r.implied_value_usd <= a.board[i - 1].implied_value_usd);
    });
    assert.match(a.fingerprint, /^[0-9a-f]{8}$/);
    assert.equal(a.fingerprint, M.fingerprint(a.board));
  });

  it('formats money without the locale', () => {
    assert.equal(M.usd(2_754_000_000), '$2.75B');
    assert.equal(M.usd(543_600_000), '$543.6M');
    assert.equal(M.usd(1002), '$1,002');
    assert.equal(M.usd(-0.06), '-$0.06');
  });
});

/** PNG width and height from its IHDR chunk. */
function pngSize(file: string): [number, number] {
  const b = readFileSync(file);
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
}

const SNAPSHOT = process.env.SNAPSHOT;
describe('program end to end', { skip: SNAPSHOT === undefined || !existsSync(SNAPSHOT) ? 'set SNAPSHOT=<snapshot.json>' : false }, () => {
  it('passes the gate rules and writes the same bytes twice', () => {
    const runs = [mkdtempSync(join(tmpdir(), 'radar-a-')), mkdtempSync(join(tmpdir(), 'radar-b-'))];
    try {
      for (const out of runs) execFileSync(process.execPath, ['main.ts', '--input', SNAPSHOT!], { cwd: root, env: { ...process.env, MAKEFUN_OUTPUT_DIR: out } });
      const files = (dir: string, rel = ''): string[] => readdirSync(join(dir, rel), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(dir, join(rel, e.name)) : [join(rel, e.name)])).sort();
      assert.deepEqual(files(runs[0]!), files(runs[1]!));
      for (const f of files(runs[0]!)) assert.ok(readFileSync(join(runs[0]!, f)).equals(readFileSync(join(runs[1]!, f))), `${f} differs between runs`);

      const out = runs[0]!;
      const snap = JSON.parse(readFileSync(SNAPSHOT!, 'utf8'));
      const board = JSON.parse(readFileSync(join(out, 'board.json'), 'utf8'));
      const rows = board.rows as Row[] & { name: string }[];
      const slugs = new Set(snap.protocols.map((p: { slug: string }) => p.slug));
      assert.ok(rows.length >= 100 && rows.length <= 4000);
      rows.forEach((r, i) => {
        assert.ok(slugs.has(r.slug) && r.rank === i + 1 && Number.isSafeInteger(r.implied_value_usd) && r.implied_value_usd >= 1);
        if (i > 0) assert.ok(r.implied_value_usd <= rows[i - 1]!.implied_value_usd);
        assert.ok(r.farm_steps.length >= 3 && r.farm_steps.length <= 12);
      });
      assert.ok(new Set(rows.map((r) => r.implied_value_usd)).size > 1);
      const onBoard = new Set(rows.map((r) => r.slug));
      assert.deepEqual(snap.watchlist.filter((s: string) => !onBoard.has(s)), []);
      assert.ok(readFileSync(join(out, 'data.js'), 'utf8').includes(`window.RADAR_FINGERPRINT = "${board.fingerprint}"`), 'the page checks the same fingerprint');

      const dash = readdirSync(join(out, 'dashboard'));
      for (const f of ['index.html', 'app.css', 'app.js', 'model.js']) assert.ok(dash.includes(f));
      for (const f of dash) assert.doesNotMatch(readFileSync(join(out, 'dashboard', f), 'utf8'), /https?:\/\//, `${f} names a network address`);

      const shots = readdirSync(join(out, 'screenshots'));
      assert.ok(shots.length >= 3 && shots.length <= 4);
      for (const s of shots) {
        const [w, h] = pngSize(join(out, 'screenshots', s));
        assert.ok(Math.max(w, h) <= 1440 && Math.min(w, h) >= 800, `${s} is ${w}x${h}`);
        assert.ok(readFileSync(join(out, 'screenshots', s)).length <= 524_288);
      }

      const dossier = readFileSync(join(out, 'dossier.json'));
      assert.ok(dossier.equals(Buffer.from(buildDossier(out, { text_max_bytes: 65_536 }))), 'dossier matches the scorer rebuild');
      assert.ok(dossier.length <= 1.5 * 1024 * 1024, `dossier is ${dossier.length} bytes`);
      assert.doesNotMatch(JSON.parse(dossier.toString()).text, /\[Cut at/, 'the judge reads the whole source');
    } finally {
      for (const d of runs) rmSync(d, { recursive: true, force: true });
    }
  });
});
