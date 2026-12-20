#!/usr/bin/env node
// Runs after the generators (`postgenerate`), idempotent. When a message id changes case the generators write
// `examples/fooBar.json` and leave the old `examples/FooBar.json` behind. On a case-insensitive checkout (macOS,
// Windows) the two are one file: git shows it modified after every checkout and its content depends on the order
// the files were written. Within one `examples/` directory, files whose names differ only by case are reduced to
// ONE: the one the generator wrote last (newest mtime), the lower-camel name on a tie.
// Usage: node scripts/dedupe-example-case.mjs [--dry-run] [root]   (root defaults to ./domains)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export function dedupeExampleCase(root, { dry = false } = {}) {
  const removed = [];
  const walk = (dir) => {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    if (path.basename(dir) === 'examples') {
      const groups = new Map();
      for (const e of entries) {
        if (!e.isFile()) continue;
        const key = e.name.toLowerCase();
        groups.set(key, [...(groups.get(key) ?? []), e.name]);
      }
      for (const names of groups.values()) {
        if (names.length < 2) continue;
        const stat = (n) => fs.statSync(path.join(dir, n)).mtimeMs;
        const lowerFirst = (n) => (n[0] === n[0].toLowerCase() ? 0 : 1);
        names.sort((a, b) => stat(b) - stat(a) || lowerFirst(a) - lowerFirst(b) || a.localeCompare(b));
        for (const stale of names.slice(1)) {
          removed.push(path.join(dir, stale));
          if (!dry) fs.rmSync(path.join(dir, stale));
        }
      }
    }
    for (const e of entries) if (e.isDirectory()) walk(path.join(dir, e.name));
  };
  if (fs.existsSync(root)) walk(root);
  return removed;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const dry = args.includes('--dry-run');
  const root = path.resolve(args.find((a) => !a.startsWith('--')) ?? path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'domains'));
  const removed = dedupeExampleCase(root, { dry });
  for (const f of removed) console.log(`${dry ? 'would remove' : 'removed'} stale case-variant example: ${path.relative(root, f)}`);
  console.log(`dedupe-example-case: ${removed.length} stale file(s)${dry ? ' (dry run)' : ''}`);
}
