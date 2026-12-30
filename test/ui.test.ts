// Leaving a page with unsaved changes, and the other questions the UI asks.
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright';
import { pictureFailures, setup } from './helpers.ts';

let t: Awaited<ReturnType<typeof setup>>;
let browser: Browser;
let page: Page;
let popups: string[];
before(async () => { t = await setup(); browser = await chromium.launch(); });
after(async () => { await browser?.close(); await t.close(); });
pictureFailures(() => browser);
beforeEach(async () => {
  page = await browser.newPage();
  page.setDefaultTimeout(20_000);
  popups = [];
  page.on('dialog', (d) => { popups.push(d.message()); void d.accept(); });
  await page.goto(t.url);
  await page.getByLabel('API key').fill(t.admin);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('link', { name: 'Reviews load on request' }).click();
  await page.getByLabel('Name', { exact: true }).waitFor();
});
const dialog = () => page.getByRole('alertdialog');
const name = () => page.getByLabel('Name', { exact: true });
const heading = (text: string) => page.getByRole('heading', { level: 1, name: text }).waitFor();
const at = (hash: string) => page.waitForFunction((h) => location.hash === h, hash);

test('leaving asks first; staying keeps the edit, and leaving goes where you were heading', async () => {
  await name().fill('Changed');
  await page.getByRole('link', { name: 'Suites' }).click();
  assert.match(await dialog().innerText(), /Leave without saving\?[\s\S]*will be lost/);
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Keep editing');
  const shots = process.env.GWT_SHOTS;
  if (shots) for (const colorScheme of ['light', 'dark'] as const) { await page.emulateMedia({ colorScheme }); await page.screenshot({ path: `${shots}/ask-${colorScheme}.png` }); }
  await page.keyboard.press('Escape');
  await dialog().waitFor({ state: 'detached' });
  await at('#/tests/2');
  assert.equal(await name().inputValue(), 'Changed');
  await page.getByRole('link', { name: 'Suites' }).click();
  await page.getByRole('button', { name: 'Leave without saving' }).click();
  await heading('Suites');
  await page.getByRole('link', { name: 'Steps' }).click();
  await heading('Step library');
  assert.deepEqual(popups, []);
});

test('the back button asks too, and history still works afterwards', async () => {
  await name().fill('Changed');
  await page.goBack();
  await page.getByRole('button', { name: 'Keep editing' }).click();
  await at('#/tests/2');
  assert.equal(await name().inputValue(), 'Changed');
  await page.goBack();
  await page.getByRole('button', { name: 'Leave without saving' }).click();
  await heading('Tests');
  await page.goForward();
  await heading('Reviews load on request');
  assert.equal(await name().inputValue(), 'Reviews load on request');
  assert.deepEqual(popups, []);
});

test('nothing is asked without changes or after saving', async () => {
  await page.getByRole('link', { name: 'Suites' }).click();
  await heading('Suites');
  await page.goBack();
  await page.getByLabel('Description (optional)').fill('Edited');
  await page.getByRole('button', { name: 'Save test' }).click();
  await page.getByText('Saved', { exact: true }).waitFor();
  await page.getByRole('link', { name: 'Suites' }).click();
  await heading('Suites');
  assert.equal(await dialog().count(), 0);
});

test('a run picks the variable set for you only when exactly one has everything', async () => {
  const chosen = async () => {
    await page.goto(`${t.url}/#/suites`);
    await page.reload();
    await page.locator('li', { hasText: 'Smoke' }).locator('a.button').click();
    await heading('Run tests');
    return page.locator('section', { hasText: 'Variable sets' }).locator('label:has(input:checked)').allInnerTexts();
  };
  await t.call('POST', '/api/variable-sets', { name: 'Partial', variables: [{ name: 'BASE_URL', type: 'string', value: 'http://localhost' }] });
  assert.deepEqual(await chosen(), ['Corner Shop']);
  const shop = (await t.call('GET', '/api/variable-sets/Corner%20Shop')).body;
  await t.call('POST', '/api/variable-sets', { name: 'Second environment', variables: shop.variables.map((v: { name: string }) => ({ name: v.name, type: 'string', value: 'x' })) });
  assert.deepEqual(await chosen(), []);
});

test('signing out and deleting ask in the same way', async () => {
  await name().fill('Changed');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.getByRole('button', { name: 'Keep editing' }).click();
  await page.getByRole('button', { name: 'Delete' }).click();
  assert.match(await dialog().innerText(), /Delete the test[\s\S]*cannot be undone/);
  await dialog().getByRole('button', { name: 'Cancel' }).click();
  assert.equal((await t.call('GET', '/api/tests/2')).status, 200);
  await page.getByRole('button', { name: 'Delete' }).click();
  await dialog().getByRole('button', { name: 'Delete' }).click();
  await heading('Tests');
  assert.equal((await t.call('GET', '/api/tests/2')).status, 404);
  assert.deepEqual(popups, []);
});
