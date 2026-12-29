import type { BrowserContext, FrameLocator, Locator, Page } from 'playwright';
import type { Redactor } from './secrets.ts';
import { totp } from './secrets.ts';
import type { Args, Scope, ScopeVar } from './scope.ts';
import { parseTemplate, resolveDate, type Keyword, type StepDef } from './types.ts';

export type StepContext = {
  context: BrowserContext;
  page: Page;
  /** Where selectors are looked up: the page, or a frame inside it. */
  root: Page | FrameLocator;
  timeout: number;
  scope: Scope;
  redactor: Redactor;
  /** Fields that hold a secret; hidden in screenshots. */
  masked: Locator[];
  dialog: { next: 'accept' | 'dismiss'; last?: string };
  consoleErrors: string[];
  takeScreenshot: boolean;
};
type Action = (c: StepContext, a: Args) => Promise<unknown>;
type Builtin = StepDef & { run: Action };

const list: Builtin[] = [];
let category = '';
function step(id: number, key: string, keyword: Keyword, template: string, description: string, run: Action) {
  list.push({ id, key, category, keyword, template, description, params: parseTemplate(template), builtin: true, run });
}

// ---------- helpers ----------

const el = (c: StepContext, v: ScopeVar) => c.root.locator(v.value);
const t = (c: StepContext) => ({ timeout: c.timeout });
const squash = (s: string) => s.replace(/\s+/g, ' ').trim();
const show = (s: unknown) => (typeof s === 'string' ? `"${s.length > 300 ? `${s.slice(0, 300)}…` : s}"` : String(s));

const number = (text: string) => {
  // Reads "£1,234.50" as 1234.5.
  const m = /-?\d[\d,]*(?:\.\d+)?|-?\.\d+/.exec(text.replace(/−/g, '-'));
  return m ? Number(m[0].replaceAll(',', '')) : NaN;
};
const asNumber = (v: ScopeVar) => {
  const n = v.captured ? number(v.value) : Number(v.value);
  if (!Number.isFinite(n)) throw new Error(`${show(v.value)} is not a number`);
  return n;
};
const count = (v: ScopeVar) => {
  const n = asNumber(v);
  if (!Number.isInteger(n) || n < 0) throw new Error(`${n} is not a whole number`);
  return n;
};

/** Reads repeatedly until the check passes or the step runs out of time. */
async function until<T>(c: StepContext, read: (left: number) => Promise<T>, ok: (v: T) => boolean, expected: string) {
  const end = Date.now() + c.timeout;
  let last: T | undefined;
  let seen = false;
  let error: unknown;
  for (;;) {
    try {
      last = await read(Math.max(1, end - Date.now()));
      seen = true;
      if (ok(last)) return;
    } catch (e) {
      if (c.page.isClosed()) throw e;
      // A late retry has almost no time left; its timeout must not hide an earlier, better explanation.
      if (!error || !/Timeout .*exceeded/.test(String(e))) error = e;
    }
    if (Date.now() >= end) break;
    await new Promise((r) => setTimeout(r, Math.min(100, Math.max(1, end - Date.now()))));
  }
  if (!seen) throw error;
  throw new Error(`Expected ${expected}, but it was ${show(last)} after ${c.timeout / 1000}s`);
}

/** What a person reads in the element: a field's value, a dropdown's chosen label, or the visible text. */
const read = (l: Locator, timeout: number) => l.evaluate((e) => {
  if (e instanceof HTMLSelectElement) return [...e.selectedOptions].map((o) => o.label).join(', ');
  if (e instanceof HTMLInputElement || e instanceof HTMLTextAreaElement) return e.value;
  return (e as HTMLElement).innerText ?? e.textContent ?? '';
}, undefined, { timeout }).then(squash);

const allows = (v: ScopeVar, url: string) => {
  const origins = v.secret!.allowedOrigins();
  let here = 'null';
  try { here = new URL(url).origin; } catch { /* stays "null" */ }
  if (!origins.includes('*') && !origins.includes(here)) {
    throw new Error(`This secret may not be used on ${here}. Allowed: ${origins.join(', ') || 'nowhere'}`);
  }
};
const reveal = (c: StepContext, v: ScopeVar) => {
  const plain = v.secret!.reveal();
  c.redactor.add(plain);
  return plain;
};

/** Types a value. For a secret, checks the site that owns the field first, then writes to that exact field. */
async function enter(c: StepContext, target: ScopeVar, v: ScopeVar, transform = (s: string) => s) {
  const l = el(c, target);
  if (!v.secret) return l.fill(transform(v.value), t(c));
  const handle = await l.elementHandle(t(c));
  const frame = await handle!.ownerFrame();
  allows(v, frame?.url() ?? '');
  const plain = transform(reveal(c, v));
  c.redactor.add(plain);
  c.masked.push(l);
  await handle!.fill(plain, t(c));
}

/** Lets the browser itself read a color, so #f00, red and rgb(255 0 0) are all equal. */
const colorsOf = (l: Locator, property: string, want: string, timeout: number) => l.evaluate((e, [prop, wanted]) => {
  const g = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
  const rgba = (v: string) => {
    if (!CSS.supports('color', v)) return null;
    g.clearRect(0, 0, 1, 1);
    g.fillStyle = v;
    g.fillRect(0, 0, 1, 1);
    return [...g.getImageData(0, 0, 1, 1).data];
  };
  const raw = getComputedStyle(e).getPropertyValue(prop);
  return { raw, got: rgba(raw), want: rgba(wanted) };
}, [property, want] as const, { timeout });

function httpUrl(value: string) {
  let u: URL;
  try { u = new URL(value); } catch { throw new Error(`${show(value)} is not a web address`); }
  if (!/^https?:$/.test(u.protocol)) throw new Error(`Only http and https addresses can be opened, not ${u.protocol}`);
  return u.href;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export function formatDate(iso: string, format: string) {
  const [y, m, d] = iso.split('-').map(Number);
  const day = new Date(y, m - 1, d).toLocaleDateString('en-US', { weekday: 'long' });
  const parts: Record<string, string> = {
    YYYY: String(y), YY: String(y).slice(-2), MMMM: MONTHS[m - 1], MMM: MONTHS[m - 1].slice(0, 3), MM: String(m).padStart(2, '0'), M: String(m),
    DD: String(d).padStart(2, '0'), D: String(d), dddd: day, ddd: day.slice(0, 3),
  };
  return format.replace(/YYYY|YY|MMMM|MMM|MM|M|DD|D|dddd|ddd/g, (k) => parts[k]);
}

const VALUE = 'string|number|date';

// ---------- the steps ----------

category = 'Navigation';
step(101, 'navigate', 'Given', 'I navigate to "<url>"', 'Opens a page. A path such as /login is added to the BASE_URL variable.',
  async (c, a) => { await c.page.goto(httpUrl(a.url.value), t(c)); c.root = c.page; });
step(102, 'reload', 'When', 'I reload the page', 'Reloads the current page.', (c) => c.page.reload(t(c)));
step(103, 'go_back', 'When', 'I go back', 'Browser back button.', (c) => c.page.goBack(t(c)));
step(104, 'go_forward', 'When', 'I go forward', 'Browser forward button.', (c) => c.page.goForward(t(c)));
step(105, 'switch_tab', 'When', 'I switch to tab "<number:number>"', 'Moves to another open tab; the first is 1. Waits for it to open.', async (c, a) => {
  const n = count(a.number);
  await until(c, async () => c.context.pages().length, (len) => n >= 1 && len >= n, `at least ${n} open tab(s)`);
  c.page = c.context.pages()[n - 1];
  c.root = c.page;
  await c.page.bringToFront();
});
step(106, 'enter_frame', 'When', 'I switch to the frame "<frame:css>"', 'Later steps look inside this iframe.',
  async (c, a) => { await el(c, a.frame).waitFor({ state: 'attached', ...t(c) }); c.root = c.root.frameLocator(a.frame.value); });
step(107, 'leave_frame', 'When', 'I switch back to the main page', 'Leaves any iframe.', async (c) => { c.root = c.page; });
step(108, 'set_viewport', 'Given', 'the window is "<width:number>" by "<height:number>" pixels', 'Resizes the page, for responsive checks.',
  (c, a) => c.page.setViewportSize({ width: count(a.width), height: count(a.height) }));
step(109, 'accept_dialog', 'Given', 'I will accept the next dialog', 'Presses OK on the next alert or confirm. Put it before the step that opens it.', async (c) => { c.dialog.next = 'accept'; });
step(110, 'dismiss_dialog', 'Given', 'I will dismiss the next dialog', 'Presses Cancel on the next confirm. Put it before the step that opens it.', async (c) => { c.dialog.next = 'dismiss'; });

category = 'Interaction';
step(201, 'click', 'When', 'I click on "<target:css>"', 'Waits until the element can be clicked, then clicks it.', (c, a) => el(c, a.target).click(t(c)));
step(202, 'double_click', 'When', 'I double click on "<target:css>"', 'Double clicks an element.', (c, a) => el(c, a.target).dblclick(t(c)));
step(203, 'right_click', 'When', 'I right click on "<target:css>"', 'Opens a context menu.', (c, a) => el(c, a.target).click({ button: 'right', ...t(c) }));
step(204, 'click_text', 'When', 'I click on the text "<text>"', 'Clicks the element with exactly this visible text.', (c, a) => c.root.getByText(a.text.value, { exact: true }).click(t(c)));
step(205, 'click_button', 'When', 'I click the button named "<name>"', 'Finds a button the way a screen reader does.', (c, a) => c.root.getByRole('button', { name: a.name.value, exact: true }).click(t(c)));
step(206, 'click_link', 'When', 'I click the link named "<name>"', 'Finds a link the way a screen reader does.', (c, a) => c.root.getByRole('link', { name: a.name.value, exact: true }).click(t(c)));
step(207, 'fill', 'When', `I enter "<value:${VALUE}|secret>" into "<target:css>"`, 'Replaces what is in a field.', (c, a) => enter(c, a.target, a.value));
step(208, 'type_keys', 'When', `I type "<value:${VALUE}>" into "<target:css>" key by key`, 'For fields that react to each key, such as autocomplete.', (c, a) => el(c, a.target).pressSequentially(a.value.value, { delay: 30, ...t(c) }));
step(209, 'clear', 'When', 'I clear "<target:css>"', 'Empties a field.', (c, a) => el(c, a.target).clear(t(c)));
step(210, 'press', 'When', 'I press the "<key>" key', 'Examples: Enter, Escape, ArrowDown, Control+A.', (c, a) => c.page.keyboard.press(a.key.value));
step(211, 'press_in', 'When', 'I press the "<key>" key in "<target:css>"', 'Focuses an element, then presses the key.', (c, a) => el(c, a.target).press(a.key.value, t(c)));
step(212, 'select', 'When', `I choose "<option:${VALUE}>" from "<target:css>"`, 'Picks a dropdown option by its label or value.', (c, a) => el(c, a.target).selectOption(a.option.value, t(c)));
step(213, 'check', 'When', 'I tick "<target:css>"', 'Ticks a checkbox or picks a radio button.', (c, a) => el(c, a.target).check(t(c)));
step(214, 'uncheck', 'When', 'I untick "<target:css>"', 'Unticks a checkbox.', (c, a) => el(c, a.target).uncheck(t(c)));
step(215, 'hover', 'When', 'I hover over "<target:css>"', 'Moves the mouse over an element.', (c, a) => el(c, a.target).hover(t(c)));
step(216, 'focus', 'When', 'I focus "<target:css>"', 'Gives an element keyboard focus.', (c, a) => el(c, a.target).focus(t(c)));
step(217, 'scroll_to', 'When', 'I scroll to "<target:css>"', 'Scrolls until the element is on screen.', (c, a) => el(c, a.target).scrollIntoViewIfNeeded(t(c)));
step(218, 'drag', 'When', 'I drag "<source:css>" onto "<target:css>"', 'Drags one element onto another.', (c, a) => el(c, a.source).dragTo(el(c, a.target), t(c)));
step(219, 'upload', 'When', 'I upload a file named "<filename>" containing "<content>" to "<target:css>"', 'Creates a small text file and gives it to a file field.',
  (c, a) => el(c, a.target).setInputFiles({ name: a.filename.value, mimeType: 'text/plain', buffer: Buffer.from(a.content.value) }, t(c)));

category = 'Login';
step(301, 'login', 'Given', 'I log in as "<username:string|secret>" with password "<password:secret>" using "<username_field:css>", "<password_field:css>" and "<submit:css>"',
  'Fills both fields and submits. Follow it with a check that login worked.', async (c, a) => {
    await enter(c, a.username_field, a.username);
    await enter(c, a.password_field, a.password);
    await el(c, a.submit).click(t(c));
  });
step(302, 'enter_code', 'When', 'I enter the one-time code for "<key:secret>" into "<target:css>"', 'Works out the 6 digit authenticator app code from its base32 setup key.',
  (c, a) => enter(c, a.target, a.key, totp));
step(303, 'set_cookie', 'Given', 'the cookie "<name>" is "<value:string|secret>"', 'Sets a cookie on the current site, for example a session token. Reload to use it.', async (c, a) => {
  const url = httpUrl(c.page.url());
  if (a.value.secret) allows(a.value, url);
  await c.context.addCookies([{ name: a.name.value, value: a.value.secret ? reveal(c, a.value) : a.value.value, url: new URL(url).origin }]);
});
step(304, 'clear_session', 'Given', 'I am logged out everywhere', 'Clears cookies and this page\'s storage, then reloads.', async (c) => {
  await c.context.clearCookies();
  if (/^https?:/.test(c.page.url())) {
    await c.page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
    await c.page.reload(t(c));
  }
});
step(305, 'logged_in', 'Then', 'I am logged in and can see "<target:css>"', 'Passes once an element that only signed-in people see appears.', (c, a) => el(c, a.target).waitFor({ state: 'visible', ...t(c) }));

category = 'Waiting';
step(401, 'wait_visible', 'When', 'I wait until "<target:css>" appears', 'Waits for an element to be visible.', (c, a) => el(c, a.target).waitFor({ state: 'visible', ...t(c) }));
step(402, 'wait_hidden', 'When', 'I wait until "<target:css>" disappears', 'Good for spinners and overlays.', (c, a) => el(c, a.target).waitFor({ state: 'hidden', ...t(c) }));
step(403, 'wait_text', 'When', 'I wait until "<target:css>" contains "<text:string|number|date>"', 'Waits for text to show up in an element.',
  (c, a) => until(c, (ms) => read(el(c, a.target), ms), (s) => s.includes(squash(a.text.value)), `text containing ${show(a.text.value)}`));
step(404, 'wait_enabled', 'When', 'I wait until "<target:css>" is enabled', 'Waits for a control to become usable.', (c, a) => until(c, (ms) => el(c, a.target).isEnabled({ timeout: ms }), Boolean, 'it to be enabled'));
step(405, 'wait_count', 'When', 'I wait until there are "<count:number>" of "<target:css>"', 'Waits for a list to reach a size.',
  (c, a) => { const n = count(a.count); return until(c, () => el(c, a.target).count(), (x) => x === n, `${n} match(es)`); });
step(406, 'wait_url', 'When', 'I wait until the address contains "<text>"', 'Waits for a redirect.', (c, a) => until(c, async () => c.page.url(), (u) => u.includes(a.text.value), `an address containing ${show(a.text.value)}`));
step(407, 'wait_idle', 'When', 'I wait until the network is quiet', 'No requests for half a second. Pages that poll never go quiet.', (c) => c.page.waitForLoadState('networkidle', t(c)));
step(408, 'click_wait_response', 'When', 'I click on "<target:css>" and wait for a response from "<address>"', 'Clicks, then waits for a request whose address contains this text.',
  (c, a) => Promise.all([c.page.waitForResponse((r) => r.url().includes(a.address.value), t(c)), el(c, a.target).click(t(c))]));
step(409, 'wait_seconds', 'When', 'I wait "<seconds:number>" seconds', 'A fixed pause, at most 120. Prefer waiting for a condition.', (c, a) => {
  const s = asNumber(a.seconds);
  if (s < 0 || s > 120) throw new Error('Wait between 0 and 120 seconds');
  return c.page.waitForTimeout(s * 1000);
});

category = 'Verification';
step(501, 'text_is', 'Then', `I can see "<target:css>" is "<expected:${VALUE}>"`, 'Compares the whole visible text or field value. A number ignores currency signs and commas.', async (c, a) => {
  const e = a.expected;
  if (e.type === 'number') return until(c, (ms) => read(el(c, a.target), ms), (s) => number(s) === asNumber(e), `the number ${e.value}`);
  return until(c, (ms) => read(el(c, a.target), ms), (s) => s === squash(e.value), show(e.value));
});
step(502, 'text_is_not', 'Then', `I can see "<target:css>" is not "<unexpected:${VALUE}>"`, 'The text differs from this.',
  (c, a) => until(c, (ms) => read(el(c, a.target), ms), (s) => s !== squash(a.unexpected.value), `anything but ${show(a.unexpected.value)}`));
step(503, 'text_contains', 'Then', `I can see "<target:css>" contains "<text:${VALUE}>"`, 'The text includes this.',
  (c, a) => until(c, (ms) => read(el(c, a.target), ms), (s) => s.includes(squash(a.text.value)), `text containing ${show(a.text.value)}`));
step(504, 'text_matches', 'Then', 'I can see "<target:css>" matches the pattern "<pattern>"', 'Uses a JavaScript regular expression.', (c, a) => {
  const re = new RegExp(a.pattern.value);
  // Matching runs in the page, so a runaway pattern cannot freeze the server.
  return until(c, (ms) => Promise.race([
    el(c, a.target).evaluate((e, p) => new RegExp(p).test(((e as HTMLInputElement).value ?? (e as HTMLElement).innerText).trim()), re.source, { timeout: ms }),
    new Promise<never>((_, no) => setTimeout(() => no(new Error('The pattern took too long')), ms).unref()),
  ]), Boolean, `a match for /${re.source}/`);
});
step(505, 'date_is', 'Then', 'I can see "<target:css>" is the date "<date:date>" written as "<format>"', 'Format tokens: YYYY YY MMMM MMM MM M DD D dddd ddd, for example D MMM YYYY.', (c, a) => {
  const iso = resolveDate(a.date.value);
  if (!iso) throw new Error(`${show(a.date.value)} is not a date`);
  const want = formatDate(iso, a.format.value);
  return until(c, (ms) => read(el(c, a.target), ms), (s) => s === want, show(want));
});
step(506, 'number_above', 'Then', 'I can see "<target:css>" is more than "<number:number>"', 'Compares as numbers.', (c, a) => { const n = asNumber(a.number); return until(c, (ms) => read(el(c, a.target), ms), (s) => number(s) > n, `more than ${n}`); });
step(507, 'number_below', 'Then', 'I can see "<target:css>" is less than "<number:number>"', 'Compares as numbers.', (c, a) => { const n = asNumber(a.number); return until(c, (ms) => read(el(c, a.target), ms), (s) => number(s) < n, `less than ${n}`); });
step(508, 'visible', 'Then', 'I can see "<target:css>"', 'The element is visible.', (c, a) => el(c, a.target).waitFor({ state: 'visible', ...t(c) }));
step(509, 'not_visible', 'Then', 'I cannot see "<target:css>"', 'The element is hidden or missing.', (c, a) => el(c, a.target).waitFor({ state: 'hidden', ...t(c) }));
step(510, 'count_is', 'Then', 'there are "<count:number>" of "<target:css>"', 'Counts matching elements.', (c, a) => { const n = count(a.count); return until(c, () => el(c, a.target).count(), (x) => x === n, `${n} match(es)`); });
step(511, 'enabled', 'Then', '"<target:css>" is enabled', 'The control can be used.', (c, a) => until(c, (ms) => el(c, a.target).isEnabled({ timeout: ms }), Boolean, 'it to be enabled'));
step(512, 'disabled', 'Then', '"<target:css>" is disabled', 'The control cannot be used.', (c, a) => until(c, (ms) => el(c, a.target).isDisabled({ timeout: ms }), Boolean, 'it to be disabled'));
step(513, 'checked', 'Then', '"<target:css>" is ticked', 'A checkbox or radio button is on.', (c, a) => until(c, (ms) => el(c, a.target).isChecked({ timeout: ms }), Boolean, 'it to be ticked'));
step(514, 'not_checked', 'Then', '"<target:css>" is not ticked', 'A checkbox or radio button is off.', (c, a) => until(c, (ms) => el(c, a.target).isChecked({ timeout: ms }), (v) => !v, 'it not to be ticked'));
step(515, 'focused', 'Then', '"<target:css>" has focus', 'Keyboard input would go to this element.', (c, a) => until(c, (ms) => el(c, a.target).evaluate((e) => e === document.activeElement, undefined, { timeout: ms }), Boolean, 'it to have focus'));
step(516, 'attribute_is', 'Then', `the "<attribute>" of "<target:css>" is "<expected:${VALUE}>"`, 'Checks an HTML attribute such as href.', (c, a) => until(c, (ms) => el(c, a.target).getAttribute(a.attribute.value, { timeout: ms }), (v) => v === a.expected.value, show(a.expected.value)));
step(517, 'color_is', 'Then', 'the "<property>" of "<target:css>" is the color "<color:color>"', 'Checks color, background-color, border-top-color and so on. Any notation works.', async (c, a) => {
  let raw = '';
  await until(c, async (ms) => {
    const r = await colorsOf(el(c, a.target), a.property.value, a.color.value, ms);
    raw = r.raw;
    if (!r.want) throw new Error(`${show(a.color.value)} is not a color this browser knows`);
    return { same: !!r.got && r.got.every((n, i) => Math.abs(n - r.want![i]) <= 1), toString: () => raw };
  }, (r) => r.same, a.color.value);
});
step(518, 'style_is', 'Then', 'the style "<property>" of "<target:css>" is "<expected:string|number>"', 'Checks a computed CSS value, for example font-size is 16px.',
  (c, a) => until(c, (ms) => el(c, a.target).evaluate((e, p) => getComputedStyle(e).getPropertyValue(p), a.property.value, { timeout: ms }), (v) => v === a.expected.value, show(a.expected.value)));
step(519, 'url_is', 'Then', 'the address is "<url>"', 'Compares the full address.', (c, a) => until(c, async () => c.page.url(), (u) => u === a.url.value, show(a.url.value)));
step(520, 'url_contains', 'Then', 'the address contains "<text>"', 'Checks part of the address.', (c, a) => until(c, async () => c.page.url(), (u) => u.includes(a.text.value), `an address containing ${show(a.text.value)}`));
step(521, 'title_is', 'Then', 'the page title is "<title>"', 'Compares the tab title.', (c, a) => until(c, () => c.page.title(), (s) => s === a.title.value, show(a.title.value)));
step(522, 'page_contains', 'Then', `the page shows the text "<text:${VALUE}>"`, 'Visible text anywhere on the page.', (c, a) => until(c, (ms) => read(c.root.locator('body'), ms), (s) => s.includes(squash(a.text.value)), `page text containing ${show(a.text.value)}`));
step(523, 'page_lacks', 'Then', `the page does not show the text "<text:${VALUE}>"`, 'This text is not visible anywhere.', (c, a) => until(c, (ms) => read(c.root.locator('body'), ms), (s) => !s.includes(squash(a.text.value)), `page text without ${show(a.text.value)}`));
step(524, 'dialog_said', 'Then', 'the last dialog said "<text>"', 'Checks the message of an alert or confirm.', (c, a) => until(c, async () => c.dialog.last ?? 'no dialog', (s) => s === a.text.value, show(a.text.value)));
step(525, 'downloads', 'Then', 'clicking "<target:css>" downloads a file named "<filename>"', 'Clicks and checks the suggested file name.', async (c, a) => {
  const [d] = await Promise.all([c.page.waitForEvent('download', t(c)), el(c, a.target).click(t(c))]);
  if (d.suggestedFilename() !== a.filename.value) throw new Error(`Expected a file named ${show(a.filename.value)}, but it was ${show(d.suggestedFilename())}`);
});
step(526, 'no_console_errors', 'Then', 'the browser console has no errors', 'No errors were logged or thrown since the test began.', async (c) => {
  if (c.consoleErrors.length) throw new Error(`${c.consoleErrors.length} console error(s): ${c.consoleErrors.slice(0, 3).join(' | ')}`);
});

category = 'Capture';
step(601, 'remember', 'When', 'I remember the text of "<target:css>" as "<name>"', 'Saves what the page shows, for example an order number. Later steps use it as #name.', async (c, a) => {
  if (!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(a.name.value)) throw new Error(`${show(a.name.value)} cannot be used as a variable name`);
  const value = await read(el(c, a.target), c.timeout);
  if (c.redactor.contains(value)) throw new Error('This element holds a secret, which cannot be copied');
  c.scope.root.set(a.name.value, { type: 'string', value, captured: true, from: 'remembered' });
});
step(602, 'screenshot', 'Then', 'I take a screenshot', 'Adds a picture of the page to the results. Fields holding secrets are covered.', async (c) => { c.takeScreenshot = true; });

export const BUILTINS: ReadonlyMap<number, Builtin> = new Map(list.map((s) => [s.id, s]));
