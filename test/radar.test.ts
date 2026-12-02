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

type P = { slug: string; name: string; category: string | null; chains: string[]; tvl_usd: number; change_7d: number | null; mcap_usd: number | null; listed_at: string | null; gecko_id: string | null; symbol: string | null };
const pre = (slug: string, o: Partial<P> = {}): P => ({ slug, name: slug, category: 'Lending', chains: ['Base'], tvl_usd: 20e6, change_7d: 0, mcap_usd: null, listed_at: '2025-11-14', gecko_id: null, symbol: null, ...o });
const live = (slug: string, o: Partial<P> = {}): P => ({ ...pre(slug), gecko_id: slug, symbol: slug.toUpperCase(), mcap_usd: 10e6, ...o });

function snapshot(protocols: P[], watchlist: string[] = []) {
  return { as_of: '2026-11-14', source: 'test', floor_usd: 50e6, protocols, watchlist };
}

describe('model', () => {
  it('splits pre-token, set-aside and live protocols', () => {
    const r = M.buildRadar(snapshot([
      pre('alpha'), pre('wrapped-x', { name: 'Wrapped X' }), pre('cex-y', { category: 'CEX' }), pre('beta-v2', { name: 'Beta V2' }),
      pre('binance-earn', { name: 'Binance Earn' }), live('gamma'),
    ]));
    assert.deepEqual(r.board.map((b: { slug: string }) => b.slug), ['alpha']);
    assert.deepEqual(r.aside.map((a: { slug: string }) => a.slug).sort(), ['beta-v2', 'binance-earn', 'cex-y', 'wrapped-x']);
    assert.equal(r.stats.live_tokens, 1);
  });

  it('prices from traded peers and shrinks a lone outlier toward the global median', () => {
    const peers = [live('l1', { mcap_usd: 2e6 }), live('l2', { mcap_usd: 4e6 }), live('l3', { mcap_usd: 3e6 }), live('pm', { category: 'Prediction Market', mcap_usd: 8000e6 })];
    const pm = M.peerMultiples(peers);
    const lend = pm.multipleFor('Lending').multiple;
    const pred = pm.multipleFor('Prediction Market').multiple;
    assert.ok(lend > 0.1 && lend < 0.2, `lending multiple ${lend}`);
    assert.ok(pred <= M.CONSTANTS.multipleMax, `outlier multiple ${pred} is clamped`);
    assert.ok(pred < 5, 'one 400x peer cannot set its category price');
  });

  it('grows value with TVL and seven-day growth, and discounts a traded sibling', () => {
    const r = M.buildRadar(snapshot([
      pre('small', { tvl_usd: 10e6 }), pre('big', { tvl_usd: 40e6 }), pre('hot', { tvl_usd: 10e6, change_7d: 100 }),
      pre('acme-earn', { name: 'Acme Earn', tvl_usd: 40e6 }), live('acme', { name: 'Acme Lend' }),
    ]));
    const v = Object.fromEntries(r.board.map((b: { slug: string; implied_value_usd: number }) => [b.slug, b.implied_value_usd]));
    assert.ok(v.big > v.small && v.hot > v.small);
    assert.equal(Math.round(v['acme-earn'] / v.big * 100), 50);
    assert.ok(r.board.find((b: { slug: string }) => b.slug === 'acme-earn').flags.some((f: { id: string }) => f.id === 'sibling'));
  });

  it('infers a DefiLlama parent for an over-floor row off the watchlist', () => {
    const r = M.buildRadar(snapshot([pre('on-list', { tvl_usd: 60e6 }), pre('off-list', { tvl_usd: 60e6 })], ['on-list']));
    const off = r.board.find((b: { slug: string }) => b.slug === 'off-list');
    assert.equal(off.factors.family, 0.5);
    assert.equal(off.tier, 'over-floor');
  });

  it('writes 8 priced farm steps within the gate bounds, and sizes up on mainnet gas', () => {
    const r = M.buildRadar(snapshot([pre('l2', { chains: ['Arbitrum'] }), pre('l1', { chains: ['Ethereum'] }), pre('young', { listed_at: '2026-10-01' })]));
    for (const b of r.board) {
      assert.equal(b.farm_steps.length, 8);
      for (const s of b.farm_steps) assert.ok(s.length >= 20 && s.length <= 600 && /Cost: .+\. Time: .+\.$/.test(s), s);
    }
    const by = Object.fromEntries(r.board.map((b: { slug: string }) => [b.slug, b]));
    assert.equal(by.l1.farm.deposit_usd, 3000);
    assert.equal(by.l2.farm.deposit_usd, 1000);
    assert.equal(by.young.farm.hold_days, 120);
  });

  it('is deterministic and ranks by value, never rising', () => {
    const s = snapshot(Array.from({ length: 30 }, (_, i) => pre(`p${i}`, { tvl_usd: 5e6 + i * 1e6, change_7d: (i % 7) - 3 })));
    const a = M.buildRadar(s), b = M.buildRadar(s);
    assert.deepEqual(a, b);
    a.board.forEach((r: { rank: number; implied_value_usd: number }, i: number) => {
      assert.equal(r.rank, i + 1);
      if (i > 0) assert.ok(r.implied_value_usd <= a.board[i - 1].implied_value_usd);
    });
  });

  it('formats money without the locale', () => {
    assert.equal(M.usd(2_754_000_000), '$2.75B');
    assert.equal(M.usd(543_600_000), '$543.6M');
    assert.equal(M.usd(1002), '$1,002');
    assert.equal(M.usd(0.02), '$0.02');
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
      const { rows } = JSON.parse(readFileSync(join(out, 'board.json'), 'utf8'));
      const slugs = new Set(snap.protocols.map((p: { slug: string }) => p.slug));
      assert.ok(rows.length >= 100 && rows.length <= 4000);
      rows.forEach((r: { slug: string; rank: number; implied_value_usd: number; farm_steps: string[]; name: string }, i: number) => {
        assert.ok(slugs.has(r.slug) && r.name.length > 0 && r.rank === i + 1 && Number.isSafeInteger(r.implied_value_usd) && r.implied_value_usd >= 1);
        if (i > 0) assert.ok(r.implied_value_usd <= rows[i - 1].implied_value_usd);
        assert.ok(r.farm_steps.length >= 3 && r.farm_steps.length <= 12);
      });
      const onBoard = new Set(rows.map((r: { slug: string }) => r.slug));
      assert.deepEqual(snap.watchlist.filter((s: string) => !onBoard.has(s)), []);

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
      assert.ok(dossier.length <= 1.5 * 1024 * 1024);
      assert.doesNotMatch(JSON.parse(dossier.toString()).text, /\[Cut at/, 'the judge reads the whole source');
    } finally {
      for (const d of runs) rmSync(d, { recursive: true, force: true });
    }
  });
});
