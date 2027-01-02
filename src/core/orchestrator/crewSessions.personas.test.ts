// Integration budget (docs/test-cohorts.md): real git, one review reopened for an edited persona.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  readPrompt,
  reportTurn,
  setup,
  typedReview,
} from "../../../tests/helpers/crewHarness";
import { gitRepo } from "../../../tests/helpers/crewHarnessGit";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { ReviewPersonas } from "../runbooks/reviewPersonas";
import { Runbooks } from "../runbooks/runbooks";
import { readSince } from "../workspace/reviewRevision";
import type { TaskRuntime } from "./crewRuntime";
import { forgetServedFacts } from "./crewServedFacts";

// Intent: the captain's answer on the persona editor's review, "start fresh when persona instructions
// change": a review's conversation is served its personas' text, an edit its change applies to opens
// a new conversation that is served the new text, and which personas a conversation was served is kept
// only once the task accepts it, never when its open merely returns.

fakeCrewTimersEachTest();

const bundle = join(process.cwd(), "resources", "runbooks");
const FINDING = {
  id: "F1",
  severity: "warning" as const,
  file: "src/totals.ts",
  line: 3,
  text: "A total is rounded twice.",
  action: "auto-fix" as const,
};
const FIRST = "Check that every total is rounded once.";
const SECOND = "Check that every total is rounded once, and that refunds net to zero.";

async function editedReview() {
  const home = scratchDir("sessions-personas-");
  const store = join(home, "review-personas");
  const own = join(home, "runbooks");
  mkdirSync(store);
  mkdirSync(own);
  const books = new Runbooks(
    bundle,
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
  let repoId = "";
  const writer = new ReviewPersonas(
    store,
    { allowed: () => true, changed: () => books.personalWritten(), holdsOrdinary: () => false },
    () => [{ id: repoId, name: "Shop" }],
  );
  const builder = fakeCrewmate();
  const model = { provider: "openai-codex", id: "gpt-5.5" };
  const before = fakeCrewmate({ model });
  const after = fakeCrewmate({ model });
  const repo = gitRepo();
  const h = setup(builder, {
    routedModel: model,
    crewmates: [before, after],
    runbooks: books,
  });
  vi.mocked(h.workspace.createTaskWorktree).mockImplementation(async (taskId) => ({
    taskId,
    cwd: join(h.paths.worktreesDir, taskId),
    branch: `fm/task-${taskId}`,
    repoDir: repo.dir,
  }));
  const { repo: view } = await h.repos.setup({ kind: "adopt", path: repo.dir, name: repo.name });
  h.repos.configure(view.id, { delivery: "direct-pr" });
  repoId = view.id;
  const saved = await writer.save(repoId, { name: "Payments", when: [], text: FIRST });
  const guides = await writer.save(repoId, {
    name: "Guides",
    when: ["docs/**"],
    text: "Check every example.\nCheck each link.",
  });
  const head = () =>
    execFileSync("git", ["-C", repo.dir, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const { taskId } = await h.supervisor.intake.commission({
    title: "Round the totals",
    intent: intentOf("totals are rounded twice"),
    repoId: view.id,
    shape: { rigor_ask: "reviewed" },
  });
  await vi.waitFor(() => expect(builder.promptCalls).toHaveLength(1));
  await reportTurn(builder, taskId, "The totals are rounded once.");
  vi.mocked(h.workspace.branchHead).mockResolvedValue(head());
  vi.mocked(h.workspace.sinceRead).mockImplementation(readSince);
  const { taskId: reviewId } = await h.supervisor.intake.commission({
    title: "Review",
    intent: intentOf("review it"),
    shape: { review_of: taskId },
  });
  await vi.waitFor(() => expect(before.promptCalls).toHaveLength(1));
  readPrompt(before);
  // INAF-7: an assigned persona cannot disappear from the review record.
  await expect(
    h.specs[1]?.onReport?.("One finding.", undefined, {
      validation: typedReview(h.tasks, reviewId, { code: "findings", findings: [FINDING] }),
    }),
  ).rejects.toThrow(
    `Persona ${ReviewPersonas.runbookId(repoId)}/Payments needs exactly one coverage entry`,
  );
  const textRevision = createHash("sha256")
    .update(JSON.stringify(["Payments", { kind: ["review"] }, FIRST]))
    .digest("hex");
  const guideId = `${ReviewPersonas.runbookId(repoId)}/Guides`;
  const guideText = "Check every example.\nCheck each link.";
  const guideRevision = createHash("sha256")
    .update(JSON.stringify(["Guides", { kind: ["review"], changes: ["docs/**"] }, guideText]))
    .digest("hex");
  expect(h.sessionSpecs[0]?.appCommands?.some((tool) => tool.name === "review_persona")).toBe(
    false,
  );
  const personaCommand = h.sessionSpecs[1]?.appCommands?.find(
    (tool) => tool.name === "review_persona",
  );
  if (!personaCommand) throw new Error("The review did not receive its persona command.");
  const assignment = h.tasks.get(reviewId)?.delivery?.validationAssignment;
  if (!assignment?.personas) throw new Error("The review has no persona assignment.");
  const paymentsId = `${ReviewPersonas.runbookId(repoId)}/Payments`;
  h.tasks.delivery.recordChangeEvidence(reviewId, {
    validationAssignment: {
      ...assignment,
      personas: { ...assignment.personas, pending: [paymentsId] },
    },
  });
  const retrieved = await personaCommand.run({
    id: paymentsId,
    reason: "The file list was unreadable.",
  });
  expect(retrieved.text).toContain(FIRST);
  expect(h.tasks.get(reviewId)?.delivery?.validationAssignment?.personas?.pending).toEqual([]);
  const runtime = (h.supervisor as unknown as { tasks: Map<string, TaskRuntime> }).tasks.get(
    reviewId,
  );
  if (!runtime) throw new Error("The review did not start.");
  forgetServedFacts(runtime);
  const selected = await personaCommand.run({
    id: guideId,
    reason: "The change introduces a new example.",
  });
  expect(selected.text).toContain(guideText);
  expect(selected.text).toContain(guideRevision);
  await expect(
    h.specs[1]?.onReport?.("One finding.", undefined, {
      validation: typedReview(h.tasks, reviewId, {
        code: "findings",
        findings: [FINDING],
        personaCoverage: [
          {
            id: `${ReviewPersonas.runbookId(repoId)}/Payments`,
            state: "findings",
            head: head(),
            textRevision,
          },
        ],
      }),
    }),
  ).rejects.toThrow(`Persona ${guideId} needs exactly one coverage entry`);
  await writer.save(repoId, {
    id: guides.personas.find((item) => item.name === "Guides")?.id,
    name: "Guides",
    when: ["docs/**"],
    text: "Check revised examples.",
  });
  await expect(
    personaCommand.run({ id: guideId, reason: "The change introduces a new example." }),
  ).rejects.toThrow(`Persona ${guideId} at its assigned revision is unavailable`);
  forgetServedFacts(runtime);
  await h.specs[1]?.onReport?.("One finding.", undefined, {
    validation: typedReview(h.tasks, reviewId, {
      code: "findings",
      findings: [{ ...FINDING, personas: ["Payments"] }],
      personaCoverage: [
        {
          id: `${ReviewPersonas.runbookId(repoId)}/Payments`,
          state: "findings",
          head: head(),
          textRevision,
        },
        { id: guideId, state: "clear", head: head(), textRevision: guideRevision },
      ],
    }),
  });
  await reportTurn(before, reviewId, "One finding.");
  await vi.waitFor(() => expect(builder.promptCalls.length).toBeGreaterThan(1));
  const served = () => h.tasks.get(reviewId)?.delivery?.servedPersonas;
  const firstServed = served();
  // What the record said each time the new conversation was asked its model, which its open's
  // acceptance checks do before the task takes it.
  const seen: unknown[] = [];
  const modelRef = after.modelRef.bind(after);
  after.modelRef = () => {
    seen.push(served());
    return modelRef();
  };
  const id = saved.personas[0]?.id as string;
  await writer.save(repoId, { id, name: "Payments", when: [], text: SECOND });
  execFileSync("git", [
    "-C",
    repo.dir,
    "-c",
    "user.name=Ada",
    "-c",
    "user.email=ada@example.com",
    "commit",
    "--allow-empty",
    "-qm",
    "round the totals once",
  ]);
  vi.mocked(h.workspace.branchHead).mockResolvedValue(head());
  await h.specs[0]?.onReport?.("The rounding is fixed now.");
  await reportTurn(builder, taskId, "The rounding is fixed now.");
  // The returned handoff, not the initial in-flight delivery, triggers the reopen on the next sweep.
  await vi.waitFor(() => expect(h.workspace.sinceRead).toHaveBeenCalled());
  await vi.waitFor(() =>
    expect(
      h.inbox
        .pending(reviewId, Number.MAX_SAFE_INTEGER)
        .some((row) => row.facts?.kind === "review-handoff"),
    ).toBe(true),
  );
  await h.supervisor.watch.sweepInbox(Date.now());
  await vi.waitFor(() => expect(after.promptCalls).toHaveLength(1));
  return { before, after, firstServed, served, seen };
}

it("serves a review the text it opened with and, after an edit its change applies to, a new conversation the new text", async () => {
  const { before, after, firstServed, served, seen } = await editedReview();
  expect(before.promptCalls[0]).toContain(FIRST);
  expect(after.promptCalls.join("\n")).toContain(SECOND);
  expect(after.promptCalls.join("\n")).toContain("Check revised examples.");
  expect(before.promptCalls.join("\n")).not.toContain(SECOND);
  expect(served()).not.toEqual(firstServed);
  // Until the task took the new conversation the record still named the earlier one's personas.
  expect(seen.length).toBeGreaterThan(0);
  expect(seen[0]).toEqual(firstServed);
});
