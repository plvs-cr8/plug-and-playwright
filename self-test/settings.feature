Feature: The pages under Settings

  @WEB-05 @WEB-06 @WEB-09
  Scenario: Change a design token and save it for everybody
    Given I am signed in to a fresh platform
    When I click the link named "Design tokens"
    And I choose "Light theme" from "{{THEME_CHOICE}}"
    Then the "color" of "{{PAGE}}" is the color "#1b2027"
    When I choose "Dark theme" from "{{THEME_CHOICE}}"
    Then the "color" of "{{PAGE}}" is the color "#e3e7ec"
    When I choose "Light theme" from "{{THEME_CHOICE}}"
    And I click on "{{TEXT_TOKEN}}"
    And I enter "{{TEXT_COLOR}}" into "{{TOKEN_VALUE}}"
    Then the "color" of "{{PAGE}}" is the color "{{TEXT_COLOR}}"
    When I enter "banana" into "{{TOKEN_VALUE}}"
    Then I can see "{{ALERT}}" contains "needs a color"
    And the "color" of "{{PAGE}}" is the color "{{TEXT_COLOR}}"
    When I enter "#dddddd" into "{{TOKEN_VALUE}}"
    Then the page shows the text "Hard to read together"
    When I enter "{{SAVED_TEXT_COLOR}}" into "{{TOKEN_VALUE}}"
    Then the "color" of "{{PAGE}}" is the color "{{SAVED_TEXT_COLOR}}"
    When I click the button named "Save version"
    Then I can see "{{SAVED_NOTICE}}" contains "Saved."
    When I send "GET" to "/design-tokens.active.css" as "nobody"
    Then the answer is "200" and shows "--color-text: light-dark({{SAVED_TEXT_COLOR}}, #e3e7ec)"

  @WEB-07 @WEB-08
  Scenario: Import, compare, export and choose versions
    Given I am signed in to a fresh platform
    When I click the link named "Design tokens"
    Then clicking "{{EXPORT_LINK}}" downloads a file named "plug-and-playwright-v1.tokens.json"
    When I click the button named "New version"
    And I enter "Square" into "{{VERSION_TITLE}}"
    And I tick "{{FROM_FILE}}"
    And I upload a file named "square.tokens.json" containing "{\"radius\":{\"control\":{\"$type\":\"dimension\",\"$value\":\"0\"}}}" to "{{TOKEN_FILE}}"
    Then I can see "{{IMPORT_CHANGES}}" contains "radius.control"
    When I click the button named "Create version"
    Then I can see "{{TOKEN_LIBRARY}}" contains "v2 · Square"
    And the style "border-top-left-radius" of "{{MAIN_FORM_BUTTON}}" is "0px"
    When I click on "{{COMPARE_TAB}}"
    Then I can see "{{TOKEN_CHANGES}}" contains "radius.control"
    When I click on "{{VERSIONS_TAB}}"
    And I click the button named "Use v1"
    Then the page shows the text "The interface now uses v1."
    When I click the link named "Tests"
    Then the style "border-top-left-radius" of "{{MAIN_BUTTON}}" is "6px"

  @WEB-07 @WEB-08 @WEB-09 @API-01
  Scenario: Manage design tokens through the API
    Given I navigate to "/fresh"
    When I send "POST" to "/api/design-tokens/libraries" as "admin" with:
      """
      {id: night, title: Night, tokens: {color: {dark: {text: {$type: color, $value: white}}}}}
      """
    Then the answer is "201"
    When I send "PUT" to "/api/design-tokens/libraries/night" as "admin" with "{title: Late night}"
    And I send "GET" to "/api/design-tokens/libraries" as "viewer"
    Then the answer is "200" and shows "title: Late night"
    When I send "POST" to "/api/design-tokens/libraries/night/versions" as "admin" with "{from: v1, title: Copy}"
    Then the answer is "201"
    When I send "PUT" to "/api/design-tokens/libraries/night/versions/v2" as "admin" with:
      """
      {tokens: {color: {dark: {text: {$type: color, $value: 'url(//evil.example)'}}}}}
      """
    Then the answer is "422" and shows "color.dark.text"
    When I send "PUT" to "/api/design-tokens/libraries/night/versions/v2" as "admin" with:
      """
      {tokens: {color: {dark: {text: {$type: color, $value: ivory}}}}}
      """
    And I send "GET" to "/api/design-tokens/libraries/night/versions/latest" as "viewer"
    Then the answer is "200" and shows "ivory"
    When I send "POST" to "/api/design-tokens/compare" as "viewer" with "{from: night@v1, to: night@v2}"
    Then the answer is "200" and shows "changed: 1"
    When I send "POST" to "/api/design-tokens/preview" as "viewer" with "{tokens: {gap: {$type: dimension, $value: 4px}}}"
    Then the answer is "200" and shows "4px"
    When I send "GET" to "/api/design-tokens/libraries/night/versions/v2/file" as "viewer"
    Then the answer is "200" and shows "$value: ivory"
    When I send "PUT" to "/api/design-tokens/site" as "admin" with "{library: night}"
    And I send "DELETE" to "/api/design-tokens/libraries/night" as "admin"
    Then the answer is "409"
    When I send "PUT" to "/api/design-tokens/site" as "admin" with "{library: plug-and-playwright}"
    And I send "GET" to "/api/design-tokens/site" as "viewer"
    Then the answer is "200" and shows "library: plug-and-playwright"
    When I send "DELETE" to "/api/design-tokens/libraries/night/versions/v2" as "admin"
    Then the answer is "204"
    When I send "DELETE" to "/api/design-tokens/libraries/night" as "admin"
    Then the answer is "204"

  @WEB-10
  Scenario: Find a requirement
    Given I am signed in to a fresh platform
    When I click the link named "Requirements"
    And I enter "SEC-02" into "{{SEARCH_REQUIREMENTS}}"
    Then there are "1" of "{{REQUIREMENT_CARDS}}"
    And I can see "{{REQUIREMENT_TITLE}}" is "Never return a secret"
    When I click on "{{STEPS_CATEGORY}}"
    Then the page shows the text "No requirement in Steps matches"
    When I click the button named "Search all categories"
    Then there are "1" of "{{REQUIREMENT_CARDS}}"
