import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as m from "@shared/i18n/messages.generated";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { ReviewPersona } from "../../shared/reviewPersonas";
import type { RunbookFacts } from "../../shared/runbooks";
import { ReviewPersonas } from "./reviewPersonas";
import { Runbooks } from "./runbooks";

// Intent: INAF-7's approved plan, part "persona-editor" - the captain asked to
// create, edit and delete review personas in the app, kept as one personal
// runbook per project that an edit serves from the next review.
const bundle = join(__dirname, "../../../resources/runbooks");

function setup(allowed = () => true) {
  const personal = scratchDir("personas-");
  let states: Record<string, boolean> = {};
  const settings = {
    getRunbookStates: () => states,
    setRunbookStates: (next: Record<string, boolean>) => {
      states = next;
    },
  };
  const books = new Runbooks(bundle, settings, () => [], personal, undefined, allowed);
  let heard = 0;
  const personas = new ReviewPersonas(
    personal,
    {
      allowed,
      changed: () => {
        books.personalWritten();
        heard++;
      },
    },
    () => [
      { id: "shop-repo", name: "Shop" },
      { id: "site-repo", name: "Site" },
    ],
  );
  const review = (project: string, changes: string[]): RunbookFacts & { changes: string[] } => ({
    kind: "review",
    place: "project",
    delivery: "direct-pr",
    care: "reviewed",
    backend: "pi",
    project,
    changes,
  });
  return { personal, books, personas, review, heard: () => heard };
}

const payments = {
  name: "Payments",
  when: ["src/payments/**", "*.sql"],
  text: "Check that every charge is idempotent.",
};

describe("review personas", () => {
  it("serves a created persona to a review whose change touches its files, headed by its name, and to no other", async () => {
    const { books, personas, review } = setup();
    await personas.save("shop-repo", payments);
    expect(books.reviewSections(review("shop-repo", ["src/payments/charge.ts"]))).toEqual([
      "Review persona: Payments\n\nCheck that every charge is idempotent.",
    ]);
    expect(books.reviewSections(review("shop-repo", ["src/ui/button.tsx"]))).toEqual([]);
    expect(books.reviewSections(review("site-repo", ["src/payments/charge.ts"]))).toEqual([]);
  });

  it("serves a persona with no files to every review of its project", async () => {
    const { books, personas, review } = setup();
    await personas.save("shop-repo", { name: "Always", when: [], text: "Read the whole change." });
    const crew = books.crew(review("shop-repo", ["README.md"]));
    // Named for the session's policy check even though its text rides the brief, as a file-reached one is.
    expect(crew.served.map(({ id }) => id)).toContain(ReviewPersonas.runbookId("shop-repo"));
    expect(crew.text).not.toContain("Read the whole change.");
    const facts = review("shop-repo", ["README.md"]);
    const served = "Review persona: Always\n\nRead the whole change.";
    // Served once, on the per-round path: a reused review's handoff replaces it there when it is edited.
    expect(books.reviewSections(facts)).toEqual([served]);
    expect(books.crewSections(facts)).not.toContain(served);
    expect(books.reviewSections(review("site-repo", ["README.md"]))).toEqual([]);
  });

  it("serves an edit from the next read, keeping the persona's id through a rename", async () => {
    const { books, personas, review } = setup();
    const first = (await personas.save("shop-repo", payments)).personas[0] as ReviewPersona;
    expect(
      (await personas.save("shop-repo", { ...first, name: "Billing", text: "Check refunds too." }))
        .personas,
    ).toEqual([{ ...first, name: "Billing", text: "Check refunds too." }]);
    expect(books.reviewSections(review("shop-repo", ["a.sql"]))).toEqual([
      "Review persona: Billing\n\nCheck refunds too.",
    ]);
  });

  it("deletes a persona, and the project's folder with its last one", async () => {
    const { personal, books, personas, review } = setup();
    await personas.save("shop-repo", payments);
    const second = await personas.save("shop-repo", {
      name: "Secrets",
      when: [],
      text: "No keys.",
    });
    const id = second.personas.find((p) => p.name === "Secrets")?.id as string;
    expect(await personas.delete("shop-repo", id)).toMatchObject({
      change: "deleted",
      name: "Secrets",
    });
    const folder = join(personal, ReviewPersonas.runbookId("shop-repo"));
    expect(existsSync(join(folder, `${id}.md`))).toBe(false);
    const left = (await personas.list("shop-repo"))[0] as ReviewPersona;
    await personas.delete("shop-repo", left.id);
    expect(existsSync(folder)).toBe(false);
    expect(books.reviewSections(review("shop-repo", ["a.sql"]))).toEqual([]);
  });

  it("writes a manifest limited to its repository and refuses a name used twice or an unknown repository", async () => {
    const { personal, personas } = setup();
    await personas.save("shop-repo", payments);
    const manifest = JSON.parse(
      readFileSync(join(personal, ReviewPersonas.runbookId("shop-repo"), "runbook.json"), "utf8"),
    );
    expect(manifest.projects).toEqual(["shop-repo"]);
    expect(manifest.crew).toEqual([
      {
        file: expect.stringMatching(/^payments-[0-9a-f]{8}\.md$/),
        persona: "Payments",
        when: { kind: ["review"], changes: payments.when },
      },
    ]);
    await expect(personas.save("shop-repo", { ...payments, text: "x" })).rejects.toThrow(
      /same name|that name/,
    );
    await expect(personas.save("nowhere", payments)).rejects.toThrow(
      m.settingsProjectsPersonasNoProject(),
    );
  });

  it("refuses to write while a policy turns the person's runbooks off", async () => {
    const { personas } = setup(() => false);
    await expect(personas.save("shop-repo", payments)).rejects.toThrow(
      m.settingsRunbooksPersonalPolicy(),
    );
  });

  it("lists each project's personas and tells the runbook list on every change", async () => {
    const { personas, heard } = setup();
    await personas.save("shop-repo", payments);
    await personas.save("site-repo", { name: "Links", when: ["*.md"], text: "Check links." });
    expect(
      (await personas.all()).map((entry) => [entry.repoId, entry.personas.map((p) => p.name)]),
    ).toEqual([
      ["shop-repo", ["Payments"]],
      ["site-repo", ["Links"]],
    ]);
    expect(heard()).toBe(2);
  });

  it("never gives a deleted persona's id to a new one, so a stale window's edit is refused", async () => {
    const { personas } = setup();
    const old = (await personas.save("shop-repo", payments)).personas[0] as ReviewPersona;
    await personas.delete("shop-repo", old.id);
    const again = (await personas.save("shop-repo", payments)).personas[0] as ReviewPersona;
    expect(again.id).not.toBe(old.id);
    await expect(personas.save("shop-repo", { ...old, text: "stale" })).rejects.toThrow(
      m.settingsProjectsPersonasGone(),
    );
    await expect(personas.delete("shop-repo", old.id)).rejects.toThrow(
      m.settingsProjectsPersonasGone(),
    );
    expect(await personas.list("shop-repo")).toEqual([again]);
  });

  it("leaves a folder that is not its own untouched and says so, rather than reading it as no personas", async () => {
    const { personal, personas } = setup();
    const folder = join(personal, ReviewPersonas.runbookId("shop-repo"));
    mkdirSync(folder, { recursive: true });
    const foreign = JSON.stringify({
      id: "someone-elses",
      name: "Notes",
      description: "Not the personas",
      author: "You",
      version: "1.0.0",
    });
    writeFileSync(join(folder, "runbook.json"), foreign);
    await expect(personas.save("shop-repo", payments)).rejects.toThrow(
      m.settingsProjectsPersonasFolderTaken(),
    );
    await expect(personas.list("shop-repo")).rejects.toThrow(
      m.settingsProjectsPersonasFolderTaken(),
    );
    expect(await personas.all()).toEqual([]);
    expect(readFileSync(join(folder, "runbook.json"), "utf8")).toBe(foreign);
    expect(readdirSync(folder)).toEqual(["runbook.json"]);
  });

  it("refuses text the runbook rules would reject and keeps the earlier persona serving", async () => {
    const { personal, books, personas, review } = setup();
    const saved = (await personas.save("shop-repo", payments)).personas[0] as ReviewPersona;
    const folder = join(personal, ReviewPersonas.runbookId("shop-repo"));
    const before = readdirSync(folder).sort();
    await expect(
      personas.save("shop-repo", { ...saved, text: "Use {{tool:not_a_tool}} first." }),
    ).rejects.toThrow(m.settingsProjectsPersonasTextRefused({ tool: "not_a_tool" }));
    await expect(
      personas.save("shop-repo", { name: "Other", when: [], text: "Use {{tool:not_a_tool}}." }),
    ).rejects.toThrow(m.settingsProjectsPersonasTextRefused({ tool: "not_a_tool" }));
    expect(readdirSync(folder).sort()).toEqual(before);
    expect(books.reviewSections(review("shop-repo", ["a.sql"]))).toEqual([
      "Review persona: Payments\n\nCheck that every charge is idempotent.",
    ]);
  });

  it("removes only its own files when the last persona goes", async () => {
    const { personal, personas } = setup();
    const only = (await personas.save("shop-repo", payments)).personas[0] as ReviewPersona;
    const folder = join(personal, ReviewPersonas.runbookId("shop-repo"));
    writeFileSync(join(folder, "notes.md"), "The person's own notes.");
    await personas.delete("shop-repo", only.id);
    expect(readdirSync(folder)).toEqual(["notes.md"]);
  });

  it("keeps every write of two overlapping saves to one project, and refuses the second of one name", async () => {
    const { personas } = setup();
    await Promise.all([
      personas.save("shop-repo", payments),
      personas.save("shop-repo", { name: "Secrets", when: [], text: "No keys." }),
    ]);
    expect((await personas.list("shop-repo")).map((p) => p.name).sort()).toEqual([
      "Payments",
      "Secrets",
    ]);
    const same = await Promise.allSettled([
      personas.save("shop-repo", { name: "Links", when: [], text: "One." }),
      personas.save("shop-repo", { name: "links", when: [], text: "Two." }),
    ]);
    expect(same.map((result) => result.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(await personas.list("shop-repo")).toHaveLength(3);
  });

  it("refuses a folder that holds files with no manifest, or a manifest that brings more than personas", async () => {
    const { personal, personas } = setup();
    const folder = join(personal, ReviewPersonas.runbookId("shop-repo"));
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "notes.md"), "The person's own notes.");
    await expect(personas.save("shop-repo", payments)).rejects.toThrow(
      m.settingsProjectsPersonasFolderTaken(),
    );
    expect(readdirSync(folder)).toEqual(["notes.md"]);
    rmSync(join(folder, "notes.md"));
    writeFileSync(
      join(folder, "runbook.json"),
      JSON.stringify({
        id: ReviewPersonas.runbookId("shop-repo"),
        name: "Shop",
        description: "",
        author: "You",
        version: "1.0.0",
        projects: ["shop-repo"],
        firstmate: "guide.md",
      }),
    );
    writeFileSync(join(folder, "guide.md"), "A guide the app did not write.");
    await expect(personas.list("shop-repo")).rejects.toThrow(
      m.settingsProjectsPersonasFolderTaken(),
    );
    expect(readdirSync(folder).sort()).toEqual(["guide.md", "runbook.json"]);
  });

  it("reports a change as made when only telling the runbook list fails", async () => {
    const { personal, personas } = setup();
    const quiet = new ReviewPersonas(
      personal,
      {
        allowed: () => true,
        changed: () => {
          throw new Error("list unavailable");
        },
      },
      () => [{ id: "shop-repo", name: "Shop" }],
    );
    const change = await quiet.save("shop-repo", payments);
    expect(change.personas.map((p) => p.name)).toEqual(["Payments"]);
    expect((await personas.list("shop-repo")).map((p) => p.name)).toEqual(["Payments"]);
  });

  it("marks only the runbook its own writer made as the app's words", async () => {
    const { personal, books, personas } = setup();
    await personas.save("shop-repo", payments);
    const lookalike = join(personal, "review-personas-mine");
    mkdirSync(lookalike);
    writeFileSync(
      join(lookalike, "runbook.json"),
      JSON.stringify({
        id: "review-personas-mine",
        name: "Mine",
        description: "Mine too",
        author: "Me",
        version: "1",
      }),
    );
    const marked = books
      .list()
      .filter((book) => book.reviewPersonas)
      .map((book) => book.id);
    expect(marked).toEqual([ReviewPersonas.runbookId("shop-repo")]);
  });
});
