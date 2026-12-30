import { html, render, useRef, useEffect, useState, useCallback } from '/vendor/preact.js';
export * from '/vendor/preact.js';

export const TYPES = ['string', 'number', 'date', 'css', 'color', 'secret'];
export const KEYWORDS = ['Given', 'When', 'Then', 'And', 'But'];

/** Words to look for. Any keyword goes with any step, so one at the start is ignored. */
export const searchWords = (q) => q.toLowerCase().replace(new RegExp(`^\\s*(${KEYWORDS.join('|')})\\s+`, 'i'), '').split(/\s+/).filter(Boolean);

export class ApiError extends Error {
  constructor(status, error) { super(error?.message ?? `Request failed (${status})`); this.status = status; this.details = error?.details; }
}
export async function api(method, path, body) {
  let r;
  try {
    r = await fetch(path, { method, headers: body === undefined ? {} : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch { throw new ApiError(0, { message: 'The server cannot be reached. Is it running?' }); }
  if (r.status === 204) return undefined;
  const data = await r.json().catch(() => undefined);
  if (!r.ok) {
    if (r.status === 401 && path !== '/api/session') window.dispatchEvent(new Event('signed-out'));
    throw new ApiError(r.status, data?.error);
  }
  return data;
}
export const url = (...parts) => `/api/${parts.map(encodeURIComponent).join('/')}`;

/** Loads several addresses at once. */
export function useLoad(...paths) {
  const [state, set] = useState({});
  const reload = useCallback(async () => {
    try { set({ data: await Promise.all(paths.map((p) => api('GET', p))) }); } catch (error) { set({ error }); }
  }, [paths.join()]);
  useEffect(() => { reload(); }, [reload]);
  return { ...state, reload };
}

// ---------- questions ----------
function Question({ title, text, yes, no, onAnswer }) {
  const ref = useRef();
  useEffect(() => { ref.current.showModal(); }, []);
  // Escape and a click outside both close the dialog without a value, which means no.
  return html`<dialog ref=${ref} class="ask" role="alertdialog" aria-labelledby="ask-title" aria-describedby="ask-text"
    onClose=${() => onAnswer(ref.current.returnValue === 'yes')} onClick=${(e) => e.target === ref.current && ref.current.close()}>
    <div class="body"><h2 id="ask-title">${title}</h2><p id="ask-text">${text}</p>
    <div class="actions"><button type="button" autofocus onClick=${() => ref.current.close()}>${no}</button><button type="button" class="danger" onClick=${() => ref.current.close('yes')}>${yes}</button></div></div></dialog>`;
}
/** Shows a yes or no question over the page. */
export const ask = ({ no = 'Cancel', ...question }) => new Promise((resolve) => {
  const box = document.body.appendChild(document.createElement('div'));
  render(html`<${Question} no=${no} ...${question} onAnswer=${(answer) => { render(null, box); box.remove(); resolve(answer); }} />`, box);
});

// ---------- unsaved changes ----------
let unsaved = false;
export const setUnsaved = (v) => { unsaved = v; };
export const hasUnsaved = () => unsaved;
/** Asks about unsaved changes, if there are any. Resolves to true when it is fine to go. */
export const mayLeave = async () => !unsaved || ask({ title: 'Leave without saving?', text: 'Your changes on this page will be lost.', yes: 'Leave without saving', no: 'Keep editing' });
// Closing the tab or reloading: browsers only allow their own message here.
addEventListener('beforeunload', (e) => { if (unsaved) e.preventDefault(); });
export const go = (hash) => { location.hash = hash; };

export const Notice = ({ error, ok }) => (error || ok) && html`<div class=${`notice ${ok ? 'ok' : ''}`} role=${ok ? 'status' : 'alert'}>${error?.message ?? ok}
  ${Array.isArray(error?.details) && error.details.length > 1 && html`<ul>${error.details.slice(0, 12).map((d) => html`<li>${d.test ? `${d.test}${d.step ? `, step ${d.step}` : ''}: ` : ''}${d.message}</li>`)}</ul>`}</div>`;
export const Loading = ({ error }) => (error ? html`<${Notice} error=${error} />` : html`<p class="soft">Loading…</p>`);

const MARK = { passed: '✓', failed: '✕', error: '!', skipped: '–', pending: '○', cancelled: '■', interrupted: '■' };
const WORD = { passed: 'Passed', failed: 'Failed', error: 'Could not run', skipped: 'Skipped', pending: 'Waiting', cancelled: 'Cancelled', interrupted: 'Interrupted', running: 'Running' };
export const Status = ({ is, short }) => html`<span class=${`status ${is}`} title=${WORD[is]}>${is === 'running' ? html`<i></i>` : html`<span aria-hidden="true">${MARK[is]}</span>`}${short ? html`<span hidden>${WORD[is]}</span>` : WORD[is]}</span>`;
export const ms = (n) => (n === undefined ? '' : n < 1000 ? `${n} ms` : `${(n / 1000).toFixed(1)} s`);

// ---------- typed values ----------

const CSS_PARTS = [
  ['interp', /^\{\{[^}]*\}\}/], ['s-attr', /^\[[^\]]*\]/], ['s-id', /^#[\w-]+/], ['s-class', /^\.[\w-]+/], ['s-pseudo', /^::?[\w-]+(\([^)]*\))?/],
  ['s-op', /^\s*[>+~,]\s*|^\s+/], ['s-tag', /^[a-zA-Z][\w-]*|^\*/],
];
function cssParts(text) {
  const out = [];
  while (text) {
    let cls = '', hit = text[0];
    for (const [c, re] of CSS_PARTS) { const m = re.exec(text); if (m) { cls = c; hit = m[0]; break; } }
    out.push(html`<span class=${cls}>${hit}</span>`);
    text = text.slice(hit.length);
  }
  return out;
}
const interpolated = (s) => s.split(/(\{\{[^}]*\}\})/).map((p) => (p.startsWith('{{') ? html`<span class="interp">${p}</span>` : p));
const LABEL = { string: 'str', number: 'num', date: 'date', css: 'css', color: 'color', secret: 'secret' };

export function Value({ type, value, name }) {
  const v = String(value ?? '');
  return html`<small title=${type}>${LABEL[type]}</small>${name && html`{{${name}}}${v && type !== 'secret' && ' = '}`}${type === 'css' ? cssParts(v)
    : type === 'color' ? html`${v && html`<span class="swatch" style=${{ background: v }}></span>`}${v}` : type === 'secret' ? (name ? '' : v || '••••••') : interpolated(v)}`;
}
export const Token = (p) => html`<span class=${`tok t-${p.type} ${p.name ? 'ref' : ''}`}><${Value} ...${p} /></span>`;

/** Phrase with its parameters: <name> tokens colored by the type they take. */
export function Phrase({ def }) {
  return html`${pieces(def).map((p) => (p.param ? html`<span class=${`tok t-${p.param.types[0]}`}><small>${p.param.types.map((t) => LABEL[t]).join('|')}</small>${p.param.name}</span>` : p.text))}`;
}
/** Splits a phrase; quotes around a value are dropped because the token already sets it apart. */
export function pieces(def) {
  return def.template.split(/("?<\w+(?::[a-z|]+)?>"?)/).filter(Boolean).map((s) => {
    const m = /^"?<(\w+)/.exec(s);
    return m ? { param: def.params.find((p) => p.name === m[1]) } : { text: s };
  });
}
/** Finished steps carry their own parts. */
export const Parts = ({ parts }) => parts.map((p, i) => (p.param !== undefined
  ? html`<${Token} type=${p.type} value=${p.value || p.param} name=${p.ref} />`
  : p.text.replace(/^"/, i ? '' : '"').replace(/"$/, i < parts.length - 1 ? '' : '"')));

export function TypeSelect({ value, types = TYPES, onChange, label = 'Type' }) {
  return html`<select class=${`type t-${value}`} aria-label=${label} value=${value} onChange=${(e) => onChange(e.target.value)}>${types.map((t) => html`<option value=${t} selected=${t === value}>${t}</option>`)}</select>`;
}
const HINT = { string: 'Text, may include {{NAME}}', number: '42', date: '2026-01-31 or today+7d', css: '.class, #id, [name=q]', color: '#0b6e4f, rgb(…), teal' };
const toHex = (v) => {
  if (/^#[0-9a-f]{6}$/i.test(v)) return v;
  if (!CSS.supports('color', v)) return '#000000';
  const g = document.createElement('canvas').getContext('2d');
  g.fillStyle = v;
  return /^#[0-9a-f]{6}$/i.test(g.fillStyle) ? g.fillStyle : '#000000';
};
export function ValueInput({ type, value, onChange, label = 'Value' }) {
  const v = String(value ?? '');
  return html`${type === 'color' && html`<input type="color" aria-label="Pick a color" value=${toHex(v)} onInput=${(e) => onChange(e.target.value)} />`}
    <input class=${`typed t-${type}`} aria-label=${label} value=${v} placeholder=${HINT[type]} spellcheck="false" onInput=${(e) => onChange(e.target.value)} />
    ${type === 'date' && html`<input type="date" aria-label="Pick a date" value=${/^\d{4}-\d\d-\d\d$/.test(v) ? v : ''} onChange=${(e) => e.target.value && onChange(e.target.value)} />`}`;
}
