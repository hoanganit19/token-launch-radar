// Launch Radar: a token-radar-01 entry (Node 22, standard library only).
//
// Reads the sealed snapshot (/input/snapshot.json, or --input <file|dir>), ranks every pre-token
// protocol with dashboard/model.js (the same file the page runs, so board.json and the screens agree),
// and writes to /output (or MAKEFUN_OUTPUT_DIR / --output):
//   board.json    the ranked rows the gate checks, with each row's model inputs and farm plan
//   data.js       the snapshot as a script the static page reads (no network, no fetch)
//   dashboard/    index.html, app.css, app.js and model.js, copied from this repository
//   screenshots/  the board, a detail view and a filtered view
//   dossier.json  written last by vendor/makefun-board.ts, the summary the judge reads
//
// Local run:  mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ./snapshot.json

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier } from './vendor/makefun-board.ts';

const here = fileURLToPath(new URL('.', import.meta.url));
const require = createRequire(import.meta.url);
const model = require('./dashboard/model.js') as {
  MODEL_VERSION: string;
  buildRadar: (snapshot: unknown) => Radar;
};

interface BoardRow {
  slug: string;
  name: string;
  rank: number;
  implied_value_usd: number;
  farm_steps: string[];
  watchlist: boolean;
  [key: string]: unknown;
}
interface Radar {
  board: BoardRow[];
  stats: Record<string, number>;
  fingerprint: string;
  fit: { loo_miss: number; kept: string[]; weights: number[] };
  [key: string]: unknown;
}

/** The scorer's caps: the text cap shapes the dossier's bytes, the others only refuse. */
const DOSSIER_CAPS = {
  text_max_bytes: 65_536,
  screenshots: { max: 4, max_bytes: 524_288 },
  dashboard: { max_files: 400, max_bytes: 4_194_304 },
};
const PLAIN_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

function fail(message: string, code = 1): never {
  process.stderr.write(`launch radar: ${message}\n`);
  process.exit(code);
}

/** --name <value> or --name=<value> from the arguments, else the fallback. */
function arg(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1]!;
  const eq = process.argv.find((a) => a.startsWith(`--${name}=`));
  return eq === undefined ? fallback : eq.slice(name.length + 3);
}

/** The snapshot's shape, checked before the model runs, so a bad input fails loudly and early. */
function parseSnapshot(text: string): { protocols: { slug: string }[]; watchlist: string[]; as_of: string } {
  const doc = JSON.parse(text) as Record<string, unknown>;
  if (!Array.isArray(doc.protocols) || !Array.isArray(doc.watchlist) || typeof doc.as_of !== 'string' || typeof doc.floor_usd !== 'number') {
    fail('the snapshot needs protocols[], watchlist[], as_of and floor_usd');
  }
  return doc as unknown as { protocols: { slug: string }[]; watchlist: string[]; as_of: string };
}

/** The gate's board rules, checked here so a broken model never reaches the scorer. Null when valid. */
function boardIssue(rows: BoardRow[], snapshot: { protocols: { slug: string }[]; watchlist: string[] }): string | null {
  if (rows.length < 100 || rows.length > 4000) return `${rows.length} rows, outside 100 to 4000`;
  const known = new Set(snapshot.protocols.map((p) => p.slug));
  const seen = new Set<string>();
  for (const [i, r] of rows.entries()) {
    if (!known.has(r.slug)) return `row ${i}: ${r.slug} is not in the snapshot`;
    if (seen.has(r.slug)) return `row ${i}: ${r.slug} appears twice`;
    seen.add(r.slug);
    if (r.rank !== i + 1) return `row ${i}: rank ${r.rank}, expected ${i + 1}`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd < 1 || r.implied_value_usd > 1e14) return `row ${i}: implied value ${r.implied_value_usd}`;
    if (i > 0 && r.implied_value_usd > rows[i - 1]!.implied_value_usd) return `row ${i}: value rises with rank`;
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `row ${i}: ${r.farm_steps.length} farm steps`;
    const bad = r.farm_steps.find((s) => s.trim().length < 20 || s.trim().length > 600);
    if (bad !== undefined) return `row ${i}: a farm step of ${bad.trim().length} characters`;
  }
  if (new Set(rows.map((r) => r.implied_value_usd)).size < 2) return 'every implied value is the same';
  const missing = snapshot.watchlist.filter((s) => !seen.has(s));
  return missing.length > 0 ? `watchlist not covered: ${missing.slice(0, 5).join(', ')}` : null;
}

/** Copy one directory's regular files (no dot-files) into `to`; returns the names copied, sorted. */
function copyFiles(from: string, to: string): string[] {
  if (!existsSync(from)) return [];
  mkdirSync(to, { recursive: true });
  const names = readdirSync(from).filter((n) => !n.startsWith('.') && statSync(join(from, n)).isFile()).sort();
  for (const n of names) copyFileSync(join(from, n), join(to, n));
  return names;
}

function main(): void {
  const input = arg('input', '/input');
  const file = input.endsWith('.json') ? input : join(input, 'snapshot.json');
  if (!existsSync(file)) fail(`no snapshot at ${file}: pass --input <snapshot.json|dir> or mount /input`, 2);
  const out = arg('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

  const raw = readFileSync(file, 'utf8');
  const snapshot = parseSnapshot(raw);
  const radar = model.buildRadar(snapshot);
  const issue = boardIssue(radar.board, snapshot);
  if (issue !== null) fail(`the board would fail the gate: ${issue}`);

  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'board.json'), `${JSON.stringify({ model: model.MODEL_VERSION, as_of: snapshot.as_of, fingerprint: radar.fingerprint, fit: radar.fit, stats: radar.stats, rows: radar.board })}\n`);
  // The page recomputes the radar from the raw snapshot with the same model.js and checks it against this fingerprint.
  writeFileSync(join(out, 'data.js'), `window.RADAR_SNAPSHOT = ${JSON.stringify(JSON.parse(raw))};\nwindow.RADAR_FINGERPRINT = ${JSON.stringify(radar.fingerprint)};\n`);

  const dash = copyFiles(join(here, 'dashboard'), join(out, 'dashboard'));
  for (const need of ['index.html', 'app.css', 'app.js', 'model.js']) if (!dash.includes(need)) fail(`dashboard/${need} is missing`);
  const shots = copyFiles(join(here, 'screenshots'), join(out, 'screenshots'));
  if (shots.length < 3 || shots.length > 4) fail(`screenshots/ holds ${shots.length} images: hand in 3 or 4`);
  const badName = shots.find((n) => !PLAIN_NAME.test(n));
  if (badName !== undefined) fail(`screenshots/${badName}: use letters, digits and . _ -`);

  // Last: the scorer rebuilds the dossier from /output and compares bytes.
  writeFileSync(join(out, 'dossier.json'), buildDossier(out, DOSSIER_CAPS));

  const s = radar.stats;
  process.stdout.write(
    `launch radar: ${s.protocols} protocols, watchlist ${s.watchlist_covered}/${s.watchlist}, ${s.ranked} ranked (${s.early} early), ${s.set_aside} set aside, ${s.priced} priced tokens trained on\n` +
      `launch radar: value ~ TVL^${radar.fit.weights[1]}, held-out miss x${radar.fit.loo_miss}, terms kept: ${radar.fit.kept.join(', ') || 'none'}; fingerprint ${radar.fingerprint}\n` +
      `launch radar: wrote board.json, data.js, dashboard/ (${dash.length} files), screenshots/ (${shots.length}) and dossier.json to ${out}\n`,
  );
}

main();
