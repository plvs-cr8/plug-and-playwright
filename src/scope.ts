import type { SecretHandle } from './secrets.ts';
import { MASK } from './secrets.ts';
import type { Param, StepDef, StepUse, StepVariable, VarType } from './types.ts';
import { resolveDate, splitTemplate, type Part } from './types.ts';

export type ScopeVar = {
  type: VarType;
  value: string;
  secret?: SecretHandle;
  /** Text read from a page: never expanded, and accepted wherever text, a number or a date is. */
  captured?: boolean;
  /** Checking only: the types a custom step parameter might have. */
  types?: VarType[];
  from?: string;
};

export class Scope {
  #vars = new Map<string, ScopeVar>();
  readonly parent?: Scope;
  constructor(parent?: Scope) { this.parent = parent; }
  get(name: string): ScopeVar | undefined { return this.#vars.get(name) ?? this.parent?.get(name); }
  set(name: string, v: ScopeVar) { this.#vars.set(name, v); }
  get root(): Scope { return this.parent ? this.parent.root : this; }
  entries() { return [...this.#vars]; }
}

export type Args = Record<string, ScopeVar>;
type Bound = Record<string, StepVariable>;

/** Matches entries to parameters: by `param` when given, otherwise in order. */
export function bind(params: Param[], entries: StepVariable[]): { bound: Bound; issues: string[] } {
  const bound: Bound = {};
  const issues: string[] = [];
  for (const e of entries) {
    if (e.param === undefined) continue;
    if (!params.some((p) => p.name === e.param)) issues.push(`has no parameter "${e.param}"`);
    else if (bound[e.param]) issues.push(`parameter "${e.param}" is given twice`);
    else bound[e.param] = e;
  }
  const free = params.filter((p) => !bound[p.name]);
  for (const e of entries.filter((e) => e.param === undefined)) {
    const p = free.shift();
    if (p) bound[p.name] = e;
    else issues.push(`takes ${params.length} value(s), but more were given`);
  }
  for (const p of free) issues.push(`needs a value for "${p.name}"`);
  return { bound, issues };
}

export type Resolution = { args: Args; issues: string[]; missing: string[]; refs: Record<string, string> };

/** Works out the value of each parameter. Reports every problem instead of stopping at the first. */
export function resolve(def: StepDef, use: StepUse, scope: Scope): Resolution {
  const { bound, issues } = bind(def.params, use.variables);
  const missing: string[] = [];
  const args: Args = {};
  const refs: Record<string, string> = {};

  const expand = (text: string, depth = 0): string => text.replace(/\{\{\s*([A-Za-z_][A-Za-z0-9_-]*)\s*\}\}/g, (whole, name) => {
    const v = scope.get(name);
    if (!v) { missing.push(name); return whole; }
    if (v.type === 'secret') { issues.push(`cannot place the secret "${name}" inside other text`); return MASK; }
    if (depth > 9) { issues.push(`"${name}" refers to itself`); return whole; }
    return finish(v, depth + 1).value;
  });
  const finish = (v: ScopeVar, depth = 0): ScopeVar => {
    if (v.captured || v.secret) return v;
    if (v.type === 'string' || v.type === 'css') return { ...v, value: expand(v.value, depth) };
    if (v.type === 'date') return { ...v, value: resolveDate(v.value) ?? v.value };
    return v;
  };

  for (const p of def.params) {
    const e = bound[p.name];
    if (!e) continue;
    let v: ScopeVar;
    let label = `"${p.name}"`;
    if ('nameRef' in e) {
      refs[p.name] = e.nameRef;
      label = `"#${e.nameRef}"`;
      const found = scope.get(e.nameRef);
      if (!found) { missing.push(e.nameRef); continue; }
      v = found;
    } else {
      v = { type: e.type, value: String(e.value) };
      if (e.type === 'secret') {
        const plain = String(e.value);
        v = { type: 'secret', value: MASK, secret: { reveal: () => plain, allowedOrigins: () => e.allowedOrigins ?? ['*'] } };
      }
      if (e.name) scope.set(e.name, v);
    }
    const fits = v.captured
      ? p.types.some((t) => t === 'string' || t === 'number' || t === 'date')
      : (v.types ?? [v.type]).every((t) => p.types.includes(t));
    if (!fits) { issues.push(`${label} is ${(v.types ?? [v.type]).join('|')}, but "${p.name}" takes ${p.types.join(' or ')}`); continue; }
    args[p.name] = finish(v);
  }

  // A path on its own is taken from BASE_URL.
  if (def.key === 'navigate' && args.url && !args.url.types && !/^[a-z][a-z0-9+.-]*:|^\{\{/i.test(args.url.value)) {
    const base = scope.get('BASE_URL');
    if (!base) missing.push('BASE_URL');
    else {
      try { args.url = { ...args.url, value: new URL(args.url.value, finish(base).value).href }; }
      catch { issues.push(`"${args.url.value}" does not make a valid address with BASE_URL`); }
    }
  }
  return { args, issues, missing, refs };
}

export type Issue = { step: number; message: string };
export type Analysis = { issues: Issue[]; requiredVariables: string[] };
export type Lookup = (idOrKey: number | string) => StepDef | undefined;

/** Checks steps without running them: unknown steps, missing or mistyped values, and names nothing defines. */
export function analyze(steps: StepUse[], scope: Scope, lookup: Lookup): Analysis {
  const issues: Issue[] = [];
  const required = new Set<string>();
  const walk = (uses: StepUse[], sc: Scope, at?: number, depth = 0) => uses.forEach((use, i) => {
    const step = at ?? i + 1;
    const def = lookup(use.stepId);
    if (!def) return void issues.push({ step, message: `there is no step "${use.stepId}"` });
    if (depth > 10) return void issues.push({ step, message: `"${def.key}" ends up using itself` });
    const r = resolve(def, use, sc);
    for (const m of r.issues) issues.push({ step, message: `"${def.key}" ${m}` });
    for (const m of r.missing) required.add(m);
    if (def.key === 'remember' && r.args.name) sc.root.set(r.args.name.value, { type: 'string', value: '', captured: true });
    if (def.steps) {
      const inner = new Scope(sc);
      for (const p of def.params) inner.set(p.name, r.args[p.name] ?? { type: p.types[0], types: p.types, value: '' });
      walk(def.steps, inner, step, depth + 1);
    }
  });
  walk(steps, scope);
  return { issues, requiredVariables: [...required] };
}

export function toParts(def: StepDef, args: Args, refs: Record<string, string>): Part[] {
  return splitTemplate(def.template).map((s) => {
    if ('text' in s) return s;
    const a = args[s.param];
    return { param: s.param, type: a?.type ?? def.params.find((p) => p.name === s.param)!.types[0], value: a?.value ?? '', ...(refs[s.param] && { ref: refs[s.param] }) };
  });
}
export const partsText = (parts: Part[]) => parts.map((p) => ('text' in p ? p.text : p.value)).join('');
