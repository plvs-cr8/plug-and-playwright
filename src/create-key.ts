// Usage: npm run key -- <name> [viewer|runner|editor|admin]
import { resolve } from 'node:path';
import { createApp } from './app.ts';
import { ROLES, type Role } from './types.ts';

const [name = 'cli', role = 'admin'] = process.argv.slice(2);
if (!ROLES.includes(role as Role)) { console.error(`Role must be one of ${ROLES.join(', ')}`); process.exit(1); }
const app = createApp(resolve(process.env.GWT_DATA_DIR ?? resolve(import.meta.dirname, '../data')));
console.log(app.keys.create(name, role as Role).token);
