import type { DatabaseSync } from 'node:sqlite';
import { transaction } from '../db.ts';
import { AppError } from '../types.ts';
import { diff, flatten, type DesignToken, type TokenChange, type TokenDocument, type TokenMap } from './design-tokens.ts';
import { DEFAULTS, properties, readTokens, stylesheet } from './stylesheet.ts';

export const LATEST = 'latest';
const DEFAULT_LIBRARY = 'plug-and-playwright';

type Row = Record<string, any>;
export type TokenVersion = {
  name: string; title: string; description: string; source: 'built-in' | 'new' | 'copy' | 'import'; basedOn: string | null; tokenCount: number;
  createdAt: string; createdBy: string; modifiedAt: string; modifiedBy: string;
};
export type TokenLibrary = { id: string; title: string; description: string; latest: string; versions: TokenVersion[] };
/** The library and version the interface uses. "latest" follows new versions. */
export type SiteTokens = { library: string; version: string };
type Details = { title?: string; description?: string };

const now = () => new Date().toISOString();
const numberOf = (name: string) => { const m = /^v?([1-9]\d{0,6})$/.exec(name); return m ? Number(m[1]) : undefined; };

/**
 * Design token libraries. A library has numbered versions, and each version is one DTCG document. Every version stays
 * editable. The interface uses one library, at a fixed version or the latest.
 */
export class TokenStore {
  #db: DatabaseSync;
  #css?: string;

  constructor(db: DatabaseSync) {
    this.#db = db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS design_token_libraries (id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS design_token_versions (
        library TEXT NOT NULL REFERENCES design_token_libraries(id) ON DELETE CASCADE, number INTEGER NOT NULL,
        title TEXT NOT NULL, description TEXT NOT NULL, source TEXT NOT NULL, based_on TEXT, tokens TEXT NOT NULL, token_count INTEGER NOT NULL,
        created_at TEXT NOT NULL, created_by TEXT NOT NULL, modified_at TEXT NOT NULL, modified_by TEXT NOT NULL, PRIMARY KEY (library, number));
      CREATE TABLE IF NOT EXISTS design_token_site (id INTEGER PRIMARY KEY CHECK (id = 1), library TEXT NOT NULL, version TEXT NOT NULL);`);
    transaction(db, () => {
      if (!db.prepare('SELECT 1 FROM design_token_site').get()) {
        db.prepare('INSERT INTO design_token_libraries VALUES (?, ?, ?)').run(DEFAULT_LIBRARY, 'Plug and Playwright', 'The look of this platform');
        this.#insert(DEFAULT_LIBRARY, 1, DEFAULTS, 'built-in', null, { title: 'Original' }, 'system');
        db.prepare('INSERT INTO design_token_site VALUES (1, ?, ?)').run(DEFAULT_LIBRARY, LATEST);
      } else {
        // A version nobody has edited follows the file, so upgrades reach it.
        db.prepare("UPDATE design_token_versions SET tokens = ?, token_count = ? WHERE source = 'built-in'").run(JSON.stringify(DEFAULTS, null, 2), readTokens(DEFAULTS).size);
      }
    });
  }

  // ---------- reading ----------

  #version = (r: Row): TokenVersion => ({
    name: `v${r.number}`, title: r.title, description: r.description, source: r.source, basedOn: r.based_on, tokenCount: r.token_count,
    createdAt: r.created_at, createdBy: r.created_by, modifiedAt: r.modified_at, modifiedBy: r.modified_by,
  });
  #library(r: Row): TokenLibrary {
    const versions = (this.#db.prepare('SELECT * FROM design_token_versions WHERE library = ? ORDER BY number').all(r.id) as Row[]).map(this.#version);
    return { id: r.id, title: r.title, description: r.description, latest: versions.at(-1)!.name, versions };
  }
  libraries = () => ({
    site: this.site(),
    libraries: (this.#db.prepare('SELECT * FROM design_token_libraries ORDER BY title COLLATE NOCASE, id').all() as Row[]).map((r) => this.#library(r)),
  });
  library(id: string): TokenLibrary {
    const r = this.#db.prepare('SELECT * FROM design_token_libraries WHERE id = ?').get(id);
    if (!r) throw new AppError(404, `There is no design token library "${id}"`);
    return this.#library(r as Row);
  }
  #row(library: string, version: string): Row {
    const n = numberOf(version === LATEST ? this.library(library).latest : version);
    const r = n && this.#db.prepare('SELECT * FROM design_token_versions WHERE library = ? AND number = ?').get(library, n);
    if (r) return r as Row;
    this.library(library);
    throw new AppError(404, `"${library}" has no version "${version}"`);
  }
  document = (library: string, version: string) => this.#row(library, version).tokens as string;
  version(library: string, version: string) {
    const r = this.#row(library, version);
    const tokens = JSON.parse(r.tokens) as TokenDocument;
    return { library: this.library(library), version: this.#version(r), tokens, ...describe(flatten(tokens)) };
  }
  /** What a document would look like, without storing it; with `from`, also what changes. */
  preview(document: TokenDocument, from?: string) {
    const tokens = readTokens(document);
    return { ...describe(tokens), ...(from && this.#changes(this.#at(from), tokens)) };
  }
  /** Compares two versions, each written as library@version. */
  compare = (from: string, to: string) => this.#changes(this.#at(from), this.#at(to));
  #at(ref: string): TokenMap {
    const [library, version = LATEST] = ref.split('@');
    return flatten(JSON.parse(this.document(library, version || LATEST)));
  }
  #changes(before: TokenMap, after: TokenMap): { summary: Record<string, number>; changes: TokenChange[] } {
    const changes = diff(before, after);
    const count = (kind: TokenChange['kind']) => changes.filter((c) => c.kind === kind).length;
    return {
      summary: { added: count('added'), changed: count('changed'), removed: count('removed'), unchanged: after.size - count('added') - count('changed'), before: before.size, after: after.size },
      changes,
    };
  }

  // ---------- writing ----------

  #insert(library: string, number: number, tokens: TokenDocument, source: TokenVersion['source'], basedOn: string | null, { title, description }: Details, who: string) {
    const at = now();
    this.#db.prepare('INSERT INTO design_token_versions VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(library, number, title || `Version ${number}`, description ?? '', source, basedOn, JSON.stringify(tokens, null, 2), readTokens(tokens).size, at, who, at, who);
  }
  #write<T>(fn: () => T): T {
    this.#css = undefined;
    return transaction(this.#db, fn);
  }

  createLibrary({ id, title, description, tokens }: Details & { id: string; tokens?: TokenDocument }, who: string) {
    if (this.#db.prepare('SELECT 1 FROM design_token_libraries WHERE id = ?').get(id)) throw new AppError(409, `There is already a design token library "${id}"`);
    this.#write(() => {
      this.#db.prepare('INSERT INTO design_token_libraries VALUES (?, ?, ?)').run(id, title || id, description ?? '');
      this.#insert(id, 1, tokens ?? {}, tokens ? 'import' : 'new', null, {}, who);
    });
    return this.version(id, LATEST);
  }
  updateLibrary(id: string, { title, description }: Details) {
    const old = this.library(id);
    this.#write(() => this.#db.prepare('UPDATE design_token_libraries SET title = ?, description = ? WHERE id = ?').run(title || id, description ?? old.description, id));
    return this.library(id);
  }
  deleteLibrary(id: string) {
    this.library(id);
    if (this.site().library === id) throw new AppError(409, 'The interface uses this library. Choose another one first.');
    this.#write(() => this.#db.prepare('DELETE FROM design_token_libraries WHERE id = ?').run(id));
  }

  /** Adds the next version: a copy of `from`, or imported tokens. */
  createVersion(library: string, { from = LATEST, tokens, ...details }: Details & { from?: string; tokens?: TokenDocument }, who: string) {
    const base = this.#row(library, from);
    const next = numberOf(this.library(library).latest)! + 1;
    this.#write(() => this.#insert(library, next, tokens ?? JSON.parse(base.tokens), tokens ? 'import' : 'copy', `v${base.number}`, details, who));
    return this.version(library, `v${next}`);
  }
  saveVersion(library: string, version: string, { tokens, title, description }: Details & { tokens?: TokenDocument }, who: string) {
    const r = this.#row(library, version);
    const json = tokens ? JSON.stringify(tokens, null, 2) : r.tokens;
    const size = tokens ? readTokens(tokens).size : r.token_count;
    this.#write(() => this.#db.prepare('UPDATE design_token_versions SET tokens = ?, token_count = ?, source = ?, title = ?, description = ?, modified_at = ?, modified_by = ? WHERE library = ? AND number = ?')
      .run(json, size, tokens && r.source === 'built-in' ? 'new' : r.source, title === undefined ? r.title : title || `Version ${r.number}`, description ?? r.description, now(), who, library, r.number));
    return this.version(library, `v${r.number}`);
  }
  deleteVersion(library: string, version: string) {
    const r = this.#row(library, version);
    if (this.library(library).versions.length === 1) throw new AppError(409, 'A library keeps at least one version. Delete the library instead.');
    const site = this.site();
    if (site.library === library && site.version === `v${r.number}`) throw new AppError(409, 'The interface uses this version. Choose another one first.');
    this.#write(() => this.#db.prepare('DELETE FROM design_token_versions WHERE library = ? AND number = ?').run(library, r.number));
  }

  // ---------- the interface ----------

  site = () => this.#db.prepare('SELECT library, version FROM design_token_site').get() as SiteTokens;
  saveSite({ library, version }: SiteTokens): SiteTokens {
    const r = this.#row(library, version);
    this.#write(() => this.#db.prepare('UPDATE design_token_site SET library = ?, version = ?').run(library, version === LATEST ? LATEST : `v${r.number}`));
    return this.site();
  }
  /** The style sheet every page loads. */
  css(): string {
    if (this.#css) return this.#css;
    const { library, version } = this.site();
    let tokens: TokenMap = new Map();
    // Checked when saved, but a later release may expect more of a token. The original look is better than none.
    try { tokens = readTokens(JSON.parse(this.document(library, version))); } catch (e) { console.error(`Using the original design tokens: ${(e as Error).message}`); }
    return this.#css = stylesheet(tokens);
  }
}

const describe = (tokens: TokenMap): { items: DesignToken[]; properties: Record<string, string> } => ({ items: [...tokens.values()], properties: properties(tokens) });
