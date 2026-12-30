// The Design tokens page: libraries and their versions, the tokens of the open version as a tree, and comparing versions.
// Every edit is checked by the server and shown on this page at once; nobody else sees it until the version is saved.
import { html, useEffect, useMemo, useRef, useState, api, url, useLoad, setUnsaved, hasUnsaved, mayLeave, ask, go, Notice, Loading } from '/ui.js';

const LIBRARIES = '/api/design-tokens/libraries';
const TYPES = ['', 'color', 'dimension', 'fontFamily', 'fontWeight', 'number', 'duration', 'cubicBezier', 'shadow', 'border', 'typography', 'gradient', 'transition', 'strokeStyle'];
const HINT = { color: '#0a5cff, teal or rgb(10 92 255)', dimension: '16px or 1rem', fontFamily: 'Inter, sans-serif', fontWeight: '600', number: '1.5' };

const date = (iso) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const count = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const isToken = (n) => !!n && typeof n === 'object' && '$value' in n;
const children = (n) => Object.keys(n).filter((k) => !k.startsWith('$'));
const nodeAt = (doc, path) => (path ? path.split('.') : []).reduce((n, k) => (n && typeof n === 'object' && Object.hasOwn(n, k) ? n[k] : undefined), doc);
const parentOf = (path) => path.split('.').slice(0, -1).join('.');
const tokensIn = (n) => children(n).reduce((sum, k) => sum + (isToken(n[k]) ? 1 : tokensIn(n[k])), 0);

/** A copy of the document with a token put at a path, or taken away when it is undefined. Empty groups go too. */
function withToken(doc, path, token) {
  const [name, ...rest] = path.split('.');
  const next = { ...doc };
  if (rest.length) {
    if (isToken(next[name])) throw new Error(`“${name}” is a token, and a token cannot hold other tokens.`);
    next[name] = withToken(Object.hasOwn(next, name) ? next[name] : {}, rest.join('.'), token);
    if (token === undefined && !children(next[name]).length) delete next[name];
  } else if (token === undefined) delete next[name];
  else next[name] = token;
  return next;
}
/** What the value field shows. Font lists read better as text; other lists and objects are JSON. */
const valueText = (v) => (typeof v === 'string' ? v : Array.isArray(v) && v.every((x) => typeof x === 'string') ? v.join(', ') : JSON.stringify(v, null, 2) ?? '');
function readValue(text, type) {
  const t = text.trim();
  if (/^[[{]/.test(t) && !/^\{[^{}":]+\}$/.test(t)) { try { return JSON.parse(t); } catch { throw new Error('This is not valid JSON.'); } }
  if (type === 'fontFamily' && !t.startsWith('{') && !/["']/.test(t)) return t.split(',').map((x) => x.trim()).filter(Boolean);
  return ['number', 'fontWeight'].includes(type) && t && Number.isFinite(Number(t)) ? Number(t) : t;
}

// ---------- colors ----------

const Swatch = ({ value }) => CSS.supports('color', value) && html`<span class="dt-swatch" style=${{ '--c': value }}></span>`;
/** The color as [red, green, blue], over a background if it is see-through. */
function pixels(color, over = '#fff') {
  const g = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d');
  for (const c of [over, color]) { g.fillStyle = c; g.fillRect(0, 0, 1, 1); }
  return [...g.getImageData(0, 0, 1, 1).data].slice(0, 3);
}
const hex = (color) => (CSS.supports('color', color) ? `#${pixels(color).map((n) => n.toString(16).padStart(2, '0')).join('')}` : '#000000');
function contrast(a, b) {
  const light = (c) => pixels(c).map((n) => n / 255).map((n) => (n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4)).reduce((sum, n, i) => sum + n * [0.2126, 0.7152, 0.0722][i], 0);
  const [x, y] = [light(a), light(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}
/** Where a color is read: the tokens it is shown on, or that are shown on it. */
const PAIRS = {
  text: ['background', 'panel', 'sunken'], 'text-soft': ['background', 'panel', 'sunken'], pass: ['panel'], fail: ['panel'], 'danger-text': ['danger'], danger: ['danger-text'],
  background: ['text', 'text-soft'], panel: ['text', 'text-soft'], sunken: ['text', 'text-soft'],
  ...Object.fromEntries(['string', 'number', 'date', 'css', 'color', 'secret'].map((t) => [`variable.${t}`, ['panel']])),
};
function Contrast({ path, valueOf }) {
  const [, theme, name] = /^color\.(light|dark)\.(.+)$/.exec(path) ?? [];
  const low = (PAIRS[name] ?? []).map((other) => ({ other: `color.${theme}.${other}`, ratio: contrast(valueOf(path), valueOf(`color.${theme}.${other}`)) })).filter((x) => x.ratio < 4.5);
  return low.length > 0 && html`<p class="notice" role="status">Hard to read together with ${low.map((x, i) => html`${i ? ' and ' : ''}<code>${x.other}</code> (${x.ratio.toFixed(1)}:1)`)}. Text needs a contrast of at least 4.5:1.</p>`;
}

// ---------- preview ----------

const root = document.documentElement;
let shown = [];
/** Puts the values on this page only. */
function showProperties(properties = {}) {
  for (const k of shown) root.style.removeProperty(k);
  shown = Object.keys(properties);
  for (const k of shown) root.style.setProperty(k, properties[k]);
}
const reloadStylesheet = () => { document.getElementById('design-tokens').href = `/design-tokens.active.css?${Date.now()}`; };

// ---------- page ----------

export function DesignTokens({ id, version }) {
  const { data, error, reload } = useLoad(LIBRARIES);
  if (!data) return html`<${Loading} error=${error} />`;
  const { site, libraries } = data[0];
  const library = libraries.find((l) => l.id === (id ?? site.library));
  if (!library) return html`<${Notice} error=${{ message: `There is no design token library “${id}”.` }} />`;
  const name = version ?? (site.library === library.id && site.version !== 'latest' ? site.version : library.latest);
  return html`<${Console} key=${`${library.id}@${name}`} site=${site} libraries=${libraries} library=${library} name=${name} reload=${reload} />`;
}
const inUse = (site, library, name) => site.library === library.id && (site.version === 'latest' ? library.latest : site.version) === name;

function Console({ site, libraries, library, name, reload }) {
  const { data, error } = useLoad(url('design-tokens', 'libraries', library.id, 'versions', name));
  const [view, setView] = useState('tokens');
  const [making, setMaking] = useState();
  const add = () => setMaking('library');
  const made = (v) => { setMaking(); go(`#/settings/design-tokens/${v.library.id}/${v.version.name}`); };
  return html`<div class="dt">
    <aside aria-label="Libraries"><h2>Libraries</h2><ul>${libraries.map((l) => html`<li key=${l.id}><a class="dt-library" href=${`#/settings/design-tokens/${l.id}/${l.latest}`} aria-current=${l.id === library.id ? 'true' : undefined}><b>${l.title}</b><span class="soft">${count(l.versions.length, 'version')}</span></a>
      ${l.id === library.id && html`<ul>${l.versions.toReversed().map((v) => html`<li key=${v.name}><a href=${`#/settings/design-tokens/${l.id}/${v.name}`} aria-current=${v.name === name ? 'page' : undefined}><span>${v.name} · ${v.title}</span>${inUse(site, l, v.name) && html`<span class="dt-badge">in use</span>`}</a></li>`)}</ul>`}</li>`)}</ul>
      <button type="button" onClick=${add}>New library</button></aside>
    <section class="dt-main">${data ? html`<${Version} site=${site} libraries=${libraries} data=${data[0]} view=${view} setView=${setView} reload=${reload} onNewVersion=${() => setMaking('version')} />` : html`<${Loading} error=${error} />`}</section>
    ${making && html`<${Create} what=${making} library=${library} from=${name} onClose=${() => setMaking()} onDone=${made} />`}</div>`;
}

function Version({ site, libraries, data, view, setView, reload, onNewVersion }) {
  const { library } = data;
  const [saved, setSaved] = useState(data); // as stored
  const [draft, setDraft] = useState({ tokens: data.tokens, items: data.items, properties: data.properties });
  const [state, setState] = useState({});
  const [preview, setPreview] = useState(true);
  const [theme, setTheme] = useState('');
  const latest = useRef(0);
  const { version } = saved;
  const used = inUse(site, library, version.name);
  const dirty = !same(draft.tokens, saved.tokens);

  useEffect(() => { setUnsaved(dirty); }, [dirty]);
  useEffect(() => { showProperties(preview ? draft.properties : {}); }, [preview, draft.properties]);
  useEffect(() => { root.style.colorScheme = theme; }, [theme]);
  useEffect(() => () => { showProperties(); root.style.colorScheme = ''; setUnsaved(false); }, []);

  /** Checks a changed document and shows it. A refused one leaves everything as it was. */
  const change = async (tokens) => {
    const turn = ++latest.current;
    const checked = await api('POST', '/api/design-tokens/preview', { tokens });
    if (turn === latest.current) { setDraft({ tokens, ...checked }); setState({}); }
  };
  const save = async () => {
    setState({ busy: true });
    try {
      const v = await api('PUT', url('design-tokens', 'libraries', library.id, 'versions', version.name), { tokens: draft.tokens });
      setSaved(v);
      setState({ ok: used ? 'Saved. Everybody sees the new look the next time they open or reload a page.' : 'Saved. The interface uses another version; choose this one under Versions to apply it.' });
      reloadStylesheet();
      reload();
    } catch (error) { setState({ error }); }
  };
  const discard = async () => { if (await mayLeave()) { latest.current++; setDraft(saved); setState({}); } };
  const tabs = [['tokens', 'Tokens'], ['versions', 'Versions'], ['compare', 'Compare']];
  return html`<div class="head"><div><h1>Design tokens</h1><p class="soft">${library.title} ${version.name} · ${version.title}${used ? ', in use by this interface' : ', not in use'}</p></div>
    <div class="actions">${dirty && html`<span class="dt-badge">Unsaved changes</span><button type="button" onClick=${discard}>Discard</button>`}
      <a class="button" href=${`${url('design-tokens', 'libraries', library.id, 'versions', version.name)}/file`} download>Export</a><button type="button" onClick=${async () => { if (!dirty || await mayLeave()) onNewVersion(); }}>New version</button>
      <button type="button" class="primary" disabled=${!dirty || state.busy} onClick=${save}>Save version</button></div></div>
    <${Notice} error=${state.error} ok=${state.ok} />
    <div class="dt-bar"><div class="dt-tabs" role="tablist">${tabs.map(([k, label]) => html`<button type="button" role="tab" aria-selected=${String(view === k)} onClick=${() => setView(k)}>${label}</button>`)}</div>
      <div class="actions"><label class="actions"><input type="checkbox" checked=${preview} onChange=${(e) => setPreview(e.target.checked)} />Preview on this page</label>
        <select aria-label="Theme to preview" value=${theme} onChange=${(e) => setTheme(e.target.value)}><option value="">System theme</option><option value="light">Light theme</option><option value="dark">Dark theme</option></select></div></div>
    ${view === 'tokens' ? html`<${Tokens} draft=${draft} saved=${saved} onChange=${change} />`
      : view === 'versions' ? html`<${Versions} site=${site} library=${libraries.find((l) => l.id === library.id) ?? library} name=${version.name} reload=${reload} />`
      : html`<${Compare} key="compare" libraries=${libraries} library=${library} version=${version} />`}`;
}

// ---------- tokens ----------

function Tokens({ draft, saved, onChange }) {
  const { tokens, items } = draft;
  const [open, setOpen] = useState(() => new Set(['color', 'color.light', 'font', 'font.size']));
  const [selected, setSelected] = useState();
  const [adding, setAdding] = useState(false);
  const [q, setQ] = useState('');
  const byPath = useMemo(() => new Map(items.map((t) => [t.path, t])), [items]);
  const find = q.trim().toLowerCase();
  const toggle = (path) => setOpen((o) => { const n = new Set(o); if (!n.delete(path)) n.add(path); return n; });
  const reveal = (path) => { setOpen((o) => new Set([...o, ...path.split('.').map((_, i, a) => a.slice(0, i).join('.')).filter(Boolean)])); setSelected(path); setAdding(false); };
  const changed = (path) => !same(nodeAt(tokens, path), nodeAt(saved.tokens, path));

  const tokenRow = (t, label) => html`<button type="button" key=${t.path} class="dt-row" aria-current=${selected === t.path && !adding ? 'true' : undefined} title=${t.path} onClick=${() => { setSelected(t.path); setAdding(false); }}>
    <span class="dt-name">${t.type === 'color' && html`<${Swatch} value=${t.value} />`}${label}${changed(t.path) && html`<span class="dt-dot" role="img" aria-label="changed"></span>`}</span><code class="soft">${t.alias ? `{${t.alias}}` : t.value}</code></button>`;
  const tree = (node, prefix) => children(node).map((k) => {
    const path = prefix ? `${prefix}.${k}` : k;
    if (isToken(node[k])) return tokenRow(byPath.get(path), k);
    return html`<div key=${path}><button type="button" class="dt-row dt-group" aria-expanded=${String(open.has(path))} onClick=${() => { toggle(path); setSelected(path); setAdding(false); }}><span class="dt-name">${k}</span><span class="soft num">${tokensIn(node[k])}</span></button>
      ${open.has(path) && html`<div class="dt-nest">${tree(node[k], path)}</div>`}</div>`;
  });
  const hits = find && items.filter((t) => `${t.path} ${t.value} ${t.type}`.toLowerCase().includes(find));
  const group = selected && (isToken(nodeAt(tokens, selected)) ? parentOf(selected) : selected);
  return html`<div class="dt-browse"><div class="panel dt-tree"><div class="dt-find"><input type="search" aria-label="Find a token" placeholder="Name, value or type" value=${q} onInput=${(e) => setQ(e.target.value)} /><button type="button" onClick=${() => setAdding(true)}>Add token</button></div>
      <div class="dt-list">${find ? hits.map((t) => tokenRow(t, t.path)) : tree(tokens, '')}${(find ? !hits.length : !items.length) && html`<p class="empty">${find ? 'No token matches.' : 'No tokens yet. The interface uses its original values for whatever is missing.'}</p>`}</div></div>
    <${Detail} key=${adding ? `+${group}` : selected} path=${adding ? undefined : selected} group=${group} adding=${adding} tokens=${tokens} byPath=${byPath} saved=${saved} onChange=${onChange} onOpen=${reveal} onGone=${() => { setSelected(); setAdding(false); }} /></div>`;
}

function Detail({ path, group, adding, tokens, byPath, saved, onChange, onOpen, onGone }) {
  const node = adding ? { $value: '' } : nodeAt(tokens, path);
  const item = byPath.get(path);
  const [form, setForm] = useState({ path: adding ? (group ? `${group}.` : '') : path, type: node?.$type ?? '', value: isToken(node) ? valueText(node.$value) : '', description: node?.$description ?? '' });
  const [error, setError] = useState();
  const timer = useRef();
  const box = useRef();
  useEffect(() => () => clearTimeout(timer.current), []);
  const stored = nodeAt(saved.tokens, path);
  // Undoing or discarding changes the token from outside; the fields follow unless they are being typed in.
  const mine = useRef(node);
  useEffect(() => {
    if (adding || !isToken(node) || same(node, mine.current)) return;
    mine.current = node;
    if (!box.current?.contains(document.activeElement) || document.activeElement.type === 'button') { setForm({ path, type: node.$type ?? '', value: valueText(node.$value), description: node.$description ?? '' }); setError(); }
  }, [node]);

  if (!node) return html`<div class="panel pad dt-detail"><p>Choose a token to change it.</p><p class="soft">Colors come in pairs: <code>color.light</code> and <code>color.dark</code> hold the same names, and the reader's system decides which is shown.</p></div>`;
  const remove = async (what) => {
    if (!isToken(node) && !await ask({ title: `Delete ${path}?`, text: `This deletes ${what} from this version once you save it.`, yes: 'Delete' })) return;
    try { await onChange(withToken(tokens, path, undefined)); onGone(); } catch (e) { setError(e); }
  };
  if (!isToken(node)) return html`<div class="panel pad dt-detail"><h2 class="mono">${path}</h2>${node.$description && html`<p>${node.$description}</p>`}<p class="soft">Group of ${count(tokensIn(node), 'token')}${node.$type ? `, type ${node.$type}` : ''}</p><${Notice} error=${error} />
    <button type="button" onClick=${() => remove(count(tokensIn(node), 'token'))}>Delete group</button></div>`;

  const type = form.type || item?.type || nearestType(tokens, form.path);
  const build = (f) => {
    const value = readValue(f.value, f.type || item?.type || nearestType(tokens, f.path));
    if (value === '' || (Array.isArray(value) && !value.length)) throw new Error('Give the token a value.');
    const { $type: _t, $description: _d, ...rest } = adding ? {} : node;
    return { ...rest, ...(f.type && { $type: f.type }), $value: value, ...(f.description.trim() && { $description: f.description.trim() }) };
  };
  /** Shows a change shortly after the last key press. */
  const edit = (patch) => {
    const next = { ...form, ...patch };
    setForm(next);
    setError();
    if (adding) return;
    clearTimeout(timer.current);
    timer.current = setTimeout(async () => { try { const token = build(next); mine.current = token; await onChange(withToken(tokens, path, token)); } catch (e) { setError(e); } }, 150);
  };
  const place = async (e) => {
    e.preventDefault();
    try {
      const target = form.path.trim();
      if (!/^[\w-]+(\.[\w-]+)*$/.test(target)) throw new Error('Use a name such as color.light.brand: letters, digits, - and _, with dots between groups.');
      if (target !== path && nodeAt(tokens, target)) throw new Error(`“${target}” already exists.`);
      const token = build(form);
      await onChange(withToken(adding ? tokens : withToken(tokens, path, undefined), target, token));
      onOpen(target);
    } catch (x) { setError(x); }
  };
  const property = item && `--${path.replace(/^color\.(light|dark)\./, 'color.').replace(/[^\w-]+/g, '-')}`;
  const valueOf = (p) => byPath.get(p)?.value ?? '';
  const color = type === 'color';
  return html`<form class="panel pad dt-detail" ref=${box} onSubmit=${place}><h2 class="mono">${adding ? 'New token' : path}</h2>
    <${Notice} error=${error && { message: error.message }} />
    ${adding && html`<label class="field"><span>Name, with dots between groups</span><input class="mono" required autofocus spellcheck="false" value=${form.path} onInput=${(e) => edit({ path: e.target.value })} /></label>`}
    <div class="field"><label for="dt-value" class="label">Value${HINT[type] ? `, such as ${HINT[type]}` : ''}</label><div class="dt-value">${color && html`<input type="color" aria-label="Pick a color" value=${hex(item?.alias && form.value === item.raw ? item.value : form.value)} onInput=${(e) => edit({ value: e.target.value })} />`}
      ${/\n/.test(form.value) ? html`<textarea id="dt-value" class="mono" rows="6" spellcheck="false" value=${form.value} onInput=${(e) => edit({ value: e.target.value })}></textarea>`
      : html`<input id="dt-value" class="mono" spellcheck="false" list="dt-tokens" value=${form.value} onInput=${(e) => edit({ value: e.target.value })} />`}</div>
      <datalist id="dt-tokens">${[...byPath.values()].filter((t) => t.path !== path && (!type || t.type === type)).map((t) => html`<option value=${`{${t.path}}`}>${t.value}</option>`)}</datalist>
      <span class="soft">To follow another token, write its name in braces: <code>${color ? '{color.light.text}' : '{radius.control}'}</code></span></div>
    ${color && !adding && !error && html`<${Contrast} path=${path} valueOf=${valueOf} />`}
    <label class="field"><span>Type</span><select value=${form.type} onChange=${(e) => edit({ type: e.target.value })}>${[...new Set([...TYPES, form.type])].map((t) => html`<option value=${t} selected=${t === form.type}>${t || (type && !form.type ? `From its group: ${type}` : 'None')}</option>`)}</select></label>
    <label class="field"><span>Description (optional)</span><input value=${form.description} onInput=${(e) => edit({ description: e.target.value })} /></label>
    ${adding ? html`<div class="actions"><button type="button" onClick=${onGone}>Cancel</button><button class="primary">Add token</button></div>` : html`
      <dl><dt>Shown as</dt><dd><code>${item.value}</code></dd><dt>In style sheets</dt><dd><code>var(${property})</code></dd>${isToken(stored) && !same(stored, node) && html`<dt>Saved value</dt><dd><code>${valueText(stored.$value)}</code></dd>`}</dl>
      <div class="actions">${isToken(stored) && !same(stored, node) && html`<button type="button" onClick=${() => { clearTimeout(timer.current); void onChange(withToken(tokens, path, stored)).catch(setError); }}>Undo change</button>`}
        <button type="button" onClick=${() => remove()}>Delete token</button></div>
      <details class="dt-rename"><summary>Rename or move</summary><div class="actions"><input class="mono" aria-label="New name" spellcheck="false" value=${form.path} onInput=${(e) => setForm({ ...form, path: e.target.value })} /><button disabled=${form.path === path}>Rename</button></div></details>`}</form>`;
}
/** The type a token gets from the groups around it. */
const nearestType = (doc, path) => { let type = ''; let node = doc; for (const k of path.split('.')) { type = node?.$type ?? type; node = node?.[k]; } return type; };

// ---------- versions ----------

function Versions({ site, library, name, reload }) {
  const [form, setForm] = useState({ title: library.title, description: library.description });
  const [state, setState] = useState({});
  const act = async (fn, ok) => { try { await fn(); setState({ ok }); await reload(); } catch (error) { setState({ error }); } };
  const use = async (version) => {
    if (hasUnsaved()) return setState({ error: { message: 'Save or discard your changes first.' } });
    await act(() => api('PUT', '/api/design-tokens/site', { library: library.id, version }), version === 'latest' ? 'The interface now follows the latest version of this library.' : `The interface now uses ${version}.`);
    reloadStylesheet();
  };
  const removeVersion = async (v) => {
    if (!await ask({ title: `Delete ${v.name} · ${v.title}?`, text: 'This cannot be undone.', yes: 'Delete' })) return;
    await act(async () => { await api('DELETE', url('design-tokens', 'libraries', library.id, 'versions', v.name)); if (v.name === name) { setUnsaved(false); go(`#/settings/design-tokens/${library.id}`); } reloadStylesheet(); }, `Deleted ${v.name}.`);
  };
  const removeLibrary = async () => {
    if (!await ask({ title: `Delete “${library.title}”?`, text: `This deletes the library and ${library.versions.length === 1 ? 'its version' : `all ${library.versions.length} versions`}. It cannot be undone.`, yes: 'Delete' })) return;
    try { await api('DELETE', url('design-tokens', 'libraries', library.id)); setUnsaved(false); go('#/settings/design-tokens'); } catch (error) { setState({ error }); }
  };
  const follows = site.library === library.id && site.version === 'latest';
  return html`<${Notice} error=${state.error} ok=${state.ok} />
    <ul class="panel rows">${library.versions.toReversed().map((v) => html`<li key=${v.name}><div class="grow"><a class="title" href=${`#/settings/design-tokens/${library.id}/${v.name}`}>${v.name} · ${v.title}</a>${inUse(site, library, v.name) && html` <span class="dt-badge">in use</span>`}
      <div class="soft">${count(v.tokenCount, 'token')} · ${{ copy: `copy of ${v.basedOn}`, import: v.basedOn ? `imported over ${v.basedOn}` : 'imported', 'built-in': 'came with the platform', new: 'edited here' }[v.source]} · saved ${date(v.modifiedAt)}${v.modifiedBy === 'system' ? '' : ` by ${v.modifiedBy}`}</div>${v.description && html`<div class="soft">${v.description}</div>`}</div>
      <button type="button" disabled=${site.library === library.id && site.version === v.name} aria-label=${`Use ${v.name}`} onClick=${() => use(v.name)}>Use</button><button type="button" aria-label=${`Delete ${v.name}`} disabled=${library.versions.length === 1} onClick=${() => removeVersion(v)}>Delete</button></li>`)}
      <li><div class="grow">Always use the latest version of this library</div><button type="button" disabled=${follows} aria-label="Use the latest" onClick=${() => use('latest')}>${follows ? 'On' : 'Use the latest'}</button></li></ul>
    <h2>Library</h2><form onSubmit=${(e) => { e.preventDefault(); void act(() => api('PUT', url('design-tokens', 'libraries', library.id), form), 'Saved the library details.'); }}>
      <label class="field"><span>Title</span><input required maxlength="200" value=${form.title} onInput=${(e) => setForm({ ...form, title: e.target.value })} /></label>
      <label class="field"><span>Description (optional)</span><input value=${form.description} onInput=${(e) => setForm({ ...form, description: e.target.value })} /></label>
      <div class="actions"><button>Save details</button><button type="button" onClick=${removeLibrary}>Delete library</button></div></form>`;
}

// ---------- comparing ----------

function Changes({ data }) {
  const [kind, setKind] = useState('all');
  const { summary, changes } = data;
  const cell = (t) => (t ? html`${t.type === 'color' && html`<${Swatch} value=${t.value} />`}<code>${t.value}</code>${t.alias && html`<div class="soft">from ${`{${t.alias}}`}</div>`}` : html`<span class="soft">none</span>`);
  if (!changes.length) return html`<p class="soft">No differences: the same tokens with the same values.</p>`;
  return html`<div class="dt-tabs" role="group" aria-label="Which changes">${['all', 'added', 'changed', 'removed'].map((k) => html`<button type="button" aria-pressed=${String(kind === k)} onClick=${() => setKind(k)}>${k === 'all' ? `All ${changes.length}` : `${summary[k]} ${k}`}</button>`)}</div>
    <div class="panel scroll"><table class="dt-changes"><thead><tr><th>Token</th><th>Before</th><th>After</th></tr></thead><tbody>${changes.filter((c) => kind === 'all' || c.kind === kind).map((c) => html`<tr key=${c.path}><td><code>${c.path}</code><div class="soft">${c.kind}${c.fields.length && !same(c.fields, ['value']) ? `: ${c.fields.join(', ')}` : ''}</div></td><td>${cell(c.before)}</td><td>${cell(c.after)}</td></tr>`)}</tbody></table></div>`;
}
function Compare({ libraries, library, version }) {
  const names = library.versions.map((v) => v.name);
  const [pair, setPair] = useState({ from: `${library.id}@${names[names.indexOf(version.name) - 1] ?? version.name}`, to: `${library.id}@${version.name}` });
  const [state, setState] = useState({});
  useEffect(() => { let on = true; api('POST', '/api/design-tokens/compare', pair).then((data) => on && setState({ data }), (error) => on && setState({ error })); return () => { on = false; }; }, [pair.from, pair.to]);
  const pick = (k, label) => html`<label class="field"><span>${label}</span><select value=${pair[k]} onChange=${(e) => setPair({ ...pair, [k]: e.target.value })}>${libraries.map((l) => html`<optgroup label=${l.title}>${l.versions.toReversed().map((v) => html`<option value=${`${l.id}@${v.name}`} selected=${pair[k] === `${l.id}@${v.name}`}>${l.title} ${v.name} · ${v.title}</option>`)}</optgroup>`)}</select></label>`;
  return html`<div class="dt-pair">${pick('from', 'Before')}<button type="button" aria-label="Swap" title="Swap" onClick=${() => setPair({ from: pair.to, to: pair.from })}>⇄</button>${pick('to', 'After')}</div><p class="soft">Compares saved versions.</p>
    <${Notice} error=${state.error} />${state.data && html`<${Changes} key=${`${pair.from} ${pair.to}`} data=${state.data} />`}`;
}

// ---------- creating ----------

function Create({ what, library, from, onClose, onDone }) {
  const isLibrary = what === 'library';
  const ref = useRef();
  const [form, setForm] = useState({ title: '', id: '', from, source: 'copy' });
  const [file, setFile] = useState();
  const [found, setFound] = useState();
  const [error, setError] = useState();
  useEffect(() => { ref.current.showModal(); }, []);
  const imports = form.source === 'import';
  const read = async (chosen, base = form.from) => {
    setError(); setFound(); setFile();
    if (!chosen) return;
    try {
      let tokens;
      try { tokens = JSON.parse(await chosen.text()); } catch { throw new Error(`${chosen.name} is not a JSON file.`); }
      const result = await api('POST', '/api/design-tokens/preview', { tokens, ...(!isLibrary && { from: `${library.id}@${base}` }) });
      setFile({ chosen, tokens }); setFound(result);
    } catch (e) { setError(e); }
  };
  const create = async (e) => {
    e.preventDefault();
    if (imports && !file) return setError(new Error('Choose a file first.'));
    const tokens = imports ? { tokens: file.tokens } : {};
    try {
      if (isLibrary) return onDone(await api('POST', LIBRARIES, { id: form.id, title: form.title, ...(imports ? tokens : { tokens: await api('GET', `${url('design-tokens', 'libraries', library.id, 'versions', from)}`).then((v) => v.tokens) }) }));
      onDone(await api('POST', url('design-tokens', 'libraries', library.id, 'versions'), { from: form.from, title: form.title, ...tokens }));
    } catch (x) { setError(x); }
  };
  const slug = (s) => s.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^[-_]+|-+$/g, '').slice(0, 64);
  const start = (value, label, note) => html`<label><input type="radio" name="source" checked=${form.source === value} onChange=${() => { setForm({ ...form, source: value }); setError(); }} /><span><b>${label}</b><br /><span class="soft">${note}</span></span></label>`;
  return html`<dialog ref=${ref} class="dt-create" aria-labelledby="dt-create-title" onClose=${onClose}><form onSubmit=${create}><h2 id="dt-create-title">${isLibrary ? 'New library' : `New version of ${library.title}`}</h2><${Notice} error=${error} />
    <label class="field"><span>Title${isLibrary ? '' : ' (optional)'}</span><input autofocus required=${isLibrary} maxlength="200" value=${form.title} onInput=${(e) => setForm({ ...form, title: e.target.value, ...(isLibrary && form.id === slug(form.title) && { id: slug(e.target.value) }) })} /></label>
    ${isLibrary ? html`<label class="field"><span>Id, used by the API. It cannot be changed later</span><input class="mono" required pattern="[a-z0-9][a-z0-9_\\-]*" title="Lower case letters, digits, - and _" value=${form.id} onInput=${(e) => setForm({ ...form, id: e.target.value })} /></label>`
    : html`<label class="field"><span>Based on</span><select value=${form.from} onChange=${(e) => { setForm({ ...form, from: e.target.value }); if (file) void read(file.chosen, e.target.value); }}>${library.versions.toReversed().map((v) => html`<option value=${v.name} selected=${v.name === form.from}>${v.name} · ${v.title}</option>`)}</select></label>`}
    <fieldset class="dt-start"><legend class="label">Start with</legend>${start('copy', 'A copy', isLibrary ? `The tokens of ${library.title} ${from}` : 'The tokens of the version above')}${start('import', 'A file', 'A design tokens file in the DTCG format (.tokens.json)')}</fieldset>
    ${imports && html`<label class="field"><span>File</span><input type="file" accept=".json,application/json" onChange=${(e) => read(e.target.files[0])} /></label>${found && (found.changes ? html`<h3>What changes from ${form.from}</h3><${Changes} data=${found} />` : html`<p class="soft">${count(found.items.length, 'token')} found.</p>`)}`}
    <div class="actions"><button type="button" onClick=${() => ref.current.close()}>Cancel</button><button class="primary" disabled=${imports && !found}>${isLibrary ? 'Create library' : 'Create version'}</button></div></form></dialog>`;
}
