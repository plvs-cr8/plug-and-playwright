import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import * as playwright from 'playwright';
import type { Browser, BrowserContext, Page } from 'playwright';
import { readPage, type PageView } from './inspect.ts';
import { BUILTINS, type StepContext } from './library.ts';
import { analyze, partsText, resolve, Scope, toParts, type ScopeVar } from './scope.ts';
import { MASK, Redactor } from './secrets.ts';
import type { Store } from './store.ts';
import { AppError, type ExecuteRequest, type InspectRequest, type Run, type StepDef, type StepResult, type StepUse, type TestResult } from './types.ts';

class Slots {
  #free: number;
  #queue: (() => void)[] = [];
  constructor(n: number) { this.#free = n; }
  async take() {
    if (this.#free > 0) this.#free--;
    else await new Promise<void>((r) => this.#queue.push(r));
  }
  give() {
    const next = this.#queue.shift();
    if (next) next();
    else this.#free++;
  }
}

type Job = { name: string; testId?: number; steps: StepUse[] };
type Active = { run: Run; cancel: AbortController; done: Promise<void> };
export type Inspection = PageView & {
  url: string; title: string; steps: { text: string; status: StepResult['status']; error?: string }[]; error?: string; image?: string;
};
const INSPECT_SECONDS = 50; // many MCP clients give up on a call after 60
export type RunSummary = Omit<Run, 'tests' | 'variables' | 'options'>;

const cleanError = (e: unknown) => {
  const text = (e instanceof Error ? e.message : String(e)).replace(/\u001b\[[0-9;]*m/g, '');
  const [head, log] = text.split(/\n\s*Call log:\s*\n/i);
  // The end of Playwright's log says what it was waiting for.
  const detail = log?.trim().split('\n').map((l) => l.replace(/^\s*-?\s*/, '')).filter(Boolean).slice(-2).join('; ');
  return `${head.replace(/^(\w+)\.(\w+): /, '')}${detail ? ` (${detail})` : ''}`.slice(0, 800);
};

export class Runner {
  #store: Store;
  #dir: string;
  #slots: Slots;
  #active = new Map<string, Active>();
  #inspecting = new Map<AbortController, Promise<unknown>>();
  #keep: number;

  constructor(store: Store, dataDir: string, { parallel = 4, keep = 200 } = {}) {
    this.#store = store;
    this.#dir = join(dataDir, 'runs');
    this.#slots = new Slots(parallel);
    this.#keep = keep;
  }

  /** Runs that were going when the server stopped can never finish. */
  recover() {
    for (const { doc } of this.#store.db.prepare("SELECT doc FROM runs WHERE status = 'running'").all() as { doc: string }[]) {
      this.#save({ ...JSON.parse(doc), status: 'interrupted', finishedAt: new Date().toISOString(), error: 'The server stopped during this run' });
    }
  }

  #save(run: Run) {
    this.#store.db.prepare(`INSERT INTO runs (id, name, status, started_at, doc) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET status = excluded.status, doc = excluded.doc`).run(run.id, run.name, run.status, run.startedAt, JSON.stringify(run));
  }
  get(id: string): Run {
    const live = this.#active.get(id);
    if (live) return live.run;
    const row = this.#store.db.prepare('SELECT doc FROM runs WHERE id = ?').get(id) as { doc: string } | undefined;
    if (!row) throw new AppError(404, `There is no run "${id}"`);
    return JSON.parse(row.doc);
  }
  list(limit = 50): RunSummary[] {
    return (this.#store.db.prepare('SELECT doc FROM runs ORDER BY started_at DESC LIMIT ?').all(limit) as { doc: string }[]).map(({ doc }) => {
      const { tests, variables, options, ...rest } = JSON.parse(doc) as Run;
      return rest;
    });
  }
  screenshotPath(id: string, file: string) {
    if (!/^[0-9a-f-]{36}$/.test(id) || !/^\d+-\d+\.png$/.test(file)) throw new AppError(404, 'There is no such screenshot');
    const path = join(this.#dir, id, file);
    if (!existsSync(path)) throw new AppError(404, 'There is no such screenshot');
    return path;
  }
  async cancel(id: string) {
    const live = this.#active.get(id);
    if (!live) throw new AppError(409, 'This run is not running');
    live.cancel.abort();
    await live.done;
    return this.get(id);
  }
  async close() {
    for (const a of this.#active.values()) a.cancel.abort();
    for (const c of this.#inspecting.keys()) c.abort();
    await Promise.allSettled([...[...this.#active.values()].map((a) => a.done), ...this.#inspecting.values()]);
  }

  /** Loads the sets in order, then the individual variables, which win. */
  #variables(req: Pick<ExecuteRequest, 'variableSets' | 'variables'>): Map<string, ScopeVar> {
    const vars = new Map<string, ScopeVar>();
    for (const set of req.variableSets) for (const [n, v] of this.#store.scopeVars(set)) vars.set(n, v);
    for (const v of req.variables) {
      if ('set' in v) {
        const found = this.#store.scopeVars(v.set).find(([n]) => n === v.nameRef);
        if (!found) throw new AppError(404, `Variable set "${v.set}" has no variable "${v.nameRef}"`);
        vars.set(v.as ?? v.nameRef, found[1]);
      } else if (v.type === 'secret') {
        const plain = String(v.value);
        vars.set(v.name!, { type: 'secret', value: MASK, secret: { reveal: () => plain, allowedOrigins: () => v.allowedOrigins ?? ['*'] }, from: 'request' });
      } else vars.set(v.name!, { type: v.type, value: String(v.value), from: 'request' });
    }
    return vars;
  }
  /** Throws, listing every problem, unless all the steps can run with these variables. */
  #check(jobs: Job[], newScope: () => Scope) {
    const problems = jobs.flatMap((j) => {
      if (!j.steps.length) return [{ test: j.name, message: 'has no steps' }];
      const a = analyze(j.steps, newScope(), this.#store.findStep);
      return [...a.issues.map((i) => ({ test: j.name, ...i })), ...a.requiredVariables.map((v) => ({ test: j.name, variable: v, message: `needs a variable called "${v}"` }))];
    });
    if (problems.length) {
      const p = problems[0] as { test: string; step?: number; message: string };
      throw new AppError(422, `Nothing was run. ${p.test}${p.step ? `, step ${p.step}` : ''}: ${p.message}${problems.length > 1 ? ` (and ${problems.length - 1} more)` : ''}`, problems);
    }
  }
  #launch(o: Pick<Run['options'], 'browser' | 'headless'>): Promise<Browser> {
    return playwright[o.browser].launch({
      headless: o.headless, ...(o.browser === 'chromium' && process.env.GWT_BROWSER_CHANNEL && { channel: process.env.GWT_BROWSER_CHANNEL }),
    }).catch((e: Error) => {
      if (!/Executable doesn't exist/.test(e.message)) throw e;
      throw new AppError(400, `${o.browser} is not installed on the server. Run: npx playwright install ${o.browser}`);
    });
  }

  /** Checks the whole request, then starts it. Nothing runs if any part of it is wrong. */
  start(req: ExecuteRequest): { run: Run; done: Promise<void> } {
    const vars = this.#variables(req);

    const jobs: Job[] = [];
    const stored = new Set<number>();
    const addStored = (ref: number | string) => {
      const t = this.#store.test(ref);
      if (stored.has(t.id)) return; // listed directly and in a suite: run it once
      stored.add(t.id);
      jobs.push({ name: t.name, testId: t.id, steps: t.steps });
    };
    for (const t of req.tests) typeof t === 'object' ? jobs.push(t) : addStored(t);
    if (req.test) jobs.push({ name: req.name ?? 'Ad-hoc test', steps: req.test });
    for (const s of req.suites) this.#store.suite(s).tests.forEach(addStored);
    if (!jobs.length) throw new AppError(422, 'There is nothing to run: give at least one test, or a suite that has tests');

    const newScope = () => { const s = new Scope(); for (const [n, v] of vars) s.set(n, v); return s; };
    this.#check(jobs, newScope);

    const run: Run = {
      id: randomUUID(), name: req.name ?? (jobs.length === 1 ? jobs[0].name : `${jobs.length} tests`), status: 'running', startedAt: new Date().toISOString(),
      options: req.options, variables: [...vars].map(([name, v]) => ({ name, type: v.type, value: v.value, from: v.from ?? '' })),
      totals: { total: jobs.length, passed: 0, failed: 0 },
      tests: jobs.map((j) => ({
        ...(j.testId && { testId: j.testId }), name: j.name, status: 'pending',
        steps: j.steps.map((u) => this.#pending(u)),
      })),
    };
    this.#save(run);
    const cancel = new AbortController();
    const active: Active = { run, cancel, done: Promise.resolve() };
    this.#active.set(run.id, active);
    active.done = this.#execute(run, jobs, newScope, cancel.signal).finally(() => this.#active.delete(run.id));
    return { run, done: active.done };
  }

  /** Opens a page, runs any steps, and reports what is there. If a step fails, reports the page it failed on. Nothing is stored. */
  async inspect(req: InspectRequest): Promise<Inspection> {
    const vars = this.#variables(req);
    const newScope = () => { const s = new Scope(); for (const [n, v] of vars) s.set(n, v); return s; };
    const uses: StepUse[] = [...(req.url ? [{ stepId: 'navigate', variables: [{ type: 'string' as const, value: req.url }] }] : []), ...req.steps];
    if (!uses.length) throw new AppError(422, 'Give a url to open, or steps that open a page');
    this.#check([{ name: 'Inspection', steps: uses }], newScope);
    const stop = new AbortController();
    const work = this.#look(req, uses, newScope(), stop.signal);
    this.#inspecting.set(stop, work);
    const timer = setTimeout(() => stop.abort(), INSPECT_SECONDS * 1000);
    try { return await work; } catch (e) {
      if (stop.signal.aborted) throw new AppError(504, `The inspection was stopped after ${INSPECT_SECONDS}s, or because the server is closing`);
      throw e;
    } finally {
      clearTimeout(timer);
      this.#inspecting.delete(stop);
    }
  }

  async #look(req: InspectRequest, uses: StepUse[], scope: Scope, signal: AbortSignal): Promise<Inspection> {
    await this.#slots.take();
    let browser: Browser | undefined;
    const close = () => void browser?.close().catch(() => {});
    signal.addEventListener('abort', close);
    try {
      signal.throwIfAborted();
      browser = await this.#launch(req.options);
      signal.throwIfAborted();
      const redactor = new Redactor();
      const c = await this.#stepContext(await browser.newContext({ viewport: req.options.viewport }), req.options.timeoutMs, scope, redactor);
      const steps: Inspection['steps'] = [];
      let error: string | undefined;
      for (const [i, use] of uses.entries()) {
        const def = this.#store.step(use.stepId);
        const step: Inspection['steps'][number] = { text: def.template, status: error ? 'skipped' : 'passed' };
        steps.push(step);
        if (error) continue;
        try { await this.#runStep(c, def, use, scope, (parts) => { step.text = partsText(parts); }); } catch (e) {
          signal.throwIfAborted();
          step.status = 'failed';
          step.error = cleanError(e);
          error = `Step ${i + 1} failed, so this is the page it failed on. ${step.error}`;
        }
      }
      // Give a page that fills itself in a moment to do so, without waiting for one that never goes quiet.
      await c.page.waitForLoadState('networkidle', { timeout: 1500 }).catch(() => {});
      const view = await readPage(c.root, { query: req.query.toLowerCase().split(/\s+/).filter(Boolean), hidden: req.includeHidden, limit: req.limit }, req.options.timeoutMs)
        .catch((e) => { signal.throwIfAborted(); throw new AppError(422, redactor.clean(`The page could not be read. ${error ?? cleanError(e)}`)); });
      const image = req.screenshot ? (await c.page.screenshot({ mask: c.masked, maskColor: '#444', timeout: 10_000 })).toString('base64') : undefined;
      const found = { url: c.page.url(), title: await c.page.title(), ...(error && { error }), steps, ...view };
      const clean = (v: unknown): unknown => (typeof v === 'string' ? redactor.clean(v) : Array.isArray(v) ? v.map(clean)
        : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clean(x)])) : v);
      return { ...clean(found) as Inspection, ...(image && { image }) };
    } finally {
      signal.removeEventListener('abort', close);
      await browser?.close().catch(() => {});
      this.#slots.give();
    }
  }

  #pending(use: StepUse): StepResult {
    const def = this.#store.step(use.stepId);
    const parts = toParts(def, {}, {});
    return { stepId: def.id, keyword: use.keyword ?? def.keyword, parts, text: def.template.replace(/<(\w+)(:[^>]+)?>/g, '<$1>'), status: 'pending' };
  }

  async #execute(run: Run, jobs: Job[], newScope: () => Scope, signal: AbortSignal) {
    const redactor = new Redactor();
    let launching: Promise<Browser> | undefined;
    const browser = () => (launching ??= this.#launch(run.options));
    let next = 0;
    const worker = async () => {
      while (next < jobs.length && !signal.aborted) {
        const i = next++;
        await this.#slots.take();
        try {
          if (!signal.aborted) await this.#runTest(run, i, jobs[i], newScope(), await browser(), redactor, signal);
        } finally { this.#slots.give(); }
      }
    };
    try {
      await Promise.all(Array.from({ length: Math.min(run.options.workers, jobs.length) }, worker));
      run.status = signal.aborted ? 'cancelled' : run.totals.failed ? 'failed' : 'passed';
    } catch (e) {
      // Cancelling can itself make the browser fail, and that is not a problem to report.
      run.status = signal.aborted ? 'cancelled' : 'error';
      if (!signal.aborted) run.error = redactor.clean(cleanError(e));
    } finally {
      for (const t of run.tests) if (t.status === 'pending' || t.status === 'running') this.#stop(t);
      run.finishedAt = new Date().toISOString();
      this.#save(run);
      await (await launching?.catch(() => undefined))?.close().catch(() => {});
      this.#prune();
    }
  }
  #stop(t: TestResult) {
    t.status = 'cancelled';
    for (const s of t.steps) if (s.status === 'pending' || s.status === 'running') s.status = 'skipped';
  }
  #prune() {
    const old = this.#store.db.prepare("SELECT id FROM runs WHERE status <> 'running' ORDER BY started_at DESC LIMIT -1 OFFSET ?").all(this.#keep) as { id: string }[];
    for (const { id } of old) {
      this.#store.db.prepare('DELETE FROM runs WHERE id = ?').run(id);
      rmSync(join(this.#dir, id), { recursive: true, force: true });
    }
  }

  async #runTest(run: Run, index: number, job: Job, scope: Scope, browser: Browser, redactor: Redactor, signal: AbortSignal) {
    const result = run.tests[index];
    const began = Date.now();
    result.status = 'running';
    // A context is a clean profile: no cookies or storage carried over from another test.
    const context = await browser.newContext({ viewport: run.options.viewport });
    const stop = () => void context.close().catch(() => {});
    try {
      const c = await this.#stepContext(context, run.options.timeoutMs, scope, redactor);
      // Only now: closing a context while its first page is opening can leave both waiting forever.
      signal.addEventListener('abort', stop, { once: true });
      let failed = false;
      for (const [i, use] of job.steps.entries()) {
        const step = result.steps[i];
        if (failed || signal.aborted) { step.status = 'skipped'; continue; }
        step.status = 'running';
        this.#save(run);
        const at = Date.now();
        try {
          await this.#runStep(c, this.#store.step(use.stepId), use, scope, (parts) => {
            step.parts = parts.map((p) => ('text' in p ? p : { ...p, value: redactor.clean(p.value) }));
            step.text = partsText(step.parts);
          });
          step.status = 'passed';
        } catch (e) {
          if (signal.aborted) { step.status = 'skipped'; continue; }
          failed = true;
          step.status = 'failed';
          step.error = redactor.clean(cleanError(e));
        }
        step.durationMs = Date.now() - at;
        const { screenshots } = run.options;
        if (c.takeScreenshot || screenshots === 'every-step' || (screenshots === 'failure' && step.status === 'failed')) {
          c.takeScreenshot = false;
          const file = `${index}-${i}.png`;
          mkdirSync(join(this.#dir, run.id), { recursive: true });
          await c.page.screenshot({ path: join(this.#dir, run.id, file), mask: c.masked, maskColor: '#444', timeout: 10_000 })
            .then(() => { step.screenshot = file; }, () => {}); // a page that cannot be drawn must not change the result
        }
      }
      if (signal.aborted) return;
      result.status = failed ? 'failed' : 'passed';
      run.totals[failed ? 'failed' : 'passed']++;
    } finally {
      result.durationMs = Date.now() - began;
      signal.removeEventListener('abort', stop);
      await context.close().catch(() => {});
      this.#save(run);
    }
  }

  async #stepContext(context: BrowserContext, timeout: number, scope: Scope, redactor: Redactor): Promise<StepContext> {
    const dialog: StepContext['dialog'] = { next: 'dismiss' };
    const consoleErrors: string[] = [];
    context.on('page', (page: Page) => {
      page.on('dialog', (d) => {
        dialog.last = d.message();
        const accept = dialog.next === 'accept' || d.type() === 'beforeunload';
        dialog.next = 'dismiss';
        (accept ? d.accept() : d.dismiss()).catch(() => {});
      });
      page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 300)); });
      page.on('pageerror', (e) => consoleErrors.push(e.message.slice(0, 300)));
    });
    const page = await context.newPage();
    return { context, page, root: page, timeout, scope, redactor, masked: [], dialog, consoleErrors, takeScreenshot: false };
  }

  async #runStep(c: StepContext, def: StepDef, use: StepUse, scope: Scope, onParts?: (p: ReturnType<typeof toParts>) => void) {
    const r = resolve(def, use, scope);
    onParts?.(toParts(def, r.args, r.refs));
    if (r.issues.length) throw new Error(r.issues[0]);
    if (r.missing.length) throw new Error(`There is no variable called "${r.missing[0]}"`);
    c.scope = scope;
    if (!def.steps) return BUILTINS.get(def.id)!.run(c, r.args);
    const inner = new Scope(scope);
    for (const [n, v] of Object.entries(r.args)) inner.set(n, v);
    for (const u of def.steps) {
      const child = this.#store.step(u.stepId);
      try { await this.#runStep(c, child, u, inner); } catch (e) {
        throw new Error(`In "${child.key}": ${cleanError(e)}`);
      }
    }
  }
}
