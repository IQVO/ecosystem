import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { dedupeExampleCase } from './dedupe-example-case.mjs';

function fixture(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dedupe-'));
  for (const [rel, mtime] of Object.entries(files)) {
    const f = path.join(root, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, rel);
    fs.utimesSync(f, mtime, mtime);
  }
  return root;
}
const left = (root, dir) => fs.readdirSync(path.join(root, dir)).sort();
// Case-insensitive filesystems cannot hold the pair: the fixture needs a case-sensitive temp dir.
const caseSensitive = (() => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-'));
  fs.writeFileSync(path.join(d, 'a'), '');
  fs.writeFileSync(path.join(d, 'A'), '');
  return fs.readdirSync(d).length === 2;
})();

test('keeps the newest of two names that differ only by case', { skip: !caseSensitive }, () => {
  const root = fixture({ 'ev/examples/Foo.json': 100, 'ev/examples/foo.json': 200, 'ev/examples/bar.json': 50 });
  const removed = dedupeExampleCase(root);
  assert.equal(removed.length, 1);
  assert.deepEqual(left(root, 'ev/examples'), ['bar.json', 'foo.json']);
});

test('a tie keeps the lower-camel name', { skip: !caseSensitive }, () => {
  const root = fixture({ 'ev/examples/Foo.json': 100, 'ev/examples/foo.json': 100 });
  dedupeExampleCase(root);
  assert.deepEqual(left(root, 'ev/examples'), ['foo.json']);
});

test('the newest wins even when it is the PascalCase one', { skip: !caseSensitive }, () => {
  const root = fixture({ 'ev/examples/Foo.json': 300, 'ev/examples/foo.json': 100 });
  dedupeExampleCase(root);
  assert.deepEqual(left(root, 'ev/examples'), ['Foo.json']);
});

test('dry run removes nothing; other directories and distinct names are untouched; second run is a no-op', { skip: !caseSensitive }, () => {
  const root = fixture({ 'ev/examples/Foo.json': 100, 'ev/examples/foo.json': 200, 'ev/other/Foo.json': 1, 'ev/other/foo.json': 2, 'ev/examples/baz.json': 1 });
  assert.equal(dedupeExampleCase(root, { dry: true }).length, 1);
  assert.equal(left(root, 'ev/examples').length, 3);
  assert.equal(dedupeExampleCase(root).length, 1);
  assert.equal(dedupeExampleCase(root).length, 0);
  assert.deepEqual(left(root, 'ev/other'), ['Foo.json', 'foo.json']);
});

test('a missing root is not an error', () => {
  assert.deepEqual(dedupeExampleCase(path.join(os.tmpdir(), 'no-such-dir-dedupe')), []);
});
