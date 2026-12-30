import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import * as m from "@shared/i18n/messages.generated";
import { runbookViewSchema } from "@shared/runbooks";
import { describe, expect, it, vi } from "vitest";

const injected = vi.hoisted(() => ({
  manifest: false,
  tail: false,
  stage: false,
  fixed: false,
}));
vi.mock("node:crypto", async (original) => {
  const real = await original<typeof import("node:crypto")>();
  return {
    ...real,
    randomBytes: ((size: number) =>
      injected.tail && size === 3
        ? Buffer.from("aaaaaa", "hex")
        : injected.fixed && size === 6
          ? Buffer.from("bbbbbbbbbbbb", "hex")
          : real.randomBytes(size)) as typeof real.randomBytes,
  };
});
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  return {
    ...real,
    rename: async (from: string, to: string) => {
      if (injected.manifest && String(to).endsWith("runbook.json")) throw new Error("injected");
      if (injected.stage && String(from).includes("review-personas-staging"))
        throw new Error("injected");
      return real.rename(from, to);
    },
  };
});

import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { ReviewPersona } from "../../shared/reviewPersonas";
import type { RunbookFacts, ServedPersona } from "../../shared/runbooks";
import { ReviewPersonas } from "./reviewPersonas";
import { Runbooks } from "./runbooks";

// Intent: INAF-7's approved plan, part "persona-editor" - the captain asked to
// create, edit and delete review personas in the app, kept as one personal
// runbook per project that an edit serves from the next review.
const bundle = join(__dirname, "../../../resources/runbooks");

function setup(allowed = () => true) {
  // Inside a folder of its own, since the writer stages beside the runbooks folder and a shared parent would mix runs.
  const home = scratchDir("personas-");
  const personal = join(home, "review-personas");
  const own = join(home, "runbooks");
  mkdirSync(personal);
  mkdirSync(own);
  let states: Record<string, boolean> = {};
  const settings = {
    getRunbookStates: () => states,
    setRunbookStates: (next: Record<string, boolean>) => {
      states = next;
    },
  };
  const books = new Runbooks(
    bundle,
    settings,
    () => [],
    own,
    undefined,
    allowed,
    undefined,
    undefined,
    undefined,
    personal,
  );
  let heard = 0;
  const personas = new ReviewPersonas(
    personal,
    {
      allowed,
      holdsOrdinary: (id) => books.holdsOrdinary(id),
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
  return { personal, own, books, personas, review, heard: () => heard };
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

  it("deletes a persona, and leaves only the empty manifest with the last one", async () => {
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
    const secrets = readdirSync(folder).filter((f) => f.startsWith(`${id}.`));
    expect(secrets).toEqual([]);
    expect(books.reviewSections(review("shop-repo", ["a.sql"])).join()).not.toContain("No keys.");
    await personas.save("shop-repo", { name: "Links", when: [], text: "One." });
    await personas.delete(
      "shop-repo",
      (await personas.list("shop-repo")).find((p) => p.name === "Links")?.id as string,
    );
    const left = (await personas.list("shop-repo"))[0] as ReviewPersona;
    await personas.delete("shop-repo", left.id);
    expect(readdirSync(folder)).toEqual(["runbook.json"]);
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
        file: expect.stringMatching(/^payments-[0-9a-f]{8}\.[0-9a-f]{6}\.md$/),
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
    expect(readdirSync(folder).sort()).toEqual(["notes.md", "runbook.json"]);
    expect(await personas.list("shop-repo")).toEqual([]);
    expect((await personas.save("shop-repo", payments)).personas).toHaveLength(1);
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
        holdsOrdinary: () => false,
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

  it("names its runbook in the persona read and leaves the runbook list in the shape older desktops parse", async () => {
    const { own, books, personas } = setup();
    await personas.save("shop-repo", payments);
    const lookalike = join(own, "review-personas-mine");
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
    expect((await personas.all()).map((entry) => entry.runbookId)).toEqual([
      ReviewPersonas.runbookId("shop-repo"),
    ]);
    // Every view reads under the strict row schema a desktop from before personas ships.
    // The keys a desktop from before personas reads on a runbook row: any other makes its strict parse refuse the whole list.
    const before = new Set([
      "id",
      "name",
      "description",
      "enabled",
      "path",
      "source",
      "error",
      "policyOff",
      "policyBlocked",
      "policyLocked",
      "added",
      "policyReplacedBy",
      "panels",
      "project",
    ]);
    for (const view of books.list()) {
      expect(Object.keys(view).filter((key) => !before.has(key))).toEqual([]);
      expect(() => runbookViewSchema.parse(view)).not.toThrow();
    }
  });

  it("does not take over an authored runbook at its place, even one that looks like its own", async () => {
    const { personal, personas } = setup();
    const folder = join(personal, ReviewPersonas.runbookId("shop-repo"));
    mkdirSync(folder, { recursive: true });
    const authored = {
      id: ReviewPersonas.runbookId("shop-repo"),
      name: "Shop",
      description: "My own review notes",
      author: "You",
      version: "1.0.0",
      projects: ["shop-repo"],
      crew: [
        {
          file: "a-1a2b3c4d.aaaaaa.md",
          persona: "A",
          when: { kind: ["review"] },
        },
        { file: "a-1a2b3c4d.aaaaaa.md", persona: "B", when: { kind: ["review"] } },
      ],
    };
    writeFileSync(join(folder, "a-1a2b3c4d.aaaaaa.md"), "Mine.");
    // Each case differs from the writer's own manifest in exactly one way, so none can pass for another.
    const one = authored.crew[0];
    const cases = {
      "an authored description": { ...authored, description: "My own review notes", crew: [one] },
      "two sections on one file": { ...authored, description: "" },
    };
    for (const [, manifest] of Object.entries(cases)) {
      writeFileSync(join(folder, "runbook.json"), JSON.stringify(manifest));
      await expect(personas.list("shop-repo")).rejects.toThrow(
        m.settingsProjectsPersonasFolderTaken(),
      );
      await expect(personas.save("shop-repo", payments)).rejects.toThrow(
        m.settingsProjectsPersonasFolderTaken(),
      );
    }
    // The same manifest with none of those faults is the writer's own and is taken.
    writeFileSync(
      join(folder, "runbook.json"),
      JSON.stringify({ ...authored, description: "", crew: [one] }),
    );
    expect((await personas.list("shop-repo")).map((p) => p.name)).toEqual(["A"]);
    writeFileSync(
      join(folder, "runbook.json"),
      JSON.stringify({ ...authored, description: "My own review notes", crew: [one] }),
    );
    expect(readdirSync(folder).sort()).toEqual(["a-1a2b3c4d.aaaaaa.md", "runbook.json"]);
  });

  it("leaves the live manifest and text untouched when publishing fails, and usable after a stranded text file", async () => {
    const { personal, personas } = setup();
    await personas.save("shop-repo", payments);
    const folder = join(personal, ReviewPersonas.runbookId("shop-repo"));
    const before = Object.fromEntries(
      readdirSync(folder).map((f) => [f, readFileSync(join(folder, f), "utf8")]),
    );
    const id = (await personas.list("shop-repo"))[0]?.id;
    // The text lands, then the manifest rename fails: only what this save wrote goes, and the live files stay as they were.
    injected.manifest = true;
    try {
      await expect(
        personas.save("shop-repo", { ...payments, id, text: "Changed while publishing fails." }),
      ).rejects.toThrow("injected");
    } finally {
      injected.manifest = false;
    }
    expect(
      Object.fromEntries(
        readdirSync(folder).map((f) => [f, readFileSync(join(folder, f), "utf8")]),
      ),
    ).toEqual(before);
    expect((await personas.list("shop-repo"))[0]?.text).toBe(payments.text);
    // A file at the place that no manifest names is not this writer's: reads and saves go on around it and never remove it, and a last delete leaves the folder with it.
    writeFileSync(join(folder, "notes.abcdef.md"), "Someone's own notes.");
    expect((await personas.list("shop-repo"))[0]?.text).toBe(payments.text);
    const saved = await personas.save("shop-repo", { ...payments, id, text: "Replaced." });
    expect(readFileSync(join(folder, "notes.abcdef.md"), "utf8")).toBe("Someone's own notes.");
    await personas.delete("shop-repo", saved.personas[0]?.id as string);
    expect(readdirSync(folder).sort()).toEqual(["notes.abcdef.md", "runbook.json"]);
    expect(await personas.list("shop-repo")).toEqual([]);
    const again = await personas.save("shop-repo", { name: "Secrets", when: [], text: "No keys." });
    expect(again.personas.map((p) => p.name)).toEqual(["Secrets"]);
    expect(readFileSync(join(folder, "notes.abcdef.md"), "utf8")).toBe("Someone's own notes.");
  });

  it("leaves nothing at the place or beside the runbooks after a first move fails, and a crash leftover blocks nothing", async () => {
    const { personal, personas } = setup();
    const staging = join(personal, "..");
    const staged = () => readdirSync(staging).filter((f) => f.startsWith(".review-personas-"));
    await personas.save("shop-repo", payments);
    expect(staged()).toEqual([]);
    injected.stage = true;
    try {
      await expect(personas.save("site-repo", payments)).rejects.toThrow("injected");
    } finally {
      injected.stage = false;
    }
    expect(staged()).toEqual([]);
    expect(existsSync(join(personal, ReviewPersonas.runbookId("site-repo")))).toBe(false);
    // A staging folder an earlier crash left beside the runbooks is not a runbook and blocks nothing.
    mkdirSync(join(staging, ".review-personas-staging-aaaaaaaaaaaa"));
    expect((await personas.save("site-repo", payments)).personas).toHaveLength(1);
    rmSync(join(staging, ".review-personas-staging-aaaaaaaaaaaa"), { recursive: true });
  });

  it("never removes what another run already holds at its staging name", async () => {
    const { personal, personas } = setup();
    const held = join(personal, "..", ".review-personas-staging-bbbbbbbbbbbb");
    rmSync(held, { recursive: true, force: true });
    mkdirSync(held);
    writeFileSync(join(held, "keep.txt"), "Another run's file.");
    injected.fixed = true;
    try {
      await expect(personas.save("shop-repo", payments)).rejects.toThrow();
      expect(readFileSync(join(held, "keep.txt"), "utf8")).toBe("Another run's file.");
    } finally {
      injected.fixed = false;
      rmSync(held, { recursive: true, force: true });
    }
  });

  it("keeps the empty state a last delete leaves beside a person's file out of the runbook list", async () => {
    const { personal, books, personas } = setup();
    const only = (await personas.save("shop-repo", payments)).personas[0] as ReviewPersona;
    const id = ReviewPersonas.runbookId("shop-repo");
    expect(books.list().some((book) => book.id === id)).toBe(true);
    writeFileSync(join(personal, id, "notes.md"), "The person's own notes.");
    await personas.delete("shop-repo", only.id);
    expect(readdirSync(join(personal, id)).sort()).toEqual(["notes.md", "runbook.json"]);
    expect(books.list().some((book) => book.id === id)).toBe(false);
    expect(await personas.all()).toEqual([]);
  });

  it("leaves a late-arriving file where the person put it after a last delete, and the place takes a new persona", async () => {
    const { personal, books, personas } = setup();
    const only = (await personas.save("shop-repo", payments)).personas[0] as ReviewPersona;
    const id = ReviewPersonas.runbookId("shop-repo");
    await personas.delete("shop-repo", only.id);
    writeFileSync(join(personal, id, "late.md"), "Arrived after the delete.");
    expect(books.list().filter((book) => book.id === id || book.path?.endsWith(id))).toEqual([]);
    expect(await personas.list("shop-repo")).toEqual([]);
    expect((await personas.save("shop-repo", payments)).personas).toHaveLength(1);
    expect(readFileSync(join(personal, id, "late.md"), "utf8")).toBe("Arrived after the delete.");
  });

  it("keeps a runbook that already holds a persona runbook's id: its row, switch and guidance stay, the first save is refused, and a later persona folder is not served", async () => {
    const home = scratchDir("personas-");
    const store = join(home, "review-personas");
    const own = join(home, "runbooks");
    mkdirSync(store);
    mkdirSync(own);
    const id = ReviewPersonas.runbookId("shop-repo");
    const dir = join(own, "imported");
    mkdirSync(dir);
    writeFileSync(join(dir, "guide.md"), "Ordinary guidance.");
    writeFileSync(
      join(dir, "runbook.json"),
      JSON.stringify({
        id,
        name: "Imported",
        description: "Ordinary guidance.",
        author: "Else",
        version: "1",
        crew: [{ file: "guide.md" }],
      }),
    );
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
      {
        allowed: () => true,
        holdsOrdinary: (taken) => books.holdsOrdinary(taken),
        changed: () => books.personalWritten(),
      },
      () => [{ id: "shop-repo", name: "Shop" }],
    );
    await expect(personas.save("shop-repo", payments)).rejects.toThrow(
      m.settingsProjectsPersonasIdTaken(),
    );
    expect(readdirSync(store)).toEqual([]);
    const row = () => books.list().filter((book) => book.id === id);
    expect(row().map((book) => [book.name, book.error])).toEqual([["Imported", undefined]]);
    const facts: RunbookFacts = {
      kind: "review",
      place: "project",
      delivery: "direct-pr",
      care: "reviewed",
      backend: "pi",
      project: "shop-repo",
    };
    expect(books.crew(facts).text).toContain("Ordinary guidance.");
    expect(books.crew(facts).served.map((entry) => entry.id)).toContain(id);
    // A persona folder that arrives beside it, such as one carried in with a home record, is left unserved.
    await new ReviewPersonas(
      store,
      { allowed: () => true, holdsOrdinary: () => false, changed: () => {} },
      () => [{ id: "shop-repo", name: "Shop" }],
    ).save("shop-repo", payments);
    books.personalWritten();
    expect(row().map((book) => book.name)).toEqual(["Imported"]);
    expect(books.list().map((book) => book.id)).toContain(`unreadable:${join(store, id)}`);
    // The persona read tells a reader which folder is the personas and that the list does not admit it, so the ordinary row keeps its own words and Share.
    expect(personas.entry("shop-repo", [])).toMatchObject({
      path: join(store, id),
      admitted: false,
    });
    expect(row().map((book) => [book.name, book.source, book.path === join(store, id)])).toEqual([
      ["Imported", "personal", false],
    ]);
  });

  it("gives way and leaves nothing when an add of the same id lands between the first save's check and its publication", async () => {
    const { personal } = setup();
    let asked = 0;
    const racing = new ReviewPersonas(
      personal,
      {
        allowed: () => true,
        // The add publishes after the first answer and before the writer looks again.
        holdsOrdinary: () => ++asked > 1,
        changed: () => {},
      },
      () => [{ id: "shop-repo", name: "Shop" }],
    );
    await expect(racing.save("shop-repo", payments)).rejects.toThrow(
      m.settingsProjectsPersonasIdTaken(),
    );
    expect(readdirSync(personal)).toEqual([]);
  });

  it("reads a persona folder only under its own name, and leaves a runbook that only looks like one ordinary", async () => {
    const { personal, own, books, personas } = setup();
    await personas.save("shop-repo", payments);
    const id = ReviewPersonas.runbookId("shop-repo");
    cpSync(join(personal, id), join(personal, "a-copy"), { recursive: true });
    const lookalike = join(own, "review-personas-notes");
    mkdirSync(lookalike);
    writeFileSync(
      join(lookalike, "runbook.json"),
      JSON.stringify({
        id: "review-personas-notes",
        name: "Notes",
        description: "My own notes.",
        author: "Me",
        version: "1",
        crew: [{ file: "notes.md" }],
      }),
    );
    writeFileSync(join(lookalike, "notes.md"), "Keep notes.");
    const listed = books.list();
    expect(listed.filter((book) => book.path?.startsWith(personal)).map((book) => book.id)).toEqual(
      [id],
    );
    const notes = listed.find((book) => book.id === "review-personas-notes");
    expect(notes?.name).toBe("Notes");
    expect(notes?.error).toBeUndefined();
  });

  it("holds back the persona runbook that came after a review conversation opened, and keeps the ones it opened with", async () => {
    const { books, personas, review } = setup();
    const facts = review("shop-repo", ["README.md"]);
    const opened = new Set<string>();
    await personas.save("shop-repo", { name: "Later", when: [], text: "Arrived between rounds." });
    expect(books.reviewSections(facts, {}, opened)).toEqual([]);
    expect(
      books.reviewSections(facts, {}, new Set([ReviewPersonas.runbookId("shop-repo")])),
    ).toHaveLength(1);
    expect(books.reviewSections(facts)).toHaveLength(1);
  });

  it("selects the personas a review serves with a hash of what each says, and names the ones a change's files apply", async () => {
    const { books, personas, own, review } = setup();
    const facts = review("shop-repo", []);
    expect(books.personaSelection(facts)).toEqual([]);
    const saved = await personas.save("shop-repo", payments);
    const [first] = books.personaSelection(facts);
    const runbook = ReviewPersonas.runbookId("shop-repo");
    expect(first?.id).toBe(`${runbook}/Payments`);
    expect(first?.when.changes).toEqual(payments.when);
    expect(
      Runbooks.personasFor([first as ServedPersona], facts, ["src/payments/a.ts"]),
    ).toHaveLength(1);
    expect(Runbooks.personasFor([first as ServedPersona], facts, ["README.md"])).toEqual([]);
    mkdirSync(join(own, "plain"), { recursive: true });
    writeFileSync(join(own, "plain", "guide.md"), "Ordinary guidance.");
    writeFileSync(
      join(own, "plain", "runbook.json"),
      JSON.stringify({
        id: "plain",
        name: "Plain",
        description: "Ordinary guidance.",
        version: "1.0.0",
        author: "someone",
        crew: [{ file: "guide.md" }],
      }),
    );
    books.personalWritten();
    expect(books.personaSelection(facts)).toEqual([first]);
    const id = saved.personas[0]?.id as string;
    await personas.save("shop-repo", { ...payments, id, text: "Edited text." });
    expect(books.personaSelection(facts)[0]?.hash).not.toBe(first?.hash);
    await personas.delete("shop-repo", id);
    expect(books.personaSelection(facts)).toEqual([]);
  });

  it("never replaces a live revision whose name a new save draws again, and keeps it after the refusal", async () => {
    const { personal, personas } = setup();
    injected.tail = true;
    try {
      await personas.save("shop-repo", payments);
      const id = (await personas.list("shop-repo"))[0]?.id as string;
      await expect(
        personas.save("shop-repo", { ...payments, id, text: "Draws the same revision name." }),
      ).rejects.toThrow();
    } finally {
      injected.tail = false;
    }
    const folder = join(personal, ReviewPersonas.runbookId("shop-repo"));
    expect((await personas.list("shop-repo"))[0]?.text).toBe(payments.text);
    expect(readdirSync(folder).filter((f) => f.endsWith(".aaaaaa.md"))).toHaveLength(1);
  });

  it("refuses to write over a manifest that admission or the writer's shape rejects: an authored ask, another version, a single crew section", async () => {
    const { personal, personas } = setup();
    await personas.save("shop-repo", payments);
    const folder = join(personal, ReviewPersonas.runbookId("shop-repo"));
    const written = JSON.parse(readFileSync(join(folder, "runbook.json"), "utf8"));
    const attempt = async (manifest: unknown) => {
      writeFileSync(join(folder, "runbook.json"), JSON.stringify(manifest));
      await expect(
        personas.save("shop-repo", { name: "Other", when: [], text: "x" }),
      ).rejects.toThrow(m.settingsProjectsPersonasFolderTaken());
    };
    await attempt({ ...written, version: "2.0.0" });
    await attempt({ ...written, crew: written.crew[0] });
    await attempt({ ...written, crew: [{ ...written.crew[0], asks: ["story"] }] });
    expect(JSON.parse(readFileSync(join(folder, "runbook.json"), "utf8")).crew[0].asks).toEqual([
      "story",
    ]);
  });

  it("does not treat a directory named like a persona file as a leftover", async () => {
    const { personal, personas } = setup();
    const folder = join(personal, ReviewPersonas.runbookId("shop-repo"));
    mkdirSync(join(folder, "a-1a2b3c4d.aaaaaa.md"), { recursive: true });
    await expect(personas.save("shop-repo", payments)).rejects.toThrow(
      m.settingsProjectsPersonasFolderTaken(),
    );
    expect(existsSync(join(folder, "a-1a2b3c4d.aaaaaa.md"))).toBe(true);
  });
});
