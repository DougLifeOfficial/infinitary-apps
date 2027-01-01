import { describe, expect, it } from "vitest";
import { taskReachService } from "../../../tests/helpers/taskReachService";
import { IntegrationRefusal } from "./serviceTypes";

/**
 * The captain's INAF-10 ruling: a plan's declared connection is given only
 * while the connection's identity and the actions it covers still match what
 * the plan card showed; a changed or unreadable one is refused.
 */
function approved(w: ReturnType<typeof taskReachService>, given: "all" | "reads" | string[]) {
  w.service.configure("mcp-work-notes", { tasksGiven: true });
  const facts = w.service.reach.approvalFacts("Work notes", given);
  expect(facts).toBeDefined();
  return facts as NonNullable<typeof facts>;
}
const give = (
  w: ReturnType<typeof taskReachService>,
  given: "all" | "reads" | string[],
  facts: ReturnType<ReturnType<typeof taskReachService>["service"]["reach"]["approvalFacts"]>,
) =>
  w.service.reach.give({
    taskId: "t-docs",
    connection: "Work notes",
    actions: given,
    by: "plan",
    why: "The plan reads notes.",
    ...(facts ? { approved: facts } : {}),
  });

describe("a plan's declared connection at filing against what the plan card showed", () => {
  it("gives it while nothing changed", () => {
    const w = taskReachService();
    const facts = approved(w, "reads");
    expect(give(w, "reads", facts).actions).toEqual({ kind: "reads" });
  });

  it("refuses 'all' once an action that was Off when the plan was shown came back on", () => {
    const w = taskReachService();
    w.service.configure("mcp-work-notes", { actions: { send_note: false } });
    const facts = approved(w, "all");
    expect(facts.actions.map((action) => action.name)).toEqual(["read_note"]);
    w.service.configure("mcp-work-notes", { actions: { send_note: true } });
    expect(() => give(w, "all", facts)).toThrow(/no longer what the captain approved/);
    expect(w.held.host.entries("t-docs")).toEqual([]);
  });

  it("refuses 'reads' once an action that was unavailable when the plan was shown became available", () => {
    const w = taskReachService();
    w.actions.read = { ...w.actions.read, unavailable: "Needs the notes add-on." };
    w.service.configure("mcp-work-notes", { tasksGiven: true });
    const facts = w.service.reach.approvalFacts("Work notes", "reads");
    expect(facts?.actions).toEqual([]);
    w.actions.read = { ...w.actions.read, unavailable: undefined };
    expect(() => give(w, "reads", facts)).toThrow(/no longer what the captain approved/);
  });

  it("refuses a connection replaced under the same name", () => {
    const w = taskReachService();
    const facts = approved(w, "reads");
    w.identity.id = "mcp-work-notes-2";
    w.service.configure("mcp-work-notes-2", { tasksGiven: true });
    expect(() => give(w, "reads", facts)).toThrow(IntegrationRefusal);
    expect(w.held.host.entries("t-docs")).toEqual([]);
  });

  it("refuses 'all' once the connection gained an action after approval", () => {
    const w = taskReachService();
    const facts = approved(w, "all");
    w.actions.send = { ...w.actions.send, name: "delete_note" };
    expect(() => give(w, "all", facts)).toThrow(/no longer what the captain approved/);
  });

  it("refuses 'reads' once an action turned from a send into a read", () => {
    const w = taskReachService();
    const facts = approved(w, "reads");
    w.actions.send = { ...w.actions.send, effect: "reads" };
    expect(() => give(w, "reads", facts)).toThrow(/no longer what the captain approved/);
  });

  it("refuses a named action whose signature changed after approval", () => {
    const w = taskReachService();
    const facts = approved(w, ["read_note"]);
    w.actions.read = { ...w.actions.read, description: "Reads one note and its history." };
    expect(() => give(w, ["read_note"], facts)).toThrow(/no longer what the captain approved/);
  });

  it("reads no facts for a connection that is gone or not limited", () => {
    const w = taskReachService();
    expect(w.service.reach.approvalFacts("Work notes", "reads")).toBeUndefined();
    expect(w.service.reach.approvalFacts("Nowhere", "reads")).toBeUndefined();
  });
});
