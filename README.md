# Plug and Playwright

A server for browser tests written as Given / When / Then steps. Steps, tests, suites and variables live on the server. The web UI, the REST API and the MCP server all use the same ones. Playwright runs the tests.

## Start

Needs Node 24 or newer.

```
npm install
npm run browsers
npm run demo
```

The first start prints an admin API key **once**. Open http://localhost:4400 and sign in with it. `npm run demo` also starts a small example shop on port 4401 with ready-made tests; use `npm start` for an empty server. Lost the key? `npm run key -- my-name admin` makes another.

## Ideas

| | |
|---|---|
| **Step** | A phrase with typed parameters, such as `I can see "<target:css>" is "<expected:string\|number\|date>"`. Built-in steps cover navigation, interaction, login, waiting, verification and capture. Build your own from existing ones in the UI, API or MCP. |
| **Test** | A named list of steps. |
| **Suite** | An ordered group of tests. A test can be in several. |
| **Variable** | `string`, `number`, `date`, `css`, `color` or `secret`. Dates can be relative: `today+7d`, `today-1m`. |
| **Variable set** | A named group of variables, for example one per environment with the same names in each. |

Use a variable with `{"nameRef": "#NAME"}`, or as `{{NAME}}` inside text. If `BASE_URL` is defined, navigation steps accept paths such as `/login`.

## REST API

Send `Authorization: Bearer <key>`. The full description is at `/api/openapi.json`.

| | |
|---|---|
| `GET POST` `/api/steps` `/api/tests` `/api/suites` `/api/variable-sets` | List, create |
| `GET PUT DELETE` the same `/:idOrName` | Read, replace, delete |
| `PUT` `/api/variable-sets/:set/variables`, `DELETE` `…/variables/:name` | Change one variable |
| `POST` `/api/execute` | Run |
| `GET` `/api/runs`, `/api/runs/:id`; `POST` `/api/runs/:id/cancel` | Results |

`/api/execute` takes stored tests, suites and inline steps together:

```json
{
  "tests": ["Reviews load on request", 12],
  "suites": ["Smoke"],
  "variableSets": ["Corner Shop"],
  "variables": [
    { "set": "Production", "nameRef": "HERO" },
    { "name": "PRICE", "type": "number", "value": 99 }
  ],
  "options": { "browser": "chromium", "workers": 2, "timeoutMs": 10000, "screenshots": "failure" },
  "wait": true
}
```

or a run defined completely in the request (the outer `execute` is optional):

```json
{
  "execute": {
    "variables": [{ "name": "DASDA", "type": "css", "value": ".class_name" }],
    "test": [
      { "stepId": 101, "variables": [{ "type": "string", "value": "https://example.com" }] },
      { "stepId": 501, "variables": [
        { "nameRef": "#DASDA" },
        { "name": "HERO_TITLE", "type": "string", "value": "Watching the world go by" }
      ] }
    ]
  }
}
```

- Values fill a step's parameters in order. Add `"param": "target"` to name one instead.
- Later sets win over earlier ones, `variables` win over sets, and a variable defined on a step can be used by the steps after it.
- The whole request is checked first. If anything is missing or has the wrong type, you get a 422 listing every problem and nothing runs.
- Without `wait`, the answer is a 202 with the run `id`; read `/api/runs/:id` for progress.
- A test that is listed and also in a listed suite runs once.

## MCP

HTTP, with the server running:

```
claude mcp add --transport http plug-and-playwright http://localhost:4400/mcp --header "Authorization: Bearer <key>"
```

Or stdio, for clients that start it themselves: command `node`, argument the full path of `src/mcp-stdio.ts`. It opens the data folder directly and needs no key; `GWT_MCP_ROLE` limits it (default `editor`).

Tools cover steps, tests, suites, variable sets, `execute`, runs and screenshots. A client only sees the tools its role allows.

## Credentials

- Secrets are encrypted in the database (AES-256-GCM) and decrypted only when a step types them. No API, MCP tool or page returns them.
- Each stored secret lists the sites it may be typed into. Allowing another site means entering the secret again, so someone who can edit tests cannot send it elsewhere.
- Secrets are removed from results and errors, and their fields are covered in screenshots. If the site itself displays a secret as text, a screenshot can still show it.
- MCP refuses secret values, since they would pass through the model. Add them in the UI or API and refer to them by name.
- A secret sent inside an `/api/execute` request is not stored. It works on any site unless you add `allowedOrigins`.
- To keep a secret out of the database, choose "Server environment" and set `GWT_SECRET_X` and `GWT_SECRET_X_ORIGINS` on the server.

**Back up `data/master.key`, separately from the database**, or set `GWT_MASTER_KEY`. Without it stored secrets cannot be read.

Callers use API keys with a role: viewer, runner, editor or admin. To use an identity provider, implement `Authenticator` in `src/auth.ts` and add it to the list in `src/app.ts`. For a vault, return a `SecretHandle` as `envSecret` does in `src/secrets.ts`.

## Settings

| Variable | Default | |
|---|---|---|
| `GWT_PORT`, `GWT_HOST` | `4400`, `127.0.0.1` | Put HTTPS in front before listening beyond this computer |
| `GWT_SECURE_COOKIE` | | Set to `1` behind HTTPS |
| `GWT_DATA_DIR` | `./data` | Database, key and screenshots |
| `GWT_MASTER_KEY` | | 32 bytes in base64, instead of `master.key` |
| `GWT_MAX_PARALLEL` | `4` | Tests at once, across all runs |
| `GWT_KEEP_RUNS` | `200` | Older results are deleted |
| `GWT_BROWSER_CHANNEL` | | For example `msedge` or `chrome` |

Tests can open any address the server can reach, including internal ones. Give the runner role only to people you would allow that.

## Development

`npm test` runs every built-in step in a real browser, plus the API and MCP. `npm run typecheck` checks types. There is no build step.
