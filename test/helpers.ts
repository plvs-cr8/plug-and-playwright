import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterEach, type TestContext } from 'node:test';
import type { Browser } from 'playwright';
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
/** Where pictures of failed tests go: `Name-of-the-test.png`. Nothing is saved unless GWT_SELF_TEST_PICTURES names a folder. */
export function picturePath(test: string): string | undefined {
  const folder = process.env.GWT_SELF_TEST_PICTURES;
  if (!folder) return undefined;
  mkdirSync(folder, { recursive: true });
  return join(folder, `${test.replace(/\W+/g, '-')}.png`);
}
/** After a failed test, takes a picture of each page it left open, then closes them. So a test closes its page last, and not in a finally. */
export function pictureFailures(browser: () => Browser | undefined) {
  afterEach(async (c) => {
    const { name, passed } = c as TestContext;
    if (passed) return;
    const contexts = browser()?.contexts() ?? [];
    for (const [i, page] of contexts.flatMap((x) => x.pages()).entries()) {
      const path = picturePath(i ? `${name} ${i + 1}` : name);
      // A picture that cannot be taken must not hide why the test failed.
      if (path) await page.screenshot({ path, timeout: 5000 }).catch((e: Error) => console.error(`No picture of “${name}”: ${e.message}`));
    }
    for (const x of contexts) await x.close();
  });
}
export const css = (value: string) => ({ type: 'css', value });
export const str = (value: string) => ({ type: 'string', value });
export const num = (value: number) => ({ type: 'number', value });
export const step = (stepId: string | number, ...variables: object[]) => ({ stepId, variables });
