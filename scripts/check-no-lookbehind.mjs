// Fails when src/ or the built bundle (dist/) contains a regex lookbehind, (?<= or (?<!.
// The desktop app runs in the system WebView. Older WebKit (macOS 12 Monterey, Safari 15) cannot parse lookbehind,
// and because the app is one bundle, a single such regex leaves the whole window blank (#652).
// esbuild does not help: for older targets it only turns the literal into new RegExp(…), which throws at runtime.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const LOOKBEHIND = /\(\?<[=!]/;

const files = [];
const walk = (dir, ext) => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, ext);
    else if (ext.test(name) && !/\.d\.ts$/.test(name)) files.push(p);
  }
};
walk(join(ROOT, 'src'), /\.(ts|tsx|js|mjs)$/);
// The build also holds the dependencies, so a lookbehind from a package update is caught too (CI builds first)
if (existsSync(join(ROOT, 'dist'))) walk(join(ROOT, 'dist'), /\.(js|mjs)$/);

const problems = [];
for (const file of files) {
  readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
    const m = LOOKBEHIND.exec(line);
    if (!m) return;
    const code = line.trim();
    if (code.startsWith('//') || code.startsWith('*') || code.startsWith('/*')) return;
    const at = line.slice(Math.max(0, m.index - 40), m.index + 40).trim();
    problems.push(`${relative(ROOT, file).split(sep).join('/')}:${i + 1}: …${at}…`);
  });
}

if (problems.length) {
  console.error('Regex lookbehind (?<= / (?<! is not allowed: older system WebKit (macOS 12) cannot parse it (#652).');
  console.error('Match the character before and keep it, or match the excluded case as its own alternative:');
  for (const p of problems) console.error('  ' + p);
  process.exit(1);
}
console.log(`check-no-lookbehind: ${files.length} files clean`);
