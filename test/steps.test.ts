// Runs every built-in step in a real browser; the last test fails if a new step is not covered.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { BUILTINS } from '../src/library.ts';
import { css, num, setup, step, str } from './helpers.ts';

let t: Awaited<ReturnType<typeof setup>>;
const used = new Set<string>();
before(async () => { t = await setup(); });
after(() => t.close());

const signIn = [step('navigate', str('/login')), step('login', { nameRef: 'USERNAME' }, { nameRef: 'PASSWORD' }, css('#email'), css('#password'), css('#sign-in')), step('logged_in', css('#sign-out'))];
async function run(steps: ReturnType<typeof step>[], extra: object = {}) {
  steps.forEach((s) => used.add(String(s.stepId)));
  const r = await t.call('POST', '/api/execute', { variableSets: ['Corner Shop'], test: steps, wait: true, options: { timeoutMs: 5000 }, ...extra });
  assert.equal(r.status, 200, r.text);
  return r.body;
}
const passes = async (steps: ReturnType<typeof step>[], extra?: object) => {
  const r = await run(steps, extra);
  const bad = r.tests[0].steps.find((s: { status: string }) => s.status !== 'passed');
  assert.equal(bad, undefined, `${bad?.text}: ${bad?.error}`);
};
const date = (value: string) => ({ type: 'date', value });
const color = (value: string) => ({ type: 'color', value });

test('navigation, tabs, frames and window', () => passes([
  ...signIn, step('set_viewport', num(800), num(600)), step('click_link', str('Tools')), step('wait_url', str('/tools')), step('url_is', str('{{BASE_URL}}/tools')), step('title_is', str('Tools · Corner Shop')),
  step('go_back'), step('visible', css('#welcome')), step('go_forward'), step('url_contains', str('tools')), step('reload'), step('wait_idle'),
  step('enter_frame', css('#help')), step('text_is', css('#help-text'), str('We are here to help')), step('leave_frame'), step('not_visible', css('#help-text')),
  step('click', css('#popup')), step('switch_tab', num(2)), step('text_contains', css('#help-text'), str('here to')), step('switch_tab', num(1)), step('visible', css('#help')),
]));

test('fields and controls', () => passes([
  ...signIn, step('navigate', str('/tools')), step('upload', str('note.txt'), str('hi'), css('#file')), step('text_is', css('#file-name'), str('note.txt')),
  step('focus', css('#notes')), step('focused', css('#notes')), step('type_keys', str('abc'), css('#notes')), step('press', str('Backspace')), step('text_is', css('#notes'), str('ab')),
  step('press_in', str('End'), css('#notes')), step('clear', css('#notes')), step('text_is', css('#notes'), str('')), step('fill', date('2026-01-02'), css('#notes')), step('text_is', css('#notes'), date('2026-01-02')),
  step('disabled', css('#off')), step('enabled', css('#fail')), step('wait_enabled', css('#fail')), step('no_console_errors'), step('downloads', css('#receipt'), str('receipt.txt')),
  step('double_click', css('h1')), step('right_click', css('h1')), step('hover', css('h1')), step('drag', css('h1'), css('#notes')), step('screenshot'),
]));

test('verification', () => passes([
  ...signIn, step('text_is_not', css('h1'), str('x')), step('text_matches', css('#price'), str('^£[\\d,.]+$')), step('number_above', css('#price'), num(1234)), step('number_below', css('#price'), num(1235)),
  step('date_is', css('#delivery'), date('today+7d'), str('D MMM YYYY')), step('color_is', str('background-color'), css('#order'), color('rgb(11 110 79)')), step('style_is', str('font-size'), css('#order'), str('16px')),
  step('attribute_is', str('href'), css('#sign-out'), str('/logout')), step('page_contains', str('Hello, Sam')), step('page_lacks', str('Goodbye')),
  step('select', str('Large'), css('#size')), step('text_is', css('#size'), str('Large')), step('check', css('#gift')), step('checked', css('#gift')), step('uncheck', css('#gift')), step('not_checked', css('#gift')),
  step('scroll_to', css('#order')), step('click_button', str('Load reviews')), step('wait_visible', css('#spinner')), step('wait_hidden', css('#spinner')), step('wait_count', num(3), css('#reviews li')), step('count_is', num(3), css('#reviews li')),
  step('wait_text', css('#reviews'), str('Fine')), step('wait_seconds', num(0.1)), step('click_wait_response', css('#sign-out'), str('/login')), step('visible', css('#email')),
]));

test('dialogs, captured text and sessions', async () => {
  await passes([
    ...signIn, step('dismiss_dialog'), step('click_text', str('Place order')), step('dialog_said', str('Place this order?')), step('not_visible', css('#confirmation')),
    step('accept_dialog'), step('click', css('#order')), step('remember', css('#order-number'), str('ORDER')), step('text_contains', css('#confirmation'), str('Order {{ORDER}}')),
    step('clear_session'), step('visible', css('#email')), step('set_cookie', str('demo'), str('yes')), step('navigate', str('/')), step('visible', css('#welcome')),
  ]);
  await passes([step('navigate', str('/login')), step('enter_code', { nameRef: 'OTP' }, css('#email')), step('text_matches', css('#email'), str('^\\d{6}$'))],
    { variables: [{ name: 'OTP', type: 'secret', value: 'GEZDGNBVGY3TQOJQ', allowedOrigins: [t.site.origin] }] });
});

test('checks fail when they should', async () => {
  const cases = [
    [step('text_is', css('h1'), str('sign in')), /Expected "sign in", but it was "Sign in"/], [step('visible', css('#nope')), /Timeout/i], [step('not_visible', css('h1')), /Timeout/i],
    [step('count_is', num(2), css('h1')), /but it was 1/], [step('checked', css('#email')), /checkbox/i], [step('color_is', str('background-color'), css('#sign-in'), color('red')), /Expected red, but it was rgb\(11, 110, 79\)/],
    [step('color_is', str('color'), css('h1'), color('notacolor')), /not a color/], [step('text_is', css('input'), str('')), /strict mode/], [step('page_lacks', str('Password')), /without "Password"/],
    [step('date_is', css('h1'), date('2026-01-02'), str('DD/MM/YYYY')), /"02\/01\/2026"/], [step('number_above', css('h1'), num(1)), /more than 1, but it was "Sign in"/], [step('navigate', str('file:///C:/Windows/win.ini')), /Only http/],
    [step('click', css('#nope')), /Timeout/i], [step('switch_tab', num(3)), /at least 3/], [step('dialog_said', str('x')), /no dialog/],
  ] as const;
  const r = await t.call('POST', '/api/execute', {
    variableSets: ['Corner Shop'], tests: cases.map(([s], i) => ({ name: `case ${i}`, steps: [step('navigate', str('/login')), s] })), options: { timeoutMs: 5000, workers: 4, screenshots: 'off' }, wait: true,
  });
  assert.equal(r.status, 200, r.text);
  cases.forEach(([s, want], i) => assert.match(r.body.tests[i].steps[1].error ?? 'it passed', want, String(s.stepId)));
  const broken = await run([...signIn, step('navigate', str('/tools')), step('click', css('#fail')), step('no_console_errors')]);
  assert.match(broken.tests[0].steps.at(-1).error, /Broken on purpose/);
});

test('every built-in step has been run', () => {
  assert.deepEqual([...BUILTINS.values()].map((s) => s.key).filter((k) => !used.has(k)), []);
});
