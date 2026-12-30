import type { DatabaseSync } from 'node:sqlite';
import type { z } from 'zod';
import { transaction } from './db.ts';
import { BUILTINS } from './library.ts';
import { analyze, bind, Scope, type Analysis, type ScopeVar } from './scope.ts';
import { envSecret, MASK, type SecretBox } from './secrets.ts';
import {
  AppError, KEYWORDS, parseTemplate, valueProblem,
  type customStepSchema, type StepDef, type StepUse, type StoredVariableInput, type Suite, type suiteSchema, type Test, type testSchema, type variableSetSchema, type VarType,
} from './types.ts';

type Ref = number | string;
type VarRow = { set_id: number; name: string; type: VarType; value: string; source: 'internal' | 'env'; origins: string };
type Row = Record<string, any>;

export type StoredVariable = {
  name: string; type: VarType; value?: string; source?: 'internal' | 'env'; allowedOrigins?: string[]; hasValue?: boolean;
};
export type VariableSet = { id: number; name: string; description: string; variables: StoredVariable[]; updatedAt: string };

const now = () => new Date().toISOString();

export class Store {
  readonly db: DatabaseSync;
  #box: SecretBox;

  constructor(db: DatabaseSync, box: SecretBox) {
    this.db = db;
    this.#box = box;
    const put = db.prepare(`INSERT INTO steps (id, key, category, keyword, template, description, builtin) VALUES (?, ?, ?, ?, ?, ?, 1)
      ON CONFLICT(id) DO UPDATE SET key = excluded.key, category = excluded.category, keyword = excluded.keyword,
        template = excluded.template, description = excluded.description`);
    transaction(db, () => {
      for (const s of BUILTINS.values()) put.run(s.id, s.key, s.category, s.keyword, s.template, s.description);
      // Custom steps are numbered from 10000, leaving room for more built-in ones.
      if (!db.prepare("SELECT 1 FROM sqlite_sequence WHERE name = 'steps' AND seq >= 9999").get()) {
        db.prepare("UPDATE sqlite_sequence SET seq = 9999 WHERE name = 'steps'").run();
      }
    });
  }

  /** Finds a row by id, or by name. A numeric string is a name first, then an id. */
  #find(table: 'tests' | 'suites' | 'variable_sets', label: string, ref: Ref): Row {
    const byId = (id: number) => this.db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id);
    const row = typeof ref === 'number' ? byId(ref)
      : this.db.prepare(`SELECT * FROM ${table} WHERE name = ?`).get(ref) ?? (/^\d{1,15}$/.test(ref) ? byId(Number(ref)) : undefined);
    if (!row) throw new AppError(404, `There is no ${label} "${ref}"`);
    return row as Row;
  }
  #unique<T>(label: string, name: string, fn: () => T): T {
    try { return fn(); } catch (e) {
      if (/UNIQUE constraint/.test(String(e))) throw new AppError(409, `There is already a ${label} called "${name}"`);
      throw e;
    }
  }

  // ---------- steps ----------

  #step(r: Row): StepDef {
    return {
      id: r.id, key: r.key, category: r.category, keyword: r.keyword, template: r.template, description: r.description,
      params: parseTemplate(r.template), builtin: !!r.builtin, ...(r.steps && { steps: JSON.parse(r.steps) }),
    };
  }
  steps(query?: string): StepDef[] {
    const all = (this.db.prepare('SELECT * FROM steps ORDER BY id').all() as Row[]).map((r) => this.#step(r));
    // Any keyword can go with any step, so one at the start says nothing about which step is meant.
    const words = query?.toLowerCase().replace(new RegExp(`^\\s*(${KEYWORDS.join('|')})\\s+`, 'i'), '').split(/\s+/).filter(Boolean) ?? [];
    return all.filter((s) => words.every((w) => `${s.id} ${s.key} ${s.category} ${s.template} ${s.description}`.toLowerCase().includes(w)));
  }
  findStep = (ref: Ref): StepDef | undefined => {
    const r = this.db.prepare(typeof ref === 'number' || /^\d{1,15}$/.test(ref) ? 'SELECT * FROM steps WHERE id = ?' : 'SELECT * FROM steps WHERE key = ?')
      .get(typeof ref === 'string' && /^\d{1,15}$/.test(ref) ? Number(ref) : ref);
    return r && this.#step(r as Row);
  };
  step(ref: Ref): StepDef {
    const s = this.findStep(ref);
    if (!s) throw new AppError(404, `There is no step "${ref}"`);
    return s;
  }

  /** Stores steps in one form: numeric step ids, and every value labelled with its parameter. */
  #normalize(uses: StepUse[]): StepUse[] {
    return uses.map((u, i) => {
      const def = this.findStep(u.stepId);
      if (!def) throw new AppError(422, `Step ${i + 1}: there is no step "${u.stepId}"`);
      const { bound, issues } = bind(def.params, u.variables);
      const real = issues.filter((m) => !m.startsWith('needs a value')); // unfinished steps may be saved
      if (real.length) throw new AppError(422, `Step ${i + 1}: "${def.key}" ${real[0]}`);
      for (const v of u.variables) {
        if ('type' in v && v.type === 'secret') {
          throw new AppError(422, `Step ${i + 1}: a secret cannot be written into a saved step. Put it in a variable set and refer to it by name.`);
        }
      }
      return { stepId: def.id, ...(u.keyword && { keyword: u.keyword }), variables: Object.entries(bound).map(([param, v]) => ({ ...v, param })) };
    });
  }

  saveStep(input: z.infer<typeof customStepSchema>, ref?: Ref): StepDef {
    const old = ref === undefined ? undefined : this.step(ref);
    if (old?.builtin) throw new AppError(403, 'Built-in steps cannot be changed');
    const params = parseTemplate(input.template);
    const steps = this.#normalize(input.steps);
    const id = this.#unique('step', input.key, () => transaction(this.db, () => {
      const vals = [input.key, input.keyword, input.template, input.description, JSON.stringify(steps)] as const;
      let id = old?.id;
      if (id === undefined) {
        id = Number(this.db.prepare("INSERT INTO steps (key, keyword, template, description, steps, category, builtin) VALUES (?, ?, ?, ?, ?, 'Custom', 0)").run(...vals).lastInsertRowid);
      } else this.db.prepare('UPDATE steps SET key = ?, keyword = ?, template = ?, description = ?, steps = ? WHERE id = ?').run(...vals, id);
      // Checked after saving, so a step that uses itself is noticed; an error undoes the save.
      const { issues } = analyze([{ stepId: id, variables: params.map((p) => ({ nameRef: p.name, param: p.name })) }], this.#placeholders(params), this.findStep);
      if (issues.length) throw new AppError(422, `This step does not work: ${issues[0].message}`, issues);
      return id;
    }));
    return this.step(id);
  }
  #placeholders(params: StepDef['params']) {
    const s = new Scope();
    for (const p of params) s.set(p.name, { type: p.types[0], types: p.types, value: '' });
    return s;
  }
  deleteStep(ref: Ref) {
    const s = this.step(ref);
    if (s.builtin) throw new AppError(403, 'Built-in steps cannot be deleted');
    const uses = (steps: string) => (JSON.parse(steps) as StepUse[]).some((u) => u.stepId === s.id);
    const users = [
      ...(this.db.prepare('SELECT name, steps FROM tests').all() as Row[]).filter((t) => uses(t.steps)).map((t) => `test "${t.name}"`),
      ...(this.db.prepare('SELECT key, steps FROM steps WHERE steps IS NOT NULL').all() as Row[]).filter((t) => uses(t.steps)).map((t) => `step "${t.key}"`),
    ];
    if (users.length) throw new AppError(409, `This step is used by ${users.join(', ')}`);
    this.db.prepare('DELETE FROM steps WHERE id = ?').run(s.id);
  }

  // ---------- tests ----------

  #test(r: Row): Test & Analysis {
    const steps = JSON.parse(r.steps) as StepUse[];
    const suites = (this.db.prepare('SELECT suite_id FROM suite_tests WHERE test_id = ? ORDER BY suite_id').all(r.id) as Row[]).map((x) => x.suite_id);
    return { id: r.id, name: r.name, description: r.description, steps, suites, updatedAt: r.updated_at, ...analyze(steps, new Scope(), this.findStep) };
  }
  tests = () => (this.db.prepare('SELECT * FROM tests ORDER BY name').all() as Row[]).map((r) => this.#test(r));
  test = (ref: Ref) => this.#test(this.#find('tests', 'test', ref));

  saveTest(input: z.infer<typeof testSchema>, ref?: Ref) {
    const old = ref === undefined ? undefined : this.#find('tests', 'test', ref);
    const steps = JSON.stringify(this.#normalize(input.steps));
    const suites = input.suites && [...new Set(input.suites.map((s) => this.#find('suites', 'suite', s).id as number))];
    const id = this.#unique('test', input.name, () => transaction(this.db, () => {
      let id = old?.id as number | undefined;
      if (id === undefined) id = Number(this.db.prepare('INSERT INTO tests (name, description, steps, updated_at) VALUES (?, ?, ?, ?)').run(input.name, input.description, steps, now()).lastInsertRowid);
      else this.db.prepare('UPDATE tests SET name = ?, description = ?, steps = ?, updated_at = ? WHERE id = ?').run(input.name, input.description, steps, now(), id);
      if (suites) {
        const had = (this.db.prepare('SELECT suite_id FROM suite_tests WHERE test_id = ?').all(id) as Row[]).map((r) => r.suite_id as number);
        for (const s of had.filter((s) => !suites.includes(s))) this.db.prepare('DELETE FROM suite_tests WHERE suite_id = ? AND test_id = ?').run(s, id);
        for (const s of suites.filter((s) => !had.includes(s))) {
          this.db.prepare('INSERT INTO suite_tests SELECT ?, ?, COALESCE(MAX(position), -1) + 1 FROM suite_tests WHERE suite_id = ?').run(s, id, s);
        }
      }
      return id;
    }));
    return this.test(id);
  }
  deleteTest(ref: Ref) { this.db.prepare('DELETE FROM tests WHERE id = ?').run(this.#find('tests', 'test', ref).id); }

  // ---------- suites ----------

  #suite(r: Row): Suite {
    const tests = (this.db.prepare('SELECT test_id FROM suite_tests WHERE suite_id = ? ORDER BY position').all(r.id) as Row[]).map((x) => x.test_id);
    return { id: r.id, name: r.name, description: r.description, tests, updatedAt: r.updated_at };
  }
  suites = () => (this.db.prepare('SELECT * FROM suites ORDER BY name').all() as Row[]).map((r) => this.#suite(r));
  suite = (ref: Ref) => this.#suite(this.#find('suites', 'suite', ref));

  saveSuite(input: z.infer<typeof suiteSchema>, ref?: Ref) {
    const old = ref === undefined ? undefined : this.#find('suites', 'suite', ref);
    const tests = [...new Set(input.tests.map((t) => this.#find('tests', 'test', t).id as number))];
    const id = this.#unique('suite', input.name, () => transaction(this.db, () => {
      let id = old?.id as number | undefined;
      if (id === undefined) id = Number(this.db.prepare('INSERT INTO suites (name, description, updated_at) VALUES (?, ?, ?)').run(input.name, input.description, now()).lastInsertRowid);
      else this.db.prepare('UPDATE suites SET name = ?, description = ?, updated_at = ? WHERE id = ?').run(input.name, input.description, now(), id);
      this.db.prepare('DELETE FROM suite_tests WHERE suite_id = ?').run(id);
      tests.forEach((t, i) => this.db.prepare('INSERT INTO suite_tests VALUES (?, ?, ?)').run(id, t, i));
      return id;
    }));
    return this.suite(id);
  }
  deleteSuite(ref: Ref) { this.db.prepare('DELETE FROM suites WHERE id = ?').run(this.#find('suites', 'suite', ref).id); }

  // ---------- variable sets ----------

  #rows = (setId: number) => this.db.prepare('SELECT * FROM variables WHERE set_id = ? ORDER BY position').all(setId) as VarRow[];
  /** What callers may see. A secret's value never leaves the server. */
  #public(r: VarRow): StoredVariable {
    if (r.type !== 'secret') return { name: r.name, type: r.type, value: r.value };
    if (r.source === 'env') {
      const s = envSecret(r.value);
      return { name: r.name, type: r.type, source: 'env', value: r.value, allowedOrigins: s.allowedOrigins(), hasValue: !!process.env[r.value] };
    }
    return { name: r.name, type: r.type, source: 'internal', allowedOrigins: JSON.parse(r.origins), hasValue: true };
  }
  #set(r: Row): VariableSet {
    return { id: r.id, name: r.name, description: r.description, variables: this.#rows(r.id).map((v) => this.#public(v)), updatedAt: r.updated_at };
  }
  variableSets = () => (this.db.prepare('SELECT * FROM variable_sets ORDER BY name').all() as Row[]).map((r) => this.#set(r));
  variableSet = (ref: Ref) => this.#set(this.#find('variable_sets', 'variable set', ref));

  #seal(setId: number, v: StoredVariableInput, old?: VarRow): Omit<VarRow, 'set_id'> {
    const fail = (m: string) => { throw new AppError(422, `Variable "${v.name}": ${m}`); };
    if (v.type !== 'secret') {
      if (v.value === undefined) return fail('a value is required');
      const p = valueProblem(v.type, v.value);
      if (p) fail(p);
      return { name: v.name, type: v.type, value: String(v.value), source: 'internal', origins: '[]' };
    }
    if (v.source === 'env') {
      const name = String(v.value ?? (old?.source === 'env' ? old.value : ''));
      envSecret(name);
      return { name: v.name, type: 'secret', value: name, source: 'env', origins: '[]' };
    }
    if (!v.allowedOrigins.length) fail('list at least one site the secret may be used on, such as https://staging.example.com');
    if (v.value === undefined || v.value === '') {
      if (old?.type !== 'secret' || old.source !== 'internal') return fail('a value is required');
      // Otherwise anyone who can edit could point a stored password at their own site and collect it.
      const before = JSON.parse(old.origins) as string[];
      if (!before.includes('*') && v.allowedOrigins.some((o) => !before.includes(o))) fail('enter the secret again to allow it on another site');
      return { name: v.name, type: 'secret', value: old.value, source: 'internal', origins: JSON.stringify(v.allowedOrigins) };
    }
    return { name: v.name, type: 'secret', value: this.#box.encrypt(String(v.value), `${setId}:${v.name}`), source: 'internal', origins: JSON.stringify(v.allowedOrigins) };
  }
  #putVariable(setId: number, r: Omit<VarRow, 'set_id'>, position: number) {
    this.db.prepare('INSERT INTO variables (set_id, name, type, value, source, origins, position) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(setId, r.name, r.type, r.value, r.source, r.origins, position);
  }

  saveVariableSet(input: z.infer<typeof variableSetSchema>, ref?: Ref) {
    const old = ref === undefined ? undefined : this.#find('variable_sets', 'variable set', ref);
    const twice = input.variables?.find((v, i, a) => a.findIndex((x) => x.name === v.name) !== i);
    if (twice) throw new AppError(422, `Variable "${twice.name}" appears twice`);
    const id = this.#unique('variable set', input.name, () => transaction(this.db, () => {
      let id = old?.id as number | undefined;
      if (id === undefined) id = Number(this.db.prepare('INSERT INTO variable_sets (name, description, updated_at) VALUES (?, ?, ?)').run(input.name, input.description, now()).lastInsertRowid);
      else this.db.prepare('UPDATE variable_sets SET name = ?, description = ?, updated_at = ? WHERE id = ?').run(input.name, input.description, now(), id);
      if (input.variables) {
        const before = new Map(this.#rows(id).map((r) => [r.name, r]));
        const sealed = input.variables.map((v) => this.#seal(id, v, before.get(v.name)));
        this.db.prepare('DELETE FROM variables WHERE set_id = ?').run(id);
        sealed.forEach((r, i) => this.#putVariable(id, r, i));
      }
      return id;
    }));
    return this.variableSet(id);
  }
  saveVariable(ref: Ref, v: StoredVariableInput) {
    const set = this.#find('variable_sets', 'variable set', ref);
    transaction(this.db, () => {
      const rows = this.#rows(set.id);
      const at = rows.findIndex((r) => r.name === v.name);
      const sealed = this.#seal(set.id, v, rows[at]);
      const position = at >= 0 ? (rows[at] as VarRow & { position: number }).position : Math.max(-1, ...rows.map((r) => (r as VarRow & { position: number }).position)) + 1;
      this.db.prepare('DELETE FROM variables WHERE set_id = ? AND name = ?').run(set.id, v.name);
      this.#putVariable(set.id, sealed, position);
      this.db.prepare('UPDATE variable_sets SET updated_at = ? WHERE id = ?').run(now(), set.id);
    });
    return this.variableSet(set.id).variables.find((x) => x.name === v.name)!;
  }
  deleteVariable(ref: Ref, name: string) {
    const set = this.#find('variable_sets', 'variable set', ref);
    if (!this.db.prepare('DELETE FROM variables WHERE set_id = ? AND name = ?').run(set.id, name).changes) throw new AppError(404, `"${set.name}" has no variable "${name}"`);
  }
  deleteVariableSet(ref: Ref) { this.db.prepare('DELETE FROM variable_sets WHERE id = ?').run(this.#find('variable_sets', 'variable set', ref).id); }

  /** Loads a set for a run. Secrets stay encrypted until a step types them. */
  scopeVars(ref: Ref): [string, ScopeVar][] {
    const set = this.#find('variable_sets', 'variable set', ref);
    return this.#rows(set.id).map((r) => {
      if (r.type !== 'secret') return [r.name, { type: r.type, value: r.value, from: set.name }];
      const secret = r.source === 'env' ? envSecret(r.value)
        : { reveal: () => this.#box.decrypt(r.value, `${r.set_id}:${r.name}`), allowedOrigins: () => JSON.parse(r.origins) as string[] };
      return [r.name, { type: 'secret', value: MASK, secret, from: set.name }];
    });
  }
}
