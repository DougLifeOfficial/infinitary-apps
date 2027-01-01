/**
 * The review of the persona editor: a review conversation keeps the personas it was served, and an
 * assignment whose applicable personas differ from them, or whose held personas are unknown after a
 * quit, waits for a new conversation, while personas the change does not touch and other guidance never do.
 */
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { appPathsFor } from "../paths";
import { ReviewPersonas } from "../runbooks/reviewPersonas";
import { Runbooks } from "../runbooks/runbooks";
import { WorkspaceService } from "../workspace/workspaceService";
import { CrewBrief } from "./crewBrief";

const bundle = join(process.cwd(), "resources", "runbooks");

function world(record: { delivery?: { servedPersonas?: unknown } } = {}) {
  const home = scratchDir("brief-personas-");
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
  const personas = new ReviewPersonas(
    store,
    { allowed: () => true, changed: () => books.personalWritten(), holdsOrdinary: () => false },
    () => [{ id: "shop-repo", name: "Shop" }],
  );
  const task = {
    id: "review",
    repoId: "shop-repo",
    parentId: "builder",
    sessionFile: "saved.jsonl",
    shape: { kind: "review" },
    ...record,
  };
  const kept: unknown[] = [];
  const brief = new CrewBrief(
    {
      runbooks: books,
      tasks: {
        get: () => task,
        policiesOf: () => null,
        delivery: {
          recordChangeEvidence: (_id: string, evidence: { servedPersonas?: unknown }) => {
            task.delivery = { ...task.delivery, ...evidence };
            kept.push(evidence.servedPersonas);
          },
        },
      },
      repos: { get: () => ({ id: "shop-repo", kind: "project", path: process.cwd() }) },
      workspace: new WorkspaceService(appPathsFor(home)),
    } as unknown as ConstructorParameters<typeof CrewBrief>[0],
    { backendOf: () => "pi" } as unknown as ConstructorParameters<typeof CrewBrief>[1],
  );
  const facts = () =>
    brief.runbookFacts("review", { delivery: "direct-pr", rigor: "reviewed" } as never, "pi");
  const open = (resumed = false) => {
    const selection = brief.personaSelectionOf("review", facts());
    // The runbooks a conversation opens with are the ones whose personas it holds.
    const ids = selection.map(({ id }) => id.split("/")[0] as string);
    brief.noteReviewOpened("review", ids, selection, resumed);
  };
  const addGuide = () => {
    const dir = join(own, "plain");
    mkdirSync(dir);
    writeFileSync(join(dir, "guide.md"), "Ordinary guidance.");
    writeFileSync(
      join(dir, "runbook.json"),
      JSON.stringify({
        id: "plain",
        name: "Plain",
        description: "Ordinary guidance.",
        author: "someone",
        version: "1",
        crew: [{ file: "guide.md" }],
      }),
    );
    books.personalWritten();
  };
  return { personas, brief, open, addGuide, task };
}

const payments = { name: "Payments", when: [], text: "Check the totals." };
const SRC = ["src/shared/liveValidation.ts"];

describe("a review conversation and the personas it was served", () => {
  it("asks for a new conversation when an applicable persona is saved, edited, narrowed away or deleted after it opened", async () => {
    const { personas, brief, open } = world();
    open();
    expect(brief.personasChanged("review", SRC)).toBe(false);
    const saved = await personas.save("shop-repo", payments);
    expect(brief.personasChanged("review", SRC)).toBe(true);
    expect(brief.freshOpenWanted("review")).toBe(true);
    open();
    expect(brief.freshOpenWanted("review")).toBe(false);
    expect(brief.personasChanged("review", SRC)).toBe(false);
    const id = saved.personas[0]?.id as string;
    await personas.save("shop-repo", { ...payments, id, text: "Check the totals twice." });
    expect(brief.personasChanged("review", SRC)).toBe(true);
    open();
    await personas.save("shop-repo", { ...payments, id, text: "Twice.", when: ["docs/**"] });
    expect(brief.personasChanged("review", SRC)).toBe(true);
    open();
    await personas.save("shop-repo", { ...payments, id, text: "Twice.", when: [] });
    expect(brief.personasChanged("review", SRC)).toBe(true);
    open();
    await personas.delete("shop-repo", id);
    expect(brief.personasChanged("review", SRC)).toBe(true);
  });

  it("keeps the conversation when the edited persona does not apply to the change, or only other guidance comes on", async () => {
    const { personas, brief, open, addGuide } = world();
    const saved = await personas.save("shop-repo", { ...payments, when: ["docs/**"] });
    open();
    await personas.save("shop-repo", {
      ...payments,
      id: saved.personas[0]?.id as string,
      when: ["docs/**"],
      text: "Check the totals twice.",
    });
    expect(brief.personasChanged("review", SRC)).toBe(false);
    expect(brief.personasChanged("review", ["docs/guide.md"])).toBe(true);
    open();
    addGuide();
    expect(brief.personasChanged("review", ["docs/guide.md"])).toBe(false);
  });

  it("knows after a quit what the saved conversation was opened with, from the record", async () => {
    const first = world();
    await first.personas.save("shop-repo", payments);
    first.open();
    const record = { delivery: { servedPersonas: first.task.delivery?.servedPersonas } };
    const after = world(record);
    await after.personas.save("shop-repo", payments);
    after.open(true);
    expect(after.brief.personasChanged("review", SRC)).toBe(false);
    const edited = world(record);
    const saved = await edited.personas.save("shop-repo", payments);
    await edited.personas.save("shop-repo", {
      ...payments,
      id: saved.personas[0]?.id as string,
      text: "Check twice.",
    });
    edited.open(true);
    expect(edited.brief.personasChanged("review", SRC)).toBe(true);
  });

  it("starts fresh after a quit that left no record, only when a persona applies", async () => {
    const { personas, brief, open } = world();
    open(true);
    expect(brief.personasChanged("review", SRC)).toBe(false);
    await personas.save("shop-repo", payments);
    expect(brief.personasChanged("review", SRC)).toBe(true);
  });

  it("lists matched persona files and revisions and names unserved personas with their patterns (INAF-7)", async () => {
    const { personas, brief, open } = world();
    await personas.save("shop-repo", {
      name: "Payments",
      when: ["src/**"],
      text: "Check the totals.",
    });
    await personas.save("shop-repo", {
      name: "Guides",
      when: ["docs/**"],
      text: "Check the examples.",
    });
    open();
    const assignment = await brief.reviewAssignment("builder", "review", SRC);
    const runbook = ReviewPersonas.runbookId("shop-repo");
    const revision = createHash("sha256")
      .update(
        JSON.stringify([
          "Payments",
          { kind: ["review"], changes: ["src/**"] },
          "Check the totals.",
        ]),
      )
      .digest("hex");
    expect(assignment.sections.join("\n")).toContain(
      `${runbook}/Payments: served; revision ${revision}; matched files ["src/shared/liveValidation.ts"]`,
    );
    expect(assignment.sections.join("\n")).toContain(
      `${runbook}/Guides: not served; patterns ["docs/**"]`,
    );
    expect(assignment.sections.join("\n")).not.toContain("Check the examples.");
  });

  it("serves a persona's text only with the comparison that accepted it, and no text when the conversation holds other instructions", async () => {
    const { personas, brief, open } = world();
    const saved = await personas.save("shop-repo", payments);
    open();
    const served = await brief.reviewAssignment("builder", "review", SRC);
    expect(served.changed).toBe(false);
    expect(served.sections.join("\n")).toContain("Check the totals.");
    const id = saved.personas[0]?.id as string;
    await personas.save("shop-repo", { ...payments, id, text: "Check the totals twice." });
    expect(await brief.reviewAssignment("builder", "review", SRC)).toEqual({
      changed: true,
      sections: [],
    });
    open();
    const again = await brief.reviewAssignment("builder", "review", SRC);
    expect(again.changed).toBe(false);
    expect(again.sections.join("\n")).toContain("Check the totals twice.");
  });
});
