import { html, useState, useRef, useEffect, KEYWORDS, Phrase, pieces, TypeSelect, Value, ValueInput } from '/ui.js';

const isRef = (v) => v && 'nameRef' in v;
const filled = (v) => v && (isRef(v) ? v.nameRef : v.value !== '' || v.type === 'string');

function StepPicker({ defs, onPick, onClose }) {
  const [q, setQ] = useState('');
  const ref = useRef();
  useEffect(() => { ref.current.showModal(); }, []);
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const found = defs.filter((s) => words.every((w) => `${s.keyword} ${s.template} ${s.category} ${s.description} ${s.key}`.toLowerCase().includes(w)));
  const groups = [...new Set(found.map((s) => s.category))];
  return html`<dialog ref=${ref} onClose=${onClose} aria-label="Add a step" onClick=${(e) => e.target === ref.current && ref.current.close()}>
    <div class="top"><input autofocus type="search" aria-label="Search steps" placeholder="Search steps, e.g. click, wait, color" value=${q} onInput=${(e) => setQ(e.target.value)}
      onKeyDown=${(e) => { if (e.key === 'Enter' && found.length) { e.preventDefault(); onPick(found[0]); } }} /><button type="button" onClick=${() => ref.current.close()}>Close</button></div>
    <div class="list">${groups.map((g) => html`<h3>${g}</h3>${found.filter((s) => s.category === g).map((s) => html`<button type="button" class="pick" onClick=${() => onPick(s)}><span class="kw">${s.keyword}</span> <${Phrase} def=${s} /><div class="soft">${s.description}</div></button>`)}`)}
      ${!found.length && html`<div class="empty">No step matches “${q}”.</div>`}</div></dialog>`;
}

function ParamEditor({ param, value, onChange, names }) {
  const onlyRef = param.types.length === 1 && param.types[0] === 'secret';
  const ref = onlyRef || isRef(value);
  const list = `names-${param.types.join('-')}`;
  const plain = param.types.filter((t) => t !== 'secret');
  return html`<div class="param"><div><b>${param.name}</b><div class="soft">${param.types.join(' or ')}</div></div><div class="ctl">
    <select aria-label=${`Where ${param.name} comes from`} value=${ref ? 'ref' : 'value'} disabled=${onlyRef}
      onChange=${(e) => onChange(e.target.value === 'ref' ? { param: param.name, nameRef: '' } : { param: param.name, type: plain[0], value: '' })}>
      <option value="value" selected=${!ref}>Fixed value</option><option value="ref" selected=${ref}>Variable</option></select>
    ${ref ? html`<input class="mono" list=${list} aria-label=${`Variable for ${param.name}`} placeholder="Variable name" value=${value?.nameRef ?? ''} spellcheck="false"
        onInput=${(e) => onChange({ param: param.name, nameRef: e.target.value.replace(/^#/, '').trim() })} />
      <datalist id=${list}>${names.filter((n) => n.types.every((t) => param.types.includes(t))).map((n) => html`<option value=${n.name}>${n.from}</option>`)}</datalist>`
    : html`${plain.length > 1 && html`<${TypeSelect} types=${plain} value=${value.type} onChange=${(type) => onChange({ ...value, type })} />`}
      <${ValueInput} type=${value.type} value=${value.value} label=${param.name} onChange=${(v) => onChange({ ...value, value: v })} />`}</div></div>`;
}

/** Edits a list of steps. `names` are the variables offered; `issues` come from the last save. */
export function StepsEditor({ steps, onChange, defs, names, issues = [] }) {
  const [open, setOpen] = useState(-1);
  const [picking, setPicking] = useState(false);
  const captured = steps.filter((s) => defs.find((d) => d.id === s.stepId)?.key === 'remember')
    .map((s) => s.variables.find((v) => v.param === 'name')?.value).filter(Boolean).map((name) => ({ name, types: ['string'], from: 'remembered' }));
  const all = [...names, ...captured];
  const put = (i, s) => onChange(steps.map((x, j) => (j === i ? s : x)));
  const move = (i, d) => { const c = [...steps]; const [s] = c.splice(i, 1); c.splice(i + d, 0, s); onChange(c); setOpen(-1); };
  const pick = (def) => {
    const variables = def.params.map((p) => (p.types[0] === 'secret' ? { param: p.name, nameRef: '' } : { param: p.name, type: p.types[0], value: '' }));
    onChange([...steps, { stepId: def.id, variables }]);
    setOpen(steps.length);
    setPicking(false);
  };
  return html`<div class="panel">${steps.map((s, i) => {
    const def = defs.find((d) => d.id === s.stepId);
    if (!def) return html`<div class="step"><span class="n">${i + 1}</span><span class="issue">This step no longer exists</span></div>`;
    const val = (p) => s.variables.find((v) => v.param === p.name) ?? (p.types[0] === 'secret' ? { param: p.name, nameRef: '' } : { param: p.name, type: p.types[0], value: '' });
    const set = (v) => put(i, { ...s, variables: def.params.map((p) => (p.name === v.param ? v : val(p))) });
    return html`<div class="step" key=${i}><span class="n num">${i + 1}</span>
      <select class="kw" aria-label=${`Keyword of step ${i + 1}`} value=${s.keyword ?? def.keyword} onChange=${(e) => put(i, { ...s, keyword: e.target.value })}>${KEYWORDS.map((k) => html`<option value=${k} selected=${k === (s.keyword ?? def.keyword)}>${k}</option>`)}</select>
      <div class="sentence">${pieces(def).map((p) => {
        if (!p.param) return p.text;
        const v = val(p.param);
        const type = isRef(v) ? all.find((n) => n.name === v.nameRef)?.types[0] ?? p.param.types[0] : v.type;
        return html`<button type="button" class=${`tok t-${type} ${isRef(v) ? 'ref' : ''} ${filled(v) ? '' : 'missing'}`} aria-expanded=${open === i} onClick=${() => setOpen(open === i ? -1 : i)}>
          ${filled(v) ? html`<${Value} type=${type} value=${isRef(v) ? '' : v.value === '' ? `${p.param.name} (empty)` : v.value} name=${isRef(v) ? v.nameRef : undefined} />` : p.param.name}</button>`;
      })}</div>
      <div class="tools"><button type="button" class="quiet" aria-label=${`Move step ${i + 1} up`} disabled=${!i} onClick=${() => move(i, -1)}>↑</button><button type="button" class="quiet" aria-label=${`Move step ${i + 1} down`} disabled=${i === steps.length - 1} onClick=${() => move(i, 1)}>↓</button>
        <button type="button" class="quiet" aria-label=${`Remove step ${i + 1}`} onClick=${() => { onChange(steps.filter((_, j) => j !== i)); setOpen(-1); }}>✕</button></div>
      ${open === i && def.params.length > 0 && html`<div class="edit">${def.params.map((p) => html`<${ParamEditor} key=${p.name} param=${p} value=${val(p)} names=${all} onChange=${set} />`)}</div>`}
      ${issues.filter((x) => x.step === i + 1).map((x) => html`<div class="issue">${x.message}</div>`)}</div>`;
  })}
  ${!steps.length && html`<div class="empty">No steps yet. Most tests begin with “Given I navigate to”.</div>`}
  <div class="add"><button type="button" onClick=${() => setPicking(true)}>Add step</button></div>
  ${picking && html`<${StepPicker} defs=${defs} onPick=${pick} onClose=${() => setPicking(false)} />`}</div>`;
}

export const namesOf = (sets) => {
  const by = new Map();
  for (const s of sets) for (const v of s.variables) {
    const n = by.get(v.name) ?? { name: v.name, types: [], from: '' };
    if (!n.types.includes(v.type)) n.types.push(v.type);
    n.from = n.from ? `${n.from}, ${s.name}` : s.name;
    by.set(v.name, n);
  }
  return [...by.values()];
};
