// A small shop used by the automated tests and by `npm run demo`, so there is something real to test against.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Store } from './store.ts';
import type { StepUse } from './types.ts';

// Made-up credentials for this pretend shop only.
export const DEMO_USER = 'sam@example.com';
export const DEMO_PASSWORD = 'correct horse & battery';

export const page = (title: string, body: string) => `<!doctype html><html lang="en"><meta charset="utf-8"><title>${title}</title><link rel="icon" href="data:,">
<style>body{font:16px system-ui;margin:0;background:#f7f4ec;color:#1d2a26}main{max-width:640px;margin:48px auto;padding:0 20px}
button,input,select{font:inherit;padding:8px 12px;margin:4px 0}.primary{background:#0b6e4f;color:#fff;border:0;border-radius:6px}.error{color:rgb(176, 0, 32)}
[hidden]{display:none}label{display:block;margin-top:12px}</style><main>${body}</main></html>`;

const login = (error = '') => page('Sign in · Corner Shop', `<h1>Sign in</h1>${error && `<p class="error" role="alert">${error}</p>`}
<form method="post" action="/login"><label>Email <input id="email" name="email"></label>
<label>Password <input id="password" name="password" type="password"></label><button class="primary" id="sign-in">Sign in</button></form>`);

const shop = () => page('Shop · Corner Shop', `<h1 class="hero">Watching the world go by</h1><p id="welcome">Hello, Sam</p>
<a id="sign-out" href="/logout">Sign out</a> <a href="/tools" id="tools">Tools</a>
<p>Price <strong id="price">£1,234.50</strong></p><p>Delivery on <span id="delivery"></span></p>
<label>Size <select id="size"><option value="s">Small</option><option value="l">Large</option></select></label>
<label><input type="checkbox" id="gift"> Gift wrap</label>
<button id="load">Load reviews</button><p id="spinner" hidden>Loading…</p><ul id="reviews"></ul>
<button class="primary" id="order">Place order</button><p id="confirmation" hidden>Order <b id="order-number"></b> placed</p>
<label>Find order <input id="find"></label><p id="found"></p>
<script>
const $=(i)=>document.getElementById(i);const d=new Date();d.setDate(d.getDate()+7);
$('delivery').textContent=d.getDate()+' '+d.toLocaleString('en-US',{month:'short'})+' '+d.getFullYear();
$('load').onclick=()=>{$('spinner').hidden=false;setTimeout(()=>{$('spinner').hidden=true;for(const t of ['Great','Good','Fine']){const li=document.createElement('li');li.textContent=t;$('reviews').append(li)}},400)};
$('order').onclick=()=>{if(!confirm('Place this order?'))return;$('order-number').textContent='A-'+Math.floor(1000+Math.random()*9000);$('confirmation').hidden=false};
$('find').oninput=()=>{$('found').textContent=$('find').value&&$('find').value===$('order-number').textContent?'Found it':''};
</script>`);

const tools = page('Tools · Corner Shop', `<h1>Tools</h1><iframe id="help" src="/help" title="Help"></iframe>
<label>Upload <input type="file" id="file"></label><p id="file-name"></p><a id="popup" href="/help" target="_blank">Open help</a>
<a id="receipt" href="data:text/plain,thanks" download="receipt.txt">Receipt</a>
<label>Notes <input id="notes"></label><button id="off" disabled>Unavailable</button><button id="fail">Break</button>
<script>file.onchange=()=>{document.getElementById('file-name').textContent=file.files[0].name};fail.onclick=()=>{throw new Error('Broken on purpose')}</script>`);

const body = async (req: IncomingMessage) => { let s = ''; for await (const c of req) s += c; return new URLSearchParams(s); };

/** `more` may answer other addresses; it returns true when it has. */
export async function startDemoSite(port = 0, more?: (req: IncomingMessage, res: ServerResponse, origin: string) => Promise<boolean>) {
  let origin = '';
  const server = createServer(async (req, res) => {
    try { if (await more?.(req, res, origin)) return; } catch (e) { console.error(e); return void res.writeHead(500).end(); }
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    const html = (s: string, code = 200) => res.writeHead(code, { 'content-type': 'text/html' }).end(s);
    const go = (to: string, cookie?: string) => res.writeHead(303, { location: to, ...(cookie && { 'set-cookie': cookie }) }).end();
    const signedIn = /demo=yes/.test(req.headers.cookie ?? '');
    if (path === '/login' && req.method === 'POST') {
      const f = await body(req);
      return f.get('email') === DEMO_USER && f.get('password') === DEMO_PASSWORD ? go('/', 'demo=yes; HttpOnly; Path=/') : html(login('Email or password is wrong'), 401);
    }
    if (path === '/login') return html(login());
    if (path === '/logout') return go('/login', 'demo=; Path=/; Max-Age=0');
    if (path === '/help') return html(page('Help', '<p id="help-text">We are here to help</p>'));
    if (path === '/tools') return html(tools);
    if (path === '/') return signedIn ? html(shop()) : go('/login');
    return html(page('Not found', '<h1>Not found</h1>'), 404);
  });
  await new Promise<void>((ok, no) => server.once('error', no).listen(port, '127.0.0.1', ok));
  origin = `http://localhost:${(server.address() as AddressInfo).port}`;
  return { origin, close: () => new Promise((r) => { server.close(r); server.closeAllConnections(); }) };
}

const use = (stepId: string, ...variables: StepUse['variables']): StepUse => ({ stepId, variables });
const v = (nameRef: string) => ({ nameRef });
const css = (value: string) => ({ type: 'css' as const, value });
const str = (value: string) => ({ type: 'string' as const, value });

/** Adds the examples once; anything already there is left alone. */
export function seedDemo(store: Store, origin: string) {
  if (store.variableSets().length || store.tests().length || store.suites().length) return;
  store.saveVariableSet({
    name: 'Corner Shop', description: 'Everything the example tests need', variables: [
      { name: 'BASE_URL', type: 'string', value: origin, source: 'internal', allowedOrigins: [] },
      { name: 'USERNAME', type: 'string', value: DEMO_USER, source: 'internal', allowedOrigins: [] },
      { name: 'PASSWORD', type: 'secret', value: DEMO_PASSWORD, source: 'internal', allowedOrigins: [origin] },
      { name: 'HERO', type: 'css', value: 'h1.hero', source: 'internal', allowedOrigins: [] },
      { name: 'HERO_TITLE', type: 'string', value: 'Watching the world go by', source: 'internal', allowedOrigins: [] },
      { name: 'PRICE', type: 'number', value: 1234.5, source: 'internal', allowedOrigins: [] },
      { name: 'DELIVERY_DAY', type: 'date', value: 'today+7d', source: 'internal', allowedOrigins: [] },
      { name: 'BRAND_GREEN', type: 'color', value: '#0b6e4f', source: 'internal', allowedOrigins: [] },
    ],
  });
  store.saveStep({
    key: 'shop_sign_in', keyword: 'Given', template: 'I am signed in to the shop as "<username:string>" with "<password:secret>"',
    description: 'Opens the sign in page, signs in and checks that it worked.', steps: [
      use('navigate', str('/login')), use('login', v('username'), v('password'), css('#email'), css('#password'), css('#sign-in')), use('logged_in', css('#sign-out')),
    ],
  });
  const signIn = use('shop_sign_in', v('USERNAME'), v('PASSWORD'));
  const tests = [
    store.saveTest({ name: 'Shop front shows the right details', description: '', steps: [
      signIn, use('text_is', v('HERO'), v('HERO_TITLE')), use('text_is', css('#price'), v('PRICE')),
      use('date_is', css('#delivery'), v('DELIVERY_DAY'), str('D MMM YYYY')), use('color_is', str('background-color'), css('button.primary'), v('BRAND_GREEN')),
    ] }),
    store.saveTest({ name: 'Reviews load on request', description: '', steps: [
      signIn, use('click', css('#load')), use('wait_hidden', css('#spinner')), use('wait_count', { type: 'number', value: 3 }, css('#reviews li')), use('text_is', css('#reviews li:first-child'), str('Great')),
    ] }),
    store.saveTest({ name: 'An order can be placed and found', description: '', steps: [
      signIn, use('accept_dialog'), use('click', css('#order')), use('dialog_said', str('Place this order?')), use('remember', css('#order-number'), str('ORDER')),
      use('fill', v('ORDER'), css('#find')), use('text_is', css('#found'), str('Found it')),
    ] }),
    store.saveTest({ name: 'A wrong password is refused', description: '', steps: [
      use('navigate', str('/login')), use('fill', v('USERNAME'), css('#email')), use('fill', str('not the password'), css('#password')), use('click', css('#sign-in')),
      use('text_is', css('[role=alert]'), str('Email or password is wrong')), use('color_is', str('color'), css('[role=alert]'), { type: 'color', value: 'rgb(176, 0, 32)' }),
    ] }),
  ];
  store.saveSuite({ name: 'Smoke', description: 'Quick checks that the shop works', tests: tests.map((t) => t.id) });
}
