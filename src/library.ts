import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BrowserContext, FrameLocator, Locator, Page } from 'playwright';
import { parse } from 'yaml';
import { z } from 'zod';
import type { Redactor } from './secrets.ts';
import { totp } from './secrets.ts';
import type { Args, Scope, ScopeVar } from './scope.ts';
import { KEYWORDS, parseTemplate, resolveDate, type Keyword, type StepDef } from './types.ts';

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

/** What each built-in step does. Its wording, parameters and description are in steps/*.yaml, matched by key. */
const actions = new Map<string, Action>();
function action(key: string, run: Action) {
  actions.set(key, run);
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

// ---------- the actions ----------

// Navigation
action('navigate', async (c, a) => { await c.page.goto(httpUrl(a.url.value), t(c)); c.root = c.page; });
action('reload', (c) => c.page.reload(t(c)));
action('go_back', (c) => c.page.goBack(t(c)));
action('go_forward', (c) => c.page.goForward(t(c)));
action('switch_tab', async (c, a) => {
  const n = count(a.number);
  await until(c, async () => c.context.pages().length, (len) => n >= 1 && len >= n, `at least ${n} open tab(s)`);
  c.page = c.context.pages()[n - 1];
  c.root = c.page;
  await c.page.bringToFront();
});
action('enter_frame', async (c, a) => { await el(c, a.frame).waitFor({ state: 'attached', ...t(c) }); c.root = c.root.frameLocator(a.frame.value); });
action('leave_frame', async (c) => { c.root = c.page; });
action('set_viewport', (c, a) => c.page.setViewportSize({ width: count(a.width), height: count(a.height) }));
action('accept_dialog', async (c) => { c.dialog.next = 'accept'; });
action('dismiss_dialog', async (c) => { c.dialog.next = 'dismiss'; });

// Interaction
action('click', (c, a) => el(c, a.target).click(t(c)));
action('double_click', (c, a) => el(c, a.target).dblclick(t(c)));
action('right_click', (c, a) => el(c, a.target).click({ button: 'right', ...t(c) }));
action('click_text', (c, a) => c.root.getByText(a.text.value, { exact: true }).click(t(c)));
action('click_button', (c, a) => c.root.getByRole('button', { name: a.name.value, exact: true }).click(t(c)));
action('click_link', (c, a) => c.root.getByRole('link', { name: a.name.value, exact: true }).click(t(c)));
action('fill', (c, a) => enter(c, a.target, a.value));
action('type_keys', (c, a) => el(c, a.target).pressSequentially(a.value.value, { delay: 30, ...t(c) }));
action('clear', (c, a) => el(c, a.target).clear(t(c)));
action('press', (c, a) => c.page.keyboard.press(a.key.value));
action('press_in', (c, a) => el(c, a.target).press(a.key.value, t(c)));
action('select', (c, a) => el(c, a.target).selectOption(a.option.value, t(c)));
action('check', (c, a) => el(c, a.target).check(t(c)));
action('uncheck', (c, a) => el(c, a.target).uncheck(t(c)));
action('hover', (c, a) => el(c, a.target).hover(t(c)));
action('focus', (c, a) => el(c, a.target).focus(t(c)));
action('scroll_to', (c, a) => el(c, a.target).scrollIntoViewIfNeeded(t(c)));
action('drag', (c, a) => el(c, a.source).dragTo(el(c, a.target), t(c)));
action('upload', (c, a) => el(c, a.target).setInputFiles({ name: a.filename.value, mimeType: 'text/plain', buffer: Buffer.from(a.content.value) }, t(c)));

// Login
action('login', async (c, a) => {
    await enter(c, a.username_field, a.username);
    await enter(c, a.password_field, a.password);
    await el(c, a.submit).click(t(c));
  });
action('enter_code', (c, a) => enter(c, a.target, a.key, totp));
action('set_cookie', async (c, a) => {
  const url = httpUrl(c.page.url());
  if (a.value.secret) allows(a.value, url);
  await c.context.addCookies([{ name: a.name.value, value: a.value.secret ? reveal(c, a.value) : a.value.value, url: new URL(url).origin }]);
});
action('clear_session', async (c) => {
  await c.context.clearCookies();
  if (/^https?:/.test(c.page.url())) {
    await c.page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
    await c.page.reload(t(c));
  }
});
action('logged_in', (c, a) => el(c, a.target).waitFor({ state: 'visible', ...t(c) }));

// Waiting
action('wait_visible', (c, a) => el(c, a.target).waitFor({ state: 'visible', ...t(c) }));
action('wait_hidden', (c, a) => el(c, a.target).waitFor({ state: 'hidden', ...t(c) }));
action('wait_text', (c, a) => until(c, (ms) => read(el(c, a.target), ms), (s) => s.includes(squash(a.text.value)), `text containing ${show(a.text.value)}`));
action('wait_enabled', (c, a) => until(c, (ms) => el(c, a.target).isEnabled({ timeout: ms }), Boolean, 'it to be enabled'));
action('wait_count', (c, a) => { const n = count(a.count); return until(c, () => el(c, a.target).count(), (x) => x === n, `${n} match(es)`); });
action('wait_url', (c, a) => until(c, async () => c.page.url(), (u) => u.includes(a.text.value), `an address containing ${show(a.text.value)}`));
action('wait_idle', (c) => c.page.waitForLoadState('networkidle', t(c)));
action('click_wait_response', (c, a) => Promise.all([c.page.waitForResponse((r) => r.url().includes(a.address.value), t(c)), el(c, a.target).click(t(c))]));
action('wait_seconds', (c, a) => {
  const s = asNumber(a.seconds);
  if (s < 0 || s > 120) throw new Error('Wait between 0 and 120 seconds');
  return c.page.waitForTimeout(s * 1000);
});

// Verification
action('text_is', async (c, a) => {
  const e = a.expected;
  if (e.type === 'number') return until(c, (ms) => read(el(c, a.target), ms), (s) => number(s) === asNumber(e), `the number ${e.value}`);
  return until(c, (ms) => read(el(c, a.target), ms), (s) => s === squash(e.value), show(e.value));
});
action('text_is_not', (c, a) => until(c, (ms) => read(el(c, a.target), ms), (s) => s !== squash(a.unexpected.value), `anything but ${show(a.unexpected.value)}`));
action('text_contains', (c, a) => until(c, (ms) => read(el(c, a.target), ms), (s) => s.includes(squash(a.text.value)), `text containing ${show(a.text.value)}`));
action('text_matches', (c, a) => {
  const re = new RegExp(a.pattern.value);
  // Matching runs in the page, so a runaway pattern cannot freeze the server.
  return until(c, (ms) => Promise.race([
    el(c, a.target).evaluate((e, p) => new RegExp(p).test(((e as HTMLInputElement).value ?? (e as HTMLElement).innerText).trim()), re.source, { timeout: ms }),
    new Promise<never>((_, no) => setTimeout(() => no(new Error('The pattern took too long')), ms).unref()),
  ]), Boolean, `a match for /${re.source}/`);
});
action('date_is', (c, a) => {
  const iso = resolveDate(a.date.value);
  if (!iso) throw new Error(`${show(a.date.value)} is not a date`);
  const want = formatDate(iso, a.format.value);
  return until(c, (ms) => read(el(c, a.target), ms), (s) => s === want, show(want));
});
action('number_above', (c, a) => { const n = asNumber(a.number); return until(c, (ms) => read(el(c, a.target), ms), (s) => number(s) > n, `more than ${n}`); });
action('number_below', (c, a) => { const n = asNumber(a.number); return until(c, (ms) => read(el(c, a.target), ms), (s) => number(s) < n, `less than ${n}`); });
action('visible', (c, a) => el(c, a.target).waitFor({ state: 'visible', ...t(c) }));
action('not_visible', (c, a) => el(c, a.target).waitFor({ state: 'hidden', ...t(c) }));
action('count_is', (c, a) => { const n = count(a.count); return until(c, () => el(c, a.target).count(), (x) => x === n, `${n} match(es)`); });
action('enabled', (c, a) => until(c, (ms) => el(c, a.target).isEnabled({ timeout: ms }), Boolean, 'it to be enabled'));
action('disabled', (c, a) => until(c, (ms) => el(c, a.target).isDisabled({ timeout: ms }), Boolean, 'it to be disabled'));
action('checked', (c, a) => until(c, (ms) => el(c, a.target).isChecked({ timeout: ms }), Boolean, 'it to be ticked'));
action('not_checked', (c, a) => until(c, (ms) => el(c, a.target).isChecked({ timeout: ms }), (v) => !v, 'it not to be ticked'));
action('focused', (c, a) => until(c, (ms) => el(c, a.target).evaluate((e) => e === document.activeElement, undefined, { timeout: ms }), Boolean, 'it to have focus'));
action('attribute_is', (c, a) => until(c, (ms) => el(c, a.target).getAttribute(a.attribute.value, { timeout: ms }), (v) => v === a.expected.value, show(a.expected.value)));
action('color_is', async (c, a) => {
  let raw = '';
  await until(c, async (ms) => {
    const r = await colorsOf(el(c, a.target), a.property.value, a.color.value, ms);
    raw = r.raw;
    if (!r.want) throw new Error(`${show(a.color.value)} is not a color this browser knows`);
    return { same: !!r.got && r.got.every((n, i) => Math.abs(n - r.want![i]) <= 1), toString: () => raw };
  }, (r) => r.same, a.color.value);
});
action('style_is', (c, a) => until(c, (ms) => el(c, a.target).evaluate((e, p) => getComputedStyle(e).getPropertyValue(p), a.property.value, { timeout: ms }), (v) => v === a.expected.value, show(a.expected.value)));
action('url_is', (c, a) => until(c, async () => c.page.url(), (u) => u === a.url.value, show(a.url.value)));
action('url_contains', (c, a) => until(c, async () => c.page.url(), (u) => u.includes(a.text.value), `an address containing ${show(a.text.value)}`));
action('title_is', (c, a) => until(c, () => c.page.title(), (s) => s === a.title.value, show(a.title.value)));
action('page_contains', (c, a) => until(c, (ms) => read(c.root.locator('body'), ms), (s) => s.includes(squash(a.text.value)), `page text containing ${show(a.text.value)}`));
action('page_lacks', (c, a) => until(c, (ms) => read(c.root.locator('body'), ms), (s) => !s.includes(squash(a.text.value)), `page text without ${show(a.text.value)}`));
action('dialog_said', (c, a) => until(c, async () => c.dialog.last ?? 'no dialog', (s) => s === a.text.value, show(a.text.value)));
action('downloads', async (c, a) => {
  const [d] = await Promise.all([c.page.waitForEvent('download', t(c)), el(c, a.target).click(t(c))]);
  if (d.suggestedFilename() !== a.filename.value) throw new Error(`Expected a file named ${show(a.filename.value)}, but it was ${show(d.suggestedFilename())}`);
});
action('no_console_errors', async (c) => {
  if (c.consoleErrors.length) throw new Error(`${c.consoleErrors.length} console error(s): ${c.consoleErrors.slice(0, 3).join(' | ')}`);
});

// Capture
action('remember', async (c, a) => {
  if (!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(a.name.value)) throw new Error(`${show(a.name.value)} cannot be used as a variable name`);
  const value = await read(el(c, a.target), c.timeout);
  if (c.redactor.contains(value)) throw new Error('This element holds a secret, which cannot be copied');
  c.scope.root.set(a.name.value, { type: 'string', value, captured: true, from: 'remembered' });
});
action('screenshot', async (c) => { c.takeScreenshot = true; });

const fileSchema = z.strictObject({
  category: z.string().min(1),
  steps: z.array(z.strictObject({
    id: z.number().int().min(1).max(9999), key: z.string().regex(/^[a-z][a-z0-9_]*$/),
    step: z.string().regex(new RegExp(`^(${KEYWORDS.join('|')}) \\S`), `must begin with ${KEYWORDS.join(', ')}`), about: z.string().min(1),
  })),
});

/** Reads the step files and pairs each step with its action. Any mismatch stops the server from starting. */
export function loadSteps(dir: string): Map<number, Builtin> {
  const found = new Map<number, Builtin>();
  const keys = new Set<string>();
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.yaml')).sort()) {
    const fail = (m: string): never => { throw new Error(`steps/${file}: ${m}`); };
    let doc: z.infer<typeof fileSchema>;
    try { doc = fileSchema.parse(parse(readFileSync(join(dir, file), 'utf8'))); } catch (e) {
      return fail(e instanceof z.ZodError ? e.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ') : (e as Error).message);
    }
    for (const s of doc.steps) {
      const run = actions.get(s.key) ?? fail(`"${s.key}" has no action in src/library.ts`);
      if (found.has(s.id)) fail(`id ${s.id} is used twice`);
      if (keys.has(s.key)) fail(`"${s.key}" is used twice`);
      const [, keyword, template] = /^(\w+) (.*)$/s.exec(s.step)!;
      let params: StepDef['params'] = [];
      try { params = parseTemplate(template); } catch (e) { fail(`"${s.key}": ${(e as Error).message}`); }
      keys.add(s.key);
      found.set(s.id, { id: s.id, key: s.key, category: doc.category, keyword: keyword as Keyword, template, description: s.about, params, builtin: true, run });
    }
  }
  const missing = [...actions.keys()].filter((k) => !keys.has(k));
  if (missing.length) throw new Error(`No file in steps/ describes: ${missing.join(', ')}`);
  return new Map([...found].sort(([a], [b]) => a - b));
}

export const BUILTINS: ReadonlyMap<number, Builtin> = loadSteps(join(import.meta.dirname, '../steps'));
