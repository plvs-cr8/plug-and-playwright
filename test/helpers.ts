import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { seedDemo, startDemoSite } from '../src/demo.ts';
import { createServer } from '../src/server.ts';
import type { Role } from '../src/types.ts';

export async function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'gwt-test-'));
  const app = createApp(dir);
  const site = await startDemoSite();
  seedDemo(app.store, site.origin);
  const server = createServer(app);
  await server.listen({ port: 0, host: '127.0.0.1' });
  const url = `http://127.0.0.1:${(server.server.address() as AddressInfo).port}`;
  const key = (role: Role) => app.keys.create(role, role).token;
  const admin = key('admin');
  const call = async (method: string, path: string, body?: unknown, token = admin) => {
    const r = await fetch(url + path, { method, headers: { authorization: `Bearer ${token}`, ...(body !== undefined && { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    return { status: r.status, text, body: text && r.headers.get('content-type')?.includes('json') ? JSON.parse(text) : undefined };
  };
  const close = async () => {
    await app.runner.close();
    await server.close();
    await site.close();
    app.store.db.close();
    rmSync(dir, { recursive: true, force: true });
  };
  return { app, site, dir, url, key, admin, call, close };
}
export const css = (value: string) => ({ type: 'css', value });
export const str = (value: string) => ({ type: 'string', value });
export const num = (value: number) => ({ type: 'number', value });
export const step = (stepId: string | number, ...variables: object[]) => ({ stepId, variables });
