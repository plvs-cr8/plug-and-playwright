// The sample site: the shop from demo.ts, plus throwaway copies of the platform for the self-test to work on.
// Each visit to /fresh starts a new copy with its own temporary data, so tests can change anything and run side by side.
// /console sends REST and MCP requests to that copy, which lets browser steps check them.
import { mkdtempSync, rmSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { parse, stringify } from 'yaml';
import { createApp } from './app.ts';
import { DEMO_PASSWORD, page, seedDemo, startDemoSite } from './demo.ts';
import type { createServer as CreateServer } from './server.ts';
import { ROLES, type Role } from './types.ts';

const KEEP = 20; // copies; more than can be in use at once
type Copy = { origin: string; keys: Record<Role, string>; close: () => Promise<void> };
type Call = { method: string; path: string; role: string; key: string; body: string };
/** What the self-test reached, so that a test can tell whether anything was left out. */
export type Reached = { routes: Set<string>; tools: Set<string> };

const consolePage = page('Console · Corner Shop', `<h1>Console</h1><p>Sends a request to your copy of the platform. Write the body, or the arguments of an MCP tool, as YAML or JSON. Write &lt;&lt;NAME&gt;&gt; for {{NAME}}.</p>
<label>Send as <select id="role">${[...ROLES, 'nobody'].map((r) => `<option>${r}</option>`).join('')}</select></label>
<label>Or with this key <input id="key"></label>
<label>Method <select id="method">${['GET', 'POST', 'PUT', 'DELETE', 'MCP tool', 'MCP tools'].map((m) => `<option>${m}</option>`).join('')}</select></label>
<label>Address or tool <input id="path"></label><label>Body <textarea id="body" rows="4" cols="60"></textarea></label><button class="primary" id="send">Send</button>
<p>Status <b id="status" hidden></b></p><div id="fields"></div><pre id="answer" style="white-space:pre-wrap"></pre>
<script>
const $=(i)=>document.getElementById(i);
$('send').onclick=async()=>{$('status').hidden=true;$('answer').textContent='';$('fields').replaceChildren();
const r=await fetch('/console',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(Object.fromEntries(['method','path','role','key','body'].map((k)=>[k,$(k).value])))});
const a=await r.json();$('answer').textContent=a.answer;
for(const [k,v] of Object.entries(a.fields)){const e=document.createElement('p');const b=document.createElement('b');b.dataset.field=k;b.textContent=v;e.append(k+' ',b);$('fields').append(e)}
$('status').textContent=a.status;$('status').hidden=false};
</script>`);

/** `createServer` is handed over, because the server that starts this site cannot be loaded by it. */
export async function startSampleSite(createServer: typeof CreateServer, port = 0) {
  const copies = new Map<string, Copy>(); // by port, oldest first
  const reached: Reached = { routes: new Set(), tools: new Set() };

  async function fresh(shop: string, localLogin: boolean) {
    const dir = mkdtempSync(join(tmpdir(), 'gwt-sample-'));
    const app = createApp(dir);
    seedDemo(app.store, shop);
    const keys = Object.fromEntries(ROLES.map((r) => [r, app.keys.create(`Console ${r}`, r).token])) as Copy['keys'];
    const server = createServer(app, { localLogin });
    server.addHook('onResponse', async (req, reply) => { if (reply.statusCode < 400) reached.routes.add(`${req.method} ${req.routeOptions.url}`); });
    await server.listen({ port: 0, host: '127.0.0.1' });
    const own = String((server.server.address() as AddressInfo).port);
    const close = async () => {
      copies.delete(own);
      await app.runner.close();
      await server.close();
      app.store.db.close();
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    };
    copies.set(own, { origin: `http://127.0.0.1:${own}`, keys, close });
    for (const old of [...copies.values()].slice(0, -KEEP)) void old.close().catch(console.error);
    return own;
  }

  async function send(copy: Copy, { method, path, role, key, body }: Call): Promise<{ status: string; value: unknown }> {
    const token = key || copy.keys[role as Role];
    const headers: Record<string, string> = token ? { authorization: `Bearer ${token}` } : {};
    const given = body.trim() ? parse(body.replace(/<<(\w+)>>/g, '{{$1}}')) : undefined;
    if (method.startsWith('MCP')) {
      const client = new Client({ name: 'sample-console', version: '1' });
      await client.connect(new StreamableHTTPClientTransport(new URL(`${copy.origin}/mcp`), { requestInit: { headers } }));
      try {
        if (method === 'MCP tools') {
          const tools = (await client.listTools()).tools.map((t) => t.name);
          return { status: 'ok', value: { count: tools.length, tools } };
        }
        const r = await client.callTool({ name: path, arguments: given ?? {} }, undefined, { timeout: 60_000 }) as { isError?: boolean; content: { type: string; text?: string }[] };
        if (!r.isError) reached.tools.add(path);
        const read = (c: { type: string; text?: string }) => { try { return JSON.parse(c.text ?? ''); } catch { return c.text ?? c.type; } };
        return { status: r.isError ? 'error' : 'ok', value: r.content.length === 1 ? read(r.content[0]) : r.content.map(read) };
      } finally { await client.close(); }
    }
    const target = new URL(path, copy.origin);
    if (target.origin !== copy.origin) throw new Error('The console only sends to its own copy of the platform');
    const r = await fetch(target, { method, headers: { ...headers, ...(given !== undefined && { 'content-type': 'application/json' }) }, body: given === undefined ? undefined : JSON.stringify(given) });
    const type = r.headers.get('content-type') ?? '';
    const value = /json/.test(type) ? await r.json() : /^text/.test(type) ? await r.text() : type;
    return { status: String(r.status), value };
  }

  async function handle(req: IncomingMessage, res: ServerResponse, origin: string) {
    const url = new URL(req.url ?? '/', origin);
    if (!['/fresh', '/platform', '/console'].includes(url.pathname)) return false;
    const say = (status: number, title: string) => void res.writeHead(status, { 'content-type': 'text/html' }).end(page(title, `<h1>${title}</h1>`));
    // Only pages of this site, opened on this computer.
    if (!/^(localhost|127\.0\.0\.1):\d+$/.test(req.headers.host ?? '')) return say(403, 'Not allowed'), true;
    if (url.pathname === '/fresh') {
      const own = await fresh(origin, url.searchParams.get('sign-in') !== 'key');
      res.writeHead(303, { location: `${copies.get(own)!.origin}/`, 'set-cookie': `sample=${own}; HttpOnly; SameSite=Lax; Path=/` }).end();
      return true;
    }
    const copy = copies.get(/(?:^|;\s*)sample=(\d+)/.exec(req.headers.cookie ?? '')?.[1] ?? '');
    if (!copy) return say(404, 'Open /fresh first to start a copy of the platform'), true;
    if (url.pathname === '/platform') return res.writeHead(303, { location: `${copy.origin}/` }).end(), true;
    if (req.method !== 'POST') return res.writeHead(200, { 'content-type': 'text/html' }).end(consolePage), true;
    // Other sites cannot send this content type without asking first, and are never answered.
    if (!/^application\/json/.test(req.headers['content-type'] ?? '')) return say(415, 'Not allowed'), true;
    let text = '';
    for await (const c of req) text += c;
    let out: { status: string; value: unknown };
    try { out = await send(copy, JSON.parse(text)); } catch (e) { out = { status: 'refused', value: (e as Error).message }; }
    const { status, value } = out;
    const fields = value && typeof value === 'object' && !Array.isArray(value) ? Object.entries(value).filter(([, v]) => typeof v !== 'object') : [];
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ status, answer: value === undefined ? '' : stringify(value, { lineWidth: 0 }), fields: Object.fromEntries(fields) }));
    return true;
  }

  const site = await startDemoSite(port, handle);
  // The shop's made-up password, for the test of secrets kept in the server environment.
  process.env.GWT_SECRET_SAMPLE_SHOP ??= DEMO_PASSWORD;
  process.env.GWT_SECRET_SAMPLE_SHOP_ORIGINS ??= site.origin;
  return { origin: site.origin, reached, close: async () => { await Promise.allSettled([...copies.values()].map((c) => c.close())); await site.close(); } };
}
