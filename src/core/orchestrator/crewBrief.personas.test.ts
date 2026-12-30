/**
 * The review of the persona editor: a review conversation is opened with the personas it will be
 * served, and an assignment that finds them changed, or cannot know what the conversation held,
 * waits for a new conversation, while guidance that is not a persona never does.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { ReviewPersonas } from "../runbooks/reviewPersonas";
import { Runbooks } from "../runbooks/runbooks";
import { CrewBrief } from "./crewBrief";

const bundle = join(process.cwd(), "resources", "runbooks");

function world() {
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
    { allowed: () => true, changed: () => books.personalWritten() },
    () => [{ id: "shop-repo", name: "Shop" }],
  );
  const record = { id: "review", repoId: "shop-repo", shape: { kind: "review" } };
  const brief = new CrewBrief(
    {
      runbooks: books,
      tasks: { get: () => record, policiesOf: () => null },
      repos: { get: () => ({ id: "shop-repo", kind: "project" }) },
    } as unknown as ConstructorParameters<typeof CrewBrief>[0],
    { backendOf: () => "pi" } as unknown as ConstructorParameters<typeof CrewBrief>[1],
  );
  const facts = () =>
    brief.runbookFacts("review", { delivery: "direct-pr", rigor: "reviewed" } as never, "pi");
  const open = (resumed = false) =>
    brief.noteReviewOpened("review", [], brief.personaDigestOf("review", facts()), resumed);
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
  return { personas, brief, open, addGuide };
}

const payments = { name: "Payments", when: [], text: "Check the totals." };

describe("a review conversation and the personas it was opened with", () => {
  it("asks for a new conversation when a persona is saved, edited, narrowed or deleted after it opened", async () => {
    const { personas, brief, open } = world();
    open();
    expect(brief.personaArrived("review")).toBe(false);
    const saved = await personas.save("shop-repo", payments);
    expect(brief.personaArrived("review")).toBe(true);
    open();
    expect(brief.personaArrived("review")).toBe(false);
    const id = saved.personas[0]?.id as string;
    await personas.save("shop-repo", { ...payments, id, text: "Check the totals twice." });
    expect(brief.personaArrived("review")).toBe(true);
    open();
    await personas.save("shop-repo", {
      ...payments,
      id,
      text: "Check the totals twice.",
      when: ["src/**"],
    });
    expect(brief.personaArrived("review")).toBe(true);
    open();
    await personas.delete("shop-repo", id);
    expect(brief.personaArrived("review")).toBe(true);
  });

  it("keeps the conversation when only other guidance comes on", async () => {
    const { personas, brief, open, addGuide } = world();
    await personas.save("shop-repo", payments);
    open();
    addGuide();
    expect(brief.personaArrived("review")).toBe(false);
  });

  it("holds what it was opened with through a resume, and asks for a new one when a quit made it unknown", async () => {
    const { personas, brief, open } = world();
    open();
    await personas.save("shop-repo", payments);
    open(true);
    expect(brief.personaArrived("review")).toBe(true);
    const { brief: forgot, open: reopen } = world();
    reopen(true);
    expect(forgot.personaArrived("review")).toBe(false);
    const { personas: later, brief: unknown, open: resume } = world();
    resume(true);
    await later.save("shop-repo", payments);
    expect(unknown.personaArrived("review")).toBe(true);
  });
});
