import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { App } from './app.ts';
import { requireRole, type Principal } from './auth.ts';
import {
  AppError, customStepSchema, executeSchema, inspectSchema, ROLES, storedVariableSchema, suiteSchema, testSchema, variableSetSchema, type Role,
} from './types.ts';

type Ctx = { params: Record<string, string>; query: Record<string, string | undefined>; body: any; reply: FastifyReply; who: Principal };
type Route = {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE'; path: string; role: Role; summary: string; body?: z.ZodType; status?: number;
  query?: Record<string, string>; handler: (c: Ctx) => unknown;
};

const keySchema = z.strictObject({ name: z.string().trim().min(1).max(100), role: z.enum(ROLES) });
/** The run may be sent bare, or inside {"execute": {...}}. */
const executeBody = z.preprocess(
  (b) => (b && typeof b === 'object' && 'execute' in b && Object.keys(b).length === 1 ? b.execute : b), executeSchema,
);

const tokenDocument = z.record(z.string(), z.unknown()).describe('Design tokens in the DTCG format');
const details = { title: z.string().trim().max(200).optional(), description: z.string().trim().max(2000).optional() };
const libraryId = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/, 'use up to 64 lower case letters, digits, - and _, starting with a letter or digit');
const compareRef = z.string().describe('library@version, such as brand@v2; leave out the version for the latest');

const REQUIREMENTS = resolve(import.meta.dirname, '../docs/requirements.json');

export function routes({ store, designTokens, runner, keys }: App): Route[] {
  const crud = (path: string, noun: string, schema: z.ZodType, f: { list: () => unknown; get: (r: string) => unknown; save: (b: any, r?: string) => unknown; del: (r: string) => unknown }): Route[] => [
    { method: 'GET', path, role: 'viewer', summary: `List ${noun}s`, handler: f.list },
    { method: 'POST', path, role: 'editor', summary: `Create a ${noun}`, body: schema, status: 201, handler: (c) => f.save(c.body) },
    { method: 'GET', path: `${path}/:ref`, role: 'viewer', summary: `Get a ${noun} by id or name`, handler: (c) => f.get(c.params.ref) },
    { method: 'PUT', path: `${path}/:ref`, role: 'editor', summary: `Replace a ${noun}`, body: schema, handler: (c) => f.save(c.body, c.params.ref) },
    { method: 'DELETE', path: `${path}/:ref`, role: 'editor', summary: `Delete a ${noun}`, handler: (c) => f.del(c.params.ref) },
  ];
  const LIBRARIES = '/api/design-tokens/libraries';
  const VERSION = `${LIBRARIES}/:library/versions/:version`;
  return [
    { method: 'GET', path: '/api/steps', role: 'viewer', summary: 'List the steps tests are made of', query: { q: 'Words to search for' }, handler: (c) => store.steps(c.query.q) },
    ...crud('/api/steps', 'step', customStepSchema, { list: () => store.steps(), get: (r) => store.step(r), save: (b, r) => store.saveStep(b, r), del: (r) => store.deleteStep(r) }).slice(1),
    ...crud('/api/tests', 'test', testSchema, { list: store.tests, get: store.test, save: (b, r) => store.saveTest(b, r), del: (r) => store.deleteTest(r) }),
    ...crud('/api/suites', 'suite', suiteSchema, { list: store.suites, get: store.suite, save: (b, r) => store.saveSuite(b, r), del: (r) => store.deleteSuite(r) }),
    ...crud('/api/variable-sets', 'variable set', variableSetSchema, { list: store.variableSets, get: store.variableSet, save: (b, r) => store.saveVariableSet(b, r), del: (r) => store.deleteVariableSet(r) }),
    { method: 'PUT', path: '/api/variable-sets/:ref/variables', role: 'editor', summary: 'Add or change one variable', body: storedVariableSchema, handler: (c) => store.saveVariable(c.params.ref, c.body) },
    { method: 'DELETE', path: '/api/variable-sets/:ref/variables/:name', role: 'editor', summary: 'Delete one variable', handler: (c) => store.deleteVariable(c.params.ref, c.params.name) },
    {
      method: 'POST', path: '/api/execute', role: 'runner', summary: 'Run stored tests, suites and inline tests together', body: executeBody, status: 202,
      handler: async ({ body, reply }) => {
        const { run, done } = runner.start(body);
        if (!body.wait) return run;
        await done;
        reply.code(200);
        return runner.get(run.id);
      },
    },
    { method: 'POST', path: '/api/inspect', role: 'runner', summary: 'Open a page and list its controls and text, with a selector for each', body: inspectSchema, handler: (c) => runner.inspect(c.body) },
    { method: 'GET', path: '/api/runs', role: 'viewer', summary: 'List recent runs, newest first', query: { limit: 'At most this many, up to 200' }, handler: (c) => runner.list(Math.min(200, Math.max(1, Math.trunc(Number(c.query.limit)) || 50))) },
    { method: 'GET', path: '/api/runs/:id', role: 'viewer', summary: 'Get a run with every step result', handler: (c) => runner.get(c.params.id) },
    { method: 'POST', path: '/api/runs/:id/cancel', role: 'runner', summary: 'Stop a run', handler: (c) => runner.cancel(c.params.id) },
    {
      method: 'GET', path: '/api/runs/:id/screenshots/:file', role: 'viewer', summary: 'Get a screenshot (PNG)',
      handler: async (c) => { const png = await readFile(runner.screenshotPath(c.params.id, c.params.file)); c.reply.type('image/png').header('cache-control', 'private, max-age=86400'); return png; },
    },
    { method: 'GET', path: LIBRARIES, role: 'viewer', summary: 'List the design token libraries, their versions and the one in use', handler: designTokens.libraries },
    { method: 'POST', path: LIBRARIES, role: 'admin', summary: 'Create a design token library, empty or from a DTCG document', body: z.strictObject({ id: libraryId, ...details, tokens: tokenDocument.optional() }), status: 201, handler: (c) => designTokens.createLibrary(c.body, c.who.name) },
    { method: 'PUT', path: `${LIBRARIES}/:library`, role: 'admin', summary: 'Change the title and description of a library', body: z.strictObject(details), handler: (c) => designTokens.updateLibrary(c.params.library, c.body) },
    { method: 'DELETE', path: `${LIBRARIES}/:library`, role: 'admin', summary: 'Delete a library and its versions', handler: (c) => designTokens.deleteLibrary(c.params.library) },
    { method: 'POST', path: `${LIBRARIES}/:library/versions`, role: 'admin', summary: 'Add a version: a copy of another one, or a DTCG document', body: z.strictObject({ from: z.string().optional(), ...details, tokens: tokenDocument.optional() }), status: 201, handler: (c) => designTokens.createVersion(c.params.library, c.body, c.who.name) },
    { method: 'GET', path: VERSION, role: 'viewer', summary: 'Get a version (or "latest"): its document, and every token resolved', handler: (c) => designTokens.version(c.params.library, c.params.version) },
    { method: 'PUT', path: VERSION, role: 'admin', summary: 'Save the tokens, title or description of a version', body: z.strictObject({ ...details, tokens: tokenDocument.optional() }), handler: (c) => designTokens.saveVersion(c.params.library, c.params.version, c.body, c.who.name) },
    { method: 'DELETE', path: VERSION, role: 'admin', summary: 'Delete a version', handler: (c) => designTokens.deleteVersion(c.params.library, c.params.version) },
    {
      method: 'GET', path: `${VERSION}/file`, role: 'viewer', summary: 'Download a version as a DTCG file',
      handler: (c) => {
        const { library, version, tokens } = designTokens.version(c.params.library, c.params.version);
        c.reply.header('content-disposition', `attachment; filename="${library.id}-${version.name}.tokens.json"`).type('application/json');
        return `${JSON.stringify(tokens, null, 2)}\n`;
      },
    },
    { method: 'POST', path: '/api/design-tokens/preview', role: 'viewer', summary: 'Check a DTCG document and see its values, without storing it', body: z.strictObject({ tokens: tokenDocument, from: compareRef.optional() }), handler: (c) => designTokens.preview(c.body.tokens, c.body.from) },
    { method: 'POST', path: '/api/design-tokens/compare', role: 'viewer', summary: 'Compare two versions of any libraries', body: z.strictObject({ from: compareRef, to: compareRef }), handler: (c) => designTokens.compare(c.body.from, c.body.to) },
    { method: 'GET', path: '/api/design-tokens/site', role: 'viewer', summary: 'Get the library and version the web interface uses', handler: designTokens.site },
    { method: 'PUT', path: '/api/design-tokens/site', role: 'admin', summary: 'Choose the library and version the web interface uses', body: z.strictObject({ library: z.string(), version: z.string().default('latest') }), handler: (c) => designTokens.saveSite(c.body) },
    {
      method: 'GET', path: '/api/requirements', role: 'viewer', summary: 'Get what the platform must do, by category',
      handler: async () => JSON.parse(await readFile(REQUIREMENTS, 'utf8').catch(() => { throw new AppError(404, 'The file docs/requirements.json is missing on the server'); })),
    },
    { method: 'GET', path: '/api/keys', role: 'admin', summary: 'List API keys (never the keys themselves)', handler: () => keys.list() },
    { method: 'POST', path: '/api/keys', role: 'admin', summary: 'Create an API key; it is shown only in this response', body: keySchema, status: 201, handler: (c) => keys.create(c.body.name, c.body.role) },
    { method: 'DELETE', path: '/api/keys/:id', role: 'admin', summary: 'Revoke an API key', handler: (c) => keys.revoke(Number(c.params.id)) },
  ];
}

export function openapi(list: Route[]) {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const r of list) {
    const path = r.path.replace(/:(\w+)/g, '{$1}');
    (paths[path] ??= {})[r.method.toLowerCase()] = {
      summary: r.summary, description: `Needs the ${r.role} role.`,
      parameters: [
        ...[...r.path.matchAll(/:(\w+)/g)].map(([, name]) => ({ name, in: 'path', required: true, schema: { type: 'string' } })),
        ...Object.entries(r.query ?? {}).map(([name, description]) => ({ name, in: 'query', description, schema: { type: 'string' } })),
      ],
      ...(r.body && { requestBody: { required: true, content: { 'application/json': { schema: z.toJSONSchema(r.body, { io: 'input' }) } } } }),
      responses: { [r.method === 'DELETE' ? 204 : r.status ?? 200]: { description: 'Success' }, default: { description: '{"error": {"message", "details"}}' } },
    };
  }
  return {
    openapi: '3.1.0', info: { title: 'Plug and Playwright', version: '0.1.0' }, paths,
    components: { securitySchemes: { apiKey: { type: 'http', scheme: 'bearer' } } }, security: [{ apiKey: [] }],
  };
}

export function registerApi(server: FastifyInstance, app: App, identify: (r: FastifyRequest) => Promise<Principal>) {
  const list = routes(app);
  const spec = openapi(list);
  server.get('/api/openapi.json', () => spec);
  for (const r of list) {
    server.route({
      method: r.method, url: r.path,
      handler: async (req, reply) => {
        const who = await identify(req);
        requireRole(who, r.role);
        const body = r.body ? r.body.parse(req.body ?? {}) : undefined;
        reply.code(r.method === 'DELETE' ? 204 : r.status ?? 200);
        const out = await r.handler({ params: req.params as Ctx['params'], query: req.query as Ctx['query'], body, reply, who });
        return reply.send(out);
      },
    });
  }
}

export function errorBody(e: unknown): { status: number; body: { error: { message: string; details?: unknown } } } {
  if (e instanceof AppError) return { status: e.status, body: { error: { message: e.message, details: e.details } } };
  if (e instanceof z.ZodError) {
    const details = e.issues.map((i) => ({ path: i.path.join('.'), message: i.message, ...('errors' in i && { alternatives: i.errors }) }));
    return { status: 400, body: { error: { message: `The request is not valid. ${details[0].path || 'body'}: ${details[0].message}`, details } } };
  }
  const status = (e as { statusCode?: number }).statusCode;
  if (status && status < 500) return { status, body: { error: { message: (e as Error).message } } };
  return { status: 500, body: { error: { message: 'Something went wrong on the server; its log has the details' } } };
}
