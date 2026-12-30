// The Requirements page: docs/requirements.json as cards that can be searched. docs/requirements.html shows the same file.
import { html, useEffect, useMemo, useState, useLoad, Loading } from '/ui.js';

const TYPED = /^(string|number|date|css|color|secret):(.+)$/;
/** In a detail, `text` is code, and `type:text` is code in that variable type's color. */
const partsOf = (detail) => detail.split('`').map((t, i) => {
  const typed = i % 2 && TYPED.exec(t);
  return { code: i % 2 === 1, type: typed ? typed[1] : '', text: typed ? typed[2] : t };
});

export function Requirements({ id }) {
  const { data, error } = useLoad('/api/requirements');
  return data ? html`<${List} categories=${data[0].categories} id=${id} />` : html`<${Loading} error=${error} />`;
}

function List({ categories, id }) {
  const [q, setQ] = useState('');
  const [only, setOnly] = useState('');
  const items = useMemo(() => categories.flatMap((c) => c.requirements.map((r) => {
    const parts = partsOf(r.detail);
    return { ...r, category: c.name, parts, text: `${r.id} ${c.name} ${r.title} ${parts.map((p) => p.text).join('')}`.toLowerCase() };
  })), [categories]);
  useEffect(() => { if (id) document.getElementById(id)?.scrollIntoView({ block: 'center' }); }, []);
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const found = items.filter((r) => words.every((w) => r.text.includes(w)));
  const shown = found.filter((r) => !only || r.category === only);
  const any = words.length && new RegExp(`(${words.toSorted((a, b) => b.length - a.length).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi');
  const lit = (text) => (any ? text.split(any).map((t, i) => (i % 2 ? html`<mark>${t}</mark>` : t)) : text);
  const filter = (name) => html`<button type="button" aria-pressed=${String(only === name)} onClick=${() => setOnly(name)}>${name || 'All'} <span class="soft num">${found.filter((r) => !name || r.category === name).length}</span></button>`;
  return html`<div class="head"><div><h1>Requirements</h1><p class="soft num" role="status">${shown.length === items.length ? `${items.length} requirements` : `${shown.length} of ${items.length} requirements`}</p></div>
      <div class="actions"><input type="search" aria-label="Search requirements" placeholder="Search by word or ID" value=${q} onInput=${(e) => setQ(e.target.value)} /></div></div>
    <div class="dt-tabs" role="group" aria-label="Category">${['', ...categories.map((c) => c.name)].map(filter)}</div>
    ${categories.map((c) => [c.name, shown.filter((r) => r.category === c.name)]).filter(([, list]) => list.length).map(([name, list]) => html`<section key=${name}><h2>${lit(name)}</h2><ul class="req-cards">${list.map((r) => html`<li key=${r.id} id=${r.id} class="panel" aria-current=${r.id === id ? 'true' : undefined}>
      <a class="mono soft" href=${`#/settings/requirements/${r.id}`} aria-label=${`Link to ${r.id}`}>${lit(r.id)}</a><h3>${lit(r.title)}</h3>
      <p class="soft">${r.parts.map((p) => (p.code ? html`<code class=${p.type && `t-${p.type}`}>${lit(p.text)}</code>` : lit(p.text)))}</p></li>`)}</ul></section>`)}
    ${!shown.length && html`<div class="panel empty req-none"><p>No requirement${only && ` in ${only}`} matches “${q.trim()}”.</p>${only && found.length ? html`<button type="button" onClick=${() => setOnly('')}>Search all categories</button>` : html`<button type="button" onClick=${() => setQ('')}>Clear search</button>`}</div>`}`;
}
