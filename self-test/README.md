# The platform's tests of itself

This suite tests Plug and Playwright with its own steps. `npm run demo` adds it as the suite **Platform**; run it with the **Corner Shop** variables. `npm run self-test` runs it without starting anything first, and GitHub runs it on every pull request.

Each test opens `/fresh` on the example site, which starts a clean copy of the platform with temporary data. Nothing touches your own tests, results or keys, and the tests can run side by side. The page `/console` on the same site sends REST and MCP requests to that copy, so ordinary steps can check them.

```yaml
tests:
  - name: Find a requirement
    covers: [WEB-10]
    steps: |
      Given I am signed in to a fresh platform
      When I click the link named "Requirements"
```

| | |
|---|---|
| `covers` | The requirements it checks, from [`docs/requirements.json`](../docs/requirements.json) |
| `steps` | One step on each line, with the wording of the step library. An indented line continues the one above, and `#` starts a comment |
| `\"` | A quote inside a value |
| `{{NAME}}` | A variable |
| `<<NAME>>` | In a body sent by the console: `{{NAME}}` for the copy to fill in |

- `steps.yaml` holds the steps made for these tests. They are stored as custom steps.
- `elsewhere.yaml` lists the requirements a browser cannot check, and what checks them instead.
- `test/self-test.test.ts` fails when a requirement, a built-in step, an API address or an MCP tool is not covered.

The demo adds the suite only when it is missing. After changing these files, delete the suite **Platform** and restart the demo to get the new version.
