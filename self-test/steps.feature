# Each scenario here is a step made from other steps, stored as a custom step. See README.md.
@steps
Feature: Steps made for these tests

  @fresh_platform
  Scenario: Given I am signed in to a fresh platform
    Starts a clean copy of the platform with the example shop in it, and signs in to it.

    Given I navigate to "/fresh"
    When I enter "{{ADMIN_USERNAME}}" into "{{USERNAME_FIELD}}"
    And I enter "{{ADMIN_PASSWORD}}" into "{{PASSWORD_FIELD}}"
    And I click the button named "Sign in"
    Then I am logged in and can see "{{MENU}}"

  @platform_page
  Scenario: When I open the platform at "<page>"
    Opens a page of this test's copy of the platform, such as tests or runs.

    When I navigate to "/platform#/{{page}}"

  @sample_shop
  Scenario: Given I am signed in to the shop front
    Signs in to the example shop with the Corner Shop variables.

    Given I navigate to "/login"
    And I log in as "{{USERNAME}}" with password "{{PASSWORD}}" using "{{SHOP_EMAIL}}", "{{SHOP_PASSWORD}}" and "{{SHOP_SIGN_IN}}"
    Then I am logged in and can see "{{SHOP_SIGN_OUT}}"

  @add_step
  Scenario: When I add the step "<name>"
    Picks the first step the picker finds.

    When I click the button named "Add step"
    And I enter "{{name}}" into "{{DIALOG_SEARCH}}"
    And I press the "Enter" key in "{{DIALOG_SEARCH}}"
    Then I cannot see "{{DIALOG}}"

  @send
  Scenario: When I send "<method>" to "<address>" as "<role>"
    Sends a request to this test's copy of the platform with the API key of a role.

    Given I navigate to "/console"
    When I choose "{{role}}" from "{{SEND_AS}}"
    And I choose "{{method}}" from "{{SEND_METHOD}}"
    And I enter "{{address}}" into "{{SEND_ADDRESS}}"
    And I click on "{{SEND_BUTTON}}"
    Then I wait until "{{ANSWER_STATUS}}" appears

  @send_body
  Scenario: When I send "<method>" to "<address>" as "<role>" with "<body>"
    The same, with a body written as YAML.

    Given I navigate to "/console"
    When I choose "{{role}}" from "{{SEND_AS}}"
    And I choose "{{method}}" from "{{SEND_METHOD}}"
    And I enter "{{address}}" into "{{SEND_ADDRESS}}"
    And I enter "{{body}}" into "{{SEND_BODY}}"
    And I click on "{{SEND_BUTTON}}"
    Then I wait until "{{ANSWER_STATUS}}" appears

  @use_tool
  Scenario: When I use the MCP tool "<tool>" as "<role>" with "<arguments>"
    Connects to the MCP server with the API key of a role and calls a tool.

    When I send "MCP tool" to "{{tool}}" as "{{role}}" with "{{arguments}}"

  @answered
  Scenario: Then the answer is "<status>"
    Checks the status of the last request sent.

    Then I can see "{{ANSWER_STATUS}}" is "{{status}}"

  @answered_with
  Scenario: Then the answer is "<status>" and shows "<text>"
    Checks the status and part of the answer, which is shown as YAML.

    Then I can see "{{ANSWER}}" contains "{{text}}"
    And I can see "{{ANSWER_STATUS}}" is "{{status}}"
