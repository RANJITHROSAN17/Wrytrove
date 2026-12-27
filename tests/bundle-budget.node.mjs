import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BUNDLE_BUDGET, evaluateBundleBudget } from '../scripts/check-bundle-budget.mjs';

const asset = (over = {}) => ({
  file: 'assets/index-abc.js',
  rawBytes: 800_000,
  gzipBytes: 240_000,
  isEntry: true,
  isDynamicEntry: false,
  manifestKey: 'index.html',
  ...over,
});
const exportAsset = (over = {}) => asset({
  file: 'assets/export-document-def.js',
  rawBytes: 112_000,
  gzipBytes: 49_000,
  isEntry: false,
  isDynamicEntry: true,
  manifestKey: 'src/export-document.ts',
  ...over,
});

test('bundle budget passes at the measured baseline shape', () => {
  const result = evaluateBundleBudget([asset(), exportAsset()]);
  assert.equal(result.ok, true, result.failures.join('; '));
  assert.equal(result.totalRawBytes, 912_000);
});

test('bundle budget rejects entry growth past raw and gzip limits', () => {
  const raw = evaluateBundleBudget([asset({ rawBytes: BUNDLE_BUDGET.entryRawBytes + 1 }), exportAsset()]);
  assert.equal(raw.ok, false);
  assert.match(raw.failures.join('\n'), /Entry JS is .* bytes raw, over/);
  const gzip = evaluateBundleBudget([asset({ gzipBytes: BUNDLE_BUDGET.entryGzipBytes + 1 }), exportAsset()]);
  assert.equal(gzip.ok, false);
  assert.match(gzip.failures.join('\n'), /Entry JS is .* bytes gzip, over/);
});

test('bundle budget rejects total JS growth and a missing entry', () => {
  const total = evaluateBundleBudget([asset(), exportAsset({ rawBytes: 2_000_000 })]);
  assert.equal(total.ok, false);
  assert.match(total.failures.join('\n'), /Total JS is/);
  const noEntry = evaluateBundleBudget([exportAsset()]);
  assert.equal(noEntry.ok, false);
  assert.match(noEntry.failures.join('\n'), /No entry asset/);
});

test('Print / Export must stay a dynamic entry chunk', () => {
  const missing = evaluateBundleBudget([asset()]);
  assert.equal(missing.ok, false);
  assert.match(missing.failures.join('\n'), /no "src\/export-document\.ts" asset/);
  const statical = evaluateBundleBudget([asset(), exportAsset({ isDynamicEntry: false })]);
  assert.equal(statical.ok, false);
  assert.match(statical.failures.join('\n'), /not a dynamic entry/);
});
