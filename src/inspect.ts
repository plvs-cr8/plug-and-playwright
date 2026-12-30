import type { FrameLocator, Page } from 'playwright';

export type Found = {
  /** What it is to a person or a screen reader: button, link, textbox, heading, text … */
  role: string;
  name: string;
  css: string;
  /** strong: a test id, id, name or label. fair: a class, link or tag that is unique today. weak: a position, which breaks when the layout changes. */
  reliability: 'strong' | 'fair' | 'weak';
  value?: string;
  options?: string[];
  state?: string[];
};
export type PageView = {
  controls: Found[]; content: Found[]; lists: { css: string; count: number }[]; frames: { css: string; url: string }[]; more?: string;
};
type Wanted = { query: string[]; hidden: boolean; limit: number };

/** Describes what is on the page, or in the frame, with a selector for each thing that matches it and nothing else. */
export const readPage = (root: Page | FrameLocator, wanted: Wanted, timeout: number): Promise<PageView> => root.locator(':root').evaluate(lookAround, wanted, { timeout });

// Runs inside the page, so it cannot use anything from outside its own body.
function lookAround(html: Element, { query, hidden, limit }: Wanted): PageView {
  const doc = html.ownerDocument;
  // Playwright's CSS reaches into open shadow roots, so counting has to as well.
  const roots: (Document | ShadowRoot)[] = [doc];
  for (let i = 0; i < roots.length; i++) for (const e of roots[i].querySelectorAll('*')) if (e.shadowRoot) roots.push(e.shadowRoot);
  const all = (css: string): Element[] => { try { return roots.flatMap((r) => [...r.querySelectorAll(css)]); } catch { return []; } };
  const only = (css: string, e: Element) => { const m = all(css); return m.length === 1 && m[0] === e; };

  const clip = (s: string | null | undefined, n = 120) => { const t = (s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n)}…` : t; };
  const quote = (s: string) => `"${s.replace(/["\\]/g, '\\$&').replace(/\n/g, '\\a ')}"`;
  const tag = (e: Element) => e.localName;
  // Ids and classes made by a tool change from build to build or from visit to visit.
  const generated = (s: string) => /\d{4,}|^[:«]|:r\w*:|[0-9a-f]{8,}|^(css|sc|jss|svelte|emotion|radix|headlessui|react-aria|mui)-|__\w{5,}$|_[a-zA-Z0-9]{5}$/.test(s);

  const strong = (e: Element): string | undefined => {
    const tries: string[] = [];
    for (const a of ['data-testid', 'data-test-id', 'data-test', 'data-cy', 'data-qa']) { const v = e.getAttribute(a); if (v) tries.push(`[${a}=${quote(v)}]`); }
    if (e.id && !generated(e.id)) tries.push(`#${CSS.escape(e.id)}`);
    const name = e.getAttribute('name');
    if (name && !generated(name)) {
      tries.push(`${tag(e)}[name=${quote(name)}]`);
      const value = e.getAttribute('value');
      if (value && /^(radio|checkbox|submit)$/.test((e as HTMLInputElement).type)) tries.push(`${tag(e)}[name=${quote(name)}][value=${quote(value)}]`);
    }
    const label = e.getAttribute('aria-label');
    if (label) tries.push(`${tag(e)}[aria-label=${quote(label)}]`);
    return tries.find((css) => only(css, e));
  };
  const fair = (e: Element): string | undefined => {
    const tries: string[] = [];
    for (const a of ['placeholder', 'href', 'alt', 'title', 'role']) { const v = e.getAttribute(a); if (v && v.length < 100) tries.push(`${tag(e)}[${a}=${quote(v)}]`); }
    if ((e as HTMLInputElement).type === 'submit') tries.push(`${tag(e)}[type="submit"]`);
    const classes = [...e.classList].filter((c) => !generated(c));
    tries.push(...classes.map((c) => `${tag(e)}.${CSS.escape(c)}`));
    if (classes.length > 1 && classes.length < 5) tries.push(`${tag(e)}${classes.map((c) => `.${CSS.escape(c)}`).join('')}`);
    tries.push(tag(e));
    return tries.find((css) => only(css, e));
  };
  const position = (e: Element) => {
    const parent = e.parentElement ?? e.parentNode;
    const same = parent ? [...(parent as ParentNode).children].filter((x) => x.localName === e.localName) : [];
    return same.length > 1 ? `${tag(e)}:nth-of-type(${same.indexOf(e) + 1})` : tag(e);
  };
  const locate = (e: Element): { css: string; reliability: Found['reliability'] } => {
    const s = strong(e);
    if (s) return { css: s, reliability: 'strong' };
    const f = fair(e);
    if (f) return { css: f, reliability: 'fair' };
    // Playwright treats a component's host as the parent of what is in its shadow root, so the path can go through it.
    const above = (x: Element): Element | null => x.parentElement ?? (x.getRootNode() as ShadowRoot).host ?? null;
    // Start from the nearest named ancestor, so that changes elsewhere on the page do not matter.
    const path = (stop: (up: Element, css: string) => string | undefined) => {
      let css = position(e);
      for (let up = above(e); up; up = above(up)) {
        const done = stop(up, css);
        if (done) return done;
        css = `${position(up)} > ${css}`;
      }
      return undefined;
    };
    const css = path((up, rest) => { const named = strong(up); return named && `${named} > ${rest}`; })
      ?? path((_, rest) => (only(rest, e) ? rest : undefined))
      ?? path((up, rest) => (above(up) ? undefined : `${position(up)} > ${rest}`))!;
    return { css, reliability: 'weak' };
  };

  const visible = (e: Element) => {
    const box = e.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && getComputedStyle(e).visibility === 'visible';
  };
  const text = (e: Element) => (e as HTMLElement).innerText ?? e.textContent;
  const nameOf = (e: Element): string => {
    const by = e.getAttribute('aria-labelledby')?.split(/\s+/).map((i) => clip((e.getRootNode() as Document).getElementById(i)?.textContent)).filter(Boolean).join(' ');
    // A label often wraps its field; the field's own options and text are not part of the name.
    const label = [...((e as HTMLInputElement).labels ?? [])].map((l) => {
      const copy = l.cloneNode(true) as Element;
      copy.querySelectorAll('input, select, textarea, button').forEach((x) => x.remove());
      return clip(copy.textContent);
    }).filter(Boolean).join(' ');
    const input = e as HTMLInputElement;
    const own = e.matches('input, select, textarea') ? (/^(submit|button|reset)$/.test(input.type) ? input.value : '') : text(e) || e.querySelector('img[alt]')?.getAttribute('alt');
    return clip(by || e.getAttribute('aria-label') || label || own || e.getAttribute('alt') || e.getAttribute('title') || e.getAttribute('placeholder'));
  };
  const roleOf = (e: Element): string => {
    const given = e.getAttribute('role');
    if (given) return given;
    const t = tag(e);
    if (t === 'a') return 'link';
    if (t === 'select') return 'dropdown';
    if (t === 'textarea' || (e as HTMLElement).isContentEditable) return 'textbox';
    if (t === 'input') {
      const type = (e as HTMLInputElement).type;
      return /^(submit|button|reset|image)$/.test(type) ? 'button' : /^(checkbox|radio|file|date|number|range|color|password)$/.test(type) ? type : 'textbox';
    }
    if (/^h[1-6]$/.test(t)) return 'heading';
    return t === 'button' || t === 'summary' ? 'button' : t === 'img' ? 'image' : 'text';
  };

  const CONTROLS = 'a[href], button, input:not([type=hidden]), select, textarea, summary, [contenteditable=""], [contenteditable=true], [onclick], '
    + '[role=button], [role=link], [role=checkbox], [role=radio], [role=switch], [role=tab], [role=menuitem], [role=option], [role=combobox], [role=textbox], [role=slider]';
  /** Checked before looking for a selector, which is the slow part. */
  const matches = (e: Element) => {
    if (!query.length) return true;
    const attributes = [...e.attributes].filter((a) => a.name !== 'value' && a.name !== 'style').map((a) => `${a.name}=${a.value}`).join(' ');
    const t = `${roleOf(e)} ${tag(e)} ${nameOf(e) || clip(e.textContent)} ${attributes}`.toLowerCase();
    return query.every((w) => t.includes(w));
  };
  const describe = (e: Element): Found | undefined => {
    const seen = visible(e);
    if ((!seen && !hidden) || !matches(e)) return undefined;
    const f = e as HTMLInputElement;
    const role = roleOf(e);
    const found: Found = { role, name: seen ? nameOf(e) : nameOf(e) || clip(e.textContent), ...locate(e) };
    // What someone typed into a password field is never read.
    if (e instanceof HTMLSelectElement) { found.value = clip(e.selectedOptions[0]?.label); found.options = [...e.options].slice(0, 30).map((o) => clip(o.label, 60)); }
    else if (e.matches('input, textarea') && !/^(password|checkbox|radio|submit|button|reset|file|image)$/.test(f.type) && f.value) found.value = clip(f.value);
    const state = [!seen && 'hidden', e.matches(':disabled, [aria-disabled=true]') && 'disabled', (f.checked === true || e.getAttribute('aria-checked') === 'true') && 'ticked', e.getAttribute('aria-expanded') === 'true' && 'expanded', f.required === true && 'required', f.readOnly === true && 'read only'].filter((s) => typeof s === 'string');
    if (state.length) found.state = state;
    return found;
  };
  const collect = (elements: Element[], max: number) => {
    const out: Found[] = [];
    let left = 0;
    for (const e of elements) {
      if (out.length >= max) { if ((hidden || visible(e)) && matches(e)) left++; continue; }
      const f = describe(e);
      if (f) out.push(f);
    }
    return { out, left };
  };

  const controls = all(CONTROLS);
  const isControl = new Set(controls);
  const inControl = (e: Element) => { for (let p: Element | null = e; p; p = p.parentElement) if (isControl.has(p)) return true; return false; };
  const ownText = (e: Element) => [...e.childNodes].some((n) => n.nodeType === 3 && n.nodeValue!.trim());
  // Text that a test could check: anything with words of its own, and anything marked with an id even if it is empty for now.
  const content = [...doc.querySelectorAll('body *'), ...roots.slice(1).flatMap((r) => [...r.querySelectorAll('*')])].filter((e) => !/^(script|style|noscript|template|option|label|iframe|br)$/.test(tag(e)) && !inControl(e) && !(e instanceof SVGElement)
    && (ownText(e) || (tag(e) === 'img' && e.getAttribute('alt')) || (hidden && !visible(e) && strong(e))));

  const c = collect(controls, limit);
  const t = collect(content, limit);
  const lists = all('ul, ol, tbody, [role=list], [role=listbox], [role=grid]').filter((e) => visible(e) && e.children.length > 1).slice(0, 30)
    .map((e) => ({ css: `${locate(e).css} > ${tag(e.children[0])}`, count: [...e.children].filter((x) => x.localName === e.children[0].localName).length }));
  const frames = all('iframe').filter(visible).map((e) => ({ css: locate(e).css, url: (e as HTMLIFrameElement).src }));
  const left = c.left + t.left;
  return { controls: c.out, content: t.out, lists, frames, ...(left && { more: `${left} more not shown. Use query to narrow it down.` }) };
}
