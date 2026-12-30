// The requirements: one JSON file, shown by the app and by docs/requirements.html.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser } from 'playwright';
import { pictureFailures, setup } from './helpers.ts';

const docs = new URL('../docs/', import.meta.url);
type Requirement = { id: string; title: string; detail: string };
const data = JSON.parse(readFileSync(new URL('requirements.json', docs), 'utf8')) as { categories: { name: string; prefix: string; requirements: Requirement[] }[] };
const all = data.categories.flatMap((c) => c.requirements);
let t: Awaited<ReturnType<typeof setup>>;
let browser: Browser;
before(async () => { t = await setup(); browser = await chromium.launch(); });
after(async () => { await browser?.close(); await t.close(); });
pictureFailures(() => browser);
const shots = process.env.GWT_SHOTS;

test('every requirement has a title, a detail and its own id from its category', () => {
  assert.equal(new Set(all.map((r) => r.id)).size, all.length);
  for (const c of data.categories) for (const r of c.requirements) {
    assert.match(r.id, new RegExp(`^${c.prefix}-\\d\\d$`));
    assert.ok(r.title && r.detail, r.id);
    assert.equal(r.detail.split('`').length % 2, 1, `${r.id} has an unclosed code mark`);
  }
});

test('the app shows the file, searches it and links to one', async () => {
  assert.deepEqual((await t.call('GET', '/api/requirements', undefined, t.key('viewer'))).body, data);
  assert.equal((await fetch(`${t.url}/api/requirements`)).status, 401);
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(20_000);
  await page.goto(t.url);
  await page.getByLabel('API key').fill(t.admin);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('link', { name: 'Requirements' }).click();
  await page.getByText(`${all.length} requirements`, { exact: true }).waitFor();
  assert.equal(await page.locator('.req-cards li').count(), all.length);
  if (shots) for (const colorScheme of ['dark', 'light'] as const) { await page.emulateMedia({ colorScheme }); await page.screenshot({ path: `${shots}/req-${colorScheme}.png` }); }
  await page.getByLabel('Search requirements').fill('dtcg');
  await page.locator('mark', { hasText: 'DTCG' }).waitFor();
  assert.equal(await page.locator('.req-cards li').count(), all.filter((r) => /dtcg/i.test(r.detail)).length);
  await page.getByRole('button', { name: /^Security/ }).click();
  await page.getByRole('button', { name: 'Search all categories' }).click();
  await page.getByRole('link', { name: 'Link to WEB-08' }).click();
  await page.locator('#WEB-08[aria-current]').waitFor();
  assert.match(page.url(), /#\/settings\/requirements\/WEB-08$/);
  await page.close();
});

test('the document shows the same file from a web server, and asks for it from a folder', async () => {
  const site = createServer((req, res) => {
    const name = req.url === '/requirements.json' ? 'requirements.json' : 'requirements.html';
    res.setHeader('content-type', name.endsWith('json') ? 'application/json' : 'text/html').end(readFileSync(new URL(name, docs)));
  }).listen(0, '127.0.0.1');
  await new Promise((r) => site.once('listening', r));
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(20_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    await page.goto(`http://127.0.0.1:${(site.address() as AddressInfo).port}/requirements.html#SEC-02`);
    await page.getByText(`${all.length} requirements`, { exact: true }).waitFor();
    assert.deepEqual(await page.locator('.cards h3').allInnerTexts(), all.map((r) => r.title));
    await page.getByLabel('Search requirements').fill('SEC-02');
    await page.getByText(`1 of ${all.length} requirements`).waitFor();
    if (shots) await page.screenshot({ path: `${shots}/req-doc.png` });
    await page.goto(new URL('requirements.html', docs).href);
    await page.getByLabel('requirements.json').setInputFiles({ name: 'x.json', mimeType: 'application/json', buffer: Buffer.from('{}') });
    await page.getByText('That is not a requirements file').waitFor();
    await page.getByLabel('requirements.json').setInputFiles(fileURLToPath(new URL('requirements.json', docs)));
    await page.getByText(`${all.length} requirements`, { exact: true }).waitFor();
    assert.deepEqual(errors, []);
    await page.close();
  } finally { site.close(); }
});
