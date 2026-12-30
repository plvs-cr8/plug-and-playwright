import { ApiKeys, type Authenticator } from './auth.ts';
import { openDb } from './db.ts';
import { TokenStore } from './design-tokens/token-store.ts';
import { Runner } from './runner.ts';
import { SecretBox } from './secrets.ts';
import { Store } from './store.ts';

export type App = { store: Store; designTokens: TokenStore; runner: Runner; keys: ApiKeys; authenticators: Authenticator[] };

/** Everything REST, MCP and the UI share. */
export function createApp(dataDir: string): App {
  const db = openDb(dataDir);
  const store = new Store(db, SecretBox.load(dataDir));
  const keys = new ApiKeys(db);
  const parallel = Math.max(1, Number(process.env.GWT_MAX_PARALLEL) || 4);
  return { store, designTokens: new TokenStore(db), keys, runner: new Runner(store, dataDir, { parallel, keep: Math.max(1, Number(process.env.GWT_KEEP_RUNS) || 200) }), authenticators: [keys] };
}
