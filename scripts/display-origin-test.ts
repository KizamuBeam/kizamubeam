// Shown coordinates follow the controller origin (#681): rulers, grid, position fields and the cursor count from
// the corner set in the device settings. Run: npm run test:display-origin
import './core-fixtures-env';
import assert from 'node:assert/strict';
import { Editor } from '../src/editor';
import { newDoc } from '../src/model';

const editor = (flip?: [boolean, boolean]) => {
  const ed = Object.create(Editor.prototype) as Editor;
  ed.doc = newDoc();
  ed.doc.bed = { w: 400, h: 300 };
  if (flip) ed.displayFlip = flip;
  return ed;
};

// Front left (default, also for fixtures without the field): x from the left, y from the bottom
assert.deepEqual(editor().toDisplay({ x: 10, y: 20 }), { x: 10, y: 280 });
assert.deepEqual(editor([false, false]).toDisplay({ x: 10, y: 20 }), { x: 10, y: 280 });
// Rear left: both zeros meet at the top left of the workspace
assert.deepEqual(editor([false, true]).toDisplay({ x: 10, y: 20 }), { x: 10, y: 20 });
// Rear right and front right count x from the right
assert.deepEqual(editor([true, true]).toDisplay({ x: 10, y: 20 }), { x: 390, y: 20 });
assert.deepEqual(editor([true, false]).toDisplay({ x: 10, y: 20 }), { x: 390, y: 280 });
// A typed value turns back into the same document point
for (const f of [[false, false], [false, true], [true, true], [true, false]] as [boolean, boolean][]) {
  const ed = editor(f);
  assert.deepEqual(ed.toDisplay(ed.toDisplay({ x: 12.5, y: 77 })), { x: 12.5, y: 77 });
}
console.log('display origin tests passed');
