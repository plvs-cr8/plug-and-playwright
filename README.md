<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="public/logo-dark.svg">
    <img src="public/logo.svg" alt="Plug and Playwright" width="420">
  </picture>
</h1>

A server for browser tests written as Given / When / Then steps. Steps, tests, suites and variables live on the server. The web UI, the REST API and the MCP server all use the same ones. Playwright runs the tests.

<img src="docs/pictures/overview.svg" alt="People use the web UI, scripts use the REST API and AI clients use the MCP server. All three reach one server, which runs the steps with Playwright." width="760">

## Start

Needs Node 24 or newer.

```
npm install
npm run browsers
npm run demo
```

<img src="docs/pictures/start.png" alt="The terminal after npm run demo, listing the addresses of the demo site, web UI, REST API and MCP server" width="640">

Open http://localhost:4400 and sign in with **admin** / **admin**.

<img src="docs/pictures/sign-in.png" alt="The sign in page" width="360">

The demo opens with ready-made tests:

<img src="docs/pictures/tests.png" alt="The Tests page of the demo" width="760">

| | |
|---|---|
| `npm run demo` | Local mode, plus a small example shop on port 4401 with ready-made tests |
| `npm run local` | Local mode, without the examples |
| `npm start` | For a shared server: no admin / admin. The first start prints an admin API key **once** |

Local mode only accepts admin / admin from a browser on this computer, and refuses to start on a public address. The API and MCP always need an API key: create one on the Access page, or with `npm run key -- my-name admin`.

## Ideas

### Step

A phrase with typed parameters, such as `I can see "<target:css>" is "<expected:string|number|date>"`. Built-in steps cover navigation, interaction, login, waiting, verification and capture. The built-in ones are listed in [`steps/`](steps/README.md).

<img src="docs/pictures/step.png" alt="Four built-in verification steps in the step library, each with its number, phrase, typed parameters and explanation" width="760">

Build your own from existing ones in the UI, API or MCP. This one signs in to the example shop:

<img src="docs/pictures/own-step.png" alt="A custom step with a phrase, two parameters and the three steps it is made of" width="760">

Any step can start with Given, When, Then, And or But. Pick it in the test editor, or send `"keyword": "And"` with the step; leave it out to get the usual one. The keyword changes how the step reads, not what it does.

<img src="docs/pictures/keywords.png" alt="A test whose steps start with Given, And, And, When, Then and But" width="760">

### Test

A named list of steps.

<img src="docs/pictures/test.png" alt="A test in the editor. Each value is colored by its type" width="760">

### Suite

An ordered group of tests. A test can be in several.

<img src="docs/pictures/suite.png" alt="The Smoke suite with its four tests in run order" width="760">

### Variable

`string`, `number`, `date`, `css`, `color` or `secret`. Dates can be relative: `today+7d`, `today-1m`.

<img src="docs/pictures/variables.png" alt="A variable set with a value of every type" width="760">

Use a variable with `{"nameRef": "#NAME"}`, or as `{{NAME}}` inside text. If `BASE_URL` is defined, navigation steps accept paths such as `/login`. In the test editor, choose **Variable** instead of **Fixed value**:

<img src="docs/pictures/use-variable.png" alt="A step that types the variable USERNAME into the email field" width="760">

### Variable set

A named group of variables, for example one per environment with the same names in each.

<img src="docs/pictures/variable-sets.png" alt="Two sets, Production and Staging, with the same names and different values" width="760">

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

### Run tests

On the Run page, choose what to run and which variables to use:

<img src="docs/pictures/run.png" alt="The Run page with the Smoke suite and the Corner Shop variables chosen" width="760">

The bottom of that page shows the same run as a request, ready to copy:

<img src="docs/pictures/run-api.png" alt="The JSON request for the chosen run" width="760">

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
- The whole request is checked first. If anything is missing or has the wrong type, you get a 422 listing every problem and nothing runs (pictured below).
- Without `wait`, the answer is a 202 with the run `id`; read `/api/runs/:id` for progress.
- A test that is listed and also in a listed suite runs once.

<img src="docs/pictures/refused.png" alt="A request with mistakes, and the 422 answer that lists all of them" width="760">

### Results

Every step shows its values and how long it took:

<img src="docs/pictures/results.png" alt="A run of four tests that all passed, with the steps of the first one open" width="760">

A failed step says what was expected and what was found, with a picture of the page at that moment:

<img src="docs/pictures/failure.png" alt="A failed step: expected Welcome, but it was Sign in after 2 seconds, above a picture of the page" width="760">

### Inspect a page

`/api/inspect` opens a page and lists its controls, text, lists and frames, each with a CSS selector that matches only that thing. Run steps first to reach a page behind a login:

```json
{ "url": "/login", "variableSets": ["Corner Shop"], "query": "button", "screenshot": false }
```

```json
{ "role": "button", "name": "Sign in", "css": "#sign-in", "reliability": "strong" }
```

The whole answer for that page, drawn on top of it:

<img src="docs/pictures/inspect.png" alt="The example sign in page with the selector, role, name and reliability of each thing on it" width="760">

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

Tools cover steps, tests, suites, variable sets, `inspect_page`, `execute`, runs and screenshots. To write a test by conversation, describe it and name the variable set to use, for example: *Write a test that signs in to the shop, places an order and checks the confirmation. Use the Corner Shop variables, add it to Smoke and run it.*

A test written through the MCP tools, after its run:

<img src="docs/pictures/mcp-test.png" alt="The result of a test that signs in to the shop, places an order and checks the confirmation" width="760">

A client only sees the tools its role allows:

<img src="docs/pictures/mcp-tools.png" alt="The MCP tools each role sees: 10 for a viewer, 13 for a runner and 23 for an editor or admin" width="760">

## Design tokens

The web UI takes its colors, fonts, sizes, corners and spacing from design tokens in the [DTCG](https://tr.designtokens.org/format/) format. An admin changes them under **Settings > Design tokens**. Edits show on that page at once and reach everybody when the version is saved.

<img src="docs/pictures/design-tokens.png" alt="The Design tokens page previewing a purple text color that is not saved yet" width="760">

- A **library** has numbered **versions**, and every version can be edited. Start a new one from a copy or from a `.tokens.json` file; you see what changes first. Any version can be exported, and any two compared.

<img src="docs/pictures/token-changes.png" alt="The New version window, listing the two tokens a file would change" width="560">

- The UI uses one library, at a fixed version or always the latest. Choose under **Versions**.

<img src="docs/pictures/token-versions.png" alt="The Versions tab with version 2 in use, and version 1 below it" width="760">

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

<img src="docs/pictures/requirements.png" alt="The Requirements page, searched for the word secret" width="760">

Browsers do not let a page opened straight from a folder read other files, so `requirements.html` then asks you to choose the JSON file. From a web server it loads by itself.

## Credentials

- Secrets are encrypted in the database (AES-256-GCM) and decrypted only when a step types them. No API, MCP tool or page returns them.
- Each stored secret lists the sites it may be typed into. Allowing another site means entering the secret again, so someone who can edit tests cannot send it elsewhere.

<img src="docs/pictures/secret.png" alt="A stored password in a variable set. Its value is not shown, and its allowed site is listed" width="760">

- Secrets are removed from results and errors, and their fields are covered in screenshots. If the site itself displays a secret as text, a screenshot can still show it.

<img src="docs/pictures/covered.png" alt="A result where the password is shown only by name and its field is covered in the picture" width="760">

- MCP refuses secret values, since they would pass through the model. Add them in the UI or API and refer to them by name.
- A secret sent inside an `/api/execute` request is not stored. It works on any site unless you add `allowedOrigins`.
- To keep a secret out of the database, choose "Server environment" and set `GWT_SECRET_X` and `GWT_SECRET_X_ORIGINS` on the server.

**Back up `data/master.key`, separately from the database**, or set `GWT_MASTER_KEY`. Without it stored secrets cannot be read.

Callers use API keys with a role: viewer, runner, editor or admin.

<img src="docs/pictures/access.png" alt="The Access page with one key for each role" width="760">

To use an identity provider, implement `Authenticator` in `src/auth.ts` and add it to the list in `src/app.ts`. For a vault, return a `SecretHandle` as `envSecret` does in `src/secrets.ts`.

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

For example, to use another port:

<img src="docs/pictures/settings.png" alt="The server started with GWT_PORT set to 4500" width="640">

Tests can open any address the server can reach, including internal ones. Give the runner role only to people you would allow that.

## Development

`npm test` runs everything in a real browser, plus the API and MCP. `npm run typecheck` checks types. There is no build step.

The platform also tests itself: the suite in [`self-test/`](self-test/README.md) uses its own steps, written as standard `.feature` files, to cover its features, on throwaway copies. `npm run self-test` runs only that. The demo includes it as the suite **Platform**, to run with the variable set **Platform**.

<img src="docs/pictures/platform-suite.png" alt="The Platform suite after a run: 29 of 29 passed" width="760">

GitHub runs all of this for every pull request, on Linux and Windows ([`tests.yml`](.github/workflows/tests.yml)).
