import { expect, it } from "vitest";
import { personaRound } from "./personaRounds";

// INAF-7's touched choice: recheck open findings, touched paths and changed checklist texts only.
it("assigns the expected personas and keeps untouched coverage at its original version", () => {
  const head = "1234567890123456789012345678901234567890";
  const next = "abcdefabcdefabcdefabcdefabcdefabcdefabcd";
  const revision = "a".repeat(64);
  const personas = [
    { id: "review/Safety", when: { changes: ["src/core/**"] }, hash: revision },
    { id: "review/Payments", when: { changes: ["src/shared/**"] }, hash: revision },
    { id: "review/Guides", when: { changes: ["docs/**"] }, hash: "b".repeat(64) },
    { id: "review/Build", when: { changes: ["scripts/**"] }, hash: revision },
    { id: "review/Accessibility", when: { changes: ["src/renderer/**"] }, hash: revision },
  ];
  const coverage = (id: string, state: "clear" | "findings", textRevision = revision) => ({
    id: `review/${id}`,
    state,
    head,
    textRevision,
  });
  const previous = {
    head,
    personaCoverage: [
      coverage("Safety", "findings"),
      coverage("Payments", "clear"),
      coverage("Guides", "clear"),
      coverage("Build", "clear"),
    ],
  };
  const since = {
    from: head,
    ancestor: true,
    commits: [{ sha: next, subject: "Fix the payment total" }],
    commitCount: 1,
    paths: ["src/shared/liveValidation.ts"],
    pathCount: 1,
  };
  expect(
    personaRound({
      head: next,
      personas,
      checklist: [
        "src/core/runbooks/runbooks.ts",
        "src/shared/liveValidation.ts",
        "scripts/build.ts",
      ],
      previous,
      since,
    }),
  ).toEqual({
    read: personas.slice(0, 3),
    carry: [coverage("Build", "clear")],
  });
  expect(
    personaRound({
      head,
      personas,
      checklist: ["src/renderer/src/app/App.tsx"],
      previous: { head, personaCoverage: [] },
      additional: ["review/Guides"],
    }).read,
  ).toEqual([personas[2], personas[4]]);
  expect(personaRound({ head, personas, checklist: [], additional: ["review/Retired"] })).toEqual({
    read: [],
    carry: [],
  });
  const reread = { read: personas.slice(0, 4), carry: [] };
  expect(
    personaRound({
      head: next,
      personas,
      checklist: [],
      previous,
      since: { ...since, pathCount: 2 },
    }),
  ).toEqual(reread);
  expect(
    personaRound({
      head: next,
      personas,
      checklist: [],
      previous,
      since: { ...since, ancestor: false },
    }),
  ).toEqual(reread);
  expect(personaRound({ head: next, personas, checklist: [], previous })).toEqual(reread);
  expect(
    personaRound({ head: next, personas: personas.slice(1), checklist: [], previous, since }),
  ).toEqual({ read: personas.slice(1, 3), carry: [coverage("Build", "clear")] });
  expect(personaRound({ head: next, personas: [], checklist: [], previous, since })).toEqual({
    read: [],
    carry: [],
  });
});
