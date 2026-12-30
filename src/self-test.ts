// Reads the platform's own tests from self-test/*.yaml, where steps are written as the phrases people read, and stores them.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';
import type { Store } from './store.ts';
import { KEYWORDS, parseTemplate, type Keyword, type Param, type StepDef, type StepUse } from './types.ts';

export const SUITE = 'Platform';
const DIR = join(import.meta.dirname, '../self-test');

const fileSchema = z.strictObject({
  steps: z.array(z.strictObject({ key: z.string(), step: z.string(), about: z.string(), does: z.string() })).default([]),
  tests: z.array(z.strictObject({ name: z.string(), covers: z.array(z.string()).min(1), steps: z.string() })).default([]),
});
export type SelfTest = { name: string; covers: string[]; steps: string };

export function readSelfTest(dir = DIR) {
  const files = readdirSync(dir).filter((f) => f.endsWith('.yaml') && f !== 'elsewhere.yaml').sort().map((f) => {
    try { return fileSchema.parse(parse(readFileSync(join(dir, f), 'utf8'))); } catch (e) { throw new Error(`self-test/${f}: ${(e as Error).message}`); }
  });
  return { steps: files.flatMap((f) => f.steps), tests: files.flatMap((f) => f.tests) as SelfTest[] };
}
/** Requirements the suite cannot check in a browser, and what checks them instead. */
export const readElsewhere = (dir = DIR) => z.record(z.string(), z.string()).parse(parse(readFileSync(join(dir, 'elsewhere.yaml'), 'utf8')));

const splitKeyword = (line: string) => {
  const m = new RegExp(`^(${KEYWORDS.join('|')}) (.+)$`, 's').exec(line);
  if (!m) throw new Error(`"${line}" must begin with ${KEYWORDS.join(', ')}`);
  return { keyword: m[1] as Keyword, phrase: m[2] };
};
const quote = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const VALUE = '((?:[^"\\\\]|\\\\.)*)';

/** Turns `Then I can see "h1" is "Sign in"` into a step. Inside a value, \" is a quote. `own` are the parameters of the step being built. */
export function readPhrase(line: string, defs: StepDef[], own: Param[] = []): StepUse {
  const { keyword, phrase } = splitKeyword(line);
  const found = defs.flatMap((def) => {
    const m = new RegExp(`^${def.template.split(/<\w+(?::[a-z|]+)?>/).map(quote).join(VALUE)}$`, 's').exec(phrase);
    return m ? [{ def, values: m.slice(1).map((v) => v.replace(/\\(["\\])/g, '$1')) }] : [];
  });
  if (found.length !== 1) throw new Error(`${found.length ? 'More than one' : 'No'} step reads: ${line}`);
  const [{ def, values }] = found;
  const variables = def.params.map((p, i): StepUse['variables'][number] => {
    const name = /^\{\{(\w+)\}\}$/.exec(values[i])?.[1];
    const mine = own.find((o) => o.name === name);
    if (name && (mine ? mine.types.every((t) => p.types.includes(t)) : p.types.includes('secret'))) return { param: p.name, nameRef: name };
    return { param: p.name, type: p.types[0], value: values[i] };
  });
  return { stepId: def.id, ...(keyword !== def.keyword && { keyword }), variables };
}
/** One step on each line; an indented line continues the one before. */
const lines = (text: string) => text.replace(/\n[ \t]+/g, ' ').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));

/** Adds the suite that tests the platform itself, unless it is there. Delete the suite to get the current one at the next start. */
export function seedSelfTest(store: Store) {
  if (store.suites().some((s) => s.name === SUITE)) return;
  const { steps, tests } = readSelfTest();
  const within = <T>(what: string, fn: () => T) => { try { return fn(); } catch (e) { throw new Error(`Self-test, ${what}: ${(e as Error).message}`); } };
  for (const s of steps) {
    within(s.key, () => {
      const { keyword, phrase: template } = splitKeyword(s.step);
      const old = store.findStep(s.key);
      store.saveStep({ key: s.key, keyword, template, description: s.about, steps: lines(s.does).map((l) => readPhrase(l, store.steps(), parseTemplate(template))) }, old?.id);
    });
  }
  const defs = store.steps();
  const have = new Map(store.tests().map((t) => [t.name, t.id]));
  const ids = tests.map((t) => within(t.name, () => {
    const name = `${SUITE}: ${t.name}`;
    return store.saveTest({ name, description: `Covers ${t.covers.join(', ')}`, steps: lines(t.steps).map((l) => readPhrase(l, defs)) }, have.get(name)).id;
  }));
  store.saveSuite({ name: SUITE, description: 'Tests the platform with its own steps. Use it with the Corner Shop variables', tests: ids });
}
