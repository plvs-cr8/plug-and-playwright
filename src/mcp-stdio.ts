// MCP over stdin/stdout, for clients that start the server themselves. It uses the data folder directly, so it
// needs no API key: whoever can start it can already read that folder. GWT_MCP_ROLE can lower what it may do.
import { resolve } from 'node:path';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createApp } from './app.ts';
import { createMcp } from './mcp.ts';
import { ROLES, type Role } from './types.ts';

const role = (process.env.GWT_MCP_ROLE ?? 'editor') as Role;
if (!ROLES.includes(role)) throw new Error(`GWT_MCP_ROLE must be one of ${ROLES.join(', ')}`);
const app = createApp(resolve(process.env.GWT_DATA_DIR ?? resolve(import.meta.dirname, '../data')));
const transport = new StdioServerTransport();
await createMcp(app, { name: 'stdio', role }).connect(transport);
process.stdin.on('close', () => void app.runner.close().then(() => process.exit(0)));
