import { expect, it } from "vitest";
import { PERSONA_ASK_FINDINGS } from "../../../tests/helpers/reviewPersonaFindings";
import { reviewCardHandoff } from "./reviews";

it("puts the three persona findings in one tagged handoff for the decision card (INAF-7)", () => {
  expect(
    reviewCardHandoff("Review the meter", "Keep the unit clear", PERSONA_ASK_FINDINGS),
  ).toEqual({
    excerpt:
      'Your review of "Review the meter" holds 3 findings for the captain. The builder\'s goal: "Keep the unit clear" Put all findings on one decision card for this round, and show each finding\'s persona names beside it.',
    findings: [
      "F2 warning src/meter.ts:40 [Accessibility] the copy says Later - ask-user",
      "F3 warning src/meter.ts:41 [Interface] the label hides its unit - ask-user",
      "F4 warning src/meter.ts:42 [Documentation] the copy omits its source - ask-user",
    ],
  });
});
