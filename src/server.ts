import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import fastifyStatic from '@fastify/static';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import Fastify, { type FastifyRequest } from 'fastify';
import { errorBody, registerApi } from './api.ts';
import { createApp, type App } from './app.ts';
import type { Principal } from './auth.ts';
import { createMcp } from './mcp.ts';
import { AppError } from './types.ts';

const SESSION_HOURS = 12;
const LOCAL_ADMIN: Principal = { name: 'admin', role: 'admin' };
const root = resolve(import.meta.dirname, '..');

const LOCAL_HOSTS = ['localhost', '127.0.0.1', '::1'];
/** True only for a browser on this computer talking to the server directly, not through a proxy. */
function isLocal(req: FastifyRequest) {
  const { host = '', forwarded, 'x-forwarded-for': via, 'x-forwarded-host': viaHost } = req.headers;
  return LOCAL_HOSTS.includes(host.replace(/:\d+$/, '').replace(/^\[|\]$/g, '')) && /^(::ffff:)?127\.|^::1$/.test(req.socket.remoteAddress ?? '') && !forwarded && !via && !viaHost;
}

/** `localLogin` lets a browser on this computer sign in as admin / admin. Never turn it on for a shared server. */
export function createServer(app: App, { localLogin = false } = {}) {
  const server = Fastify({ logger: false, bodyLimit: 2 * 1024 * 1024 });
  /** Browser sessions, held in memory. Each keeps its key, so revoking the key ends the session. */
  const sessions = new Map<string, { token?: string; expires: number }>();

  const check = async (token: string): Promise<Principal | undefined> => {
    for (const a of app.authenticators) {
      const p = await a.authenticate(token);
      if (p) return p;
    }
  };
  const bearer = (req: FastifyRequest) => /^Bearer (.+)$/i.exec(req.headers.authorization ?? '')?.[1];
  const sessionId = (req: FastifyRequest) => /(?:^|;\s*)gwt_session=([\w-]+)/.exec(req.headers.cookie ?? '')?.[1];
  const identify = async (req: FastifyRequest): Promise<Principal> => {
    const token = bearer(req);
    if (token) {
      const p = await check(token);
      if (p) return p;
      throw new AppError(401, 'This API key is not valid');
    }
    const sid = sessionId(req);
    const s = sid && sessions.get(sid);
    if (s && s.expires > Date.now()) {
      // The cookie is sent by the browser on its own, so changes must come from this site's own pages.
      if (req.method !== 'GET' && (!req.headers.origin || new URL(req.headers.origin).host !== req.headers.host)) throw new AppError(403, 'This request came from another site');
      const p = s.token === undefined ? (isLocal(req) ? LOCAL_ADMIN : undefined) : await check(s.token);
      if (p) return p;
    }
    if (sid) sessions.delete(sid);
    throw new AppError(401, 'Sign in, or send an API key as "Authorization: Bearer <key>"');
  };

  server.setErrorHandler((e, _req, reply) => {
    const { status, body } = errorBody(e);
    if (status >= 500) console.error(e);
    reply.code(status).send(body);
  });
  server.addHook('onSend', async (_req, reply) => {
    reply.headers({
      'content-security-policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
    });
  });

  server.get('/api/health', (req) => ({ ok: true, localLogin: localLogin && isLocal(req) }));
  server.get('/api/session', (req) => identify(req));
  server.post('/api/session', async (req, reply) => {
    const { key, username, password } = (req.body ?? {}) as Record<string, unknown>;
    const token = typeof key === 'string' ? key.trim() : undefined;
    let p: Principal | undefined;
    if (token !== undefined) p = await check(token);
    else if (localLogin && isLocal(req) && username === 'admin' && password === 'admin') p = LOCAL_ADMIN;
    if (!p) throw new AppError(401, token === undefined ? 'The username or password is wrong' : 'This API key is not valid');
    for (const [k, s] of sessions) if (s.expires < Date.now()) sessions.delete(k);
    const sid = randomBytes(32).toString('base64url');
    sessions.set(sid, { token, expires: Date.now() + SESSION_HOURS * 3_600_000 });
    const secure = process.env.GWT_SECURE_COOKIE === '1' ? '; Secure' : '';
    reply.header('set-cookie', `gwt_session=${sid}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_HOURS * 3600}${secure}`);
    return p;
  });
  server.delete('/api/session', async (req, reply) => {
    const sid = sessionId(req);
    if (sid) sessions.delete(sid);
    return reply.header('set-cookie', 'gwt_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0').code(204).send();
  });
  registerApi(server, app, identify);

  // MCP takes API keys only, never the browser cookie. Each request stands alone, so any number of clients can connect.
  server.post('/mcp', async (req, reply) => {
    const p = await check(bearer(req) ?? '');
    if (!p) throw new AppError(401, 'MCP needs an API key as "Authorization: Bearer <key>"');
    const mcp = createMcp(app, p);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    reply.hijack();
    reply.raw.on('close', () => { void transport.close(); void mcp.close(); });
    try {
      await mcp.connect(transport);
      await transport.handleRequest(req.raw, reply.raw, req.body);
    } catch (e) {
      console.error(e);
      if (!reply.raw.headersSent) reply.raw.writeHead(500).end();
    }
  });
  server.route({ method: ['GET', 'DELETE'], url: '/mcp', handler: () => { throw new AppError(405, 'Send MCP messages with POST'); } });

  const preact = readFileSync(fileURLToPath(import.meta.resolve('htm/preact/standalone')));
  server.get('/vendor/preact.js', (_req, reply) => reply.type('text/javascript').send(preact));
  // Public, because the sign-in page needs it too.
  server.get('/design-tokens.active.css', (_req, reply) => reply.type('text/css').header('cache-control', 'no-cache').send(app.designTokens.css()));
  server.register(fastifyStatic, { root: resolve(root, 'public'), cacheControl: false });
  return server;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const demo = process.argv.includes('--demo');
  const localLogin = process.argv.includes('--local');
  const port = Number(process.env.GWT_PORT ?? 4400);
  const host = process.env.GWT_HOST ?? '127.0.0.1';
  if (localLogin && !LOCAL_HOSTS.includes(host)) {
    console.error(`--local allows the admin / admin sign-in, so it cannot be used with GWT_HOST=${host}. Use npm start instead.`);
    process.exit(1);
  }
  const app = createApp(resolve(process.env.GWT_DATA_DIR ?? resolve(root, 'data')));
  app.runner.recover();
  if (localLogin) console.log('\nLocal mode. Sign in with admin / admin.\n');
  else if (!app.keys.list().length) {
    console.log(`\nFirst start. Your admin key, shown only once:\n\n  ${app.keys.create('First admin', 'admin').token}\n\nLost it? Run: npm run key\n`);
  }
  let site: { origin: string; close: () => Promise<void> } | undefined;
  if (demo) {
    const [{ seedDemo }, { startSampleSite }, { seedSelfTest }] = await Promise.all([import('./demo.ts'), import('./sample.ts'), import('./self-test.ts')]);
    site = await startSampleSite(createServer, Number(process.env.GWT_DEMO_PORT ?? 4401));
    seedDemo(app.store, site.origin);
    seedSelfTest(app.store, site.origin);
    console.log(`Demo site:  ${site.origin}`);
  }
  const server = createServer(app, { localLogin });
  await server.listen({ port, host });
  console.log(`Web UI:     http://localhost:${port}\nREST API:   http://localhost:${port}/api (spec: /api/openapi.json)\nMCP server: http://localhost:${port}/mcp`);
  let closing = false;
  for (const sig of ['SIGINT', 'SIGTERM'] as const) {
    process.on(sig, async () => {
      if (closing) process.exit(1);
      closing = true;
      await app.runner.close();
      await server.close();
      await site?.close();
      process.exit(0);
    });
  }
}
