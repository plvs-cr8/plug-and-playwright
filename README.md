<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="public/logo-dark.svg">
    <img src="public/logo.svg" alt="Plug and Playwright" width="420">
  </picture>
</h1>

A server for browser tests written as Given / When / Then steps. Steps, tests, suites and variables live on the server. The web UI, the REST API and the MCP server all use the same ones. Playwright runs the tests.

## Start

Needs Node 24 or newer.

```
npm install
npm run browsers
npm run demo
```

Open http://localhost:4400 and sign in with **admin** / **admin**.

| | |
|---|---|
| `npm run demo` | Local mode, plus a small example shop on port 4401 with ready-made tests |
| `npm run local` | Local mode, without the examples |
| `npm start` | For a shared server: no admin / admin. The first start prints an admin API key **once** |

Local mode only accepts admin / admin from a browser on this computer, and refuses to start on a public address. The API and MCP always need an API key: create one on the Access page, or with `npm run key -- my-name admin`.

## Ideas

| | |
|---|---|
| **Step** | A phrase with typed parameters, such as `I can see "<target:css>" is "<expected:string\|number\|date>"`. Built-in steps cover navigation, interaction, login, waiting, verification and capture. Build your own from existing ones in the UI, API or MCP. The built-in ones are listed in [`steps/`](steps/README.md). |
| **Test** | A named list of steps. |
| **Suite** | An ordered group of tests. A test can be in several. |
| **Variable** | `string`, `number`, `date`, `css`, `color` or `secret`. Dates can be relative: `today+7d`, `today-1m`. |
| **Variable set** | A named group of variables, for example one per environment with the same names in each. |

Any step can start with Given, When, Then, And or But. Pick it in the test editor, or send `"keyword": "And"` with the step; leave it out to get the usual one. The keyword changes how the step reads, not what it does.

Use a variable with `{"nameRef": "#NAME"}`, or as `{{NAME}}` inside text. If `BASE_URL` is defined, navigation steps accept paths such as `/login`.

## REST API

Send `Authorization: Bearer <key>`. The full description is at `/api/openapi.json`.

| | |
|---|---|
| `GET POST` `/api/steps` `/api/tests` `/api/suites` `/api/variable-sets` | List, create |
| `GET PUT DELETE` the same `/:idOrName` | Read, replace, delete |
| `PUT` `/api/variable-sets/:set/variables`, `DELETE` `…/variables/:name` | Change one variable |
| `POST` `/api/execute` | Run |
| `POST` `/api/inspect` | List what is on a page, with selectors |
| `/api/design-tokens/…` | The look of the web UI: libraries, versions, preview, compare |
| `GET` `/api/requirements` | What the platform must do |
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

### Inspect a page

`/api/inspect` opens a page and lists its controls, text, lists and frames, each with a CSS selector that matches only that thing. Run steps first to reach a page behind a login:

```json
{ "url": "/login", "variableSets": ["Corner Shop"], "query": "button", "screenshot": false }
```

```json
{ "role": "button", "name": "Sign in", "css": "#sign-in", "reliability": "strong" }
```

| Reliability | The selector uses |
|---|---|
| `strong` | A test id, id, name or label |
| `fair` | A class, link or tag that is unique on the page today |
| `weak` | A position, which breaks when the layout changes. Consider adding a `data-testid` to the site |

`includeHidden` adds things that are not visible yet, such as spinners. If a step fails, you get the page it failed on. Password fields are never read, secrets are removed, and nothing is stored. It needs the runner role and stops after 50 seconds.

## MCP

HTTP, with the server running:

```
claude mcp add --transport http plug-and-playwright http://localhost:4400/mcp --header "Authorization: Bearer <key>"
```

Or stdio, for clients that start it themselves: command `node`, argument the full path of `src/mcp-stdio.ts`. It opens the data folder directly and needs no key; `GWT_MCP_ROLE` limits it (default `editor`).

Tools cover steps, tests, suites, variable sets, `inspect_page`, `execute`, runs and screenshots. To write a test by conversation, describe it and name the variable set to use, for example: *Write a test that signs in to the shop, places an order and checks the confirmation. Use the Corner Shop variables, add it to Smoke and run it.* A client only sees the tools its role allows.

## Design tokens

The web UI takes its colors, fonts, sizes, corners and spacing from design tokens in the [DTCG](https://tr.designtokens.org/format/) format. An admin changes them under **Settings > Design tokens**. Edits show on that page at once and reach everybody when the version is saved.

- A **library** has numbered **versions**, and every version can be edited. Start a new one from a copy or from a `.tokens.json` file; you see what changes first. Any version can be exported, and any two compared.
- The UI uses one library, at a fixed version or always the latest. Choose under **Versions**.
- `color.light.text` and `color.dark.text` become one CSS property, `--color-text`. Other names map directly: `radius.control` is `--radius-control`.
- A value can follow another token: `{color.light.text}`.
- A library only needs the tokens it changes. The rest come from [`design-tokens/default.tokens.json`](design-tokens/default.tokens.json).
- Values that could break the page, or load something from elsewhere, are refused.

| Code | |
|---|---|
| `src/design-tokens/design-tokens.ts` | Reading, resolving and comparing documents |
| `src/design-tokens/token-store.ts` | Libraries, versions and the one in use |
| `src/design-tokens/stylesheet.ts` | Checking values and writing `/design-tokens.active.css` |
| `public/design-tokens.js`, `.css` | The page |

## Requirements

[`docs/requirements.json`](docs/requirements.json) is the one place to change the requirements. Two pages read it: **Settings > Requirements** in the web UI, and [`docs/requirements.html`](docs/requirements.html) on its own. Give a new requirement the next free ID in its category and keep the IDs of the others.

Browsers do not let a page opened straight from a folder read other files, so `requirements.html` then asks you to choose the JSON file. From a web server it loads by itself.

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

`npm test` runs everything in a real browser, plus the API and MCP. `npm run typecheck` checks types. There is no build step.

The platform also tests itself: the suite in [`self-test/`](self-test/README.md) uses its own steps, written as standard `.feature` files, to cover its features, on throwaway copies. `npm run self-test` runs only that. The demo includes it as the suite **Platform**, to run with the variable set **Platform**.

GitHub runs all of this for every pull request, on Linux and Windows ([`tests.yml`](.github/workflows/tests.yml)).
