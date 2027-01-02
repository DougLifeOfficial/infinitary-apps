import { expect, it } from "vitest";
import { mergeReviewFindings } from "./rigor";

// INAF-7: repeated reports of the same defect keep every persona and the strongest severity.
it("merges only the same named defect at the same file and line without weakening its action", () => {
  const first = {
    id: "F1",
    severity: "warning" as const,
    action: "auto-fix" as const,
    file: "src/shared/liveValidation.ts",
    line: 12,
    text: "The total is rounded twice.",
    personas: ["Payments"],
  };
  const second = {
    ...first,
    severity: "error" as const,
    action: "ask-user" as const,
    personas: ["Accounting"],
  };
  const separate = { ...second, id: "F2", text: "The tax is missing." };
  expect(mergeReviewFindings([first, second, separate])).toEqual([
    { ...first, severity: "error", action: "ask-user", personas: ["Payments", "Accounting"] },
    separate,
  ]);
});
