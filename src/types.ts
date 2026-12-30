import { z } from 'zod';

export const VAR_TYPES = ['string', 'number', 'date', 'css', 'color', 'secret'] as const;
export type VarType = (typeof VAR_TYPES)[number];
export const KEYWORDS = ['Given', 'When', 'Then', 'And', 'But'] as const;
export type Keyword = (typeof KEYWORDS)[number];
export const ROLES = ['viewer', 'runner', 'editor', 'admin'] as const;
export type Role = (typeof ROLES)[number];

export class AppError extends Error {
  status: number;
  details?: unknown;
  constructor(status: number, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

// ---------- value checks ----------

const RELATIVE_DATE = /^today(?:\s*([+-])\s*(\d{1,5})\s*([dwmy]))?$/i;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const COLOR = /^(#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})|(rgb|hsl|hwb|lab|lch|oklab|oklch|color)a?\([^()]+\)|[a-z]{3,30})$/i;

const isoLocal = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** Turns `2026-01-31` or `today+7d` into an ISO date; undefined when it is neither. */
export function resolveDate(value: string, now = new Date()): string | undefined {
  const iso = ISO_DATE.exec(value.trim());
  if (iso) {
    const d = new Date(+iso[1], +iso[2] - 1, +iso[3]);
    return isoLocal(d) === value.trim() ? value.trim() : undefined;
  }
  const rel = RELATIVE_DATE.exec(value.trim());
  if (!rel) return undefined;
  const n = rel[1] ? Number(rel[2]) * (rel[1] === '-' ? -1 : 1) : 0;
  const unit = rel[3]?.toLowerCase();
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (unit === 'm' || unit === 'y') {
    // Clamp to the last day of the month, so 31 Jan + 1m is 28/29 Feb and not March.
    const day = d.getDate();
    d.setDate(1);
    d.setMonth(d.getMonth() + (unit === 'y' ? n * 12 : n));
    d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()));
  } else d.setDate(d.getDate() + n * (unit === 'w' ? 7 : 1));
  return isoLocal(d);
}

/** Returns why a value does not fit its type, or undefined when it does. */
export function valueProblem(type: VarType, value: string | number): string | undefined {
  const s = String(value);
  if (type === 'number' && (s.trim() === '' || !Number.isFinite(Number(s)))) return `"${s}" is not a number`;
  if (type === 'date' && !resolveDate(s)) return `"${s}" is not a date (use YYYY-MM-DD, or today, today+7d, today-1m)`;
  if (type === 'css' && !s.trim()) return 'a CSS selector cannot be empty';
  if (type === 'color' && !COLOR.test(s.trim())) return `"${s}" is not a CSS color`;
  if (type === 'secret' && !s) return 'a secret cannot be empty';
  return undefined;
}

// ---------- schemas shared by REST and MCP ----------

const varName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_-]*$/, 'use letters, digits, _ and -, starting with a letter or _');
const origin = z.string().refine((s) => {
  if (s === '*') return true;
  try { return /^https?:$/.test(new URL(s).protocol) && new URL(s).origin === s; } catch { return false; }
}, 'must be an origin such as https://staging.example.com (no path), or * for any site');
const title = z.string().trim().min(1).max(200);
const idOrName = z.union([z.number().int(), z.string().min(1)]);

export const nameRefSchema = z.string().transform((s) => s.replace(/^#/, '')).pipe(varName)
  .describe('Name of a variable in scope, with or without a leading #');

export const inlineVariableSchema = z.strictObject({
  name: varName.describe('Name later steps can reference').optional(),
  type: z.enum(VAR_TYPES),
  value: z.union([z.string(), z.number()]),
  allowedOrigins: z.array(origin).optional().describe('Secrets only: sites the value may be typed into'),
  param: z.string().optional().describe('Step parameter to fill; when omitted, entries fill parameters in order'),
}).superRefine((v, c) => {
  const p = valueProblem(v.type, v.value);
  if (p) c.addIssue({ code: 'custom', message: p, path: ['value'] });
});

export const stepVariableSchema = z.union([
  z.strictObject({ nameRef: nameRefSchema, param: z.string().optional() }),
  inlineVariableSchema,
]);
export type StepVariable = z.infer<typeof stepVariableSchema>;

export const stepUseSchema = z.strictObject({
  stepId: idOrName.describe('Step id, or its key such as "click"'),
  keyword: z.enum(KEYWORDS).optional().describe('Any keyword works with any step; omit to use the usual one'),
  variables: z.array(stepVariableSchema).default([]).describe('Values for the step parameters, in order or by param name'),
});
export type StepUse = z.infer<typeof stepUseSchema>;

export const testSchema = z.strictObject({
  name: title,
  description: z.string().max(2000).default(''),
  steps: z.array(stepUseSchema).max(500).default([]),
  suites: z.array(idOrName).optional().describe('Suites this test belongs to; omit to leave membership unchanged'),
});
export const suiteSchema = z.strictObject({
  name: title,
  description: z.string().max(2000).default(''),
  tests: z.array(idOrName).default([]).describe('Tests in run order, by id or name'),
});
export const customStepSchema = z.strictObject({
  key: z.string().regex(/^[a-z][a-z0-9_]*$/, 'use lower case letters, digits and _').max(60),
  keyword: z.enum(KEYWORDS).default('When'),
  template: z.string().trim().min(1).max(500)
    .describe('Phrase with typed parameters, e.g. I sign in as "<username:string>" with "<password:secret>"'),
  description: z.string().max(2000).default(''),
  steps: z.array(stepUseSchema).min(1).max(100).describe('Steps it performs; use {"nameRef":"username"} to pass a parameter on'),
});
export const storedVariableSchema = z.strictObject({
  name: varName,
  type: z.enum(VAR_TYPES),
  value: z.union([z.string(), z.number()]).optional().describe('Omit when updating a secret to keep the stored value'),
  source: z.enum(['internal', 'env']).default('internal')
    .describe('Secrets only: "internal" is encrypted in the database; "env" reads the server environment variable named in value'),
  allowedOrigins: z.array(origin).default([]).describe('Secrets only, required: sites the value may be typed into'),
});
export type StoredVariableInput = z.infer<typeof storedVariableSchema>;
export const variableSetSchema = z.strictObject({
  name: title,
  description: z.string().max(2000).default(''),
  variables: z.array(storedVariableSchema).optional().describe('Replaces every variable in the set; omit to leave them unchanged'),
});

export const runVariableSchema = z.union([
  z.strictObject({
    set: idOrName, nameRef: nameRefSchema, as: varName.optional().describe('Expose it under another name'),
  }).describe('One variable picked from a stored set'),
  inlineVariableSchema.refine((v) => v.name, 'a run variable needs a name'),
]);

export const runOptionsSchema = z.strictObject({
  browser: z.enum(['chromium', 'firefox', 'webkit']).default('chromium'),
  headless: z.boolean().default(true),
  timeoutMs: z.number().int().min(100).max(120_000).default(10_000).describe('How long each step may wait'),
  workers: z.number().int().min(1).max(8).default(2).describe('Tests run at the same time'),
  screenshots: z.enum(['failure', 'every-step', 'off']).default('failure'),
  viewport: z.strictObject({ width: z.number().int().min(100).max(4000), height: z.number().int().min(100).max(4000) })
    .default({ width: 1280, height: 800 }),
});
export type RunOptions = z.infer<typeof runOptionsSchema>;

export const executeSchema = z.strictObject({
  name: z.string().max(200).optional().describe('Label for the run'),
  tests: z.array(z.union([idOrName, z.strictObject({ name: title.default('Ad-hoc test'), steps: z.array(stepUseSchema).min(1) })]))
    .default([]).describe('Stored tests by id or name, and/or tests defined inline'),
  suites: z.array(idOrName).default([]).describe('Stored suites by id or name'),
  test: z.array(stepUseSchema).min(1).optional().describe('Shorthand for one inline test: just its steps'),
  variableSets: z.array(idOrName).default([]).describe('Sets to load; when a name repeats, the later set wins'),
  variables: z.array(runVariableSchema).default([]).describe('Individual variables; these win over sets'),
  options: runOptionsSchema.prefault({}),
  wait: z.boolean().default(false).describe('Hold the response until the run has finished'),
});
export type ExecuteRequest = z.infer<typeof executeSchema>;

export const inspectSchema = z.strictObject({
  url: z.string().min(1).optional().describe('Page to open first: a full address, or a path when BASE_URL is defined'),
  steps: z.array(stepUseSchema).max(100).default([]).describe('Steps to run before looking, such as signing in or opening a menu'),
  variableSets: executeSchema.shape.variableSets, variables: executeSchema.shape.variables,
  query: z.string().max(200).default('').describe('Only show things with all of these words in their role, name, text or attributes'),
  includeHidden: z.boolean().default(false).describe('Also show things that are not visible yet, such as spinners and messages'),
  limit: z.number().int().min(1).max(500).default(100).describe('At most this many controls, and this many pieces of content'),
  screenshot: z.boolean().default(false),
  options: runOptionsSchema.pick({ browser: true, headless: true, timeoutMs: true, viewport: true }).prefault({}),
});
export type InspectRequest = z.infer<typeof inspectSchema>;

// ---------- records ----------

export type Param = { name: string; types: VarType[] };
export type StepDef = {
  id: number; key: string; category: string; keyword: Keyword; template: string; description: string;
  params: Param[]; builtin: boolean; steps?: StepUse[];
};
export type Test = { id: number; name: string; description: string; steps: StepUse[]; suites: number[]; updatedAt: string };
export type Suite = { id: number; name: string; description: string; tests: number[]; updatedAt: string };

/** A sentence broken up so that a UI can highlight each value by type. */
export type Part = { text: string } | { param: string; type: VarType; value: string; ref?: string };
export type StepResult = {
  stepId: number; keyword: Keyword; parts: Part[]; text: string;
  status: 'pending' | 'running' | 'passed' | 'failed' | 'skipped';
  durationMs?: number; error?: string; screenshot?: string;
};
export type TestResult = {
  testId?: number; name: string; status: 'pending' | 'running' | 'passed' | 'failed' | 'cancelled';
  durationMs?: number; steps: StepResult[];
};
export type Run = {
  id: string; name: string; status: 'running' | 'passed' | 'failed' | 'cancelled' | 'interrupted' | 'error';
  startedAt: string; finishedAt?: string; error?: string; options: RunOptions;
  variables: { name: string; type: VarType; value: string; from: string }[];
  totals: { total: number; passed: number; failed: number }; tests: TestResult[];
};

const PARAM = /<([A-Za-z_][A-Za-z0-9_]*)(?::([a-z|]+))?>/g;

export function parseTemplate(template: string): Param[] {
  const params: Param[] = [];
  for (const [, name, types] of template.matchAll(PARAM)) {
    if (params.some((p) => p.name === name)) throw new AppError(400, `Parameter "${name}" appears twice in the phrase`);
    const list = (types ?? 'string').split('|');
    const bad = list.find((t) => !VAR_TYPES.includes(t as VarType));
    if (bad !== undefined) throw new AppError(400, `Parameter "${name}" has unknown type "${bad}"; use ${VAR_TYPES.join(', ')}`);
    params.push({ name, types: list as VarType[] });
  }
  return params;
}

/** Splits a phrase into literal text and parameter names. */
export function splitTemplate(template: string): ({ text: string } | { param: string })[] {
  const out: ({ text: string } | { param: string })[] = [];
  let at = 0;
  for (const m of template.matchAll(PARAM)) {
    if (m.index > at) out.push({ text: template.slice(at, m.index) });
    out.push({ param: m[1] });
    at = m.index + m[0].length;
  }
  if (at < template.length) out.push({ text: template.slice(at) });
  return out;
}
