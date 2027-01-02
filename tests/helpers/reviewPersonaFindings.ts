import type { ReviewFinding } from "@shared/rigor";

export const PERSONA_ASK_FINDINGS: ReviewFinding[] = [
  {
    id: "F2",
    severity: "warning",
    file: "src/meter.ts",
    line: 40,
    text: "the copy says Later",
    action: "ask-user",
    personas: ["Accessibility"],
  },
  {
    id: "F3",
    severity: "warning",
    file: "src/meter.ts",
    line: 41,
    text: "the label hides its unit",
    action: "ask-user",
    personas: ["Interface"],
  },
  {
    id: "F4",
    severity: "warning",
    file: "src/meter.ts",
    line: 42,
    text: "the copy omits its source",
    action: "ask-user",
    personas: ["Documentation"],
  },
];
