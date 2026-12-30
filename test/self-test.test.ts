// The platform tests itself: runs the suite in self-test/ on throwaway copies, and checks that it leaves nothing out.
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { routes } from '../src/api.ts';
import { createApp, type App } from '../src/app.ts';
import { seedDemo } from '../src/demo.ts';
import { readFeature } from '../src/feature.ts';
import { BUILTINS } from '../src/library.ts';
import { startSampleSite } from '../src/sample.ts';
import { createServer } from '../src/server.ts';
import { readElsewhere, readPhrase, readSelfTest, readVariables, seedSelfTest, SUITE } from '../src/self-test.ts';
import { executeSchema, type Run, type StepUse } from '../src/types.ts';

const dir = mkdtempSync(join(tmpdir(), 'gwt-self-'));
let app: App;
let site: Awaited<ReturnType<typeof startSampleSite>>;
before(async () => {
  app = createApp(dir);
  site = await startSampleSite(createServer);
  seedDemo(app.store, site.origin);
  seedSelfTest(app.store, site.origin);
});
after(async () => {
  await app.runner.close();
  await site.close();
  app.store.db.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

const featureText = () => readdirSync(new URL('../self-test/', import.meta.url)).filter((f) => f.endsWith('.feature')).map((f) => readFileSync(new URL(`../self-test/${f}`, import.meta.url), 'utf8')).join('\n');

let run: Run | undefined;
test('the whole suite passes', { timeout: 240_000 }, async () => {
  const started = app.runner.start(executeSchema.parse({ suites: [SUITE], variableSets: [SUITE], options: { workers: 4, timeoutMs: 20_000 } }));
  await started.done;
  run = started.run;
  const failures = run.tests.filter((t) => t.status !== 'passed').map((t) => {
    const i = t.steps.findIndex((s) => s.status === 'failed');
    const s = t.steps[i];
    if (s?.screenshot && process.env.GWT_SELF_TEST_PICTURES) {
      mkdirSync(process.env.GWT_SELF_TEST_PICTURES, { recursive: true });
      copyFileSync(app.runner.screenshotPath(run!.id, s.screenshot), join(process.env.GWT_SELF_TEST_PICTURES, `${t.name.replace(/\W+/g, '-')}.png`));
    }
    return `${t.name}\n  step ${i + 1}: ${s?.keyword} ${s?.text.slice(0, 200)}\n  ${s?.error}`;
  });
  assert.equal(failures.length, 0, `\n${failures.join('\n')}\n${run.error ?? ''}`);
});

test('nothing is left out: every requirement, built-in step, API address and MCP tool', () => {
  const { categories } = JSON.parse(readFileSync(new URL('../docs/requirements.json', import.meta.url), 'utf8')) as { categories: { requirements: { id: string }[] }[] };
  const known = categories.flatMap((c) => c.requirements.map((r) => r.id));
  const covered = new Set(readSelfTest().tests.flatMap((t) => t.covers));
  const elsewhere = Object.keys(readElsewhere());
  assert.deepEqual(known.filter((id) => !covered.has(id) && !elsewhere.includes(id)), [], 'requirements nothing covers');
  assert.deepEqual([...covered, ...elsewhere].filter((id) => !known.includes(id)), [], 'requirements that do not exist');
  assert.deepEqual(elsewhere.filter((id) => covered.has(id)), [], 'listed in elsewhere.yaml, but covered');

  const text = featureText() + JSON.stringify(readVariables(site.origin));
  assert.deepEqual(readVariables(site.origin).variables.map((v) => v.name).filter((n) => !text.includes(`{{${n}}}`) && n !== 'BASE_URL'), [], 'variables nothing uses');

  const used = new Set<number>();
  const add = (uses: { stepId: number | string }[]) => uses.forEach((u) => { const def = app.store.step(u.stepId); used.add(def.id); add(def.steps ?? []); });
  add(app.store.suite(SUITE).tests.flatMap((id) => app.store.test(id).steps));
  // The one-time code is entered by a run on the copy.
  assert.deepEqual([...BUILTINS.values()].filter((s) => !used.has(s.id)).map((s) => s.key), ['enter_code'], 'steps');

  assert.ok(run, 'the suite has run');
  const all = routes(app).map((r) => `${r.method} ${r.path}`);
  assert.deepEqual([...all, 'POST /api/session', 'DELETE /api/session', 'POST /mcp'].filter((r) => !site.reached.routes.has(r)), [], 'API addresses');
  assert.equal(site.reached.tools.size, 23, `MCP tools: ${[...site.reached.tools]}`);
});

test('selectors come from variables.json, which is loaded again at every start', () => {
  const written = (uses: StepUse[], where: string) => uses.flatMap((u) => u.variables.filter((v) => 'value' in v && app.store.step(u.stepId).params.find((p) => p.name === v.param)?.types.includes('css')).map((v) => `${where}: ${JSON.stringify(v)}`));
  const { steps } = readSelfTest();
  assert.deepEqual([
    ...app.store.suite(SUITE).tests.map((id) => app.store.test(id)).flatMap((t) => written(t.steps, t.name)),
    ...steps.flatMap((s) => written(app.store.step(s.key).steps!, s.key)),
  ], [], 'selectors in feature files');
  assert.deepEqual([...featureText().matchAll(/type: css, value: (?!'\{\{).*/g)].map((m) => m[0]), [], 'selectors in request bodies');

  const { id } = app.store.variableSets().find((s) => s.name === SUITE)!;
  app.store.saveVariableSet({ name: SUITE, description: '', variables: [] }, id);
  seedSelfTest(app.store, site.origin);
  assert.equal(app.store.scopeVars(SUITE).length, readVariables(site.origin).variables.length);
});

test('phrases are read strictly', () => {
  const defs = [...BUILTINS.values()];
  assert.deepEqual(readPhrase('But I can see "a[title=\\"x\\"]" is "1"', defs), {
    stepId: 501, keyword: 'But', variables: [{ param: 'target', type: 'css', value: 'a[title="x"]' }, { param: 'expected', type: 'string', value: '1' }],
  });
  assert.deepEqual(readPhrase('When I enter "{{ORDER}}" into "#a"', defs).variables[0], { param: 'value', nameRef: 'ORDER' });
  assert.throws(() => readPhrase('When I juggle', defs), /No step reads/);
  assert.throws(() => readPhrase('I reload the page', defs), /must begin with/);
});

test('feature files are standard Gherkin', () => {
  const read = (steps: string) => readFeature(`@a\nFeature: F\n  Background:\n    Given I reload the page\n\n  @b\n  Scenario Outline: Say <word>\n    About it.\n\n${steps}\n\n    Examples:\n      | word |\n      | hi   |\n      | bye  |\n`);
  const found = read('    # a comment\n    When I enter "<word>" into "#a"\n    And I enter:\n      """\n      {a: "b\\d",\n        c: 1}\n      """');
  assert.deepEqual(found.map((s) => [s.name, s.about, s.tags]), [['Say hi', 'About it.', ['a', 'b']], ['Say bye', 'About it.', ['a', 'b']]]);
  assert.deepEqual(found[1].steps, ['Given I reload the page', 'When I enter "bye" into "#a"', 'And I enter "{a: \\"b\\\\d\\",\n  c: 1}"']);
  assert.throws(() => read('    When I enter\n      | a |'), /Line \d+: tables under a step are not supported/);
  assert.throws(() => read('    When I reload the page\n    Wehn I reload the page'), /Wehn/);
  // Above the first step, the same mistake is a description to Gherkin.
  const typo = join(dir, 'typo');
  mkdirSync(typo);
  writeFileSync(join(typo, 'a.feature'), 'Feature: F\n  Scenario: S\n    Givn I reload the page\n    When I reload the page\n');
  assert.throws(() => readSelfTest(typo), /"Givn I reload the page" does not begin with/);
});

test('the console is only for pages of the sample site', async () => {
  const send = (headers: Record<string, string>) => fetch(`${site.origin}/console`, { method: 'POST', headers, body: '{}' }).then((r) => r.status);
  assert.equal(await send({ 'content-type': 'application/json' }), 404, 'no copy yet');
  const cookie = (await fetch(`${site.origin}/fresh`, { redirect: 'manual' })).headers.get('set-cookie')!.split(';')[0];
  assert.equal(await send({ cookie, 'content-type': 'text/plain' }), 415);
  const away = await fetch(`${site.origin}/console`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ method: 'GET', path: '//example.com/', role: 'admin', key: '', body: '' }) });
  assert.match((await away.json() as { answer: string }).answer, /only sends to its own copy/);
});
