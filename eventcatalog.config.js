import path from 'node:path';
import url from 'node:url';
import fs from 'node:fs';

import { CONTEXTS, SUBDOMAINS as SUBDOMAIN_META } from './catalog.contexts.mjs';
import { apiServiceMarkdown, domainMarkdown, eventsServiceMarkdown, messageMarkdown, serviceName as title } from './catalog.markdown.mjs';

const __dirname = path.dirname(url.fileURLToPath(import.meta.url));
const spec = (ctx, file) => path.join(__dirname, '.generated-specs', ctx, file);

// Bounded contexts per subdomain live in catalog.contexts.mjs.
// Specs are synced from each repo's origin/develop by scripts/sync-specs.sh.
const contextsOf = (subdomain) => Object.entries(CONTEXTS).filter(([, c]) => c.subdomain === subdomain).map(([id]) => id);
const SUBDOMAINS = Object.fromEntries(
  Object.entries(SUBDOMAIN_META).map(([id, meta]) => [id, { ...meta, contexts: contextsOf(id) }]),
);

const OWNERS = ['claudioed'];
const domainFor = (id, { name }) => ({ id, name, version: '1.0.0', owners: OWNERS, generateMarkdown: () => domainMarkdown(id) });
const summaryOf = (ctx) => CONTEXTS[ctx].purpose.split(/(?<=\.)\s/)[0];
const reportsSpec = (ctx) => (fs.existsSync(spec(ctx, 'openapi-reports.yaml')) ? [spec(ctx, 'openapi-reports.yaml')] : []);

// ONE service per bounded context (id = context id) carrying both contracts. The two generators cannot share a
// service id cleanly (their spec versions differ and generator-openapi stamps its spec version onto every REST
// message), so generator-openapi writes a transient `<ctx>-api` service and `npm run generate`'s postgenerate step
// (scripts/merge-context-services.mjs) folds it into `<ctx>`: specifications, receives/sends, badges, owners, the
// REST pages, the domain's services list and the legacy-URL redirect map (nginx.legacy-service-ids.map).
const asyncapiGenerators = Object.entries(SUBDOMAINS).map(([id, sd]) => [
  '@eventcatalog/generator-asyncapi',
  {
    services: sd.contexts.map((ctx) => ({ id: ctx, name: title(ctx), summary: summaryOf(ctx), path: spec(ctx, 'asyncapi.yaml'), owners: OWNERS, generateMarkdown: eventsServiceMarkdown })),
    domain: domainFor(id, sd),
    messages: { generateMarkdown: messageMarkdown },
    parseChannels: true,
    saveParsedSpecFile: true,
  },
]);

const openapiGenerators = Object.entries(SUBDOMAINS).map(([id, sd]) => [
  '@eventcatalog/generator-openapi',
  {
    // Transient: merged into `<ctx>` after generate; REST message ids stay `<ctx>-api-<operationId>`.
    services: sd.contexts.map((ctx) => ({ id: `${ctx}-api`, name: `${title(ctx)} API`, summary: `REST API of ${ctx}. ${summaryOf(ctx)}`, generateMarkdown: apiServiceMarkdown, path: [spec(ctx, 'openapi.yaml'), ...reportsSpec(ctx)], owners: OWNERS })),
    domain: domainFor(id, sd),
    sidebarBadgeType: 'HTTP_METHOD',
    // Message type follows the fleet REST standard (iqvo-assets-control classifies the same way): GET/HEAD are
    // queries, every other method is a command. The generator files every operation as a query unless told; the
    // type is the page folder (`queries/` or `commands/`) and `x-eventcatalog-message-type` on an operation still wins.
    httpMethodsToMessages: { GET: 'query', HEAD: 'query', POST: 'command', PUT: 'command', PATCH: 'command', DELETE: 'command' },
    // operationIds repeat across services (getHealthz, ...); keep message ids globally unique.
    messages: { id: { prefixWithServiceId: true } },
  },
]);

/** @type {import('@eventcatalog/core/bin/eventcatalog.config').Config} */
export default {
  title: 'Warehouse Systems Ecosystem',
  tagline:
    'Event-driven architecture of the warehouse-systems ecosystem: the WMS, WES and WCS domains of the warehouse fleet plus the separate Retail Network (commerce, logistics and partner tiers) and its Digital Storefront domain, their bounded-context services, REST contracts and CloudEvents 1.0 messages on Kafka. This project is a domain-driven design study. It is not associated with, endorsed by or affiliated with any company, and it uses no company\'s code, data, logos or trademarks. All names, figures and examples are illustrative or synthetic.',
  organizationName: 'Warehouse Systems',
  theme: 'sunset',
  homepageLink: 'https://github.com/IQVO',
  // Supports static or server. Static renders a static site, server renders a server side rendered site
  // large catalogs may benefit from server side rendering
  output: 'static',
  // By default set to false, add true to get urls ending in /
  trailingSlash: false,
  // Change to make the base url of the site different, by default https://{website}.com/docs,
  // changing to /company would be https://{website}.com/company/docs,
  base: '/catalog/',
  // Resource search is the default lightweight search. Change this to { type: 'indexed' }
  // to enable full-content search. Indexed search requires running a build to generate the index.
  search: {
    type: 'resource',
  },
  // Customize the navigation for your docs sidebar.
  // read more at https://eventcatalog.dev/docs/development/customization/customize-sidebars/documentation-sidebar
  navigation: {
    pages: ['list:all'],
  },
  // Customize the logo, add your logo to public/ folder
  logo: {
    alt: 'Warehouse Systems',
    src: '/logo.png',
    text: 'Warehouse Systems',
  },
  // This lets you copy markdown contents from EventCatalog to your clipboard
  // Including schemas for your events and services
  llmsTxt: {
    enabled: true,
  },
  // Architecture reference: every build writes architecture.html to your build output, your whole
  // catalog as one HTML file you can share, attach or host. Uncomment this to turn it off.
  // exports: {
  //   html: { enabled: false },
  // },
  generators: [...asyncapiGenerators, ...openapiGenerators],
  // required random generated id used by eventcatalog
  cId: 'f047ad66-5d28-4c16-961a-0e1cebafe682',
  // required by eventcatalog
  tsd: 1792234971968,
};
