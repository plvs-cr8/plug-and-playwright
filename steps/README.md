# Built-in steps

These files are the built-in step library. The server reads them when it starts, so what you see here is what tests use.

```yaml
- id: 501
  key: text_is
  step: Then I can see "<target:css>" is "<expected:string|number|date>"
  about: Compares the whole visible text or field value.
```

| | |
|---|---|
| `id` | Number the API uses. Saved tests point to it, so never change or reuse one. Built-in steps use 1 to 9999. |
| `key` | Short name, also usable in the API. It connects the step to its code in `src/library.ts`. |
| `step` | Given, When, Then, And or But, followed by the phrase. The keyword is only the usual one: a test can start any step with any of them. |
| `about` | Help text shown in the step library. |

A parameter is written `<name:type>`. Types are `string`, `number`, `date`, `css`, `color` and `secret`; use `|` to allow several. `<name>` alone means `string`.

- **Change wording or help text:** edit it here and restart the server.
- **Rename a parameter:** avoid it. Saved tests and the code refer to parameters by name.
- **Add a step:** describe it here, add `action('its_key', …)` in `src/library.ts`, and use it in `test/steps.test.ts`.

If a file has a mistake, or a step and its code do not match up, the server says so and does not start.

Steps you build from other steps in the UI, API or MCP are kept in the database, not here.
