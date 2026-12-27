// Files the app was started with ("Open with", command line). Run: npm run test:startup-files
import { strict as assert } from 'node:assert';
import { openStartupFiles, startupFileOpener } from '../src/startupFiles';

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

// Second launch while the first file is still loading: one after the other, nothing twice, nothing lost
{
  const queue = ['first.svg'];
  const log: string[] = [];
  const open = startupFileOpener({
    take: async () => queue.splice(0),
    isProject: () => false,
    openProject: async () => assert.fail('no project here'),
    importFile: async (p) => {
      log.push(`start ${p}`);
      await new Promise((r) => setTimeout(r, 5));
      log.push(`end ${p}`);
    },
    error: (p, e) => assert.fail(`${p}: ${e}`),
  });
  const first = open();
  await new Promise((r) => setTimeout(r, 1));
  queue.push('second.svg');
  await Promise.all([first, open(), open()]);
  assert.deepEqual(log, ['start first.svg', 'end first.svg', 'start second.svg', 'end second.svg']);
}
console.log('ok   startup files');
