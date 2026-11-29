// Page bodies for generated catalog resources. The generators only emit the spec text and a
// graph; these templates add what a reader needs to place a resource: what it is for, where it
// sits in the DDD map, which topics it publishes/consumes and how its messages are enveloped.
import fs from 'node:fs';

import { CONTEXTS, SUBDOMAINS } from './catalog.contexts.mjs';
import { derive } from './scripts/check-orphan-events.mjs';

const REPO = (ctx) => `https://github.com/IQVO/${ctx}`;
const code = (s) => '`' + s + '`';

// Types excused from having a consumer, from the same derivation the CI sensor
// runs (native `x-no-consumer-reason` on the producer, or the
// specs/no-consumer-reasons.yaml allowlist). Cached: one scan per generate,
// not one per event page. A reason starting with `pending:` is transitional
// and renders verbatim.
let noConsumerByType;
function noConsumerReasonFor(type) {
  if (!noConsumerByType) {
    noConsumerByType = new Map(derive().reasoned.map((r) => [r.type, r.reason]));
  }
  return type ? noConsumerByType.get(type) : undefined;
}

// Same rule as the generators: leave code spans/blocks alone, escape what breaks MDX elsewhere.
// The order is load-bearing — each escape must come after the escapes it is built from,
// or the sanitizer itself can be neutralised by input containing those characters:
//   • `\` first: otherwise an input `\{` would become `\\{`, an escaped backslash
//     followed by a live, unescaped `{` (the exact hole js/incomplete-sanitization flags);
//   • `&` before `<`: otherwise an input `&lt;` would smuggle a literal `<` through the
//     `&lt;` escape as a pre-cooked entity.
export function escapeMdx(text = '') {
  const kept = [];
  const masked = text.replace(/```[\s\S]*?```|`[^`\n]*`/g, (m) => {
    kept.push(m);
    return `__CODE_${kept.length - 1}__`;
  });
  return masked
    .replace(/\\/g, '\\\\')
    .replace(/&/g, '&amp;')
    .replace(/\{/g, '\\{')
    .replace(/}/g, '\\}')
    .replace(/</g, '&lt;')
    // `?? m`: a `__CODE_n__` that occurs in the input itself (not our placeholder)
    // must survive verbatim instead of collapsing to "undefined".
    .replace(/__CODE_(\d+)__/g, (m, i) => kept[Number(i)] ?? m);
}

const table = (rows) => rows.map(([k, v]) => `| ${k} | ${v} |`).join('\n');

// One service per bounded context: the service id is the context id and it carries BOTH contracts
// (`asyncapi.yaml` and the OpenAPI files). generator-asyncapi writes `<ctx>`, generator-openapi still writes a
// transient `<ctx>-api` (one generator per id merges badly), and scripts/merge-context-services.mjs folds that
// into `<ctx>` after every generate. REST message ids keep the `<ctx>-api-<operationId>` shape.
export const serviceName = (ctx) => ctx.split('-').map((w) => (w === 'wes' ? 'WES' : w.charAt(0).toUpperCase() + w.slice(1))).join(' ');

export const DOMAIN_SERVICES_NOTE = `Each bounded context below is ONE service carrying both of its contracts: the Kafka events (its AsyncAPI
file) and its REST API (its OpenAPI files, including the separate \`*-reports\` analytics binary where one exists).
The REST operations are listed as the service's queries (ids \`<context>-api-<operationId>\`).`;

// The `REST API` row of a context service's header table. `specFiles` = the OpenAPI file names the service
// carries (openapi.yaml, openapi-reports.yaml); the operations themselves are in the `## REST API` section.
export const restApiCell = (specFiles) =>
  specFiles.length ? `${specFiles.map(code).join('<br/>')} (see [REST API](#rest-api))` : 'none: this context publishes no REST contract';

const generatedSpec = (ctx, file) => new URL(`./.generated-specs/${ctx}/${file}`, import.meta.url);
const openapiFilesOf = (ctx) => ['openapi.yaml', 'openapi-reports.yaml'].filter((f) => fs.existsSync(generatedSpec(ctx, f)));

// CloudEvents naming per organization: warehouse types are
// com.warehouse.<subdomain>.<ctx>…, retail-network types are
// com.retailnetwork.<tier>.<ctx>… (the tier is the type segment, not the domain).
const ceOrg = (c) => SUBDOMAINS[c.subdomain]?.typeOrg ?? 'warehouse';
const ceSegment = (c) => c.ceSegment ?? c.subdomain;

const consumedTopics = (ctx, document) => {
  const own = new Set(CONTEXTS[ctx].topics);
  return [...document.channels().all()].map((c) => c.id()).filter((id) => !own.has(id));
};

export function domainMarkdown(id) {
  const sd = SUBDOMAINS[id];
  const rows = Object.entries(CONTEXTS)
    .filter(([, c]) => c.subdomain === id)
    .map(([ctx, c]) => `| [${ctx}](/docs/services/${ctx}) | ${c.classification} | ${c.tier} | ${escapeMdx(c.purpose)} |`);
  return `## Overview
${sd.description}

CloudEvents types in this domain follow \`${sd.typePattern ?? `com.warehouse.${id}.<bounded-context>.<entity>.<EventName>`}\`.
${DOMAIN_SERVICES_NOTE}

## Bounded contexts
| Context | Classification | Tier | Purpose |
|---|---|---|---|
${rows.join('\n')}

## Architecture diagram
<NodeGraph />
`;
}

export function eventsServiceMarkdown({ service, markdown, document }) {
  const ctx = service.id;
  const c = CONTEXTS[ctx];
  const consumed = consumedTopics(ctx, document);
  return `## Purpose
${escapeMdx(c.purpose)}

| | |
|---|---|
${table([
  ['Bounded context', code(ctx)],
  ['Domain', `${SUBDOMAINS[c.subdomain].name} (${code(c.subdomain)})`],
  ['DDD classification', c.classification],
  ['Tier', c.tier],
  ['Publishes (Kafka)', c.topics.map(code).join('<br/>')],
  ['Consumes (Kafka)', consumed.length ? consumed.map(code).join('<br/>') : 'nothing: this context is a pure publisher'],
  ['CloudEvents type prefix', code(`com.${ceOrg(c)}.${ceSegment(c)}.${ctx}.`)],
  ['Event source', code(`/${ceOrg(c)}/${ctx}`)],
  ['Repository', `[IQVO/${ctx}](${REPO(ctx)})`],
  ['REST API', restApiCell(openapiFilesOf(ctx))],
])}

Every message is a CloudEvents 1.0 structured-mode JSON document (\`application/cloudevents+json\`).
\`<ctx>.events\` topics carry the integration contract; \`<ctx>.analytics\` topics carry projector input for the
context's own reports and are never consumed by another context.

## Event contract
${markdown}`;
}

// Body of the transient `<ctx>-api` service generator-openapi writes. Only its `## REST API` section survives:
// scripts/merge-context-services.mjs inserts it into the `<ctx>` service page (before `## Architecture diagram`).
export function apiServiceMarkdown({ markdown }) {
  return `## REST API
The context's synchronous surface: the OLTP REST API (\`openapi.yaml\`) and, where the context has one, the
separate read-only reports API (\`openapi-reports.yaml\`) served by its \`*-reports\` binary from an isolated
analytical database. Endpoints are unauthenticated fleet-wide. Every operation is one of this service's queries,
id'd \`<context>-api-<operationId>\`.

${markdown}`;
}

export function messageMarkdown({ message, markdown }) {
  // Description arrives pre-escaped from scripts/prepare-specs.mjs (step 7);
  // escaping here again would double the backslashes.
  const description = message.hasDescription() ? message.description() : '';
  const example = message.examples().all()[0];
  const payload = example?.payload?.();
  const type = payload?.type;
  const dataschema = payload?.dataschema;
  const channelIds = message.channels().all().map((ch) => ch.id());
  const channels = channelIds.map(code);
  const tags = (message.tags().all() || []).map((t) => t.name());
  // The notice states a fact about the type's INTEGRATION publication: only
  // the `.events` channel page carries it. The `.analytics` mirror has its own
  // consumer (the context's projector) and must not show it. AsyncAPI 3 channel
  // ids are friendly keys — fall back to the channel address for the suffix test.
  const chans = message.channels().all();
  const onEventsChannel = chans.some((ch) => ch.id().endsWith('.events') || String(ch.address?.() ?? '').endsWith('.events'));
  const noConsumer = onEventsChannel ? noConsumerReasonFor(type) : undefined;
  const rows = [
    type && ['CloudEvents `type`', code(type)],
    payload?.source && ['CloudEvents `source`', code(payload.source)],
    payload?.subject && ['CloudEvents `subject`', 'the id of the aggregate instance the event is about (example: ' + code(String(payload.subject)) + ')'],
    dataschema && ['CloudEvents `dataschema`', code(dataschema)],
    message.contentType() && ['Content type', code(message.contentType())],
    channels.length && ['Kafka topic', [...new Set(channels)].join('<br/>')],
    tags.length && ['Entity / aggregate', tags.map(code).join(', ')],
  ].filter(Boolean);
  return `${description ? `## Description\n${description}\n` : ''}${noConsumer ? `> **No consumer by design:** ${escapeMdx(noConsumer)}\n` : ''}
${rows.length ? `## Envelope\n| | |\n|---|---|\n${table(rows)}\n` : ''}
${markdown}`;
}
