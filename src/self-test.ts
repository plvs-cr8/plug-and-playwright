// Reads the platform's own tests from self-test/*.feature and their values from variables.json, and stores them.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';
import { readFeature, type Scenario } from './feature.ts';
import type { Store } from './store.ts';
import { KEYWORDS, parseTemplate, variableSetSchema, type Keyword, type Param, type StepDef, type StepUse } from './types.ts';

export const SUITE = 'Platform';
const DIR = join(import.meta.dirname, '../self-test');

/** Tags are the requirements a test covers. In a feature tagged @steps, each scenario is a custom step: its tag is the key, its name the phrase. */
export function readSelfTest(dir = DIR) {
  const all = readdirSync(dir).filter((f) => f.endsWith('.feature')).sort().flatMap((f) => {
    try { return readFeature(readFileSync(join(dir, f), 'utf8'), f); } catch (e) { throw new Error(`self-test/${f}: ${(e as Error).message}`); }
  });
  const isStep = (s: Scenario) => s.tags.includes('steps');
  // Gherkin takes a line with a misspelled keyword above the first step for a description, and would drop it without a word.
  const lost = all.find((s) => !isStep(s) && s.about);
  if (lost) throw new Error(`Self-test, ${lost.name}: "${lost.about}" does not begin with Given, When, Then, And or But`);
  return {
    steps: all.filter(isStep).map((s) => ({ key: s.tags.find((t) => t !== 'steps') ?? '', step: s.name, about: s.about, does: s.steps })),
    tests: all.filter((s) => !isStep(s)).map((s) => ({ name: s.name, covers: s.tags, steps: s.steps })),
  };
}
/** The variable set the tests use. {{SAMPLE_SITE}} stands for the address of the sample site, which is only known once it has started. */
export function readVariables(site: string, dir = DIR) {
  try {
    const text = readFileSync(join(dir, 'variables.json'), 'utf8').replaceAll('{{SAMPLE_SITE}}', site);
    return variableSetSchema.required({ variables: true }).parse(JSON.parse(text));
  } catch (e) { throw new Error(`self-test/variables.json: ${(e as Error).message}`); }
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

/** Turns `Then I can see "h1" is "Sign in"` into a step. Inside a value, \" is a quote. `own` are names that are known: the parameters of the step being built, and stored variables. */
export function readPhrase(line: string, defs: StepDef[], own: Pick<Param, 'name' | 'types'>[] = []): StepUse {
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

/**
 * Loads the variables from variables.json, every time. Adds the suite that tests the platform itself unless it is there:
 * delete the suite to get the current one at the next start.
 */
export function seedSelfTest(store: Store, site: string) {
  const set = readVariables(site);
  store.saveVariableSet(set, store.variableSets().find((s) => s.name === set.name)?.id);
  if (store.suites().some((s) => s.name === SUITE)) return;
  const { steps, tests } = readSelfTest();
  const known = set.variables.map((v) => ({ name: v.name, types: [v.type] }));
  const within = <T>(what: string, fn: () => T) => { try { return fn(); } catch (e) { throw new Error(`Self-test, ${what}: ${(e as Error).message}`); } };
  for (const s of steps) {
    within(s.key, () => {
      const { keyword, phrase: template } = splitKeyword(s.step);
      const old = store.findStep(s.key);
      store.saveStep({ key: s.key, keyword, template, description: s.about, steps: s.does.map((l) => readPhrase(l, store.steps(), [...parseTemplate(template), ...known])) }, old?.id);
    });
  }
  const defs = store.steps();
  const have = new Map(store.tests().map((t) => [t.name, t.id]));
  const ids = tests.map((t) => within(t.name, () => {
    const name = `${SUITE}: ${t.name}`;
    return store.saveTest({ name, description: `Covers ${t.covers.join(', ')}`, steps: t.steps.map((l) => readPhrase(l, defs, known)) }, have.get(name)).id;
  }));
  store.saveSuite({ name: SUITE, description: `Tests the platform with its own steps. Use it with the ${set.name} variables`, tests: ids });
}
