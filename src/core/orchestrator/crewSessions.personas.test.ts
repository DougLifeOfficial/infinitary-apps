// Integration budget (docs/test-cohorts.md): real git, one review reopened for an edited persona.
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  reportTurn,
  setup,
  typedReview,
} from "../../../tests/helpers/crewHarness";
import { gitRepo } from "../../../tests/helpers/crewHarnessGit";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { ReviewPersonas } from "../runbooks/reviewPersonas";
import { Runbooks } from "../runbooks/runbooks";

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
  const { repo: view } = await h.repos.setup({ kind: "adopt", path: repo.dir, name: repo.name });
  h.repos.configure(view.id, { delivery: "direct-pr" });
  repoId = view.id;
  const saved = await writer.save(repoId, { name: "Payments", when: [], text: FIRST });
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
  const { taskId: reviewId } = await h.supervisor.intake.commission({
    title: "Review",
    intent: intentOf("review it"),
    shape: { review_of: taskId },
  });
  await vi.waitFor(() => expect(before.promptCalls).toHaveLength(1));
  // The review finds something, and the builder's next report hands it back for a fresh look.
  await h.specs[1]?.onReport?.("One finding.", undefined, {
    validation: typedReview(h.tasks, reviewId, { code: "findings", findings: [FINDING] }),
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
  // The words that could not go to the old conversation wait on the lane for the next sweep.
  await h.supervisor.watch.sweepInbox(Date.now());
  await vi.waitFor(() => expect(after.promptCalls).toHaveLength(1));
  return { before, after, firstServed, served, seen };
}

it("serves a review the text it opened with and, after an edit its change applies to, a new conversation the new text", async () => {
  const { before, after, firstServed, served, seen } = await editedReview();
  expect(before.promptCalls[0]).toContain(FIRST);
  expect(after.promptCalls.join("\n")).toContain(SECOND);
  expect(before.promptCalls.join("\n")).not.toContain(SECOND);
  expect(served()).not.toEqual(firstServed);
  // Until the task took the new conversation the record still named the earlier one's personas.
  expect(seen.length).toBeGreaterThan(0);
  expect(seen[0]).toEqual(firstServed);
});
