// One page that never finishes must not cost the run the other pages (2026-12-14: 40-minute job timeout, nothing saved).
// Serves stub pages from localhost, with rekt.html stuck in an endless loop, and checks the files are still written.
// Run from the repo root, with playwright installed:  node scripts/snapshot.budget.test.mjs [path/to/snapshot.mjs]
// Optional env: CHROME=<chromium executable>. Takes about 4 minutes (the script's own 75 s cooldown is real).
// Also checks that an aborted roster build stops and leaves no file behind. No live site is contacted.
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildRoster, mondayOf } from './roster.mjs';

const script = resolve(process.argv[2] || 'scripts/snapshot.mjs');
const pages = {
  '/copy.html': '<span id="connTxt">Error</span>',
  '/signals.html': '<span id="connTxt">Live stub</span><span id="cPrice">$12,345</span>',
  '/rekt.html': '<span id="connTxt">Error</span><script>setTimeout(() => { for (;;); }, 300)</script>',
};
const srv = createServer((q, r) => { const b = pages[q.url.split('?')[0]]; r.writeHead(b ? 200 : 404, { 'content-type': 'text/html' }); r.end(b || 'none'); });
await new Promise(r => srv.listen(0, '127.0.0.1', r));
const site = 'http://127.0.0.1:' + srv.address().port, cwd = mkdtempSync(join(tmpdir(), 'snap-'));
mkdirSync(join(cwd, 'data'));
writeFileSync(join(cwd, `data/copy-roster-${mondayOf(Date.now())}.json`), '{}');   // already there: no live roster build on Mondays
const child = spawn(process.execPath, [script], { cwd, stdio: 'inherit', env: { ...process.env, SITE: site, TRADOOOR: site, WAIT_SCALE: '0.01', BUDGET_MIN: '3' } });
const kill = setTimeout(() => child.kill('SIGKILL'), 5 * 60e3);
const code = await new Promise(r => child.on('exit', (c, s) => r(s || c)));
clearTimeout(kill); srv.close();

// roster: 60 eligible rows, aborted 100 ms in, while the per-trader calls are running
const root = process.cwd(); process.chdir(cwd);
const row = i => ({ ethAddress: '0x' + String(i).padStart(40, '0'), accountValue: '50000', windowPerformances: [['month', { vlm: '2000000', pnl: '10', roi: '0.5' }]] });
let calls = 0, rosterErr = null;
const fake = async url => { calls++; return { ok: true, json: async () => /leaderboard/.test(url) ? { leaderboardRows: Array.from({ length: 60 }, (_, i) => row(i)) } : [] }; };
try { await buildRoster('2000-01-03', { fetch: fake, pace: 10, signal: AbortSignal.timeout(100) }); } catch (e) { rosterErr = e; }
const callsAtAbort = calls; await new Promise(r => setTimeout(r, 300));
const rosterStopped = !!rosterErr && calls === callsAtAbort && calls > 1 && !existsSync('data/copy-roster-2000-01-03.json');
process.chdir(root);

const read = f => { const p = join(cwd, 'data/live', f); return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : null; };
const latest = read('latest.json'), sig = read('signals.json');
const checks = {
  'exits by itself with code 0': code === 0,
  'latest.json written': !!latest,
  'signals page kept': !!(sig && sig.chips && sig.chips[0] === '$12,345'),
  'history.json has one row': (read('history.json') || []).length === 1,
  'aborted roster stops and writes nothing': rosterStopped,
  'stuck page recorded as an error': !!(latest && latest.pages.rekt && /time budget/.test(latest.pages.rekt.error || '')),
};
rmSync(cwd, { recursive: true, force: true });
for (const [k, v] of Object.entries(checks)) console.log(v ? 'PASS' : 'FAIL', k);
process.exit(Object.values(checks).every(Boolean) ? 0 : 1);
