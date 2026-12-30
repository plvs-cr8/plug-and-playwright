Feature: Writing tests, suites and steps in the web UI

  @STP-01 @STP-03 @STP-04 @TST-01 @TST-02 @WEB-01 @WEB-02 @WEB-04 @RES-01 @OPS-01 @OPS-04 @OPS-10
  Scenario: Write a test, put it in a suite and run it
    Given I am signed in to a fresh platform
    Then there are "4" of "{{LIST_ROWS}}"
    When I click the link named "New test"
    And I enter "{{NEW_TEST}}" into "{{NAME_FIELD}}"
    And I add the step "navigate"
    And I enter "/login" into "{{URL_VALUE}}"
    And I add the step "text_is"
    And I enter "{{HEADING}}" into "{{TARGET_VALUE}}"
    And I enter "Sign in" into "{{EXPECTED_VALUE}}"
    And I choose "But" from "{{SECOND_STEP_KEYWORD}}"
    And I tick "{{SMOKE_CHECKBOX}}"
    And I click the button named "Save test"
    And I wait until "{{HEADING}}" contains "{{NEW_TEST}}"
    Then the page shows the text "A run must supply: BASE_URL"
    And I can see "{{CSS_TYPE_LABEL}}" is "css"
    When I open the platform at "suites"
    Then the page shows the text "5 tests"
    When I open the platform at "tests"
    And I click the link named "{{NEW_TEST}}"
    And I click on "{{RUN_LINK}}"
    Then I can see "{{RUN_REQUEST}}" contains "{{NEW_TEST}}"
    And I can see "{{RUN_REQUEST}}" contains "Corner Shop"
    When I click the button named "Run 1 test"
    Then I can see "{{RESULT_STATUS}}" contains "Passed"
    And I can see "{{RESULT_HEADER}}" contains "1 of 1 passed"
    And I can see "{{SECOND_RESULT_KEYWORD}}" is "But"

  @TST-03
  Scenario: Problems in a saved test are shown and can be fixed
    Given I am signed in to a fresh platform
    When I click the link named "New test"
    And I enter "{{BROKEN_TEST}}" into "{{NAME_FIELD}}"
    And I add the step "navigate"
    And I enter "/login" into "{{URL_VALUE}}"
    And I add the step "click on"
    And I click the button named "Save test"
    And I wait until "{{HEADING}}" contains "{{BROKEN_TEST}}"
    Then I can see "{{STEP_ISSUE}}" contains "needs a value for \"target\""
    When I open the platform at "tests"
    Then I can see "{{BROKEN_TEST_STATUS}}" contains "1 problem"
    When I click the link named "{{BROKEN_TEST}}"
    And I click on "{{SECOND_STEP_VALUE}}"
    And I enter "{{SHOP_SIGN_IN}}" into "{{TARGET_VALUE}}"
    And I click the button named "Save test"
    Then I can see "{{SAVED_NOTICE}}" is "Saved"
    And I cannot see "{{STEP_ISSUE}}"

  @TST-02 @RUN-04 @WEB-03
  Scenario: Order the tests of a suite, run it, and delete it
    Given I am signed in to a fresh platform
    When I click the link named "Suites"
    And I click the link named "New suite"
    And I enter "{{NEW_SUITE}}" into "{{NAME_FIELD}}"
    And I choose "Reviews load on request" from "{{ADD_TEST_TO_SUITE}}"
    And I choose "A wrong password is refused" from "{{ADD_TEST_TO_SUITE}}"
    And I click the button named "Move A wrong password is refused up"
    And I click the button named "Save suite"
    And I wait until "{{HEADING}}" contains "{{NEW_SUITE}}"
    Then I can see "{{FIRST_ROW}}" contains "A wrong password is refused"
    When I click on "{{RUN_LINK}}"
    And I click the button named "Run 2 tests"
    Then I can see "{{RESULT_HEADER}}" contains "2 of 2 passed"
    When I open the platform at "suites"
    And I click the link named "{{NEW_SUITE}}"
    And I click the button named "Remove Reviews load on request"
    And I click the button named "Save suite"
    Then I can see "{{SAVED_NOTICE}}" is "Saved"
    When I click the button named "Delete"
    Then I can see "{{QUESTION}}" contains "This cannot be undone."
    When I click on "{{CONFIRM_BUTTON}}"
    And I wait until "{{HEADING}}" contains "Suites"
    Then the page does not show the text "{{NEW_SUITE}}"
    When I open the platform at "tests"
    Then there are "4" of "{{LIST_ROWS}}"
    When I enter "reviews" into "{{FIND_TEST}}"
    Then there are "1" of "{{LIST_ROWS}}"

  @STP-05 @STP-07
  Scenario: Build a step from others, use it, and keep it while it is used
    Given I am signed in to a fresh platform
    When I click the link named "Steps"
    And I click the link named "New step"
    And I enter "I look for \"<term:string>\"" into "{{STEP_PHRASE}}"
    And I enter "look_for" into "{{STEP_KEY}}"
    And I add the step "page_contains"
    And I choose "Variable" from "{{TEXT_SOURCE}}"
    And I enter "term" into "{{TEXT_VARIABLE}}"
    And I click the button named "Save step"
    And I wait until "{{HEADING}}" contains "look_for"
    And I send "POST" to "/api/tests" as "editor" with:
      """
      {name: Uses my step, steps: [
        {stepId: navigate, variables: [{type: string, value: /login}]}, {stepId: look_for, variables: [{type: string, value: Password}]}]}
      """
    Then the answer is "201"
    When I send "POST" to "/api/execute" as "runner" with "{tests: [Uses my step], variableSets: [Corner Shop], wait: true}"
    Then the answer is "200" and shows "status: passed"
    When I open the platform at "steps"
    And I enter "look for" into "{{SEARCH_STEPS}}"
    And I click the link named "Edit"
    And I click the button named "Delete"
    And I click on "{{CONFIRM_BUTTON}}"
    Then I can see "{{ALERT}}" contains "This step is used by test \"Uses my step\""

  @WEB-03
  Scenario: Unsaved changes are never lost without asking
    Given I am signed in to a fresh platform
    When I click the link named "Reviews load on request"
    And I enter "Changed" into "{{NAME_FIELD}}"
    And I click the link named "Suites"
    Then I can see "{{QUESTION}}" contains "Leave without saving?"
    When I click the button named "Keep editing"
    Then I can see "{{NAME_FIELD}}" is "Changed"
    When I click the link named "Suites"
    And I click the button named "Leave without saving"
    Then I can see "{{HEADING}}" is "Suites"
    When I go back
    Then I can see "{{HEADING}}" is "Reviews load on request"
