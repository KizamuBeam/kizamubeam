// Display unit (mm/inch): formatting, parsing of typed lengths and persistence.
// Run: npm run test:units
import assert from 'node:assert/strict';

const store = new Map<string, string>();
(globalThis as { localStorage?: unknown }).localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
};

const { evalExpr } = await import('../src/dom');
const units = await import('../src/units');

// Default is millimetres; behaviour of evalExpr without a display unit is unchanged
assert.equal(units.displayUnit(), 'mm');
assert.equal(evalExpr('10'), 10);
assert.equal(evalExpr('10in'), 254);
assert.equal(evalExpr('2*(3+4)cm'), 140);
assert.equal(evalExpr('1,5'), 1.5);
assert.equal(evalExpr('abc'), null);

// Numbers without a unit count in the display unit; explicit units still win
const IN = 25.4;
assert.equal(evalExpr('2', IN), 50.8);
assert.equal(evalExpr('10mm', IN), 10);
assert.ok(Math.abs(evalExpr('1+10mm', IN)! - 35.4) < 1e-9);
assert.ok(Math.abs(evalExpr('2*3in', IN)! - 152.4) < 1e-9);
assert.equal(evalExpr('1/2', IN), 12.7);
assert.equal(evalExpr('x', IN), null);

// Formatting
assert.equal(units.fmtLen(12.345), '12.35');
assert.equal(units.fmtLen(1234.5), '1234.5');
assert.equal(units.fmtLen(25.4, 'in'), '1.000');
assert.equal(units.fmtLen(12.7, 'in'), '0.500');
assert.equal(units.fmtLenUnit(50.8, 'in'), '2.000 in');
assert.equal(units.withUnit('Breite (mm)', 'in'), 'Breite (in)');
assert.equal(units.withUnit('Breite (mm)', 'mm'), 'Breite (mm)');

// Switching notifies listeners and is remembered
let seen: string[] = [];
const stop = units.onDisplayUnit((u) => seen.push(u));
units.setDisplayUnit('in');
units.setDisplayUnit('in');
assert.deepEqual(seen, ['in']);
assert.equal(units.displayUnit(), 'in');
assert.equal(units.unitMm(), 25.4);
assert.equal(units.unitLabel(), 'in');
assert.equal(store.get('kizamubeam.displayUnit'), 'in');
assert.equal(units.fmtLen(254), '10.000');
assert.equal(units.toUnit(254), 10);
assert.equal(units.fromUnit(10), 254);
units.setDisplayUnit('cm' as never);
assert.equal(units.displayUnit(), 'in');
stop();
units.setDisplayUnit('mm');
assert.deepEqual(seen, ['in']);
assert.equal(store.get('kizamubeam.displayUnit'), 'mm');

console.log('display units: ok');
