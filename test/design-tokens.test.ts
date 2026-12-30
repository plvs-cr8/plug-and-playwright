// Design tokens: reading documents, versions, who may change them, and the page.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright';
import { diff, flatten } from '../src/design-tokens/design-tokens.ts';
import { DEFAULTS, properties, readTokens } from '../src/design-tokens/stylesheet.ts';
import { readFileSync } from 'node:fs';
import { pictureFailures, setup } from './helpers.ts';

const L = '/api/design-tokens/libraries';
const HOME = `${L}/plug-and-playwright`;
let t: Awaited<ReturnType<typeof setup>>;
let browser: Browser;
before(async () => { t = await setup(); browser = await chromium.launch(); });
after(async () => { await browser?.close(); await t.close(); });
pictureFailures(() => browser);
const css = async () => (await fetch(`${t.url}/design-tokens.active.css`)).text(); // no sign-in needed

test('documents: inherited types, aliases and composite values', () => {
  const tokens = flatten({
    color: { $type: 'color', brand: { $value: '#0a5cff' }, link: { $value: '{color.brand}' }, rgb: { $value: { colorSpace: 'srgb', components: [1, 0.5, 0], alpha: 0.5 } } },
    alias: { $value: '{color.link}' }, gap: { $type: 'dimension', $value: { value: 16, unit: 'px' } },
    font: { $type: 'fontFamily', $value: ['Segoe UI', 'sans-serif'] },
    ease: { $type: 'cubicBezier', $value: [0, 0, 1, 1] }, shadow: { $type: 'shadow', $value: { offsetX: '0', offsetY: '2px', blur: '4px', color: '{color.brand}' } },
  });
  const value = (p: string) => tokens.get(p)?.value;
  assert.deepEqual([value('color.link'), value('color.rgb'), value('gap'), value('font'), value('ease'), value('shadow')],
    ['#0a5cff', 'rgb(255 128 0 / 0.5)', '16px', '"Segoe UI", sans-serif', 'cubic-bezier(0, 0, 1, 1)', '0 2px 4px #0a5cff']);
  assert.deepEqual([tokens.get('alias')?.type, tokens.get('alias')?.alias], ['color', 'color.link']);
  for (const [doc, why] of [
    [{ a: { $value: '{b}' }, b: { $value: '{a}' } }, /point to each other/], [{ a: { $value: '{nope}' } }, /does not exist/],
    [{ a: { $value: '1px', b: { $value: '2px' } } }, /cannot contain tokens/], [{ a: 'x' }, /neither a token/], [{ 'a.b': { $value: '1px' } }, /cannot be empty or contain/],
  ] as const) assert.throws(() => flatten(doc), why);
  assert.deepEqual(diff(flatten({ a: { $value: '1' }, b: { $value: '2' } }), flatten({ a: { $value: '3' }, c: { $value: '4' } })).map((c) => `${c.kind} ${c.path}`), ['changed a', 'added c', 'removed b']);
});

test('values that would break the page or load something are refused', () => {
  for (const [path, value] of [['color.light.text', 'banana'], ['color.light.text', '10px'], ['radius.control', 'red'], ['font.family.text', 'x; } body { display: none'], ['font.family.text', 'a, url(//evil.example/f)'], ['font.family.text', '"open'], ['size.menu', 'calc(1px']]) {
    const doc = path.split('.').reduceRight<unknown>((v, k) => ({ [k]: v }), { $value: value }) as Record<string, unknown>;
    assert.throws(() => readTokens(doc), new RegExp(path.replaceAll('.', '\\.')), value);
  }
  assert.throws(() => readTokens({ mine: { $value: '1px; } * { color: red' } }), /cannot be used/);
});

test('every token property the style sheets use exists, and every default is used', () => {
  const sheets = ['app', 'design-tokens', 'requirements'].map((f) => readFileSync(new URL(`../public/${f}.css`, import.meta.url), 'utf8')).join('');
  const used = new Set([...sheets.matchAll(/var\((--(?:color|font|radius|space|size)[\w-]*)/g)].map((m) => m[1]));
  assert.deepEqual([...used].sort(), Object.keys(properties(flatten(DEFAULTS))).sort());
});

test('a version is saved, served, copied, imported, compared and exported', async () => {
  assert.match(await css(), /--color-text: light-dark\(#1b2027, #e3e7ec\);/);
  const { body: first } = await t.call('GET', `${HOME}/versions/latest`);
  const tokens = structuredClone(first.tokens);
  tokens.radius.control.$value = '9px';
  const second = await t.call('POST', `${HOME}/versions`, { title: 'Rounder', tokens, from: 'v1' });
  assert.deepEqual([second.status, second.body.version.name, second.body.version.source, second.body.version.basedOn], [201, 'v2', 'import', 'v1']);
  assert.match(await css(), /--radius-control: 9px;/); // the site follows the latest
  const { body: change } = await t.call('POST', '/api/design-tokens/compare', { from: 'plug-and-playwright@v1', to: 'plug-and-playwright' });
  assert.deepEqual([change.summary.changed, change.changes.map((c: any) => [c.path, c.before.value, c.after.value])], [1, [['radius.control', '6px', '9px']]]);
  assert.equal((await t.call('PUT', '/api/design-tokens/site', { library: 'plug-and-playwright', version: 'v1' })).status, 200);
  assert.match(await css(), /--radius-control: 6px;/);
  assert.equal((await t.call('DELETE', `${HOME}/versions/v1`)).status, 409); // in use
  assert.equal((await t.call('DELETE', HOME)).status, 409);
  const file = await t.call('GET', `${HOME}/versions/v2/file`);
  assert.deepEqual(file.body, tokens);
  // a library holding one token: the rest are the defaults
  assert.equal((await t.call('POST', L, { id: 'night', title: 'Night', tokens: { color: { dark: { text: { $type: 'color', $value: 'white' } } } } })).status, 201);
  assert.equal((await t.call('PUT', '/api/design-tokens/site', { library: 'night' })).body.version, 'latest');
  assert.match(await css(), /--color-text: light-dark\(#1b2027, white\);[\s\S]*--size-menu: 176px;/);
  assert.equal((await t.call('PUT', '/api/design-tokens/site', { library: 'plug-and-playwright' })).status, 200);
  assert.deepEqual([(await t.call('DELETE', `${L}/night`)).status, (await t.call('DELETE', `${HOME}/versions/v2`)).status, (await t.call('DELETE', `${HOME}/versions/v1`)).status], [204, 204, 409]);
});

test('a refused save changes nothing, and only admins may change the look', async () => {
  const was = await css();
  const bad = await t.call('PUT', `${HOME}/versions/v1`, { tokens: { color: { light: { text: { $value: 'nope' } } } } });
  assert.equal(bad.status, 422);
  assert.match(bad.body.error.message, /color\.light\.text/);
  assert.equal(await css(), was);
  const editor = t.key('editor');
  assert.equal((await t.call('GET', L, undefined, editor)).status, 200);
  for (const [m, p, b] of [['PUT', `${HOME}/versions/v1`, { title: 'x' }], ['POST', L, { id: 'x' }], ['PUT', '/api/design-tokens/site', { library: 'plug-and-playwright' }], ['DELETE', HOME, undefined]] as const) {
    assert.equal((await t.call(m, p, b, editor)).status, 403, `${m} ${p}`);
  }
});

test('settings are for admins only', async () => {
  const page = await browser.newPage();
  page.setDefaultTimeout(20_000);
  await page.goto(`${t.url}/#/settings/design-tokens`);
  await page.getByLabel('API key').fill(t.key('editor'));
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('heading', { level: 1, name: 'Tests' }).waitFor();
  assert.equal(await page.getByRole('navigation').getByText(/Settings|Design tokens|Requirements/).count(), 0);
  await page.close();
});

async function open(): Promise<Page> {
  const page = await (await browser.newContext({ viewport: { width: 1360, height: 900 } })).newPage();
  page.setDefaultTimeout(20_000);
  await page.goto(t.url);
  await page.getByLabel('API key').fill(t.admin);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('link', { name: 'Design tokens' }).click();
  await page.getByRole('tab', { name: 'Tokens' }).waitFor();
  assert.match(page.url(), /#\/settings\/design-tokens$/);
  return page;
}
const ink = (page: Page) => page.evaluate(() => getComputedStyle(document.body).color);
const inkIs = (page: Page, rgb: string) => page.waitForFunction((c) => getComputedStyle(document.body).color === c, rgb);

test('the page previews an edit, guards it, and saves it for everybody', async () => {
  const page = await open();
  const plain = await ink(page);
  await page.getByRole('button', { name: /^text #/ }).click();
  const value = page.getByLabel(/^Value/);
  await value.fill('#8a2be2');
  await inkIs(page, 'rgb(138, 43, 226)');
  await value.fill('banana');
  await page.getByRole('alert').getByText(/needs a color/).waitFor();
  assert.equal(await ink(page), 'rgb(138, 43, 226)'); // the last good value stays
  await value.fill('#dddddd');
  await page.getByText(/Hard to read together/).waitFor();
  await page.getByRole('link', { name: 'Tests' }).click();
  await page.getByRole('button', { name: 'Keep editing' }).click();
  await page.getByLabel('Preview on this page').uncheck();
  await inkIs(page, plain);
  await page.getByRole('button', { name: 'Undo change' }).click();
  await page.getByText('Unsaved changes').waitFor({ state: 'detached' });
  await page.waitForFunction(() => (document.getElementById('dt-value') as HTMLInputElement).value === '#1b2027');
  await page.getByLabel('Preview on this page').check();
  await value.fill('#123456');
  await inkIs(page, 'rgb(18, 52, 86)');
  assert.doesNotMatch(await css(), /#123456/);
  await page.getByRole('button', { name: 'Save version' }).click();
  await page.getByText(/^Saved\./).waitFor();
  await page.getByRole('link', { name: 'Tests' }).click();
  await page.getByRole('heading', { level: 1, name: 'Tests' }).waitFor();
  await inkIs(page, 'rgb(18, 52, 86)');
  assert.match(await css(), /light-dark\(#123456/);
  await page.context().close();
});

test('the page adds, renames, deletes and imports', async () => {
  const page = await open();
  const shots = process.env.GWT_SHOTS;
  await page.getByRole('button', { name: 'Add token' }).click();
  await page.getByLabel(/^Name, with dots/).fill('color.light.brand');
  await page.getByLabel(/^Value/).fill('{color.light.pass}');
  await page.locator('form').getByRole('button', { name: 'Add token' }).click();
  await page.getByRole('heading', { name: 'color.light.brand' }).waitFor();
  assert.equal(await page.locator('dd').first().innerText(), '#18794a');
  await page.getByText('Rename or move').click();
  await page.getByLabel('New name').fill('color.light.accent');
  await page.getByRole('button', { name: 'Rename' }).click();
  await page.getByRole('heading', { name: 'color.light.accent' }).waitFor();
  await page.getByRole('button', { name: 'Delete token' }).click();
  await page.getByText('Unsaved changes').waitFor({ state: 'detached' });

  await page.getByRole('button', { name: 'New version' }).click();
  await page.getByLabel('Title (optional)').fill('From a file');
  await page.getByLabel(/^A file/).check();
  await page.getByLabel('File', { exact: true }).setInputFiles({ name: 'x.tokens.json', mimeType: 'application/json', buffer: Buffer.from('{"radius":{"control":{"$type":"dimension","$value":"0"}}}') });
  await page.getByRole('cell', { name: /radius\.control/ }).waitFor();
  if (shots) await page.screenshot({ path: `${shots}/dt-import.png` });
  await page.getByRole('button', { name: 'Create version' }).click();
  await page.getByRole('link', { name: /v2 · From a file in use/ }).waitFor();
  // The new version is listed a moment before its page, with the button, has loaded.
  await page.locator('.dt-main .head .primary').waitFor();
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.primary')!).borderRadius === '0px');
  await page.getByRole('tab', { name: 'Versions' }).click();
  await page.getByRole('button', { name: 'Use v1' }).click();
  await page.getByText('The interface now uses v1.').waitFor();
  assert.match(await css(), /--radius-control: 6px;/);
  await page.context().close();
});
