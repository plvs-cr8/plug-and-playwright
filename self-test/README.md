# The platform's tests of itself

This suite tests Plug and Playwright with its own steps. `npm run demo` adds it as the suite **Platform**; run it with the variable set **Platform**. `npm run self-test` runs it without starting anything first, and GitHub runs it on every pull request.

Each test opens `/fresh` on the example site, which starts a clean copy of the platform with temporary data. Nothing touches your own tests, results or keys, and the tests can run side by side. The page `/console` on the same site sends REST and MCP requests to that copy, so ordinary steps can check them.

The tests are standard [Gherkin](https://cucumber.io/docs/gherkin/reference/) feature files, so editors and other BDD tools can read them. The format is only how they are written down: they run on the platform's own runner.

```gherkin
Feature: The pages under Settings

  @WEB-10
  Scenario: Find a requirement
    Given I am signed in to a fresh platform
    When I click the link named "Requirements"
```

| | |
|---|---|
| Tags | The requirements it checks, from [`docs/requirements.json`](../docs/requirements.json) |
| Steps | The wording of the step library, starting with Given, When, Then, And or But |
| `"""` | A text block under a step is its last value, for text that is long or full of quotes. End the step with a colon |
| `\"` | A quote inside a value on one line |
| `{{NAME}}` | A value from [`variables.json`](variables.json), or one the test remembered |
| `<<NAME>>` | In a body sent by the console: `{{NAME}}` for the copy to fill in |

Background, Scenario Outline and Examples work as usual. Tables under a step and descriptions under a test are not supported.

- `steps.feature` holds the steps made for these tests, stored as custom steps. Its `@steps` tag says so: each scenario is one step, its name is the phrase, and its own tag is the key.
- `variables.json` holds the values the tests share: sign-in details, sample secrets, names, colors and every CSS selector. A selector written in a feature file makes the tests fail. It has the format of a variable set in the API, and is stored as the set **Platform**. `{{SAMPLE_SITE}}` stands for the address of the example site.
- `elsewhere.yaml` lists the requirements a browser cannot check, and what checks them instead.
- `test/self-test.test.ts` fails when a requirement, a built-in step, an API address or an MCP tool is not covered.

The demo adds the suite only when it is missing. After changing a feature file, delete the suite **Platform** and restart the demo to get the new version. `variables.json` is loaded at every start, so changes made to that set in the web UI are replaced.
