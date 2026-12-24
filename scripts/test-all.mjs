// Runs every "test:*" script from package.json, a few at a time, and prints a summary.
// The Rust core tests (test:core) need cargo and run as their own CI step.
// Usage: npm run test:all [-- name-filter]   e.g. npm run test:all -- sketch
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';

const SKIP = new Set(['test:all', 'test:core']);
const filter = process.argv[2] ?? '';
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const names = Object.keys(pkg.scripts)
  .filter((n) => n.startsWith('test:') && !SKIP.has(n) && n.includes(filter))
  .sort();
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const jobs = Math.max(1, Math.min(4, availableParallelism()));

function run(name) {
  return new Promise((resolve) => {
    const start = Date.now();
    const child = spawn(npm, ['run', '-s', name], { shell: process.platform === 'win32', env: { ...process.env, FORCE_COLOR: '0' } });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('close', (code) => resolve({ name, code, out, ms: Date.now() - start }));
  });
}

const queue = [...names];
const results = [];
await Promise.all(
  Array.from({ length: jobs }, async () => {
    for (let name = queue.shift(); name; name = queue.shift()) {
      const r = await run(name);
      results.push(r);
      console.log(`${r.code === 0 ? 'ok  ' : 'FAIL'} ${name} (${(r.ms / 1000).toFixed(1)} s)`);
    }
  }),
);

const failed = results.filter((r) => r.code !== 0).sort((a, b) => a.name.localeCompare(b.name));
for (const r of failed) {
  console.log(`\n===== ${r.name} (exit ${r.code}) =====`);
  console.log(r.out.split('\n').slice(-60).join('\n'));
}
console.log(`\n${results.length - failed.length} of ${results.length} test scripts passed.`);
if (failed.length) {
  console.log(`Failed: ${failed.map((r) => r.name).join(', ')}`);
  process.exit(1);
}
