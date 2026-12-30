import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { AppError } from '../types.ts';
import { flatten, type DesignToken, type TokenDocument, type TokenMap } from './design-tokens.ts';

/** The tokens the interface is built on. A library only has to hold what it changes. */
export const DEFAULTS = JSON.parse(readFileSync(resolve(import.meta.dirname, '../../design-tokens/default.tokens.json'), 'utf8')) as TokenDocument;
const defaults = flatten(DEFAULTS);

const NAMED = new Set(('transparent currentcolor aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen').split(' '));

/** A wrong value would silently break the interface for everybody, so types the interface relies on are checked. */
const CHECKS: Record<string, [test: (v: string) => boolean, example: string]> = {
  color: [(v) => /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(v) || NAMED.has(v.toLowerCase()) || /^(rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([\w\s.,%/+-]+\)$/i.test(v), 'a color such as #0a5cff, teal or rgb(10 92 255)'],
  dimension: [(v) => /^(0|\d*\.?\d+(px|rem|em|ch|vw|vh))$/.test(v), 'a size such as 16px or 1rem'],
  fontWeight: [(v) => /^([1-9]\d{0,2}|1000|normal|bold)$/.test(v), 'a weight from 1 to 1000, normal or bold'],
  number: [(v) => /^-?\d*\.?\d+$/.test(v), 'a number such as 1.5'],
  fontFamily: [(v) => !!v.trim(), 'a font such as Inter, sans-serif'],
};

const balanced = (v: string) => {
  const bare = v.replace(/"[^"]*"|'[^']*'/g, '');
  let open = 0;
  for (const c of bare) { if (c === '(') open++; else if (c === ')' && --open < 0) return false; }
  return !open && !/["']/.test(bare);
};
/** True when a value stays inside its own declaration and loads nothing. */
const safe = (v: string) => !/[;{}<>\\\n\r@!]|\/\*|\b(url|image|image-set|src|var|env)\(/i.test(v) && balanced(v);

function problem(t: DesignToken): string | undefined {
  const type = defaults.get(t.path)?.type ?? t.type;
  const check = Object.hasOwn(CHECKS, type) ? CHECKS[type] : undefined;
  if (check && !check[0](t.value)) return `"${t.path}" needs ${check[1]}, not "${t.value}"`;
  if (defaults.has(t.path) || !isJson(t.value)) return safe(t.value) ? undefined : `"${t.path}" has a value that cannot be used in a style sheet: ${t.value}`;
}
/** Composite values with no CSS form are kept in the library and left out of the style sheet. */
const isJson = (v: string) => /^[{[]/.test(v);

/** Reads a document and refuses it if a value could not be used. */
export function readTokens(document: TokenDocument): TokenMap {
  const tokens = flatten(document);
  const problems = [...tokens.values()].flatMap((t) => { const message = problem(t); return message ? [{ message }] : []; });
  if (problems.length) throw new AppError(422, problems[0].message, problems);
  return tokens;
}

/** "color.light.text" and "color.dark.text" share one property, --color-text. */
export const propertyOf = (path: string) => `--${path.replace(/^color\.(light|dark)\./, 'color.').replace(/[^\w-]+/g, '-')}`;

/** Every token as a CSS custom property, with the defaults for whatever is missing. */
export function properties(tokens: TokenMap): Record<string, string> {
  const all = new Map([...defaults, ...tokens]);
  const out: Record<string, string> = {};
  for (const { path, value } of all.values()) {
    const themed = /^color\.(light|dark)\.(.+)$/.exec(path);
    if (isJson(value) || !value) continue;
    if (!themed) { out[propertyOf(path)] = value; continue; }
    const other = all.get(`color.${themed[1] === 'light' ? 'dark' : 'light'}.${themed[2]}`)?.value ?? value;
    out[propertyOf(path)] = themed[1] === 'light' ? `light-dark(${value}, ${other})` : `light-dark(${other}, ${value})`;
  }
  return out;
}
export const stylesheet = (tokens: TokenMap) => `:root {\n${Object.entries(properties(tokens)).map(([k, v]) => `  ${k}: ${v};\n`).join('')}}\n`;
