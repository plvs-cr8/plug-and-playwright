Feature: Secrets, keys and roles

  @SEC-02 @SEC-03 @SEC-04
  Scenario: A secret is never shown and only works on its own sites
    Given I navigate to "/fresh"
    When I send "GET" to "/api/variable-sets/Corner%20Shop" as "admin"
    Then the answer is "200" and shows "hasValue: true"
    And the page does not show the text "{{PASSWORD_START}}"
    When I send "PUT" to "/api/variable-sets/Corner%20Shop/variables" as "editor" with:
      """
      {name: KEY, type: secret, value: {{LIMITED_SECRET}}, allowedOrigins: ['https://elsewhere.example']}
      """
    Then the answer is "200"
    When I send "PUT" to "/api/variable-sets/Corner%20Shop/variables" as "editor" with:
      """
      {name: KEY, type: secret, allowedOrigins: ['{{BASE_URL}}']}
      """
    Then the answer is "422" and shows "enter the secret again"
    When I send "POST" to "/api/execute" as "runner" with:
      """
      {wait: true, variableSets: [Corner Shop], test: [{stepId: navigate, variables: [{type: string, value: /login}]},
        {stepId: fill, variables: [{nameRef: KEY}, {type: css, value: '{{SHOP_EMAIL}}'}]}]}
      """
    Then the answer is "200" and shows "This secret may not be used on"
    When I send "PUT" to "/api/variable-sets/Corner%20Shop/variables" as "editor" with:
      """
      {name: KEY, type: secret, value: {{LIMITED_SECRET}}, allowedOrigins: ['{{BASE_URL}}']}
      """
    And I send "POST" to "/api/execute" as "runner" with:
      """
      {wait: true, variableSets: [Corner Shop], options: {timeoutMs: 5000}, test: [{stepId: navigate, variables: [{type: string, value: /login}]},
        {stepId: fill, variables: [{nameRef: KEY}, {type: css, value: '{{SHOP_EMAIL}}'}]}, {stepId: text_is, variables: [{type: css, value: '{{SHOP_EMAIL}}'}, {type: string, value: nope}]}]}
      """
    Then the answer is "200" and shows "it was \"••••••\""
    And the page does not show the text "{{LIMITED_SECRET}}"

  @SEC-06
  Scenario: Secrets can come from the server environment
    Given I navigate to "/fresh"
    When I send "POST" to "/api/variable-sets" as "editor" with:
      """
      {name: Not a secret, variables: [{name: A, type: secret, source: env, value: PATH}]}
      """
    Then the answer is "400" and shows "must be named GWT_SECRET_"
    When I send "POST" to "/api/variable-sets" as "editor" with:
      """
      {name: Environment, variables: [{name: PASSWORD, type: secret, source: env, value: GWT_SECRET_SAMPLE_SHOP}]}
      """
    Then the answer is "201" and shows "allowedOrigins: - {{BASE_URL}}"
    When I send "POST" to "/api/execute" as "runner" with:
      """
      {wait: true, variableSets: [Corner Shop, Environment], tests: [Reviews load on request]}
      """
    Then the answer is "200" and shows "status: passed"

  @SEC-08 @SEC-09 @SEC-10
  Scenario: Keys carry a role, are shown once, and can be revoked
    Given I navigate to "/fresh?sign-in=key"
    Then I can see "{{SIGN_IN_PAGE}}" contains "Sign in with an API key"
    When I enter "wrong" into "{{KEY_FIELD}}"
    And I click the button named "Sign in"
    Then I can see "{{ALERT}}" is "This API key is not valid"
    When I send "POST" to "/api/keys" as "admin" with "{name: Reader, role: viewer}"
    Then the answer is "201"
    When I remember the text of "{{ANSWER_TOKEN}}" as "KEY"
    And I remember the text of "{{ANSWER_ID}}" as "KEY_ID"
    And I send "GET" to "/api/keys" as "admin"
    Then the answer is "200" and shows "name: Reader"
    And the page does not show the text "{{KEY}}"
    When I open the platform at "tests"
    And I enter "{{KEY}}" into "{{KEY_FIELD}}"
    And I click the button named "Sign in"
    Then I can see "{{MENU}}" contains "Reader (viewer)"
    And I cannot see "{{NEW_TEST_LINK}}"
    And I cannot see "{{MENU_ACCESS}}"
    And I cannot see "{{MENU_SETTINGS}}"
    When I send "DELETE" to "/api/keys/{{KEY_ID}}" as "admin"
    Then the answer is "204"
    When I open the platform at "tests"
    Then I can see "{{KEY_FIELD}}"
    And I cannot see "{{MENU}}"

  @SEC-09 @OPS-04 @WEB-01
  Scenario: Create and revoke a key on the Access page, and sign out
    Given I navigate to "/fresh"
    When I enter "{{ADMIN_USERNAME}}" into "{{USERNAME_FIELD}}"
    And I enter "wrong" into "{{PASSWORD_FIELD}}"
    And I click the button named "Sign in"
    Then I can see "{{ALERT}}" is "The username or password is wrong"
    When I enter "{{ADMIN_PASSWORD}}" into "{{PASSWORD_FIELD}}"
    And I click the button named "Sign in"
    And I click the link named "Access"
    And I enter "Build server" into "{{KEY_NAME}}"
    And I choose "Runner: also run tests" from "{{KEY_ROLE}}"
    And I click the button named "Create key"
    Then I can see "{{NEW_KEY}}" matches the pattern "^gwt_[\\w-]{43}$"
    When I click on "{{REVOKE_BUILD_SERVER}}"
    And I click on "{{CONFIRM_BUTTON}}"
    Then I cannot see "{{BUILD_SERVER_KEY}}"
    When I click the button named "Sign out"
    Then I can see "{{PASSWORD_FIELD}}"

  @SEC-08
  Scenario: Each role can do its own work and no more
    Given I navigate to "/fresh"
    When I send "GET" to "/api/health" as "nobody"
    Then the answer is "200" and shows "ok: true"
    When I send "GET" to "/api/tests" as "nobody"
    Then the answer is "401"
    When I send "GET" to "/api/session" as "viewer"
    Then the answer is "200" and shows "role: viewer"
    When I send "POST" to "/api/execute" as "viewer" with "{suites: [Smoke]}"
    Then the answer is "403" and shows "needs the runner role"
    When I send "POST" to "/api/suites" as "runner" with "{name: No}"
    Then the answer is "403" and shows "needs the editor role"
    When I send "GET" to "/api/keys" as "editor"
    Then the answer is "403" and shows "needs the admin role"
    When I send "PUT" to "/api/design-tokens/site" as "editor" with "{library: plug-and-playwright}"
    Then the answer is "403"
