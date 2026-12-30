import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { DEMO_PASSWORD } from '../src/demo.ts';
import { createServer } from '../src/server.ts';
import { css, setup, step, str } from './helpers.ts';

let t: Awaited<ReturnType<typeof setup>>;
before(async () => { t = await setup(); });
after(() => t.close());

test('a suite, a stored test and an inline test run together, and a test in both runs once', async () => {
  const r = await t.call('POST', '/api/execute', {
    suites: ['Smoke'], tests: ['Reviews load on request', { name: 'Inline', steps: [step(101, str('/login')), step('visible', css('#email'))] }],
    variableSets: ['Corner Shop'], wait: true,
  });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.status, 'passed', JSON.stringify(r.body.tests, null, 1));
  assert.equal(r.body.totals.total, 5);
  assert.ok(!r.text.includes(DEMO_PASSWORD));
});

test('the fully defined form from the brief', async () => {
  const r = await t.call('POST', '/api/execute', {
    execute: {
      variables: [{ name: 'DASDA', type: 'css', value: 'h1' }],
      test: [
        { stepId: 101, variables: [str(`${t.site.origin}/login`)] },
        { stepId: 501, variables: [{ nameRef: '#DASDA' }, { name: 'HERO_TITLE', type: 'string', value: 'Sign in' }] },
        { stepId: 522, variables: [{ nameRef: '#HERO_TITLE' }] },
      ],
      wait: true,
    },
  });
  assert.equal(r.body.status, 'passed', r.text);
  assert.equal(r.body.tests[0].steps[1].text, 'I can see "h1" is "Sign in"');
  assert.equal(r.body.tests[0].steps[1].parts[1].ref, 'DASDA');
});

test('one variable can be picked from a set, renamed, and overridden', async () => {
  const r = await t.call('POST', '/api/execute', {
    variableSets: ['Corner Shop'],
    variables: [{ set: 'Corner Shop', nameRef: 'USERNAME', as: 'WHO' }, { name: 'USERNAME', type: 'string', value: 'other' }],
    test: [step('navigate', str('/login')), step('fill', { nameRef: 'WHO' }, css('#email')), step('text_is', css('#email'), str('sam@example.com')), step('fill', { nameRef: 'USERNAME' }, css('#email')), step('text_is', css('#email'), str('other'))],
    wait: true,
  });
  assert.equal(r.body.status, 'passed', r.text);
});

test('a failing step explains itself, takes a screenshot and skips the rest', async () => {
  const r = await t.call('POST', '/api/execute', {
    variableSets: ['Corner Shop'], test: [step('navigate', str('/login')), step('text_is', css('h1'), str('Welcome')), step('click', css('#sign-in'))], options: { timeoutMs: 5000 }, wait: true,
  });
  const [, bad, skipped] = r.body.tests[0].steps;
  assert.equal(r.body.status, 'failed');
  assert.match(bad.error, /Expected "Welcome", but it was "Sign in"/);
  assert.equal(skipped.status, 'skipped');
  const shot = await t.call('GET', `/api/runs/${r.body.id}/screenshots/${bad.screenshot}`);
  assert.equal(shot.status, 200);
  assert.match(shot.text, /PNG/);
  assert.equal((await t.call('GET', `/api/runs/${r.body.id}/screenshots/..%2f..%2fmaster.key`)).status, 404);
});

test('nothing runs when the request has a mistake anywhere', async () => {
  const before = (await t.call('GET', '/api/runs')).body.length;
  const r = await t.call('POST', '/api/execute', { suites: ['Smoke'] });
  assert.equal(r.status, 422);
  assert.ok(r.body.error.details.some((d: { variable?: string }) => d.variable === 'BASE_URL'));
  assert.equal((await t.call('POST', '/api/execute', { variables: [{ name: 'N', type: 'number', value: 'x' }], test: [step('reload')] })).status, 400);
  assert.equal((await t.call('POST', '/api/execute', {})).status, 422);
  assert.equal((await t.call('GET', '/api/runs')).body.length, before);
});

test('a run can be cancelled', async () => {
  const r = await t.call('POST', '/api/execute', { variableSets: ['Corner Shop'], test: [step('navigate', str('/login')), step('wait_seconds', { type: 'number', value: 60 })] });
  assert.equal(r.status, 202);
  await new Promise((ok) => setTimeout(ok, 1500));
  const c = await t.call('POST', `/api/runs/${r.body.id}/cancel`);
  assert.equal(c.body.status, 'cancelled', c.text);
});

test('secrets are never returned, stored readable, or typed on another site', async () => {
  const site = t.site.origin;
  const put = (v: object) => t.call('PUT', '/api/variable-sets/Corner%20Shop/variables', v);
  assert.ok(!(await t.call('GET', '/api/variable-sets')).text.includes(DEMO_PASSWORD));
  for (const f of readdirSync(t.dir).filter((f) => f.startsWith('gwt.db'))) assert.ok(!readFileSync(join(t.dir, f)).includes(DEMO_PASSWORD), f);

  assert.equal((await put({ name: 'KEY', type: 'secret', value: 'top-secret-1' })).status, 422, 'needs a site');
  assert.equal((await put({ name: 'KEY', type: 'secret', value: 'top-secret-1', allowedOrigins: ['https://elsewhere.example'] })).status, 200);
  assert.equal((await put({ name: 'KEY', type: 'secret', allowedOrigins: [site] })).status, 422, 'widening needs the value again');
  const stolen = await t.call('POST', '/api/execute', { variableSets: ['Corner Shop'], test: [step('navigate', str('/login')), step('fill', { nameRef: 'KEY' }, css('#email'))], wait: true });
  assert.match(stolen.body.tests[0].steps[1].error, /may not be used on http:\/\/localhost/);

  await put({ name: 'KEY', type: 'secret', value: 'top-secret-1', allowedOrigins: [site] });
  const copied = await t.call('POST', '/api/execute', {
    variableSets: ['Corner Shop'], options: { timeoutMs: 5000 }, wait: true, tests: [
      { name: 'copy', steps: [step('navigate', str('/login')), step('fill', { nameRef: 'KEY' }, css('#email')), step('remember', css('#email'), str('X'))] },
      { name: 'leak', steps: [step('navigate', str('/login')), step('fill', { nameRef: 'KEY' }, css('#email')), step('text_is', css('#email'), str('nope'))] },
    ],
  });
  assert.match(copied.body.tests[0].steps[2].error, /holds a secret/);
  assert.match(copied.body.tests[1].steps[2].error, /it was "••••••"/);
  assert.ok(!copied.text.includes('top-secret-1'));
  assert.equal((await t.call('POST', '/api/execute', { variableSets: ['Corner Shop'], test: [step('text_is', css('h1'), { nameRef: 'KEY' })] })).status, 422, 'checks do not take secrets');
  assert.equal((await t.call('POST', '/api/tests', { name: 'x', steps: [step('fill', { type: 'secret', value: 'inline' }, css('#a'))] })).status, 422, 'saved steps do not hold secrets');
  await t.call('DELETE', '/api/variable-sets/Corner%20Shop/variables/KEY');
});

test('environment secrets take their allowed sites from the environment', async () => {
  process.env.GWT_SECRET_SHOP = DEMO_PASSWORD;
  process.env.GWT_SECRET_SHOP_ORIGINS = 'https://elsewhere.example';
  assert.notEqual((await t.call('POST', '/api/variable-sets', { name: 'bad', variables: [{ name: 'A', type: 'secret', source: 'env', value: 'PATH' }] })).status, 201);
  assert.equal((await t.call('POST', '/api/variable-sets', { name: 'env', variables: [{ name: 'PASSWORD', type: 'secret', source: 'env', value: 'GWT_SECRET_SHOP' }] })).status, 201);
  const run = async () => (await t.call('POST', '/api/execute', { variableSets: ['Corner Shop', 'env'], tests: ['Reviews load on request'], wait: true })).body;
  assert.equal((await run()).status, 'failed');
  process.env.GWT_SECRET_SHOP_ORIGINS = t.site.origin;
  assert.equal((await run()).status, 'passed');
});

test('roles, sign in and cross-site requests', async () => {
  const [viewer, runner, editor] = [t.key('viewer'), t.key('runner'), t.key('editor')];
  assert.equal((await t.call('GET', '/api/tests', undefined, 'wrong')).status, 401);
  assert.equal((await t.call('GET', '/api/tests', undefined, viewer)).status, 200);
  assert.equal((await t.call('POST', '/api/execute', {}, viewer)).status, 403);
  assert.equal((await t.call('POST', '/api/suites', { name: 'n' }, runner)).status, 403);
  assert.equal((await t.call('GET', '/api/keys', undefined, editor)).status, 403);
  const login = await fetch(`${t.url}/api/session`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key: editor }) });
  const cookie = login.headers.get('set-cookie')!;
  assert.match(cookie, /HttpOnly; SameSite=Strict/);
  const post = (origin: string) => fetch(`${t.url}/api/suites`, { method: 'POST', headers: { cookie: cookie.split(';')[0], origin, 'content-type': 'application/json' }, body: '{"name":"From a page"}' });
  assert.equal((await post('http://evil.example')).status, 403);
  assert.equal((await post(t.url)).status, 201);
  const id = (await t.call('GET', '/api/keys')).body.find((k: { name: string }) => k.name === 'editor').id;
  assert.equal((await t.call('DELETE', `/api/keys/${id}`)).status, 204);
  assert.equal((await fetch(`${t.url}/api/tests`, { headers: { cookie: cookie.split(';')[0] } })).status, 401, 'revoking a key ends its session');
});

test('tests, suites and custom steps: saving, membership and safe deletion', async () => {
  const suite = (await t.call('POST', '/api/suites', { name: 'Mine' })).body;
  const made = (await t.call('POST', '/api/tests', { name: 'T1', steps: [step('click', css('#a'))], suites: ['Mine'] })).body;
  assert.deepEqual(made.suites, [suite.id]);
  assert.equal(made.steps[0].variables[0].param, 'target');
  assert.equal((await t.call('POST', '/api/tests', { name: 't1' })).status, 409);
  await t.call('PUT', `/api/tests/${made.id}`, { name: 'T1', suites: [] });
  assert.deepEqual((await t.call('GET', '/api/suites/Mine')).body.tests, []);

  const custom = await t.call('POST', '/api/steps', { key: 'dismiss_banner', template: 'I close the banner "<b:css>"', steps: [step('click', { nameRef: 'b' })] });
  assert.equal(custom.status, 201, custom.text);
  assert.ok(custom.body.id >= 10000);
  assert.equal((await t.call('POST', '/api/steps', { key: 'bad', template: 'x "<b:string>"', steps: [step('click', { nameRef: 'b' })] })).status, 422);
  assert.equal((await t.call('PUT', '/api/steps/dismiss_banner', { key: 'dismiss_banner', template: 'loop', steps: [step('dismiss_banner')] })).status, 422);
  assert.equal((await t.call('GET', '/api/steps/dismiss_banner')).body.params.length, 1, 'the failed change was undone');
  await t.call('PUT', '/api/tests/T1', { name: 'T1', steps: [step('dismiss_banner', css('#b'))] });
  assert.equal((await t.call('DELETE', '/api/steps/dismiss_banner')).status, 409);
  assert.equal((await t.call('DELETE', '/api/steps/click')).status, 403);
});

test('the OpenAPI document describes execute', async () => {
  const spec = (await t.call('GET', '/api/openapi.json')).body;
  const schema = spec.paths['/api/execute'].post.requestBody.content['application/json'].schema;
  assert.ok(schema.properties.variableSets && schema.properties.suites, JSON.stringify(schema).slice(0, 300));
});

test('any keyword goes with any step', async () => {
  const words = ['And', 'Given', 'When', 'Then', 'But'];
  const steps = [step('navigate', str('/login')), ...words.slice(1).map(() => step('visible', css('#email')))].map((s, i) => ({ ...s, keyword: words[i] }));
  const saved = await t.call('POST', '/api/tests', { name: 'Keywords', steps });
  assert.deepEqual(saved.body.steps.map((s: { keyword: string }) => s.keyword), words);
  const r = await t.call('POST', '/api/execute', { tests: ['Keywords'], variableSets: ['Corner Shop'], wait: true });
  assert.equal(r.body.status, 'passed', r.text);
  assert.deepEqual(r.body.tests[0].steps.map((s: { keyword: string }) => s.keyword), words);
  assert.equal((await t.call('POST', '/api/execute', { test: [{ ...step('reload'), keyword: 'Maybe' }] })).status, 400);
  assert.equal((await t.call('POST', '/api/steps', { key: 'and_step', keyword: 'And', template: 'I reload twice', steps: [step('reload'), step('reload')] })).body.keyword, 'And');
  for (const w of words) assert.ok((await t.call('GET', `/api/steps?q=${w}%20I%20click%20on`)).body.some((s: { key: string }) => s.key === 'click'), w);
});

test('admin / admin works in local mode only, and only from this computer', async () => {
  const good = { username: 'admin', password: 'admin' };
  const login = (s: ReturnType<typeof createServer>, payload: object, headers: Record<string, string> = {}) =>
    s.inject({ method: 'POST', url: '/api/session', payload, headers: { host: 'localhost:4400', ...headers } });
  const normal = createServer(t.app);
  const local = createServer(t.app, { localLogin: true });
  assert.equal((await login(normal, good)).statusCode, 401);
  assert.equal((await normal.inject('/api/health')).json().localLogin, false);
  assert.equal((await login(local, { ...good, password: 'x' })).statusCode, 401);
  assert.equal((await login(local, {})).statusCode, 401);
  assert.equal((await login(local, good, { host: 'tests.example.com' })).statusCode, 401, 'another host name');
  assert.equal((await login(local, good, { 'x-forwarded-for': '203.0.113.5' })).statusCode, 401, 'through a proxy');
  const r = await login(local, good);
  assert.equal(r.statusCode, 200, r.body);
  const cookie = String(r.headers['set-cookie']).split(';')[0];
  const keys = (host: string) => local.inject({ url: '/api/keys', headers: { cookie, host } });
  assert.equal((await keys('localhost:4400')).statusCode, 200);
  assert.equal((await keys('tests.example.com')).statusCode, 401);
  assert.equal((await local.inject({ url: '/api/tests', headers: { host: 'localhost', authorization: 'Bearer admin:admin' } })).statusCode, 401, 'the API needs a key');
  await normal.close();
  await local.close();
});
