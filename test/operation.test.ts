// Starting, stopping and limits: what a test in a browser cannot see.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { createApp } from '../src/app.ts';
import { Runner } from '../src/runner.ts';
import { executeSchema } from '../src/types.ts';
import { num, setup, step } from './helpers.ts';

let t: Awaited<ReturnType<typeof setup>>;
const dirs: string[] = [];
const folder = () => { const d = mkdtempSync(join(tmpdir(), 'gwt-op-')); dirs.push(d); return d; };
before(async () => { t = await setup(); });
after(async () => { await t.close(); for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5 }); });
const waits = (n: number, seconds: number) => executeSchema.parse({ tests: Array.from({ length: n }, (_, i) => ({ name: `wait ${i}`, steps: [step('wait_seconds', num(seconds))] })), options: { workers: 8 } });

test('a run cut off by a stop is marked as interrupted', async () => {
  const { run, done } = t.app.runner.start(waits(1, 30));
  const next = createApp(t.dir); // the server that starts afterwards
  next.runner.recover();
  assert.deepEqual([next.runner.get(run.id).status, next.runner.get(run.id).error], ['interrupted', 'The server stopped during this run']);
  next.store.db.close();
  await t.app.runner.cancel(run.id);
  await done;
});

test('a run can be cancelled at any moment, also while its browser is opening', { timeout: 240_000 }, async () => {
  const runner = new Runner(t.app.store, t.dir, { parallel: 4 });
  await Promise.all([0, 1, 2, 3].map(async (lane) => {
    for (let i = lane; i < 24; i += 4) {
      const { run } = runner.start(waits(1, 100));
      await new Promise((r) => setTimeout(r, i * 25));
      assert.equal((await runner.cancel(run.id)).status, 'cancelled', `after ${i * 25} ms`);
    }
  }));
});

test('a cancelled run is cancelled, also when its browser fails to start', async () => {
  const request = executeSchema.parse({ test: [step('reload')], options: { browser: 'firefox' } }); // not installed for these tests
  const { run } = t.app.runner.start(request);
  await new Promise((r) => setImmediate(r)); // the browser is now starting
  assert.equal((await t.app.runner.cancel(run.id)).status, 'cancelled');
});

test('old results are deleted', async () => {
  const runner = new Runner(t.app.store, t.dir, { keep: 2 });
  for (let i = 0; i < 3; i++) await runner.start(waits(1, 0)).done;
  assert.equal(runner.list().length, 2);
});

test('tests at once are limited across runs', async () => {
  const runner = new Runner(t.app.store, t.dir, { parallel: 2 });
  const runs = [runner.start(waits(3, 0.5)), runner.start(waits(3, 0.5))];
  let most = 0;
  const timer = setInterval(() => { most = Math.max(most, runs.flatMap((r) => r.run.tests).filter((x) => x.status === 'running').length); }, 20);
  await Promise.all(runs.map((r) => r.done));
  clearInterval(timer);
  assert.equal(most, 2);
});

test('tests and steps have a longest size', async () => {
  const reloads = (n: number) => Array.from({ length: n }, () => step('reload'));
  assert.equal((await t.call('POST', '/api/tests', { name: 'Long', steps: reloads(500) })).status, 201);
  assert.equal((await t.call('POST', '/api/tests', { name: 'Too long', steps: reloads(501) })).status, 400);
  assert.equal((await t.call('POST', '/api/steps', { key: 'long', template: 'long', steps: reloads(100) })).status, 201);
  assert.equal((await t.call('POST', '/api/steps', { key: 'too_long', template: 'too long', steps: reloads(101) })).status, 400);
});

test('a backup needs its key to read the secrets', () => {
  t.app.store.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  const [whole, keyless] = [folder(), folder()];
  cpSync(join(t.dir, 'gwt.db'), join(whole, 'gwt.db'));
  cpSync(join(t.dir, 'master.key'), join(whole, 'master.key'));
  cpSync(join(t.dir, 'gwt.db'), join(keyless, 'gwt.db'));
  const password = (dir: string) => {
    const app = createApp(dir);
    try { return app.store.scopeVars('Corner Shop').find(([n]) => n === 'PASSWORD')![1].secret!.reveal(); } finally { app.store.db.close(); }
  };
  assert.equal(password(whole), 'correct horse & battery');
  assert.throws(() => password(keyless), /master key/);
});

/** Starts the real server and gives what it printed once it is up or has ended. */
const start = (args: string[], env: Record<string, string>) => new Promise<{ code: number | null; text: string }>((ok) => {
  const p = spawn(process.execPath, ['src/server.ts', ...args], { env: { ...process.env, GWT_DATA_DIR: folder(), ...env } });
  let text = '';
  let up = false;
  const read = (d: Buffer) => { text += d; if (!up && /MCP server:/.test(text)) { up = true; p.kill(); } };
  p.stdout.on('data', read);
  p.stderr.on('data', read);
  p.on('close', (code) => ok({ code: up ? null : code, text }));
});

test('the demo starts with the shop and the suite that tests the platform', async () => {
  const { code, text } = await start(['--demo', '--local'], { GWT_PORT: '0', GWT_DEMO_PORT: '0' });
  assert.equal(code, null, text);
  assert.match(text, /Demo site: +http:\/\/localhost:\d+/);
});

test('local mode refuses a public address, and a server is private and prints its first key once', async () => {
  const [open, plain] = await Promise.all([start(['--local'], { GWT_HOST: '0.0.0.0' }), start([], { GWT_PORT: '0' })]);
  assert.equal(open.code, 1);
  assert.match(open.text, /cannot be used with GWT_HOST=0\.0\.0\.0/);
  assert.match(plain.text, /First start[\s\S]*gwt_[\w-]{43}/);
});
