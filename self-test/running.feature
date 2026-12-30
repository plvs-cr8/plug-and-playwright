Feature: Running tests and reading the results

  @RUN-01 @RUN-04 @RUN-05 @RUN-09 @RES-01 @RES-02 @WEB-04
  Scenario: Choose what to run and how
    Given I am signed in to a fresh platform
    When I click on "{{MENU_RUN}}"
    Then I can see "{{HEADING}}" is "Run tests"
    When I tick "{{RUN_SMOKE_SUITE}}"
    And I tick "{{RUN_REVIEWS_TEST}}"
    And I choose "After every step" from "{{SCREENSHOTS_CHOICE}}"
    And I enter "4" into "{{WORKERS_FIELD}}"
    And I enter "20" into "{{TIMEOUT_FIELD}}"
    Then I can see "{{RUN_REQUEST}}" contains "every-step"
    And I can see "{{RUN_REQUEST}}" contains "20000"
    When I click the button named "Run 4 tests"
    Then I can see "{{RESULT_STATUS}}" contains "Passed"
    And I can see "{{RESULT_HEADER}}" contains "4 of 4 passed"
    And there are "4" of "{{RESULT_TESTS}}"
    When I click on "{{FIRST_RESULT}}"
    Then I can see "{{FIRST_STEP_PICTURE}}"
    And I can see "{{MAIN}}" contains "Variables used"
    When I click the link named "Results"
    Then I can see "{{FIRST_ROW}}" contains "4 of 4 passed"

  @RUN-03 @TST-03
  Scenario: A run asks for the variables it lacks
    Given I am signed in to a fresh platform
    When I send "POST" to "/api/tests" as "editor" with:
      """
      {name: Needs a color, steps: [{stepId: navigate, variables: [{type: string, value: /login}]},
        {stepId: page_contains, variables: [{nameRef: WORD}]}]}
      """
    And I open the platform at "tests"
    And I tick "{{SELECT_COLOR_TEST}}"
    And I click the button named "Run selected (1)"
    Then I can see "{{MISSING_VARIABLES}}" contains "WORD"
    When I click the button named "Run 1 test"
    Then I can see "{{ALERT}}" contains "Nothing was run"
    When I click on "{{ADD_MISSING_WORD}}"
    And I enter "Email" into "{{NEW_VALUE}}"
    And I click the button named "Run 1 test"
    Then I can see "{{RESULT_STATUS}}" contains "Passed"

  @RES-01 @RES-02 @RUN-02 @RUN-07 @API-02
  Scenario: A failure explains itself, with a picture, and skips the rest
    Given I navigate to "/fresh"
    When I send "POST" to "/api/execute" as "runner" with:
      """
      {name: Wrong heading, wait: true, variableSets: [Corner Shop], options: {timeoutMs: 5000},
        test: [{stepId: navigate, variables: [{type: string, value: /login}]},
        {stepId: text_is, variables: [{type: css, value: '{{HEADING}}'}, {type: string, value: Welcome}]},
        {stepId: click, variables: [{type: css, value: '{{SHOP_SIGN_IN}}'}]}]}
      """
    Then the answer is "200" and shows "status: failed"
    And I can see "{{ANSWER}}" contains "status: skipped"
    When I remember the text of "{{ANSWER_ID}}" as "RUN"
    And I send "GET" to "/api/runs/{{RUN}}/screenshots/0-1.png" as "viewer"
    Then the answer is "200" and shows "image/png"
    When I send "GET" to "/api/runs?limit=5" as "viewer"
    Then the answer is "200" and shows "name: Wrong heading"
    When I open the platform at "runs/{{RUN}}"
    And I enter "{{ADMIN_USERNAME}}" into "{{USERNAME_FIELD}}"
    And I enter "{{ADMIN_PASSWORD}}" into "{{PASSWORD_FIELD}}"
    And I click the button named "Sign in"
    Then I can see "{{FAILURE_REASON}}" contains "Expected \"Welcome\", but it was \"Sign in\""
    And I can see "{{FAILED_STEP_PICTURE}}"
    And I can see "{{RESULT_HEADER}}" contains "0 of 1 passed"

  @RUN-03 @RUN-06 @OPS-07 @VAR-01
  Scenario: Nothing runs when the request has a mistake
    Given I navigate to "/fresh"
    When I send "POST" to "/api/execute" as "runner" with "{suites: [Smoke]}"
    Then the answer is "422" and shows "Nothing was run"
    And I can see "{{ANSWER}}" contains "variable: PASSWORD"
    When I send "POST" to "/api/execute" as "runner" with "{variables: [{name: N, type: number, value: x}], test: [{stepId: reload}]}"
    Then the answer is "400" and shows "is not a number"
    When I send "POST" to "/api/execute" as "runner" with "{test: [{stepId: reload}], options: {timeoutMs: 121000}}"
    Then the answer is "400" and shows "timeoutMs"
    When I send "POST" to "/api/execute" as "runner" with "{test: [{stepId: reload}], options: {browser: netscape}}"
    Then the answer is "400" and shows "browser"
    When I send "GET" to "/api/runs" as "viewer"
    Then the answer is "200" and shows "[]"

  @RUN-07 @RUN-08
  Scenario: Follow a run and cancel it
    Given I am signed in to a fresh platform
    When I send "POST" to "/api/execute" as "runner" with:
      """
      {name: A long wait, test: [{stepId: wait_seconds, variables: [{type: number, value: 100}]}]}
      """
    Then the answer is "202" and shows "status: running"
    When I remember the text of "{{ANSWER_ID}}" as "RUN"
    And I send "GET" to "/api/runs/{{RUN}}" as "viewer"
    Then the answer is "200" and shows "status: running"
    When I open the platform at "runs/{{RUN}}"
    And I click the button named "Cancel run"
    Then I can see "{{RESULT_STATUS}}" contains "Cancelled"
    When I send "POST" to "/api/execute" as "runner" with "{test: [{stepId: wait_seconds, variables: [{type: number, value: 100}]}]}"
    And I remember the text of "{{ANSWER_ID}}" as "OTHER"
    And I send "POST" to "/api/runs/{{OTHER}}/cancel" as "runner"
    Then the answer is "200" and shows "status: cancelled"

  @TST-04 @TST-05 @TST-06 @API-02
  Scenario: Inspect a page and get selectors that work
    Given I navigate to "/fresh"
    When I send "POST" to "/api/inspect" as "runner" with "{url: /login, variableSets: [Corner Shop], query: button}"
    Then the answer is "200" and shows "css: \"{{SHOP_SIGN_IN}}\""
    And I can see "{{ANSWER}}" contains "reliability: strong"
    When I send "POST" to "/api/inspect" as "runner" with:
      """
      {variableSets: [Corner Shop], includeHidden: true,
        steps: [{stepId: shop_sign_in, variables: [{nameRef: USERNAME}, {nameRef: PASSWORD}]}]}
      """
    Then the answer is "200" and shows "Place order"
    And I can see "{{ANSWER}}" contains "spinner"
    And the page does not show the text "{{PASSWORD_START}}"
    When I send "POST" to "/api/inspect" as "runner" with:
      """
      {url: /login, variableSets: [Corner Shop], options: {timeoutMs: 5000}, steps: [{stepId: click, variables: [{type: css, value: '{{MISSING_ELEMENT}}'}]}]}
      """
    Then the answer is "200" and shows "so this is the page it failed on"
