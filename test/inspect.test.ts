import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { chromium, type Browser } from 'playwright';
import { DEMO_PASSWORD } from '../src/demo.ts';
import type { Found } from '../src/inspect.ts';
import { css, pictureFailures, setup, step, str } from './helpers.ts';

const AWKWARD = `<!doctype html><title>Awkward</title><style>[hidden]{display:none}</style>
<label>Say "hi" <input aria-label='Say "hi"'></label><label for=q>Search</label><input id=q value="old search"><label>Pin <input type=password value=hunter2></label>
<input id="ember12345" class="css-1x2y3z search-box" placeholder="Find">
<label><input type=radio name=size value=s checked> Small</label><label><input type=radio name=size value=l> Large</label>
<div class=card><h2>One</h2><button>Buy</button></div><div class=card><h2>Two</h2><button disabled>Buy</button></div>
<section data-testid=basket><p>Total <b>£3</b></p><p>Two items</p></section><button data-testid=pay id=pay>Pay <i>now</i></button><button class="a:b">Odd class</button>
<p id=later hidden>Saved</p><ul id=list><li>a<li>b<li>c</ul><select id=pick><option>Red<option selected>Blue</select>
<my-box></my-box><script>customElements.define('my-box',class extends HTMLElement{constructor(){super();this.attachShadow({mode:'open'}).innerHTML='<button id=inside>In shadow</button><p>Shadow text</p>'}})</script>`;
const BIG = `<!doctype html><title>Big</title><body>${'<div><span>row</span><a href="#">go</a></div>'.repeat(4000)}<button id=last>Last</button>`;

let t: Awaited<ReturnType<typeof setup>>;
let site: Server;
let origin: string;
let browser: Browser;
before(async () => {
  t = await setup();
  site = createServer((q, r) => { r.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(q.url === '/big' ? BIG : AWKWARD); });
  await new Promise<void>((ok) => site.listen(0, '127.0.0.1', ok));
  origin = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
  browser = await chromium.launch();
});
after(async () => { await browser?.close(); site?.close(); site?.closeAllConnections(); await t.close(); });
pictureFailures(() => browser);
const inspect = (body: object, token?: string) => t.call('POST', '/api/inspect', body, token);
const named = (list: Found[], name: string) => list.find((f) => f.name === name) ?? assert.fail(`${name} is not in ${list.map((f) => f.name).join(' | ')}`);

test('every selector matches exactly one thing, the right one, even on an awkward page', async () => {
  const r = await inspect({ url: `${origin}/`, includeHidden: true });
  assert.equal(r.status, 200, r.text);
  const { controls, content } = r.body as { controls: Found[]; content: Found[] };
  const page = await browser.newPage();
  await page.goto(origin);
  for (const f of [...controls, ...content]) {
    assert.equal(await page.locator(f.css).count(), 1, f.css);
    if (['button', 'heading', 'text'].includes(f.role)) assert.equal((await page.locator(f.css).textContent())!.replace(/\s+/g, ' ').trim(), f.name, f.css);
  }
  assert.equal(new Set([...controls, ...content].map((f) => f.css)).size, controls.length + content.length);
  await page.close();

  assert.deepEqual(named(controls, 'Pay now'), { role: 'button', name: 'Pay now', css: '[data-testid="pay"]', reliability: 'strong' });
  assert.equal(named(controls, 'Say "hi"').reliability, 'strong');
  assert.equal(named(controls, 'Search').value, 'old search');
  assert.deepEqual(named(controls, 'Large').css, 'input[name="size"][value="l"]');
  assert.deepEqual(named(controls, 'Small').state, ['ticked']);
  assert.equal(named(controls, 'Find').css, 'input[placeholder="Find"]', 'not the generated id');
  assert.equal(controls.filter((f) => f.name === 'Buy').every((f) => f.reliability === 'weak'), true);
  assert.deepEqual(controls.filter((f) => f.name === 'Buy')[1].state, ['disabled']);
  assert.match(named(content, 'Two items').css, /^\[data-testid="basket"\] > /);
  assert.deepEqual(named(content, 'Saved').state, ['hidden']);
  assert.equal(named(controls, 'In shadow').css, '#inside');
  const pick = controls.find((f) => f.role === 'dropdown')!;
  assert.deepEqual([pick.value, pick.options], ['Blue', ['Red', 'Blue']]);
  assert.ok(r.body.lists.some((l: { css: string; count: number }) => l.css === '#list > li' && l.count === 3));
  assert.ok(!r.text.includes('hunter2'), 'a password already in the page is not read');
});

test('steps run first, so a page behind a login can be inspected', async () => {
  const r = await inspect({ steps: [step('shop_sign_in', { nameRef: 'USERNAME' }, { nameRef: 'PASSWORD' })], variableSets: ['Corner Shop'], screenshot: true });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.url, `${t.site.origin}/`);
  assert.equal(r.body.steps[0].status, 'passed');
  assert.equal(named(r.body.controls, 'Place order').css, '#order');
  assert.ok(named(r.body.content, 'Watching the world go by'));
  assert.ok(!r.text.includes(DEMO_PASSWORD));
  assert.equal(Buffer.from(r.body.image, 'base64').toString('latin1', 1, 4), 'PNG');
});

test('a failed step shows the page it stopped on', async () => {
  const r = await inspect({ url: '/login', variableSets: ['Corner Shop'], steps: [step('click', css('#nope')), step('reload')], options: { timeoutMs: 5000 } });
  assert.deepEqual(r.body.steps.map((s: { status: string }) => s.status), ['passed', 'failed', 'skipped']);
  assert.match(r.body.error, /Step 2 failed/);
  assert.equal(named(r.body.controls, 'Sign in').css, '#sign-in');
});

test('secrets typed by a step are removed, and still only go to their own site', async () => {
  const typed = await inspect({ url: '/login', variableSets: ['Corner Shop'], steps: [step('fill', { nameRef: 'PASSWORD' }, css('#email'))] });
  assert.equal(named(typed.body.controls, 'Email').value, '••••••');
  assert.ok(!typed.text.includes(DEMO_PASSWORD));
  const other = await inspect({ url: `${origin}/`, variableSets: ['Corner Shop'], steps: [step('fill', { nameRef: 'PASSWORD' }, css('#q'))] });
  assert.match(other.body.error, /may not be used on/);
});

test('searching, frames and hidden things', async () => {
  const signIn = step('shop_sign_in', { nameRef: 'USERNAME' }, { nameRef: 'PASSWORD' });
  const found = await inspect({ steps: [signIn], variableSets: ['Corner Shop'], query: 'button order' });
  assert.deepEqual(found.body.controls.map((f: Found) => f.name), ['Place order']);
  const seen = await inspect({ steps: [signIn], variableSets: ['Corner Shop'], query: 'spinner' });
  assert.equal(seen.body.content.length, 0);
  const hidden = await inspect({ steps: [signIn], variableSets: ['Corner Shop'], query: 'spinner', includeHidden: true });
  assert.equal(hidden.body.content[0].css, '#spinner');
  const outer = await inspect({ steps: [signIn, step('navigate', str('/tools'))], variableSets: ['Corner Shop'] });
  assert.equal(outer.body.frames[0].css, '#help');
  const inner = await inspect({ steps: [signIn, step('navigate', str('/tools')), step('enter_frame', css('#help'))], variableSets: ['Corner Shop'] });
  assert.equal(named(inner.body.content, 'We are here to help').css, '#help-text');
});

test('a very large page is cut short quickly', async () => {
  const began = Date.now();
  const r = await inspect({ url: `${origin}/big`, limit: 20 });
  assert.equal(r.body.controls.length, 20);
  assert.match(r.body.more, /\d+ more not shown/);
  const last = await inspect({ url: `${origin}/big`, query: 'last' });
  assert.equal(last.body.controls[0].css, '#last');
  assert.ok(Date.now() - began < 40_000, `${Date.now() - began} ms`);
});

test('mistakes, roles and shutdown', async () => {
  assert.equal((await inspect({})).status, 422);
  assert.equal((await inspect({ url: '/login' })).status, 422, 'BASE_URL is missing');
  assert.match((await inspect({ url: 'file:///C:/Windows/win.ini' })).text, /Only http/);
  assert.equal((await inspect({ url: `${origin}/` }, t.key('viewer'))).status, 403);
  assert.equal((await t.call('GET', '/api/runs')).body.length, 0, 'inspecting leaves no run behind');
  const slow = inspect({ url: `${origin}/`, steps: [step('wait_seconds', { type: 'number', value: 60 })] });
  await new Promise((ok) => setTimeout(ok, 1500));
  await t.app.runner.close();
  assert.equal((await slow).status, 504);
});
