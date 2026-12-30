Feature: Variable sets, and how a run finds its values

  @VAR-01 @VAR-02 @WEB-02 @SEC-02
  Scenario: Make a variable set with every type
    Given I am signed in to a fresh platform
    When I click the link named "Variables"
    And I click the link named "New set"
    And I enter "Staging" into "{{NAME_FIELD}}"
    And I click the button named "Add variable"
    And I enter "PRICE" into "{{FIRST_NAME}}"
    And I choose "number" from "{{FIRST_TYPE}}"
    And I enter "a lot" into "{{FIRST_VALUE}}"
    And I click the button named "Save set"
    Then I can see "{{ALERT}}" contains "is not a number"
    When I enter "12.5" into "{{FIRST_VALUE}}"
    And I click the button named "Add variable"
    And I enter "DAY" into "{{SECOND_NAME}}"
    And I choose "date" from "{{SECOND_TYPE}}"
    And I enter "today+7d" into "{{SECOND_VALUE}}"
    And I click the button named "Add variable"
    And I enter "BUTTON" into "{{THIRD_NAME}}"
    And I choose "css" from "{{THIRD_TYPE}}"
    And I enter "{{SAMPLE_SELECTOR}}" into "{{THIRD_VALUE}}"
    And I click the button named "Add variable"
    And I enter "BRAND" into "{{FOURTH_NAME}}"
    And I choose "color" from "{{FOURTH_TYPE}}"
    And I enter "#0b6e4f" into "{{FOURTH_VALUE}}"
    And I click the button named "Add variable"
    And I enter "PASSWORD" into "{{FIFTH_NAME}}"
    And I choose "secret" from "{{FIFTH_TYPE}}"
    And I enter "{{NEW_SECRET}}" into "{{SECRET_VALUE}}"
    And I click the button named "Save set"
    Then I can see "{{ALERT}}" contains "list at least one site"
    When I enter "https://staging.example.com" into "{{SECRET_SITES}}"
    And I click the button named "Save set"
    And I wait until "{{HEADING}}" contains "Staging"
    Then I can see "{{SECRET_VALUE}}" is ""
    When I open the platform at "variable-sets"
    Then there are "5" of "{{STAGING_VARIABLES}}"
    And I can see "{{STAGING_CSS_CLASS}}" is "{{SAMPLE_CLASS}}"
    And I can see "{{STAGING_SECRET}}" contains "PASSWORD"
    And the "background-color" of "{{STAGING_COLOR}}" is the color "#0b6e4f"
    And the page does not show the text "{{NEW_SECRET}}"

  @VAR-02 @VAR-03 @VAR-04 @VAR-05 @VAR-06 @VAR-07
  Scenario: Later sets and single variables win, and values can refer to each other
    Given I navigate to "/fresh"
    When I send "POST" to "/api/variable-sets" as "editor" with:
      """
      {name: Second, variables: [{name: USERNAME, type: string, value: second}, {name: GREETING, type: string, value: 'Hello <<USERNAME>>'}]}
      """
    Then the answer is "201"
    When I send "POST" to "/api/execute" as "runner" with:
      """
      {wait: true, variableSets: [Corner Shop, Second],
        variables: [{set: Corner Shop, nameRef: USERNAME, as: FIRST}, {name: DAY, type: date, value: '2026-01-31'}],
        test: [{stepId: navigate, variables: [{type: string, value: /login}]},
        {stepId: fill, variables: [{type: string, value: '<<GREETING>> <<FIRST>> <<DAY>>'}, {type: css, value: '{{SHOP_EMAIL}}'}]},
        {stepId: text_is, variables: [{type: css, value: '{{SHOP_EMAIL}}'}, {type: string, value: 'Hello second sam@example.com 2026-01-31'}]},
        {stepId: remember, variables: [{type: css, value: '{{HEADING}}'}, {type: string, value: TITLE}]},
        {stepId: fill, variables: [{nameRef: '#TITLE'}, {type: css, value: '{{SHOP_EMAIL}}'}]},
        {stepId: text_is, variables: [{type: css, value: '{{SHOP_EMAIL}}'}, {type: string, value: Sign in}]}]}
      """
    Then the answer is "200" and shows "status: passed"
    When I send "POST" to "/api/execute" as "runner" with:
      """
      {wait: true, variableSets: [Second, Corner Shop], variables: [{name: USERNAME, type: string, value: third}],
        test: [{stepId: navigate, variables: [{type: string, value: /login}]},
        {stepId: fill, variables: [{nameRef: GREETING}, {type: css, value: '{{SHOP_EMAIL}}'}]},
        {stepId: text_is, variables: [{type: css, value: '{{SHOP_EMAIL}}'}, {type: string, value: Hello third}]}]}
      """
    Then the answer is "200" and shows "status: passed"
