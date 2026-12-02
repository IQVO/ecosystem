#!/usr/bin/env node
// One service per bounded context. Runs after the generators (`postgenerate`), idempotent.
//
// generator-asyncapi writes the context service `<ctx>` (events); generator-openapi writes a TRANSIENT
// `<ctx>-api` service (REST). Both generators cannot share one service id: their spec versions differ (the REST
// side would version the events service, or stamp its own version onto every REST message and move their
// URLs), and the last writer wins the name. So the REST service is generated separately and folded in here:
//
//   1. frontmatter of `<ctx>`: name = the context name; `specifications` = the asyncapi entry + every OpenAPI
//      entry of `<ctx>-api` (array form); receives/sends = union by id (the fresh REST pointer wins, so a REST
//      version bump lands; REST ids keep their `<ctx>-api-<operationId>` shape); badges, owners, writesTo,
//      readsFrom = union. id, version, summary, schemaPath (asyncapi.yaml) stay the events service's.
//   2. body of `<ctx>`: the header row `REST API` points at the page's own `## REST API` section, which is
//      inserted (once: bodies are preserved like the generators preserve them) from the `<ctx>-api` body.
//   3. files: the OpenAPI spec copies and the REST message pages (`queries/`, `commands/`, `events/`) move into
//      `<ctx>/`, merged file by file into existing page dirs (their `versioned/` history is kept).
//   4. `<ctx>-api/` is deleted, including its own `versioned/` service history.
//   5. the domain's `services:` list drops `<ctx>-api` (generator-openapi re-adds it on every run).
//   6. nginx.legacy-service-ids.map gains `<ctx>-api` and `<ctx>-api/<ver>` (every version the folded service
//      had) -> `<ctx>` / `<ctx>/<version>`: nginx.conf answers the old URLs with a 301. Existing keys are never
//      rewritten (frozen history, like nginx.legacy-event-ids.map).
//
// When generator-openapi skipped a spec ('Failed to parse', no `<ctx>-api` written), the `<ctx>` service keeps
// the REST part preserved from the previous run. Usage: node scripts/merge-context-services.mjs [--dry-run]
import fs from 'node:fs';
import path from 'node:path';
import { dump, load } from 'js-yaml';

import { CONTEXTS } from '../catalog.contexts.mjs';
import { apiServiceMarkdown, DOMAIN_SERVICES_NOTE, restApiCell, serviceName } from '../catalog.markdown.mjs';

const DRY = process.argv.includes('--dry-run');
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const DOMAINS = path.join(ROOT, 'domains');
const MAP_FILE = path.join(ROOT, 'nginx.legacy-service-ids.map');
const MESSAGE_DIRS = ['queries', 'commands', 'events'];

// --- frontmatter io ------------------------------------------------------------------------------------------
function read(file) {
  const text = fs.readFileSync(file, 'utf8');
  const m = /^---\n([\s\S]*?)\n?---\n?([\s\S]*)$/.exec(text);
  if (!m) throw new Error(`${file}: no frontmatter`);
  return { fm: load(m[1]) ?? {}, body: m[2] };
}
// Content of `file`, or null when it does not exist. The read itself is the check (one call, no window between
// an existence probe and the access); ONLY ENOENT means "absent", every other read error still throws.
function readIfPresent(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}
function write(file, { fm, body }) {
  const text = `---\n${dump(fm, { lineWidth: 80 })}---\n${body.trim()}\n`;
  if (!DRY && readIfPresent(file) !== text) fs.writeFileSync(file, text);
}

// --- merge helpers -------------------------------------------------------------------------------------------
const unionBy = (key, ...lists) => {
  const out = new Map();
  for (const list of lists) for (const item of list ?? []) out.set(key(item), item); // later list wins
  return [...out.values()];
};
const pointerUnion = (preserved, fresh) => {
  // keep the preserved order, replace in place with the fresh pointer (same id), append new ones
  const freshById = new Map((fresh ?? []).map((p) => [p.id, p]));
  const out = (preserved ?? []).map((p) => freshById.get(p.id) ?? p);
  const seen = new Set(out.map((p) => p.id));
  for (const p of fresh ?? []) if (!seen.has(p.id)) out.push(p);
  return unionBy((p) => JSON.stringify(p), out);
};
const toSpecEntries = (specs) => {
  if (!specs) return [];
  if (Array.isArray(specs)) return specs.filter((s) => s?.type && s?.path);
  return [
    ...(specs.asyncapiPath ? [{ type: 'asyncapi', path: specs.asyncapiPath }] : []),
    ...(specs.openapiPath ? [{ type: 'openapi', path: specs.openapiPath }] : []),
    ...(specs.graphqlPath ? [{ type: 'graphql', path: specs.graphqlPath }] : []),
  ];
};
const versionsOf = (dir) => {
  const out = [];
  const cur = path.join(dir, 'index.mdx');
  if (fs.existsSync(cur)) out.push(String(read(cur).fm.version));
  const vdir = path.join(dir, 'versioned');
  if (fs.existsSync(vdir)) {
    for (const v of fs.readdirSync(vdir)) if (fs.existsSync(path.join(vdir, v, 'index.mdx'))) out.push(String(read(path.join(vdir, v, 'index.mdx')).fm.version ?? v));
  }
  return [...new Set(out)];
};
// copy src over dst, file by file (dst-only files and dst's versioned/ history survive)
function mergeDir(src, dst) {
  if (DRY) return;
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) mergeDir(s, d);
    else fs.copyFileSync(s, d);
  }
}

// The REST section of the transient `<ctx>-api` body: from `## REST API` up to `## Architecture diagram`.
function restSection(apiBody) {
  const start = apiBody.search(/^## REST API$/m);
  if (start >= 0) return apiBody.slice(start).replace(/\n## Architecture diagram[\s\S]*$/, '').trim() + '\n';
  // pre-merge body shape (header table, the 'This service groups…' paragraph, then the spec description):
  // keep the spec description, take the section head from the current template
  const lines = apiBody.split('\n');
  let last = -1;
  lines.forEach((l, i) => { if (l.startsWith('|')) last = i; });
  const description = lines
    .slice(last + 1)
    .join('\n')
    .replace(/^\s*This service groups the context's synchronous surface:[\s\S]*?fleet-wide\.\n?/, '')
    .replace(/\n## Architecture diagram[\s\S]*$/, '')
    .trim();
  return `${apiServiceMarkdown({ markdown: description }).trim()}\n`;
}

function mergeBody(ctx, body, apiBody, openapiFiles) {
  let out = body;
  // header row: the old link to the `<ctx>-api` page, or a stale file list
  out = out.replace(/^\| REST API \|.*\|$/m, `| REST API | ${restApiCell(openapiFiles)} |`);
  if (apiBody != null && !/^## REST API$/m.test(out)) {
    out = out.replace(/^## Contract$/m, '## Event contract');
    const section = restSection(apiBody);
    const at = out.search(/^## Architecture diagram$/m);
    out = at < 0 ? `${out.trimEnd()}\n\n${section}` : `${out.slice(0, at)}${section}\n${out.slice(at)}`;
  }
  return out;
}

// --- legacy URL map --------------------------------------------------------------------------------------------
const MAP_HEADER = `# Frozen legacy table: pre-merge REST service ids -> the context service that absorbed them
# (scripts/merge-context-services.mjs). nginx.conf answers /…/services/<ctx>-api[/<ver>]/… with a 301 to
# /…/services/<ctx>[/<version>]/…; keys are never rewritten once written.
`;
const legacyMap = new Map();
// one read is the check (see readIfPresent): no existence probe here either, the write below must not depend on one
for (const line of (readIfPresent(MAP_FILE) ?? '').split('\n')) {
  const m = /^([^\s#]+)\s+([^\s;]+);$/.exec(line.trim());
  if (m) legacyMap.set(m[1], m[2]);
}
const addLegacy = (k, v) => { if (!legacyMap.has(k)) legacyMap.set(k, v); };

// --- main ----------------------------------------------------------------------------------------------------
const report = [];
for (const dom of fs.readdirSync(DOMAINS)) {
  const servicesDir = path.join(DOMAINS, dom, 'services');
  if (!fs.existsSync(servicesDir)) continue;
  const folded = [];
  for (const dir of fs.readdirSync(servicesDir).sort()) {
    const ctx = dir.replace(/-api$/, '');
    if (dir === ctx || !CONTEXTS[ctx]) continue;
    const apiDir = path.join(servicesDir, dir);
    const ctxDir = path.join(servicesDir, ctx);
    const apiIndex = path.join(apiDir, 'index.mdx');
    if (!fs.existsSync(apiIndex)) throw new Error(`${apiDir}: no index.mdx (half-written tree?)`);
    const api = read(apiIndex);
    const apiVersions = versionsOf(apiDir);
    const ctxIndex = path.join(ctxDir, 'index.mdx');

    if (!DRY) fs.mkdirSync(ctxDir, { recursive: true });
    const svc = fs.existsSync(ctxIndex)
      ? read(ctxIndex)
      : { fm: { id: ctx, name: serviceName(ctx), version: api.fm.version, summary: api.fm.summary }, body: '' };

    const openapi = toSpecEntries(api.fm.specifications).filter((s) => s.type === 'openapi');
    const kept = toSpecEntries(svc.fm.specifications).filter((s) => s.type !== 'openapi');
    const specifications = [
      ...kept.map((s) => (s.type === 'asyncapi' ? { ...s, name: s.name ?? `${serviceName(ctx)} Events` } : s)),
      ...openapi,
    ];
    const fm = { ...svc.fm };
    fm.id = ctx;
    fm.name = serviceName(ctx);
    if (!fm.schemaPath) fm.schemaPath = specifications[0]?.path;
    fm.specifications = specifications;
    fm.badges = unionBy((b) => b.content, svc.fm.badges, api.fm.badges);
    fm.owners = [...new Set([...(svc.fm.owners ?? []), ...(api.fm.owners ?? [])])];
    fm.sends = pointerUnion(svc.fm.sends, api.fm.sends);
    fm.receives = pointerUnion(svc.fm.receives, api.fm.receives);
    for (const k of ['writesTo', 'readsFrom']) {
      const v = unionBy((x) => `${x.id}@${x.version ?? ''}`, svc.fm[k], api.fm[k]);
      if (v.length) fm[k] = v;
      else delete fm[k];
    }
    if (!fm.badges.length) delete fm.badges;
    const body = mergeBody(ctx, svc.body || '## Architecture diagram\n<NodeGraph />\n', api.body, openapi.map((s) => s.path));
    write(ctxIndex, { fm, body });

    // spec copies + REST message pages
    for (const s of openapi) {
      const f = path.join(apiDir, s.path);
      if (fs.existsSync(f) && !DRY) fs.copyFileSync(f, path.join(ctxDir, s.path));
    }
    let pages = 0;
    for (const kind of MESSAGE_DIRS) {
      const src = path.join(apiDir, kind);
      if (!fs.existsSync(src)) continue;
      for (const page of fs.readdirSync(src)) {
        mergeDir(path.join(src, page), path.join(ctxDir, kind, page));
        pages++;
      }
    }
    if (!DRY) fs.rmSync(apiDir, { recursive: true, force: true });

    addLegacy(dir, ctx);
    for (const v of apiVersions) addLegacy(`${dir}/${v}`, `${ctx}/${fm.version}`);
    folded.push({ id: ctx, version: fm.version });
    report.push(`${dom}: ${dir} -> ${ctx} (${pages} REST pages, versions ${apiVersions.join(',')})`);
  }

  // domain services list + body note (every domain index, also when nothing was folded this run)
  for (const domIndex of [path.join(DOMAINS, dom, 'index.mdx')]) {
    if (!fs.existsSync(domIndex)) continue;
    const d = read(domIndex);
    const before = JSON.stringify(d.fm.services ?? []);
    const services = (d.fm.services ?? []).filter((s) => {
      const ctx = String(s.id).replace(/-api$/, '');
      return !(s.id !== ctx && CONTEXTS[ctx]);
    });
    for (const f of folded) if (!services.some((s) => s.id === f.id)) services.push(f);
    const body = d.body.replace(
      /^Each bounded context below is documented twice:[\s\S]*?where one exists\)\.$/m,
      DOMAIN_SERVICES_NOTE,
    );
    if (JSON.stringify(services) !== before || body !== d.body) {
      write(domIndex, { fm: { ...d.fm, services: unionBy((s) => `${s.id}@${s.version}`, services) }, body });
    }
  }
}

if (legacyMap.size) {
  const lines = [...legacyMap.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => `${k} ${v};`);
  const text = `${MAP_HEADER}${lines.join('\n')}\n`;
  if (!DRY && readIfPresent(MAP_FILE) !== text) fs.writeFileSync(MAP_FILE, text);
}
console.log(`merge-context-services: folded ${report.length} REST service(s)${DRY ? ' (dry run)' : ''}`);
for (const r of report) console.log(`  ${r}`);
