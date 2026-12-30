Feature: Built-in steps on the example shop

  @STP-01 @STP-02 @VAR-05
  Scenario: Steps for pages, tabs, frames and windows
    Given I am signed in to the shop front
    And the window is "800" by "600" pixels
    When I click the link named "Tools"
    And I wait until the address contains "/tools"
    Then the address is "{{BASE_URL}}/tools"
    And the page title is "Tools · Corner Shop"
    When I go back
    Then I can see "{{WELCOME}}"
    When I go forward
    Then the address contains "tools"
    When I reload the page
    And I wait until the network is quiet
    And I switch to the frame "{{HELP_FRAME}}"
    Then I can see "{{HELP_TEXT}}" is "We are here to help"
    When I switch back to the main page
    Then I cannot see "{{HELP_TEXT}}"
    When I click on "{{HELP_WINDOW_LINK}}"
    And I switch to tab "2"
    Then I can see "{{HELP_TEXT}}" contains "here to"
    When I switch to tab "1"
    Then I can see "{{HELP_FRAME}}"

  @STP-02
  Scenario: Steps for fields and controls
    Given I am signed in to the shop front
    And I navigate to "/tools"
    When I upload a file named "note.txt" containing "hi" to "{{FILE_FIELD}}"
    Then I can see "{{FILE_NAME}}" is "note.txt"
    When I focus "{{NOTES}}"
    Then "{{NOTES}}" has focus
    When I type "abc" into "{{NOTES}}" key by key
    And I press the "Backspace" key
    Then I can see "{{NOTES}}" is "ab"
    When I press the "End" key in "{{NOTES}}"
    And I clear "{{NOTES}}"
    Then I can see "{{NOTES}}" is ""
    And "{{DISABLED_BUTTON}}" is disabled
    And "{{ERROR_BUTTON}}" is enabled
    When I wait until "{{ERROR_BUTTON}}" is enabled
    Then the browser console has no errors
    And clicking "{{RECEIPT}}" downloads a file named "receipt.txt"
    When I double click on "{{HEADING}}"
    And I right click on "{{HEADING}}"
    And I hover over "{{HEADING}}"
    And I drag "{{HEADING}}" onto "{{NOTES}}"
    Then I take a screenshot

  @STP-02 @VAR-04
  Scenario: Steps for checking and waiting
    Given I am signed in to the shop front
    Then I can see "{{HEADING}}" is not "Something else"
    And I can see "{{PRICE}}" matches the pattern "^£[\\d,.]+$"
    And I can see "{{PRICE}}" is more than "1234"
    And I can see "{{PRICE}}" is less than "1235"
    And I can see "{{DELIVERY}}" is the date "today+7d" written as "D MMM YYYY"
    And the "background-color" of "{{ORDER_BUTTON}}" is the color "rgb(11 110 79)"
    And the style "font-size" of "{{ORDER_BUTTON}}" is "16px"
    And the "href" of "{{SHOP_SIGN_OUT}}" is "/logout"
    And the page shows the text "Hello, Sam"
    But the page does not show the text "Goodbye"
    When I choose "Large" from "{{SIZE}}"
    Then I can see "{{SIZE}}" is "Large"
    When I tick "{{GIFT}}"
    Then "{{GIFT}}" is ticked
    When I untick "{{GIFT}}"
    Then "{{GIFT}}" is not ticked
    When I scroll to "{{ORDER_BUTTON}}"
    And I click the button named "Load reviews"
    And I wait until "{{SPINNER}}" appears
    And I wait until "{{SPINNER}}" disappears
    And I wait until there are "3" of "{{REVIEW_ITEMS}}"
    Then there are "3" of "{{REVIEW_ITEMS}}"
    When I wait until "{{REVIEWS}}" contains "Fine"
    And I wait "0.1" seconds
    And I click on "{{SHOP_SIGN_OUT}}" and wait for a response from "/login"
    Then I can see "{{SHOP_EMAIL}}"

  @STP-02 @VAR-06 @SEC-07
  Scenario: Steps for dialogs, remembered text and sessions
    Given I am signed in to the shop front
    And I will dismiss the next dialog
    When I click on the text "Place order"
    Then the last dialog said "Place this order?"
    And I cannot see "{{ORDER_CONFIRMATION}}"
    Given I will accept the next dialog
    When I click on "{{ORDER_BUTTON}}"
    And I remember the text of "{{ORDER_NUMBER}}" as "ORDER"
    Then I can see "{{ORDER_CONFIRMATION}}" contains "Order {{ORDER}}"
    When I enter "{{ORDER}}" into "{{FIND_ORDER}}"
    Then I can see "{{FOUND_ORDER}}" is "Found it"
    Given I am logged out everywhere
    Then I can see "{{SHOP_EMAIL}}"
    Given the cookie "demo" is "yes"
    And I navigate to "/"
    Then I can see "{{WELCOME}}"
    # A one-time code needs a secret, so it is tried in a run on a copy of the platform.
    When I navigate to "/fresh"
    And I send "POST" to "/api/execute" as "runner" with:
      """
      {wait: true, variableSets: [Corner Shop],
        variables: [{name: OTP, type: secret, value: {{ONE_TIME_KEY}}, allowedOrigins: ['{{BASE_URL}}']}],
        test: [{stepId: navigate, variables: [{type: string, value: /login}]},
        {stepId: enter_code, variables: [{nameRef: OTP}, {type: css, value: '{{SHOP_EMAIL}}'}]},
        {stepId: text_matches, variables: [{type: css, value: '{{SHOP_EMAIL}}'}, {type: string, value: '^\d{6}$'}]}]}
      """
    Then the answer is "200" and shows "status: passed"
    And the page does not show the text "{{ONE_TIME_KEY}}"
