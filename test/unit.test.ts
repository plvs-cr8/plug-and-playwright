import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { BUILTINS, formatDate, loadSteps } from '../src/library.ts';
import { analyze, resolve, Scope } from '../src/scope.ts';
import { Redactor, SecretBox, totp } from '../src/secrets.ts';
import { parseTemplate, resolveDate, valueProblem, type StepDef, type StepUse } from '../src/types.ts';

const lookup = (r: string | number) => [...BUILTINS.values()].find((s) => s.id === r || s.key === r) as StepDef | undefined;

test('dates: real days only, relative days, and month ends', () => {
  const now = new Date(2026, 0, 31);
  assert.equal(resolveDate('2026-02-30'), undefined);
  assert.equal(resolveDate('today', now), '2026-01-31');
  assert.equal(resolveDate('today + 1m', now), '2026-02-28');
  assert.equal(resolveDate('today-2w', now), '2026-01-17');
  assert.equal(resolveDate('tomorrow'), undefined);
  assert.equal(formatDate('2026-03-05', 'dddd D MMMM YYYY, DD/MM/YY'), 'Thursday 5 March 2026, 05/03/26');
});

test('values are checked against their type', () => {
  assert.ok(valueProblem('number', 'abc'));
  assert.ok(valueProblem('number', ''));
  assert.ok(valueProblem('color', '#12'));
  assert.ok(valueProblem('css', ' '));
  for (const c of ['#abc', '#aabbcc', 'rgb(1, 2, 3)', 'oklch(0.7 0.1 200)', 'teal']) assert.equal(valueProblem('color', c), undefined);
});

test('secrets: sealed per variable, and tampering is noticed', () => {
  const box = new SecretBox(randomBytes(32));
  const sealed = box.encrypt('hunter2', '1:PW');
  assert.ok(!sealed.includes('hunter2'));
  assert.equal(box.decrypt(sealed, '1:PW'), 'hunter2');
  assert.throws(() => box.decrypt(sealed, '2:PW'), /could not be decrypted/);
  assert.throws(() => new SecretBox(randomBytes(32)).decrypt(sealed, '1:PW'), /could not be decrypted/);
});

test('redaction covers encoded forms', () => {
  const r = new Redactor();
  r.add('a b&c"d');
  assert.equal(r.clean('x a b&c"d y ?p=a%20b%26c%22d&q=a+b%26c%22d {"p":"a b&c\\"d"}').match(/••••••/g)?.length, 4);
});

test('one-time codes match RFC 6238', () => {
  const key = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  assert.equal(totp(key, 59_000), '287082');
  assert.equal(totp(key, 1_111_111_109_000), '081804');
});

test('templates', () => {
  assert.deepEqual(parseTemplate('I see "<a:css>" is "<b:string|number>" <c>'), [{ name: 'a', types: ['css'] }, { name: 'b', types: ['string', 'number'] }, { name: 'c', types: ['string'] }]);
  assert.throws(() => parseTemplate('<a:colour>'), /unknown type/);
  assert.throws(() => parseTemplate('<a> <a>'), /twice/);
});

test('checking finds every problem without running', () => {
  const s: StepUse[] = [
    { stepId: 'click', variables: [{ type: 'string', value: 'x' }] },
    { stepId: 'nope', variables: [] },
    { stepId: 'text_is', variables: [{ nameRef: 'TITLE' }] },
    { stepId: 'navigate', variables: [{ type: 'string', value: '/a?x={{Q}}' }] },
  ];
  const a = analyze(s, new Scope(), lookup);
  assert.deepEqual(a.issues.map((i) => i.step), [1, 2, 3]);
  assert.deepEqual(a.requiredVariables, ['TITLE', 'Q', 'BASE_URL']);
});

test('text from a page is never expanded, and a secret cannot join other text', () => {
  const sc = new Scope();
  sc.set('X', { type: 'string', value: 'inner' });
  sc.set('GOT', { type: 'string', value: '{{X}}', captured: true });
  sc.set('PW', { type: 'secret', value: '••••••', secret: { reveal: () => 'p', allowedOrigins: () => ['*'] } });
  sc.set('LOOP', { type: 'string', value: '{{LOOP}}' });
  const fill = (v: object) => resolve(lookup('fill')!, { stepId: 'fill', variables: [v as never, { type: 'css', value: '#a' }] }, sc);
  assert.equal(fill({ nameRef: 'GOT' }).args.value.value, '{{X}}');
  assert.equal(fill({ type: 'string', value: 'an {{X}} one' }).args.value.value, 'an inner one');
  assert.match(fill({ type: 'string', value: '{{PW}}' }).issues[0], /cannot place the secret/);
  assert.match(fill({ nameRef: 'LOOP' }).issues[0], /refers to itself/);
});

test('mistakes in the step files are explained', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gwt-steps-'));
  try {
    const broken = (from: string, to: string) => {
      cpSync(join(import.meta.dirname, '../steps'), dir, { recursive: true });
      const file = join(dir, 'login.yaml');
      const text = readFileSync(file, 'utf8');
      assert.ok(text.includes(from));
      writeFileSync(file, text.replace(from, to));
      return () => loadSteps(dir);
    };
    assert.equal(broken('id: 301', 'id: 301')().size, BUILTINS.size);
    assert.equal(broken('step: Given I am', 'step: And I am')().get(304)?.keyword, 'And');
    assert.throws(broken('key: logged_in', 'key: loged_in'), /steps\/login\.yaml: "loged_in" has no action/);
    assert.throws(broken('id: 302', 'id: 301'), /id 301 is used twice/);
    assert.throws(broken('<password:secret>', '<password:secrt>'), /"login": Parameter "password" has unknown type "secrt"/);
    assert.throws(broken('step: Given I am', 'step: I am'), /must begin with Given, When, Then, And, But/);
    assert.throws(broken('key: clear_session', 'key: login'), /"login" is used twice/);
    broken('id: 301', 'id: 301');
    rmSync(join(dir, 'capture.yaml'));
    assert.throws(() => loadSteps(dir), /describes: remember, screenshot/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
