import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { ReviewPersonas } from "./reviewPersonas";
import { Runbooks } from "./runbooks";

// INAF-7: a lead can request an unserved persona only at the pinned trusted revision.
it("reads the complete pinned checklist without a path match and refuses an edited revision", async () => {
  const home = scratchDir("persona-text-");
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
  const text = "Check every example.\nCheck each link.";
  const saved = await writer.save("shop-repo", { name: "Guides", when: ["docs/**"], text });
  const facts = {
    kind: "review",
    place: "project" as const,
    delivery: "direct-pr",
    care: "reviewed",
    backend: "pi",
    project: "shop-repo",
    changes: ["src/shared/liveValidation.ts"],
  };
  const id = `${ReviewPersonas.runbookId("shop-repo")}/Guides`;
  const hash = createHash("sha256")
    .update(JSON.stringify(["Guides", { kind: ["review"], changes: ["docs/**"] }, text]))
    .digest("hex");
  expect(books.reviewPersonaText(facts, {}, id, hash)).toBe(text);
  await writer.save("shop-repo", {
    id: saved.personas[0]?.id,
    name: "Guides",
    when: ["docs/**"],
    text: "Check the new examples.",
  });
  expect(() => books.reviewPersonaText(facts, {}, id, hash)).toThrow(
    `Persona ${id} at its assigned revision is unavailable`,
  );
});
