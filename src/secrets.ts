import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AppError } from './types.ts';

/** A secret that is only turned into plain text at the moment a step types it. */
export interface SecretHandle {
  reveal(): string;
  allowedOrigins(): string[];
}

/** AES-256-GCM. `context` ties a ciphertext to its variable, so rows cannot be swapped around in the database. */
export class SecretBox {
  #key: Buffer;
  constructor(key: Buffer) {
    if (key.length !== 32) throw new Error('The master key must be 32 bytes, base64 encoded');
    this.#key = key;
  }

  static load(dataDir: string, fromEnv = process.env.GWT_MASTER_KEY): SecretBox {
    if (fromEnv) return new SecretBox(Buffer.from(fromEnv, 'base64'));
    const file = join(dataDir, 'master.key');
    if (!existsSync(file)) writeFileSync(file, randomBytes(32).toString('base64'), { mode: 0o600, flag: 'wx' });
    return new SecretBox(Buffer.from(readFileSync(file, 'utf8'), 'base64'));
  }

  encrypt(plain: string, context: string): string {
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', this.#key, iv).setAAD(Buffer.from(context));
    const body = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
    return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), body.toString('base64')].join('.');
  }

  decrypt(sealed: string, context: string): string {
    const [, iv, tag, body] = sealed.split('.');
    try {
      const d = createDecipheriv('aes-256-gcm', this.#key, Buffer.from(iv, 'base64')).setAAD(Buffer.from(context));
      d.setAuthTag(Buffer.from(tag, 'base64'));
      return Buffer.concat([d.update(Buffer.from(body, 'base64')), d.final()]).toString('utf8');
    } catch {
      throw new AppError(500, 'A stored secret could not be decrypted. Was the master key changed? Re-enter the secret.');
    }
  }
}

const ENV_PREFIX = 'GWT_SECRET_';

/**
 * A secret kept outside the database. The operator sets both the value (GWT_SECRET_X) and where it may be
 * used (GWT_SECRET_X_ORIGINS, comma separated), so an editor cannot widen it. A vault or an identity
 * provider can be added the same way: return another SecretHandle.
 */
export function envSecret(name: string): SecretHandle {
  if (!name.startsWith(ENV_PREFIX) || name.endsWith('_ORIGINS')) {
    throw new AppError(400, `Environment secrets must be named ${ENV_PREFIX}…`);
  }
  return {
    reveal() {
      const v = process.env[name];
      if (!v) throw new AppError(400, `The server has no environment variable ${name}`);
      return v;
    },
    allowedOrigins: () => (process.env[`${name}_ORIGINS`] ?? '').split(',').map((s) => s.trim()).filter(Boolean),
  };
}

export const MASK = '••••••';

/** Removes every secret used in a run from text that is about to be stored or returned. */
export class Redactor {
  #values = new Set<string>();
  add(value: string) {
    for (const v of [value, encodeURIComponent(value), encodeURIComponent(value).replaceAll('%20', '+'), JSON.stringify(value).slice(1, -1)]) {
      if (v) this.#values.add(v);
    }
  }
  contains(text: string) {
    return [...this.#values].some((v) => text.includes(v));
  }
  clean(text: string): string {
    for (const v of [...this.#values].sort((a, b) => b.length - a.length)) text = text.replaceAll(v, MASK);
    return text;
  }
}

/** RFC 6238 one-time code (SHA-1, 6 digits, 30 seconds), as used by authenticator apps. */
export function totp(base32: string, at = Date.now()): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const ch of base32.toUpperCase().replace(/[\s=-]/g, '')) {
    const i = alphabet.indexOf(ch);
    if (i < 0) throw new AppError(400, 'The one-time code key is not valid base32');
    bits += i.toString(2).padStart(5, '0');
  }
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const h = createHmac('sha1', key).update(counter).digest();
  const o = h[19] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}
