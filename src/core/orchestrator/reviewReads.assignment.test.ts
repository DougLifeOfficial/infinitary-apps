import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { validationAssignment } from "@shared/liveValidation";
import { expect, it } from "vitest";
import { fakeCrewmate, intentOf, setup, typedReview } from "../../../tests/helpers/crewHarness";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { NotOpenThere } from "../placed/crewMachines";
import { ReviewPersonas } from "../runbooks/reviewPersonas";
import { Runbooks } from "../runbooks/runbooks";
import { seedTask } from "../tasks/seedTask";
import type { TaskRuntime } from "./crewRuntime";
import { ReviewReads, type ReviewReadsHost } from "./reviewReads";

const HEAD = "a".repeat(40);

async function world(unread: boolean) {
  const home = scratchDir("review-assignment-");
  const own = join(home, "runbooks");
  const store = join(home, "review-personas");
  mkdirSync(own);
  mkdirSync(store);
  const books = new Runbooks(
    join(process.cwd(), "resources", "runbooks"),
    { getRunbookStates: () => ({}), setRunbookStates: () => {} },
    () => [],
    own,
    undefined,
    () => true,
    undefined,
    undefined,
    undefined,
    store,
  );
  const writer = new ReviewPersonas(
    store,
    { allowed: () => true, changed: () => books.personalWritten(), holdsOrdinary: () => false },
    () => [{ id: "shop-repo", name: "Shop" }],
  );
  await writer.save("shop-repo", {
    name: "Payments",
    when: [],
    text: "Check that every total is rounded once.",
  });
  const [persona] = books.personaSelection({
    kind: "review",
    place: "project",
    delivery: "direct-pr",
    care: "reviewed",
    backend: "pi",
    project: "shop-repo",
    changes: ["src/totals.ts"],
  });
  if (!persona) throw new Error("The saved persona was not selected.");
  const h = setup(fakeCrewmate(), { runbooks: books });
  seedTask(h.tasks, { id: "builder", title: "Round totals", status: "idle" });
  seedTask(h.tasks, {
    id: "review",
    title: "Review totals",
    parentId: "builder",
    status: "running",
    shape: { kind: "review" },
    intent: intentOf("Review rounded totals"),
    prompt: `Review ${HEAD}`,
  });
  h.tasks.delivery.recordLiveValidation(
    "builder",
    { kind: "plan", previousRevision: 0, reason: "Check the total.", scenarios: [] },
    { head: HEAD },
  );
  const assigned = validationAssignment(h.tasks.get("builder")?.delivery?.liveValidation, HEAD);
  h.tasks.delivery.recordChangeEvidence("review", {
    headSha: HEAD,
    validationAssignment: assigned,
    servedPersonas: [persona],
  });
  const host = {
    options: { tasks: h.tasks, inbox: { get: () => undefined } },
    reviewFacts: async () => ({
      builderTitle: "Round totals",
      builderGoal: "Round totals",
      branch: "round-totals",
      headSha: HEAD,
      builderReport: "Rounded.",
      evidenceDir: "/evidence",
      changedFiles: unread ? null : ["src/totals.ts"],
      history: [],
      allowed: [],
      proofFiles: [],
    }),
    briefs: () => ({
      servesReviewGuidance: () => true,
      reviewAssignment: async () => ({
        changed: false,
        sections: ["Check that every total is rounded once."],
        personas: { read: [persona], carry: [] },
      }),
    }),
    taskDelivery: () => "direct-pr",
    outOfReach: () => false,
  } as unknown as ReviewReadsHost;
  return {
    h,
    persona,
    assigned,
    reads: new ReviewReads(host),
    task: { id: "review" } as TaskRuntime,
  };
}

// INAF-7 and review F15: a run recorded after commission is not part of the first brief.
it("keeps the commissioned evidence revision when a run arrives before the first turn", async () => {
  const { h, persona, assigned, reads, task } = await world(false);
  h.tasks.delivery.recordLiveValidation(
    "builder",
    {
      kind: "run",
      id: "totals-check",
      head: HEAD,
      scenarioRevision: 1,
      completion: "interrupted",
      verdict: "inconclusive",
      reason: "The total was not read before the app closed.",
      observations: [],
      evidence: [],
    },
    { head: HEAD },
  );
  await reads.refreshReview(task);
  expect(h.tasks.get("review")?.delivery?.validationAssignment).toEqual({
    ...assigned,
    personas: { read: [persona], carry: [] },
  });
  expect(h.tasks.get("builder")?.delivery?.liveValidation?.runs).toHaveLength(1);
});

// INAF-7 and review F3: when the changed files cannot be read, coverage cannot silently disappear.
it("assigns every pinned persona when the changed files remain unreadable", async () => {
  const { h, persona, assigned, reads, task } = await world(true);
  for (let i = 0; i < 3; i++) {
    await expect(reads.refreshReview(task)).rejects.toBeInstanceOf(NotOpenThere);
    reads.swept("review");
  }
  const served = await reads.refreshReview(task);
  expect(served?.text).toContain(persona.id);
  expect(h.tasks.get("review")?.delivery?.validationAssignment).toEqual({
    ...assigned,
    personas: { read: [persona], carry: [], pending: [persona.id] },
  });
  const reached = {
    id: persona.id,
    head: HEAD,
    textRevision: persona.hash,
    state: "clear" as const,
  };
  await expect(
    h.supervisor.reportIntake.recordValidationReport(
      task,
      "Reviewed.",
      undefined,
      { validation: typedReview(h.tasks, "review", { code: "clear", personaCoverage: [reached] }) },
      "Reviewed.",
    ),
  ).rejects.toThrow(`read persona ${persona.id} before recording it as reached`);
  const missing = {
    ...reached,
    state: "not-reached" as const,
    reason: "The pinned checklist was unavailable.",
  };
  await h.supervisor.reportIntake.recordValidationReport(
    task,
    "Review blocked.",
    undefined,
    { validation: typedReview(h.tasks, "review", { code: "blocked", personaCoverage: [missing] }) },
    "Review blocked.",
  );
  expect(h.tasks.get("builder")?.delivery?.liveValidation?.reviews.at(-1)?.personaCoverage).toEqual(
    [missing],
  );
});
