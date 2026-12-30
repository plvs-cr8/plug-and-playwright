import {
  html, render, useEffect, useMemo, useState, api, url, useLoad, setUnsaved, hasUnsaved, mayLeave, ask, go, Notice, Loading, Status, ms, Token, Phrase, Parts, TypeSelect, ValueInput, KEYWORDS, searchWords,
} from '/ui.js';
import { StepsEditor, namesOf } from '/editor.js';
import { DesignTokens } from '/design-tokens.js';
import { Requirements } from '/requirements.js';

const RANK = ['viewer', 'runner', 'editor', 'admin'];
let me;
const can = (role) => RANK.indexOf(me.role) >= RANK.indexOf(role);
const when = (iso) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

/** Editor state with saving, deleting and an unsaved-changes guard. */
function useEditor(kind, id, initial, toBody) {
  const [draft, setDraft] = useState(initial);
  const [state, setState] = useState({});
  useEffect(() => () => setUnsaved(false), []);
  const change = (patch) => { setUnsaved(true); setState({}); setDraft((d) => ({ ...d, ...patch })); };
  const save = async (e) => {
    e?.preventDefault();
    setState({ busy: true });
    try {
      const saved = await api(id ? 'PUT' : 'POST', id ? url(kind, id) : url(kind), toBody(draft));
      setUnsaved(false);
      if (!id) return go(`#/${kind}/${saved.id}`);
      setDraft((d) => ({ ...d, ...saved }));
      setState({ ok: 'Saved' });
    } catch (error) { setState({ error }); }
  };
  const remove = async (what) => {
    if (!await ask({ title: `Delete ${what}?`, text: 'This cannot be undone.', yes: 'Delete' })) return;
    try { await api('DELETE', url(kind, id)); setUnsaved(false); go(`#/${kind}`); } catch (error) { setState({ error }); }
  };
  return { draft, change, save, remove, state };
}
const NameFields = ({ draft, change }) => html`<label class="field"><span>Name</span><input required maxlength="200" value=${draft.name} onInput=${(e) => change({ name: e.target.value })} /></label>
  <label class="field"><span>Description (optional)</span><input value=${draft.description} onInput=${(e) => change({ description: e.target.value })} /></label>`;
const SaveBar = ({ ed, id, noun, children }) => html`<div class="actions">${children}
  ${id && can('editor') && html`<button type="button" onClick=${() => ed.remove(`the ${noun} “${ed.draft.name ?? ed.draft.key}”`)}>Delete</button>`}
  ${can('editor') && html`<button class="primary" disabled=${ed.state.busy}>Save ${noun}</button>`}</div>`;

// ---------- tests ----------

function Tests() {
  const { data, error } = useLoad('/api/tests', '/api/suites');
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState(new Set());
  if (!data) return html`<${Loading} error=${error} />`;
  const [tests, suites] = data;
  const shown = tests.filter((t) => t.name.toLowerCase().includes(q.toLowerCase()));
  const toggle = (id) => setPicked((p) => { const n = new Set(p); n.has(id) ? n.delete(id) : n.add(id); return n; });
  return html`<div class="head"><h1>Tests</h1><div class="actions"><input type="search" aria-label="Find a test" placeholder="Find a test" value=${q} onInput=${(e) => setQ(e.target.value)} />
    ${can('runner') && html`<button disabled=${!picked.size} onClick=${() => go(`#/run?tests=${[...picked]}`)}>Run selected${picked.size ? ` (${picked.size})` : ''}</button>`}
    ${can('editor') && html`<a class="button primary" href="#/tests/new">New test</a>`}</div></div>
  <ul class="panel rows">${shown.map((t) => html`<li key=${t.id}><input type="checkbox" aria-label=${`Select ${t.name}`} checked=${picked.has(t.id)} onChange=${() => toggle(t.id)} />
    <div class="grow"><a class="title" href=${`#/tests/${t.id}`}>${t.name}</a><div class="soft">${plural(t.steps.length, 'step')}${t.suites.length ? ` · in ${t.suites.map((s) => suites.find((x) => x.id === s)?.name).join(', ')}` : ''}</div></div>
    ${t.issues.length > 0 && html`<span class="status failed">${plural(t.issues.length, 'problem')}</span>`}</li>`)}
  ${!shown.length && html`<li class="empty">${tests.length ? 'No test has that name.' : 'No tests yet. A test is a named list of Given, When, Then steps.'}</li>`}</ul>`;
}

function TestPage({ id }) {
  const paths = ['/api/steps', '/api/variable-sets', '/api/suites', ...(id ? [url('tests', id)] : [])];
  const { data, error } = useLoad(...paths);
  if (!data) return html`<${Loading} error=${error} />`;
  return html`<${TestForm} id=${id} defs=${data[0]} sets=${data[1]} suites=${data[2]} test=${data[3] ?? { name: '', description: '', steps: [], suites: [], issues: [], requiredVariables: [] }} />`;
}
function TestForm({ id, defs, sets, suites, test }) {
  const ed = useEditor('tests', id, test, ({ name, description, steps, suites }) => ({ name, description, steps: ready(steps), suites }));
  const { draft, change, state } = ed;
  return html`<form onSubmit=${ed.save}><div class="head"><h1>${id ? test.name : 'New test'}</h1>
    <${SaveBar} ed=${ed} id=${id} noun="test">${id && can('runner') && html`<a class="button" href=${`#/run?tests=${id}`}>Run</a>`}</${SaveBar}></div>
    <${Notice} error=${state.error} ok=${state.ok} /><${NameFields} ...${ed} />
    <h2>Steps</h2><${StepsEditor} steps=${draft.steps} defs=${defs} names=${namesOf(sets)} issues=${draft.issues} onChange=${(steps) => change({ steps, issues: [] })} />
    ${draft.requiredVariables.length > 0 && html`<p class="soft" style=${{ marginTop: '12px' }}>A run must supply: ${draft.requiredVariables.map((n) => html`<code>${n}</code> `)}</p>`}
    <h2>Suites</h2><div class="panel checks">${suites.map((s) => html`<label><input type="checkbox" checked=${draft.suites.includes(s.id)} onChange=${() => change({ suites: draft.suites.includes(s.id) ? draft.suites.filter((x) => x !== s.id) : [...draft.suites, s.id] })} />${s.name}</label>`)}
      ${!suites.length && html`<div class="empty">There are no suites to put this test in.</div>`}</div></form>`;
}
/** Leaves out values that are not filled in yet, so an unfinished test can be saved. Empty text is a real value. */
const ready = (steps) => steps.map((s) => ({ ...s, variables: s.variables.filter((v) => ('nameRef' in v ? v.nameRef : v.value !== '' || v.type === 'string')) }));

// ---------- suites ----------

function Suites() {
  const { data, error } = useLoad('/api/suites');
  if (!data) return html`<${Loading} error=${error} />`;
  return html`<div class="head"><h1>Suites</h1><div class="actions">${can('editor') && html`<a class="button primary" href="#/suites/new">New suite</a>`}</div></div>
  <ul class="panel rows">${data[0].map((s) => html`<li><div class="grow"><a class="title" href=${`#/suites/${s.id}`}>${s.name}</a><div class="soft">${plural(s.tests.length, 'test')}${s.description && ` · ${s.description}`}</div></div>
    ${can('runner') && s.tests.length > 0 && html`<a class="button" href=${`#/run?suites=${s.id}`}>Run</a>`}</li>`)}
    ${!data[0].length && html`<li class="empty">No suites yet. A suite is a group of tests that run together.</li>`}</ul>`;
}
function SuitePage({ id }) {
  const { data, error } = useLoad('/api/tests', ...(id ? [url('suites', id)] : []));
  if (!data) return html`<${Loading} error=${error} />`;
  return html`<${SuiteForm} id=${id} tests=${data[0]} suite=${data[1] ?? { name: '', description: '', tests: [] }} />`;
}
function SuiteForm({ id, tests, suite }) {
  const ed = useEditor('suites', id, suite, ({ name, description, tests }) => ({ name, description, tests }));
  const { draft, change, state } = ed;
  const move = (i, d) => { const c = [...draft.tests]; const [t] = c.splice(i, 1); c.splice(i + d, 0, t); change({ tests: c }); };
  const rest = tests.filter((t) => !draft.tests.includes(t.id));
  return html`<form onSubmit=${ed.save}><div class="head"><h1>${id ? suite.name : 'New suite'}</h1><${SaveBar} ed=${ed} id=${id} noun="suite">${id && can('runner') && html`<a class="button" href=${`#/run?suites=${id}`}>Run</a>`}</${SaveBar}></div>
    <${Notice} error=${state.error} ok=${state.ok} /><${NameFields} ...${ed} />
    <h2>Tests, in run order</h2><ul class="panel rows">${draft.tests.map((t, i) => { const name = tests.find((x) => x.id === t)?.name; return html`<li key=${t}><span class="soft num">${i + 1}</span><a class="grow" href=${`#/tests/${t}`}>${name}</a>
      <div><button type="button" class="quiet" aria-label=${`Move ${name} up`} disabled=${!i} onClick=${() => move(i, -1)}>↑</button><button type="button" class="quiet" aria-label=${`Move ${name} down`} disabled=${i === draft.tests.length - 1} onClick=${() => move(i, 1)}>↓</button><button type="button" class="quiet" aria-label=${`Remove ${name}`} onClick=${() => change({ tests: draft.tests.filter((x) => x !== t) })}>✕</button></div></li>`; })}
      ${!draft.tests.length && html`<li class="empty">No tests in this suite.</li>`}
      ${rest.length > 0 && html`<li><select aria-label="Add a test" value="" onChange=${(e) => { if (e.target.value) change({ tests: [...draft.tests, Number(e.target.value)] }); e.target.value = ''; }}><option value="">Add a test…</option>${rest.map((t) => html`<option value=${t.id}>${t.name}</option>`)}</select></li>`}</ul></form>`;
}

// ---------- variables ----------

function Variables() {
  const { data, error } = useLoad('/api/variable-sets');
  if (!data) return html`<${Loading} error=${error} />`;
  return html`<div class="head"><h1>Variable sets</h1><div class="actions">${can('editor') && html`<a class="button primary" href="#/variable-sets/new">New set</a>`}</div></div>
  <ul class="panel rows">${data[0].map((s) => html`<li><div class="grow"><a class="title" href=${`#/variable-sets/${s.id}`}>${s.name}</a> <span class="soft">${s.description}</span>
    <div class="sentence">${s.variables.slice(0, 12).map((v) => html`<${Token} type=${v.type} name=${v.name} value=${v.type === 'secret' ? '' : v.value} /> `)}${s.variables.length > 12 && html`<span class="soft">and ${s.variables.length - 12} more</span>`}</div></div></li>`)}
    ${!data[0].length && html`<li class="empty">No variable sets yet. Make one for each environment, using the same variable names in each.</li>`}</ul>`;
}
function VariableSetPage({ id }) {
  const { data, error } = useLoad(...(id ? [url('variable-sets', id)] : []));
  if (!data) return html`<${Loading} error=${error} />`;
  return html`<${VariableSetForm} id=${id} set=${data[0] ?? { name: '', description: '', variables: [] }} />`;
}
const sites = (v) => (v.sitesText ?? (v.allowedOrigins ?? []).join(', ')).split(/[\s,]+/).filter(Boolean);
function VariableSetForm({ id, set }) {
  const ed = useEditor('variable-sets', id, set, ({ name, description, variables }) => ({
    name, description, variables: variables.map((v) => (v.type !== 'secret' ? { name: v.name, type: v.type, value: v.value ?? '' }
      : { name: v.name, type: 'secret', source: v.source ?? 'internal', ...(v.value ? { value: v.value } : {}), ...(v.source === 'env' ? {} : { allowedOrigins: sites(v) }) })),
  }));
  const { draft, change, state } = ed;
  const put = (i, patch) => change({ variables: draft.variables.map((v, j) => (j === i ? { ...v, ...patch } : v)) });
  return html`<form onSubmit=${ed.save} autocomplete="off"><div class="head"><h1>${id ? set.name : 'New variable set'}</h1><${SaveBar} ed=${ed} id=${id} noun="set" /></div>
    <${Notice} error=${state.error} ok=${state.ok} /><${NameFields} ...${ed} />
    <h2>Variables</h2><div class="panel scroll"><table class="vars"><thead><tr><th style=${{ width: '26%' }}>Name</th><th style=${{ width: '110px' }}>Type</th><th>Value</th><th></th></tr></thead><tbody>
    ${draft.variables.map((v, i) => html`<tr key=${i}><td><input class="mono" required aria-label="Variable name" value=${v.name} pattern="[A-Za-z_][A-Za-z0-9_\\-]*" title="Letters, digits, _ and -" spellcheck="false" onInput=${(e) => put(i, { name: e.target.value })} /></td>
      <td><${TypeSelect} value=${v.type} onChange=${(type) => put(i, { type, hasValue: false, source: 'internal', ...(v.type === 'secret' && { value: '' }) })} /></td>
      <td>${v.type !== 'secret' ? html`<div class="val"><${ValueInput} type=${v.type} value=${v.value} onChange=${(value) => put(i, { value })} /></div>`
        : html`<div class="stack"><div class="val"><select aria-label="Where the secret is kept" value=${v.source ?? 'internal'} onChange=${(e) => put(i, { source: e.target.value, value: '', hasValue: false })}><option value="internal" selected=${v.source !== 'env'}>Encrypted here</option><option value="env" selected=${v.source === 'env'}>Server environment</option></select>
          ${v.source === 'env' ? html`<input class="typed t-secret" aria-label="Environment variable" placeholder="GWT_SECRET_…" value=${v.value ?? ''} onInput=${(e) => put(i, { value: e.target.value })} />`
          : html`<input class="typed t-secret" type="password" autocomplete="new-password" aria-label="Secret value" placeholder=${v.hasValue ? 'Stored. Type to replace' : 'Secret value'} value=${v.value ?? ''} onInput=${(e) => put(i, { value: e.target.value })} />`}</div>
          ${v.source === 'env' ? html`<span class="soft">${v.hasValue === false ? 'Not set on the server. ' : ''}Allowed sites come from ${v.value || 'GWT_SECRET_…'}_ORIGINS</span>`
          : html`<input aria-label="Sites this secret may be used on" placeholder="Allowed sites, e.g. https://staging.example.com" value=${v.sitesText ?? (v.allowedOrigins ?? []).join(', ')} onInput=${(e) => put(i, { sitesText: e.target.value })} />`}</div>`}</td>
      <td><button type="button" class="quiet" aria-label=${`Remove ${v.name || 'variable'}`} onClick=${() => change({ variables: draft.variables.filter((_, j) => j !== i) })}>✕</button></td></tr>`)}</tbody></table>
    ${!draft.variables.length && html`<div class="empty">No variables in this set.</div>`}
    ${can('editor') && html`<div class="add"><button type="button" onClick=${() => change({ variables: [...draft.variables, { name: '', type: 'string', value: '' }] })}>Add variable</button></div>`}</div>
    <p class="soft" style=${{ marginTop: '12px' }}>Name an address BASE_URL and steps can use paths such as /login. A secret is typed only on its allowed sites, and its value is never shown again.</p></form>`;
}

// ---------- steps ----------

function Steps() {
  const [q, setQ] = useState('');
  const { data, error } = useLoad('/api/steps');
  if (!data) return html`<${Loading} error=${error} />`;
  const words = searchWords(q);
  const found = data[0].filter((s) => words.every((w) => `${s.id} ${s.key} ${s.keyword} ${s.template} ${s.description}`.toLowerCase().includes(w)));
  return html`<div class="head"><h1>Step library</h1><div class="actions"><input type="search" aria-label="Search steps" placeholder="Search steps" value=${q} onInput=${(e) => setQ(e.target.value)} />${can('editor') && html`<a class="button primary" href="#/steps/new">New step</a>`}</div></div>
  ${[...new Set(found.map((s) => s.category))].sort((a, b) => (b === 'Custom') - (a === 'Custom')).map((c) => html`<h2>${c}</h2><ul class="panel rows">${found.filter((s) => s.category === c).map((s) => html`<li><code class="soft num">${s.id}</code>
    <div class="grow"><div class="sentence"><span class="kw">${s.keyword}</span> <${Phrase} def=${s} /></div><div class="soft">${s.description}</div></div>${!s.builtin && html`<a class="button" href=${`#/steps/${s.id}`}>${can('editor') ? 'Edit' : 'View'}</a>`}</li>`)}</ul>`)}
  ${!found.length && html`<div class="panel empty">No step matches “${q}”.</div>`}`;
}
function StepPage({ id }) {
  const { data, error } = useLoad('/api/steps', '/api/variable-sets', ...(id ? [url('steps', id)] : []));
  if (!data) return html`<${Loading} error=${error} />`;
  return html`<${StepForm} id=${id} defs=${data[0]} sets=${data[1]} step=${data[2] ?? { key: '', keyword: 'When', template: '', description: '', steps: [] }} />`;
}
const readParams = (t) => [...t.matchAll(/<([A-Za-z_]\w*)(?::([a-z|]+))?>/g)].map(([, name, types]) => ({ name, types: (types ?? 'string').split('|') }));
function StepForm({ id, defs, sets, step }) {
  const ed = useEditor('steps', id, step, ({ key, keyword, template, description, steps }) => ({ key, keyword, template, description, steps: ready(steps) }));
  const { draft, change, state } = ed;
  const params = readParams(draft.template);
  const names = [...params.map((p) => ({ ...p, from: 'this step' })), ...namesOf(sets).filter((n) => !params.some((p) => p.name === n.name))];
  return html`<form onSubmit=${ed.save}><div class="head"><h1>${id ? step.key : 'New step'}</h1><${SaveBar} ed=${ed} id=${id} noun="step" /></div>
    <${Notice} error=${state.error} ok=${state.ok} />
    <label class="field"><span>Phrase. Write parameters as ${'<name:type>'}, for example I search for "${'<term:string>'}"</span><input class="mono" required value=${draft.template} spellcheck="false" onInput=${(e) => change({ template: e.target.value })} /></label>
    ${draft.template && html`<p class="sentence"><span class="kw">${draft.keyword}</span> <${Phrase} def=${{ template: draft.template, params }} /></p>`}
    <div class="cols"><label class="field"><span>Key, used by the API</span><input class="mono" required pattern="[a-z][a-z0-9_]*" title="Lower case letters, digits and _" value=${draft.key} onInput=${(e) => change({ key: e.target.value })} /></label>
      <label class="field"><span>Usual keyword; each test can choose another</span><select value=${draft.keyword} onChange=${(e) => change({ keyword: e.target.value })}>${KEYWORDS.map((k) => html`<option value=${k} selected=${k === draft.keyword}>${k}</option>`)}</select></label></div>
    <label class="field"><span>Description (optional)</span><input value=${draft.description} onInput=${(e) => change({ description: e.target.value })} /></label>
    <h2>What it does</h2><${StepsEditor} steps=${draft.steps} defs=${defs.filter((d) => d.id !== step.id)} names=${names} onChange=${(steps) => change({ steps })} /></form>`;
}

// ---------- running ----------

function RunPage({ query }) {
  const { data, error } = useLoad('/api/tests', '/api/suites', '/api/variable-sets');
  if (!data) return html`<${Loading} error=${error} />`;
  return html`<${RunForm} tests=${data[0]} suites=${data[1]} sets=${data[2]} query=${query} />`;
}
const ids = (q, k) => (q.get(k) ?? '').split(',').filter(Boolean).map(Number);
function RunForm({ tests, suites, sets, query }) {
  const testsIn = (p) => [...p.tests, ...p.suites.flatMap((s) => suites.find((x) => x.id === s)?.tests ?? [])];
  const [pick, setPick] = useState(() => {
    const p = { tests: ids(query, 'tests'), suites: ids(query, 'suites') };
    const needs = testsIn(p).flatMap((t) => tests.find((x) => x.id === t)?.requiredVariables ?? []);
    // Chosen for you only when there is no doubt. Staging and production may both fit, and that is not ours to guess.
    const fit = needs.length ? sets.filter((s) => needs.every((n) => s.variables.some((v) => v.name === n))) : [];
    return { ...p, sets: sets.length === 1 ? [sets[0].id] : fit.length === 1 ? [fit[0].id] : [] };
  });
  const [extra, setExtra] = useState([]);
  const [options, setOptions] = useState({ browser: 'chromium', headless: true, timeoutMs: 10000, workers: 2, screenshots: 'failure' });
  const [state, setState] = useState({});
  const toggle = (k, id) => setPick((p) => ({ ...p, [k]: p[k].includes(id) ? p[k].filter((x) => x !== id) : [...p[k], id] }));
  const chosen = new Set(testsIn(pick));
  const have = new Set([...pick.sets.flatMap((s) => sets.find((x) => x.id === s).variables.map((v) => v.name)), ...extra.map((v) => v.name)]);
  const missing = [...new Set([...chosen].flatMap((t) => tests.find((x) => x.id === t)?.requiredVariables ?? []))].filter((n) => !have.has(n));
  const name = (list, i) => list.find((x) => x.id === i)?.name;
  const body = (hide) => ({
    tests: pick.tests.map((i) => name(tests, i)), suites: pick.suites.map((i) => name(suites, i)), variableSets: pick.sets.map((i) => name(sets, i)),
    variables: extra.map((v) => ({ name: v.name, type: v.type, value: hide && v.type === 'secret' ? '••••••' : v.value })), options,
  });
  const json = useMemo(() => JSON.stringify(body(true), null, 2), [pick, extra, options]);
  const start = async (e) => {
    e.preventDefault();
    setState({ busy: true });
    try { go(`#/runs/${(await api('POST', '/api/execute', body())).id}`); } catch (error) { setState({ error }); }
  };
  const Checks = ({ k, list, none }) => html`<div class="panel checks">${list.map((x) => html`<label key=${x.id}><input type="checkbox" checked=${pick[k].includes(x.id)} onChange=${() => toggle(k, x.id)} /><span class="grow">${x.name}</span>${k === 'sets' && pick.sets.length > 1 && pick.sets.includes(x.id) && html`<span class="soft">loaded ${pick.sets.indexOf(x.id) + 1}</span>`}</label>`)}${!list.length && html`<div class="empty">${none}</div>`}</div>`;
  const putVar = (i, p) => setExtra(extra.map((v, j) => (j === i ? { ...v, ...p } : v)));
  const opt = (k, v) => setOptions({ ...options, [k]: v });
  return html`<form onSubmit=${start}><div class="head"><h1>Run tests</h1><div class="actions"><button class="primary" disabled=${!chosen.size || state.busy}>${chosen.size ? `Run ${plural(chosen.size, 'test')}` : 'Choose a test or suite'}</button></div></div>
    <${Notice} error=${state.error} />
    <div class="cols"><section><h2>Suites</h2>${Checks({ k: 'suites', list: suites, none: 'No suites yet.' })}</section><section><h2>Tests</h2>${Checks({ k: 'tests', list: tests, none: 'No tests yet.' })}</section><section><h2>Variable sets</h2>${Checks({ k: 'sets', list: sets, none: 'No variable sets yet.' })}<p class="soft">When a name repeats, the set loaded last wins.</p></section></div>
    <h2>Variables for this run only</h2>
    ${missing.length > 0 && html`<div class="notice">These tests also need ${missing.map((n) => html`<button type="button" class="quiet mono" onClick=${() => setExtra([...extra, { name: n, type: 'string', value: '' }])}>+ ${n}</button>`)}</div>`}
    <div class="panel scroll">${extra.length > 0 && html`<table class="vars"><tbody>${extra.map((v, i) => html`<tr key=${i}><td style=${{ width: '26%' }}><input class="mono" required aria-label="Variable name" value=${v.name} onInput=${(e) => putVar(i, { name: e.target.value })} /></td><td style=${{ width: '110px' }}><${TypeSelect} value=${v.type} onChange=${(type) => putVar(i, { type })} /></td>
      <td><div class="val">${v.type === 'secret' ? html`<input class="typed t-secret" type="password" autocomplete="new-password" aria-label="Secret value" value=${v.value} onInput=${(e) => putVar(i, { value: e.target.value })} />` : html`<${ValueInput} type=${v.type} value=${v.value} onChange=${(value) => putVar(i, { value })} />`}</div></td><td><button type="button" class="quiet" aria-label="Remove variable" onClick=${() => setExtra(extra.filter((_, j) => j !== i))}>✕</button></td></tr>`)}</tbody></table>`}
      <div class="add"><button type="button" onClick=${() => setExtra([...extra, { name: '', type: 'string', value: '' }])}>Add variable</button></div></div>
    <h2>Options</h2><div class="cols">
      <label class="field"><span>Browser</span><select value=${options.browser} onChange=${(e) => opt('browser', e.target.value)}>${['chromium', 'firefox', 'webkit'].map((b) => html`<option value=${b} selected=${b === options.browser}>${b}</option>`)}</select></label>
      <label class="field"><span>Screenshots</span><select value=${options.screenshots} onChange=${(e) => opt('screenshots', e.target.value)}><option value="failure">When a step fails</option><option value="every-step">After every step</option><option value="off">Never</option></select></label>
      <label class="field"><span>Seconds a step may wait</span><input type="number" min="1" max="120" required value=${options.timeoutMs / 1000} onInput=${(e) => opt('timeoutMs', Math.round(Number(e.target.value) * 1000))} /></label>
      <label class="field"><span>Tests at the same time</span><input type="number" min="1" max="8" required value=${options.workers} onInput=${(e) => opt('workers', Number(e.target.value))} /></label></div>
    <label class="actions"><input type="checkbox" checked=${!options.headless} onChange=${(e) => opt('headless', !e.target.checked)} />Show the browser window on the server</label>
    <h2>The same run through the API</h2><p class="soft">POST this to <code>/api/execute</code>, or give it to the MCP tool <code>execute</code>.</p><pre>${json}</pre></form>`;
}

function Runs() {
  const { data, error, reload } = useLoad('/api/runs');
  const live = data?.[0].some((r) => r.status === 'running');
  useEffect(() => { if (!live) return; const t = setInterval(reload, 1500); return () => clearInterval(t); }, [live]);
  if (!data) return html`<${Loading} error=${error} />`;
  return html`<div class="head"><h1>Results</h1><div class="actions">${can('runner') && html`<a class="button primary" href="#/run">Run tests</a>`}</div></div>
  <ul class="panel rows">${data[0].map((r) => html`<li key=${r.id}><div style=${{ width: '120px' }}><${Status} is=${r.status} /></div><div class="grow"><a class="title" href=${`#/runs/${r.id}`}>${r.name}</a><div class="soft num">${r.totals.passed} of ${r.totals.total} passed</div></div>
    <span class="soft num">${r.finishedAt ? ms(new Date(r.finishedAt) - new Date(r.startedAt)) : ''}</span><span class="soft num">${when(r.startedAt)}</span></li>`)}
    ${!data[0].length && html`<li class="empty">Nothing has been run yet.</li>`}</ul>`;
}
function RunResult({ id }) {
  const { data, error, reload } = useLoad(url('runs', id));
  const [problem, setProblem] = useState();
  const run = data?.[0];
  const live = run?.status === 'running';
  useEffect(() => { if (!live) return; const t = setInterval(reload, 600); return () => clearInterval(t); }, [live]);
  if (!run) return html`<${Loading} error=${error} />`;
  const again = `#/run?tests=${run.tests.map((t) => t.testId).filter(Boolean)}`;
  return html`<div class="head"><div><h1>${run.name}</h1><div class="soft num">${when(run.startedAt)} · ${run.options.browser}${run.finishedAt ? ` · ${ms(new Date(run.finishedAt) - new Date(run.startedAt))}` : ''}</div></div>
    <div class="actions"><${Status} is=${run.status} /><span class="num">${run.totals.passed} of ${run.totals.total} passed</span>
    ${live && can('runner') && html`<button onClick=${() => api('POST', `${url('runs', id)}/cancel`).then(reload, setProblem)}>Cancel run</button>`}
    ${!live && can('runner') && run.tests.some((t) => t.testId) && html`<a class="button" href=${again}>Run again</a>`}</div></div>
  <${Notice} error=${problem ?? (run.error && { message: run.error })} />
  ${run.tests.map((t, i) => html`<details class="panel result" key=${i} open=${t.status === 'failed' || t.status === 'running' || run.tests.length === 1}><summary><${Status} is=${t.status} /><b>${t.name}</b><span class="soft num">${ms(t.durationMs)}</span></summary>
    <div style=${{ padding: '6px 0' }}>${t.steps.map((s, j) => html`<div class=${`done-step ${s.status}`} key=${j}><${Status} is=${s.status} short /><div class="sentence"><span class="kw">${s.keyword}</span> <${Parts} parts=${s.parts} /></div><span class="soft num">${ms(s.durationMs)}</span>
      ${s.error && html`<div class="why">${s.error}</div>`}${s.screenshot && html`<a style=${{ gridColumn: '2 / -1' }} href=${`${url('runs', id, 'screenshots', s.screenshot)}`} target="_blank"><img loading="lazy" src=${url('runs', id, 'screenshots', s.screenshot)} alt=${`The page at step ${j + 1}`} /></a>`}</div>`)}</div></details>`)}
  ${run.variables.length > 0 && html`<h2>Variables used</h2><p class="sentence">${run.variables.map((v) => html`<${Token} type=${v.type} name=${v.name} value=${v.type === 'secret' ? '' : v.value} /> `)}</p>`}`;
}

// ---------- access ----------

function Access() {
  const { data, error, reload } = useLoad('/api/keys');
  const [draft, setDraft] = useState({ name: '', role: 'runner' });
  const [made, setMade] = useState();
  const [problem, setProblem] = useState();
  if (!data) return html`<${Loading} error=${error} />`;
  const create = async (e) => { e.preventDefault(); setProblem(); try { setMade(await api('POST', '/api/keys', draft)); setDraft({ ...draft, name: '' }); reload(); } catch (x) { setProblem(x); } };
  const revoke = async (k) => { if (!await ask({ title: `Revoke “${k.name}”?`, text: 'Anything using this key stops working.', yes: 'Revoke' })) return; try { await api('DELETE', url('keys', k.id)); setMade(); reload(); } catch (x) { setProblem(x); } };
  return html`<div class="head"><h1>Access</h1></div><${Notice} error=${problem} />
    ${made && html`<div class="notice ok" role="status"><p>Copy the key for “${made.name}” now. It is not shown again.</p><code>${made.token}</code></div>`}
    <ul class="panel rows">${data[0].map((k) => html`<li><div class="grow"><b>${k.name}</b><div class="soft">${k.role} · ${k.lastUsedAt ? `last used ${when(k.lastUsedAt)}` : 'never used'}</div></div><button onClick=${() => revoke(k)}>Revoke</button></li>`)}</ul>
    <h2>New API key</h2><form class="actions" onSubmit=${create}><input required aria-label="Key name" placeholder="Who or what will use it" value=${draft.name} onInput=${(e) => setDraft({ ...draft, name: e.target.value })} />
      <select aria-label="Role" value=${draft.role} onChange=${(e) => setDraft({ ...draft, role: e.target.value })}><option value="viewer">Viewer: read only</option><option value="runner" selected>Runner: also run tests</option><option value="editor">Editor: also change tests</option><option value="admin">Admin: also manage keys and design tokens</option></select><button class="primary">Create key</button></form>
    <h2>Connect an MCP client</h2><p class="soft">Give the client this address and an API key. Its role decides which tools it sees.</p>
    <pre>${`claude mcp add --transport http plug-and-playwright ${location.origin}/mcp --header "Authorization: Bearer <key>"`}</pre>`;
}

function SignIn({ onDone }) {
  const [local, setLocal] = useState();
  const [draft, setDraft] = useState({ username: '', password: '', key: '' });
  const [error, setError] = useState();
  useEffect(() => { api('GET', '/api/health').then((h) => setLocal(h.localLogin), () => setLocal(false)); }, []);
  if (local === undefined) return null;
  const { username, password, key } = draft;
  const submit = async (e) => { e.preventDefault(); try { onDone(await api('POST', '/api/session', local ? { username, password } : { key })); } catch (x) { setError(x); } };
  const type = (k) => (e) => setDraft({ ...draft, [k]: e.target.value });
  return html`<div class="signin"><form class="panel pad" onSubmit=${submit}><h1><span class="logo" role="img" aria-label="Plug and Playwright"></span></h1>
    <p class="soft">${local ? 'Local mode: sign in with admin / admin.' : 'Sign in with an API key. The first one was printed where the server started.'}</p><${Notice} error=${error} />
    ${local ? html`<label class="field" key="u"><span>Username</span><input name="username" autocomplete="username" required autofocus value=${username} onInput=${type('username')} /></label>
      <label class="field" key="p"><span>Password</span><input name="password" type="password" autocomplete="current-password" required value=${password} onInput=${type('password')} /></label>`
    : html`<label class="field" key="k"><span>API key</span><input name="key" type="password" autocomplete="current-password" required autofocus value=${key} onInput=${type('key')} /></label>`}
    <button class="primary">Sign in</button></form></div>`;
}

const PAGES = [
  ['tests', 'Tests', Tests, TestPage], ['suites', 'Suites', Suites, SuitePage], ['variable-sets', 'Variables', Variables, VariableSetPage], ['steps', 'Steps', Steps, StepPage],
  ['run', 'Run', RunPage], ['runs', 'Results', Runs, RunResult], ['access', 'Access', Access],
];
/** Pages under Settings, at #/settings/<page>. For admins only. */
const SETTINGS = [['design-tokens', 'Design tokens', DesignTokens, DesignTokens], ['requirements', 'Requirements', Requirements, Requirements]];
function App() {
  const [user, setUser] = useState();
  const [hash, setHash] = useState(location.hash);
  useEffect(() => {
    api('GET', '/api/session').then(setUser, () => setUser(null));
    // Each history entry is numbered, so an unfinished edit can go back to its own entry while the question is open.
    let at = location.hash;
    let entry = history.state?.entry ?? 0;
    let asking = false;
    history.replaceState({ entry }, '');
    const moved = async () => {
      if (location.hash === at) return;
      const target = history.state?.entry ?? entry + 1;
      history.replaceState({ entry: target }, '');
      if (hasUnsaved()) {
        const step = target - entry;
        history.go(-step);
        if (asking) return;
        asking = true;
        const leave = await mayLeave();
        asking = false;
        if (leave) { setUnsaved(false); history.go(step); }
        return;
      }
      at = location.hash;
      entry = target;
      setUnsaved(false);
      setHash(at);
      scrollTo(0, 0);
    };
    const out = () => { setUnsaved(false); setUser(null); };
    addEventListener('hashchange', moved);
    addEventListener('signed-out', out);
    return () => { removeEventListener('hashchange', moved); removeEventListener('signed-out', out); };
  }, []);
  if (user === undefined) return null;
  if (!user) return html`<${SignIn} onDone=${setUser} />`;
  me = user;
  const [path, search] = (hash.replace(/^#\/?/, '') || 'tests').split('?');
  const inSettings = /^settings(\/|$)/.test(path) && can('admin');
  const pages = inSettings ? SETTINGS : PAGES;
  const [kind = pages[0][0], id, version] = path.split('/').slice(inSettings ? 1 : 0);
  const page = pages.find(([k]) => k === kind);
  const [, , List, Item] = page ?? pages[0];
  const signOut = async () => { if (await mayLeave()) api('DELETE', '/api/session').finally(() => window.dispatchEvent(new Event('signed-out'))); };
  return html`<div class="shell"><nav aria-label="Main"><strong><span class="logo" role="img" aria-label="Plug and Playwright"></span></strong>${PAGES.filter(([k]) => (k !== 'access' || can('admin')) && (k !== 'run' || can('runner'))).map(([k, label]) => html`<a href=${`#/${k}`} aria-current=${!inSettings && k === kind ? 'page' : undefined}>${label}</a>`)}
    ${can('admin') && html`<h2 id="settings">Settings</h2><div class="group" role="group" aria-labelledby="settings">${SETTINGS.map(([k, label]) => html`<a href=${`#/settings/${k}`} aria-current=${inSettings && k === kind ? 'page' : undefined}>${label}</a>`)}</div>`}
    <div class="who">${user.name} (${user.role}) <button class="quiet" onClick=${signOut}>Sign out</button></div></nav>
    <main key=${hash}>${page && id && Item ? html`<${Item} id=${id === 'new' ? undefined : id} version=${version} />` : html`<${List} query=${new URLSearchParams(search)} />`}</main></div>`;
}
render(html`<${App} />`, document.getElementById('app'));
