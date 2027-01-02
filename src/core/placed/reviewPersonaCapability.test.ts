import { expect, it } from "vitest";
import { askedSpec, type HeldSpec, type OpenTakes } from "./placedSpecs";

// INAF-7: a work computer must be able to deliver a selected persona's checklist.
it("holds a persona review on an older work computer without changing ordinary reviews", () => {
  const held = {
    binding: { backend: "pi", runtime: {} },
    thinking: { level: "medium" },
    instructions: { base: "Review the change." },
    tools: [],
    appCommands: [{ name: "report" }, { name: "review_persona" }],
    shape: { turns: "rolling", record: {} },
  } as unknown as HeldSpec;
  const takes: OpenTakes = {
    takesStops: () => false,
    takesKeeps: () => undefined,
    takesIntegrations: () => false,
    takesFiles: () => false,
    takesSecrets: () => false,
    takesSecretUses: () => false,
    takesSecretAsks: () => false,
    takesSecretBrings: () => false,
    listsChange: () => false,
  };
  const there = {
    deviceId: "work-computer",
    resume: undefined,
    speed: false,
    roster: { browsers: false },
    takes,
    project: null,
  };
  expect(() => askedSpec("pi", held, there)).toThrow(
    expect.objectContaining({ name: "ComputerBehindError", change: "review-persona-selection" }),
  );
  const current = {
    ...there,
    takes: {
      ...takes,
      listsChange: (_device: string, change: string) => change === "review-persona-selection",
    },
  };
  expect(askedSpec("pi", held, current).tools).toContain("review_persona");
  const ordinary = { ...held, appCommands: [{ name: "report" }] } as unknown as HeldSpec;
  expect(askedSpec("pi", ordinary, there).tools).toEqual(["report"]);
});
