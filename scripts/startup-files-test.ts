// Files the app was started with ("Open with", double click). Run: npm run test:startup-files
import { strict as assert } from 'node:assert';
import { openStartupFiles } from '../src/startupFiles';

const run = async (paths: string[], broken = '') => {
  const log: string[] = [];
  const act = (what: string) => async (p: string) => {
    if (p === broken) throw new Error('unreadable');
    log.push(`${what} ${p}`);
  };
  await openStartupFiles({
    take: async () => paths,
    isProject: (p) => /\.(kzb|lbrn2)$/i.test(p),
    openProject: act('project'),
    importFile: act('import'),
    error: (p, e) => log.push(`error ${p}: ${(e as Error).message}`),
  });
  return log;
};

assert.deepEqual(await run([]), []);
assert.deepEqual(await run(['C:\\a\\sheet.lbrn2', 'C:\\a\\logo.svg']), ['project C:\\a\\sheet.lbrn2', 'import C:\\a\\logo.svg']);
assert.deepEqual(await run(['bad.kzb', 'good.kzb'], 'bad.kzb'), ['error bad.kzb: unreadable', 'project good.kzb']);
console.log('ok   startup files');
