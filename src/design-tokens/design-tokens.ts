import { AppError } from '../types.ts';

/**
 * Design tokens in the W3C Design Tokens Community Group (DTCG) format.
 *
 * A token is an object with "$value"; any other object is a group. "$type" is inherited from the enclosing groups.
 * A value "{color.light.text}" is an alias of another token. Keys starting with "$" are never tokens or groups.
 */
export type TokenDocument = Record<string, unknown>;
export type DesignToken = {
  /** "color.light.text" */
  path: string;
  /** The type, own or inherited; '' when there is none. */
  type: string;
  /** The value as CSS: aliases resolved, composites formatted. */
  value: string;
  /** "$value" as written; JSON unless it is text or a number. */
  raw: string;
  alias?: string;
  description: string;
};
export type TokenChange = { path: string; kind: 'added' | 'removed' | 'changed'; fields: string[]; before?: DesignToken; after?: DesignToken };
export type TokenMap = Map<string, DesignToken>;

type Raw = { path: string; type?: string; value: unknown; description: string };
type Obj = Record<string, unknown>;
const MAX_DEPTH = 32;

const isObject = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown) => (typeof v === 'string' ? v : undefined);
const fail = (message: string): never => { throw new AppError(422, message); };

/** The tokens of a document, in its order. Refuses documents that are not valid tokens. */
export function flatten(document: TokenDocument): TokenMap {
  const raw = new Map<string, Raw>();
  collect(document, '', undefined, raw, 0);
  return new Map([...raw.values()].map((t) => {
    const alias = aliasOf(t.value);
    const type = t.type ?? (alias && typeOf(alias, raw, new Set())) ?? '';
    const value = format(resolve(t.value, raw, [t.path], 0), type);
    return [t.path, { path: t.path, type, value, raw: rawText(t.value), ...(alias && { alias }), description: t.description }];
  }));
}

/** How tokens changed: added and changed in the new order, then removed. */
export function diff(from: TokenMap, to: TokenMap): TokenChange[] {
  const out: TokenChange[] = [];
  for (const after of to.values()) {
    const before = from.get(after.path);
    if (!before) { out.push({ path: after.path, kind: 'added', fields: [], after }); continue; }
    const fields = [
      ...(before.raw !== after.raw || before.value !== after.value ? ['value'] : []),
      ...(before.type !== after.type ? ['type'] : []),
      ...(before.description !== after.description ? ['description'] : []),
    ];
    if (fields.length) out.push({ path: after.path, kind: 'changed', fields, before, after });
  }
  for (const before of from.values()) if (!to.has(before.path)) out.push({ path: before.path, kind: 'removed', fields: [], before });
  return out;
}

// ---------- parsing ----------

function collect(group: Obj, prefix: string, inherited: string | undefined, out: Map<string, Raw>, depth: number) {
  if (depth > MAX_DEPTH) fail(`"${prefix}" is nested too deeply`);
  const type = text(group.$type) ?? inherited;
  for (const [name, child] of Object.entries(group)) {
    if (name.startsWith('$')) continue;
    const path = prefix + name;
    if (!name || /[.{}]/.test(name) || name === '__proto__') fail(`"${path}": a token or group name cannot be empty or contain ".", "{" or "}"`);
    if (!isObject(child)) return fail(`"${path}" is neither a token (an object with "$value") nor a group`);
    if (!('$value' in child)) { collect(child, `${path}.`, type, out, depth + 1); continue; }
    const inner = Object.keys(child).find((k) => !k.startsWith('$'));
    if (inner !== undefined) fail(`Token "${path}" has a child "${inner}": a token cannot contain tokens`);
    out.set(path, { path, type: text(child.$type) ?? type, value: child.$value, description: text(child.$description) ?? '' });
  }
}

const aliasOf = (value: unknown) => (typeof value === 'string' ? /^\{([^{}]+)\}$/.exec(value.trim())?.[1].trim() : undefined);

function typeOf(path: string, raw: Map<string, Raw>, seen: Set<string>): string | undefined {
  const t = raw.get(path);
  if (!t || seen.has(path)) return undefined;
  const alias = aliasOf(t.value);
  return t.type ?? (alias && typeOf(alias, raw, seen.add(path)));
}

/** The value with every alias, also inside composite values, replaced by what it points to. */
function resolve(value: unknown, raw: Map<string, Raw>, seen: string[], depth: number): unknown {
  if (depth > MAX_DEPTH) fail(`"${seen[0]}" is nested too deeply`);
  const alias = aliasOf(value);
  if (alias) {
    const target = raw.get(alias);
    if (!target) return fail(`"${seen[0]}" points to {${alias}}, which does not exist`);
    if (seen.includes(alias)) fail(`These tokens point to each other: ${[...seen, alias].join(' → ')}`);
    return resolve(target.value, raw, [...seen, alias], depth + 1);
  }
  if (Array.isArray(value)) return value.map((v) => resolve(v, raw, seen, depth + 1));
  if (isObject(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, resolve(v, raw, seen, depth + 1)]));
  return value;
}

const rawText = (value: unknown) => (typeof value === 'string' ? value : value == null ? '' : JSON.stringify(value));

// ---------- formatting ----------

/** A token value as CSS. */
function format(value: unknown, type = ''): string {
  if (value == null) return '';
  if (Array.isArray(value)) {
    const items = value.map((v) => format(v, type));
    return type === 'cubicBezier' && value.length === 4 ? `cubic-bezier(${items.join(', ')})` : items.join(', ');
  }
  if (isObject(value)) return composite(value, type);
  const s = String(value);
  return type === 'fontFamily' && /\s/.test(s) && !/[,"']/.test(s) ? `"${s}"` : s;
}

function composite(v: Obj, type: string): string {
  if ('value' in v && 'unit' in v) return `${format(v.value)}${format(v.unit)}`;
  if ('colorSpace' in v || (type === 'color' && 'hex' in v)) return color(v);
  if (type === 'shadow' || ('offsetX' in v && 'offsetY' in v)) return (v.inset === true ? 'inset ' : '') + parts(v, 'offsetX', 'offsetY', 'blur', 'spread', 'color');
  if (type === 'border') return parts(v, 'width', 'style', 'color');
  if (type === 'transition') return parts(v, 'duration', 'timingFunction', 'delay');
  if (type === 'typography' || ('fontFamily' in v && 'fontSize' in v)) {
    const size = format(v.fontSize) + (v.lineHeight == null ? '' : `/${format(v.lineHeight)}`);
    return [format(v.fontWeight), size, format(v.fontFamily, 'fontFamily')].filter(Boolean).join(' ');
  }
  return JSON.stringify(v);
}

function color(v: Obj): string {
  const opaque = typeof v.alpha !== 'number' || v.alpha >= 1;
  const hex = text(v.hex);
  if (hex && opaque) return hex;
  const c = v.components;
  if (!Array.isArray(c) || c.length !== 3) return hex ?? JSON.stringify(v);
  const alpha = opaque ? '' : ` / ${v.alpha}`;
  const space = text(v.colorSpace) ?? 'srgb';
  if (space === 'srgb' && c.every((x) => typeof x === 'number')) return `rgb(${c.map((x) => Math.round(x * 255)).join(' ')}${alpha})`;
  const list = c.map((x) => format(x)).join(' ');
  return /^(hsl|hwb|lab|lch|oklab|oklch)$/.test(space) ? `${space}(${list}${alpha})` : `color(${space} ${list}${alpha})`;
}

const parts = (v: Obj, ...names: string[]) => names
  .map((n) => format(v[n], n === 'color' ? 'color' : n === 'timingFunction' ? 'cubicBezier' : '')).filter(Boolean).join(' ');
