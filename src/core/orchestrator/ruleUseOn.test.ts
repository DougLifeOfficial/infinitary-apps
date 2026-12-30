import { describe, expect, it } from "vitest";
import { letsUnderUseOn, ruleWordsUnderUseOn, stopUnderUseOn } from "./ruleUseOn";

// INAF-6 part 4: a connection just added serves no project, so a rule's stop says to choose
// its Use on first rather than that it "lists only some projects" with none to pick.
describe("an event rule on a connection whose Use on is not chosen yet", () => {
  const found = { name: "Notes", useOn: "unchosen" as const };

  it("does not listen, whatever its project", () => {
    expect(letsUnderUseOn(found, "acme-api")).toBe(false);
    expect(letsUnderUseOn(found, null)).toBe(false);
    // The marker is a word, not a list: a project whose id is a piece of it must not match.
    expect(letsUnderUseOn(found, "chosen")).toBe(false);
  });

  it("is stopped in words that say to choose Use on first", () => {
    expect(ruleWordsUnderUseOn(found)).toBe(
      "Notes was just added and its Use on is not chosen yet, so no rule listens to it until the captain chooses All projects or some projects in Settings → Integrations.",
    );
    expect(
      stopUnderUseOn({ connection: "mcp-notes", projectId: "acme-api" }, found as never),
    ).toMatchObject({ by: "use-on" });
  });

  it("keeps the existing words for a list that leaves the rule's project out", () => {
    expect(ruleWordsUnderUseOn({ name: "Notes", useOn: ["website"] })).toContain(
      "Use on lists only some projects",
    );
    expect(letsUnderUseOn({ useOn: ["acme-api"] }, "acme-api")).toBe(true);
  });
});
