import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { DEMO_PASSWORD } from '../src/demo.ts';
import { css, setup, step, str } from './helpers.ts';

let t: Awaited<ReturnType<typeof setup>>;
before(async () => { t = await setup(); });
after(() => t.close());

async function connect(token: string) {
  const c = new Client({ name: 'test', version: '1' });
  await c.connect(new StreamableHTTPClientTransport(new URL(`${t.url}/mcp`), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
  return c;
}
const call = async (c: Client, name: string, args: object = {}) => {
  const r = await c.callTool({ name, arguments: args as Record<string, unknown> }) as { isError?: boolean; content: { type: string; text: string; data?: string }[] };
  return { error: !!r.isError, type: r.content[0].type, text: r.content[0].text ?? '', json: () => JSON.parse(r.content[0].text) };
};

test('write a test, put it in a suite, run it and look at the result', async () => {
  const c = await connect(t.key('editor'));
  assert.ok((await call(c, 'list_steps', { query: 'wait text' })).json().some((s: { key: string }) => s.key === 'wait_text'));
  const saved = await call(c, 'save_test', { test: { name: 'By MCP', suites: ['Smoke'], steps: [step('navigate', str('/login')), step('text_is', css('h1'), str('Sign out'))] } });
  assert.equal(saved.error, false, saved.text);
  assert.deepEqual(saved.json().requiredVariables, ['BASE_URL']);
  const ran = (await call(c, 'execute', { tests: ['By MCP'], suites: ['Smoke'], variableSets: ['Corner Shop'], options: { timeoutMs: 5000 } })).json();
  assert.deepEqual(ran.totals, { total: 5, passed: 4, failed: 1 }, JSON.stringify(ran));
  assert.match(ran.tests[0].steps[1], /\[failed\] Then I can see "h1" is "Sign out" — Expected "Sign out", but it was "Sign in"/);
  assert.equal((await call(c, 'get_run', { runId: ran.runId })).json().tests[1].steps.length, 5);
  assert.equal((await call(c, 'get_screenshot', { runId: ran.runId, file: '0-1.png' })).type, 'image');
  await c.close();
});

test('secrets stay out of the model, and tools follow the role', async () => {
  const c = await connect(t.key('editor'));
  assert.ok(!(await call(c, 'list_variable_sets')).text.includes(DEMO_PASSWORD));
  assert.match((await call(c, 'save_variable', { set: 'Corner Shop', variable: { name: 'P', type: 'secret', value: 'x', allowedOrigins: ['*'] } })).text, /cannot be sent through MCP/);
  assert.match((await call(c, 'execute', { test: [step('fill', { type: 'secret', value: 'x' }, css('#a'))] })).text, /cannot be sent through MCP/);
  assert.match((await call(c, 'get_test', { id: 'missing' })).text, /There is no test/);
  await c.close();
  const v = await connect(t.key('viewer'));
  const names = (await v.listTools()).tools.map((x) => x.name);
  assert.ok(names.includes('list_tests') && !names.includes('execute') && !names.includes('inspect_page') && !names.includes('save_test'));
  await v.close();
  await assert.rejects(connect('wrong'));
});

test('a test can be written from what inspect_page returns, without knowing any selectors', async () => {
  const c = await connect(t.key('editor'));
  const variableSets = ['Corner Shop'];
  const look = async (steps: object[], args: object = {}) => {
    const r = await call(c, 'inspect_page', { steps, variableSets, ...args });
    assert.equal(r.error, false, r.text);
    const page = r.json() as { controls: { role: string; name: string; css: string }[]; content: { name: string; css: string }[] };
    return (name: string | RegExp) => css([...page.controls, ...page.content].find((f) => (typeof name === 'string' ? f.name === name : name.test(f.name)))?.css ?? assert.fail(`${name} was not found`));
  };
  const steps: object[] = [step('navigate', str('/login'))];
  const login = await look(steps);
  steps.push(step('login', { nameRef: 'USERNAME' }, { nameRef: 'PASSWORD' }, login('Email'), login('Password'), login('Sign in')));
  const shop = await look(steps);
  steps.push(step('text_is', shop(/^Watching/), str('Watching the world go by')), step('accept_dialog'), step('click', shop('Place order')));
  const after = await look(steps, { query: 'order' });
  steps.push(step('remember', after(/^A-\d+$/), str('ORDER')), step('fill', { nameRef: 'ORDER' }, after('Find order')));
  const found = await look(steps);
  steps.push(step('text_is', found('Found it'), str('Found it')));
  assert.equal((await call(c, 'save_test', { test: { name: 'Written by inspection', steps, suites: ['Smoke'] } })).error, false);
  const ran = (await call(c, 'execute', { tests: ['Written by inspection'], variableSets })).json();
  assert.equal(ran.status, 'passed', JSON.stringify(ran, null, 1));

  const shot = await c.callTool({ name: 'inspect_page', arguments: { url: '/login', variableSets, screenshot: true } }) as { content: { type: string; text?: string }[] };
  assert.deepEqual(shot.content.map((x) => x.type), ['text', 'image']);
  assert.ok(!shot.content[0].text!.includes('"image"'));
  assert.match((await call(c, 'inspect_page', { steps: [step('fill', { type: 'secret', value: 'x' }, css('#a'))] })).text, /cannot be sent through MCP/);
  await c.close();
});

test('stdio', async () => {
  const c = new Client({ name: 'test', version: '1' });
  await c.connect(new StdioClientTransport({ command: process.execPath, args: ['src/mcp-stdio.ts'], env: { ...process.env as Record<string, string>, GWT_DATA_DIR: t.dir } }));
  assert.ok((await call(c, 'list_suites')).json().some((s: { name: string }) => s.name === 'Smoke'));
  await c.close();
});
