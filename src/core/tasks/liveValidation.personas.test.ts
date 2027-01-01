import { keptValidationInputSchema } from "@shared/liveValidation";
import { expect, it } from "vitest";
import { recordValidation } from "./liveValidation";

// INAF-7: the host refuses a review that omits a selected persona or covers another version.
it("requires each assigned persona at the assigned head and checklist revision", () => {
  const head = "0123456789abcdef0123456789abcdef01234567";
  const revision = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const persona = { id: "review/Payments", hash: revision };
  const context = {
    head,
    deviceId: null,
    at: 1,
    reviewer: "review-1",
    assignment: { head, revision: 0, scenarioRevision: 0, effects: [], personas: [persona] },
  };
  const input = {
    kind: "review",
    head,
    revision: 0,
    code: "clear",
    coverage: "complete",
    coverageReason: "The scenarios were read.",
    effects: [],
    omitted: [],
    verdict: "inconclusive",
    reason: "The live proof runs after code review.",
  };
  const record = (coverage: unknown[]) =>
    recordValidation(
      undefined,
      keptValidationInputSchema.parse({ ...input, personaCoverage: coverage }),
      context,
    );
  expect(() => record([])).toThrow("Persona review/Payments needs exactly one coverage entry");
  const covered = { id: persona.id, state: "clear", head, textRevision: revision };
  expect(() => record([{ ...covered, textRevision: "b".repeat(64) }])).toThrow(
    "Persona review/Payments needs coverage at the assigned head and text revision",
  );
  expect(() =>
    record([{ ...covered, state: "not-reached", reason: "The checklist could not be read." }]),
  ).toThrow("Persona review/Payments was not reached");
  expect(record([covered]).reviews[0]?.personaCoverage).toEqual([covered]);

  const finding = {
    id: "F1",
    severity: "warning",
    action: "auto-fix",
    text: "The total is rounded twice.",
  };
  const withFinding = (personas?: string[]) =>
    recordValidation(
      undefined,
      keptValidationInputSchema.parse({
        ...input,
        code: "findings",
        findings: [{ ...finding, ...(personas ? { personas } : {}) }],
        personaCoverage: [{ ...covered, state: "findings" }],
      }),
      context,
    );
  expect(withFinding().reviews[0]?.findings?.[0]?.personas).toBeUndefined();
  expect(() => withFinding(["Unassigned"])).toThrow(
    "Finding F1 names an unassigned persona: Unassigned",
  );
  expect(withFinding(["Payments"]).reviews[0]?.findings?.[0]?.personas).toEqual(["Payments"]);

  const next = "abcdefabcdefabcdefabcdefabcdefabcdefabcd";
  const carried = {
    ...context,
    head: next,
    assignment: {
      ...context.assignment,
      head: next,
      personas: [{ ...persona, head, state: "clear" as const }],
    },
  };
  const rereview = keptValidationInputSchema.parse({
    ...input,
    head: next,
    personaCoverage: [covered],
  });
  expect(recordValidation(undefined, rereview, carried).reviews[0]?.personaCoverage).toEqual([
    covered,
  ]);
  expect(
    recordValidation(
      undefined,
      keptValidationInputSchema.parse({
        ...input,
        head: next,
        personaCoverage: [{ ...covered, head: next }],
      }),
      carried,
    ).reviews[0]?.personaCoverage,
  ).toEqual([{ ...covered, head: next }]);
});
