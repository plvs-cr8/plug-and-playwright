import { createHash, randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { AppError, ROLES, type Role } from './types.ts';

export type Principal = { name: string; role: Role };

/**
 * Turns a bearer credential into a caller. API keys are the built-in way. To use an external identity
 * provider, add an implementation that verifies its tokens and maps a claim to a role, and pass both to the server.
 */
export interface Authenticator {
  authenticate(token: string): Promise<Principal | undefined> | Principal | undefined;
}

const hash = (token: string) => createHash('sha256').update(token).digest('hex');
type Row = { id: number; name: string; role: Role; created_at: string; last_used_at: string | null };

/** Keys are 256 random bits and only their hash is stored, so each is shown once. */
export class ApiKeys implements Authenticator {
  #db: DatabaseSync;
  constructor(db: DatabaseSync) { this.#db = db; }

  create(name: string, role: Role) {
    const token = `gwt_${randomBytes(32).toString('base64url')}`;
    const { lastInsertRowid } = this.#db.prepare('INSERT INTO api_keys (name, role, hash, created_at) VALUES (?, ?, ?, ?)')
      .run(name, role, hash(token), new Date().toISOString());
    return { id: Number(lastInsertRowid), name, role, token };
  }
  list() {
    return (this.#db.prepare('SELECT id, name, role, created_at, last_used_at FROM api_keys ORDER BY id').all() as Row[])
      .map((r) => ({ id: r.id, name: r.name, role: r.role, createdAt: r.created_at, lastUsedAt: r.last_used_at }));
  }
  revoke(id: number) {
    const keys = this.list();
    const key = keys.find((k) => k.id === id);
    if (!key) throw new AppError(404, 'There is no such API key');
    if (key.role === 'admin' && keys.filter((k) => k.role === 'admin').length === 1) throw new AppError(409, 'This is the only admin key. Create another one first.');
    this.#db.prepare('DELETE FROM api_keys WHERE id = ?').run(id);
  }
  authenticate(token: string): Principal | undefined {
    const row = this.#db.prepare('SELECT id, name, role FROM api_keys WHERE hash = ?').get(hash(token)) as Row | undefined;
    if (!row) return undefined;
    this.#db.prepare('UPDATE api_keys SET last_used_at = ? WHERE id = ?').run(new Date().toISOString(), row.id);
    return { name: row.name, role: row.role };
  }
}

export const can = (p: Principal, needed: Role) => ROLES.indexOf(p.role) >= ROLES.indexOf(needed);
export function requireRole(p: Principal, needed: Role) {
  if (!can(p, needed)) throw new AppError(403, `This needs the ${needed} role; "${p.name}" is a ${p.role}`);
}
