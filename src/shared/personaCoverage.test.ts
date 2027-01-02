import { expect, it } from "vitest";
import { validationReviewSchema } from "./liveValidation";

// INAF-7: a review record keeps each persona's version and names every persona on a finding.
it("keeps persona coverage and finding names, and requires a reason when a persona was not reached", () => {
  const record = {
    kind: "review",
    head: "0123456789abcdef0123456789abcdef01234567",
    revision: 0,
    code: "findings",
    findings: [
      {
        id: "F1",
        severity: "warning",
        action: "auto-fix",
        text: "The total is rounded twice.",
        personas: ["Totals", "Accounting"],
      },
    ],
    personaCoverage: [
      {
        id: "review/Totals",
        state: "not-reached",
        head: "0123456789abcdef0123456789abcdef01234567",
        textRevision: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        reason: "The checklist was unavailable.",
      },
    ],
    coverage: "complete",
    coverageReason: "The required scenarios were read.",
    effects: [],
    omitted: [],
    verdict: "inconclusive",
    reason: "The review could not finish.",
  };
  expect(validationReviewSchema.parse(record).personaCoverage).toEqual(record.personaCoverage);
  expect(validationReviewSchema.parse(record).findings?.[0]?.personas).toEqual([
    "Totals",
    "Accounting",
  ]);
  expect(
    validationReviewSchema.safeParse({
      ...record,
      personaCoverage: [{ ...record.personaCoverage[0], reason: undefined }],
    }).success,
  ).toBe(false);
});
