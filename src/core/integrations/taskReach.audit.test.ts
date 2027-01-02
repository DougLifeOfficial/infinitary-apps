import { describe, expect, it } from "vitest";
import { taskReachService } from "../../../tests/helpers/taskReachService";

/**
 * The audit stream names the gate that refused a call (docs/audit-stream.md), the task's connections
 * among them: INAF-6's approved plan, "A call refused by Use on, or later by a task's connections,
 * goes on the stream as refused with its reason".
 */
describe("a call the task's connections refuse, on the audit stream", () => {
  const read = { title: "A" };

  function given(action: "all" | string[] = "all") {
    const made = taskReachService();
    made.service.configure("mcp-work-notes", { tasksGiven: true });
    made.service.setRule("mcp-work-notes", "read_note", true);
    made.give("t-docs", action);
    return made;
  }

  it("records one refusal naming task-reach, with no input, for a task never given the connection", async () => {
    const made = taskReachService();
    made.service.configure("mcp-work-notes", { tasksGiven: true });
    const answer = await made.callAs("t-docs", "read_note", read);
    expect(answer.refused).toBe("refused");
    expect(made.audits).toEqual([
      expect.objectContaining({
        outcome: "refused",
        approval: "none",
        refusal: "task-reach",
        caller: "task",
        input: undefined,
      }),
    ]);
    expect(made.ran).toEqual([]);
  });

  it("records one refusal for an action the grant leaves out, and none for an action the connection lacks", async () => {
    const made = given(["send_note"]);
    await made.callAs("t-docs", "read_note", read);
    await made.callAs("t-docs", "no_such_action", read);
    expect(made.audits).toEqual([
      expect.objectContaining({ action: "read_note", refusal: "task-reach", approval: "none" }),
    ]);
  });

  it("records one refusal when the grant is withdrawn during the place's own wait", async () => {
    const made = given();
    made.during.send = () =>
      made.service.reach.withdraw("t-docs", "Work notes", "firstmate", "Done");
    const answer = await made.callAs("t-docs", "read_note", read);
    expect(answer.refused).toBe("refused");
    expect(made.ran).toEqual([]);
    expect(made.audits).toEqual([
      expect.objectContaining({ outcome: "refused", approval: "none", refusal: "task-reach" }),
    ]);
  });

  it("records one refusal when the grant is withdrawn while the place words the captain's question", async () => {
    const made = taskReachService();
    made.service.configure("mcp-work-notes", { tasksGiven: true });
    made.give("t-docs", "all");
    made.during.scope = () =>
      made.service.reach.withdraw("t-docs", "Work notes", "firstmate", "Done");
    const answer = await made.callAs("t-docs", "read_note", read);
    expect(answer.refused).toBe("refused");
    expect(made.asks.asks.size).toBe(0);
    expect(made.audits).toEqual([
      expect.objectContaining({ outcome: "refused", approval: "none", refusal: "task-reach" }),
    ]);
  });

  it("keeps the approval of a call that ran when an optional follow-up finds the grant withdrawn", async () => {
    const made = given();
    made.during.ignoresWait = true;
    made.during.send = () =>
      made.service.reach.withdraw("t-docs", "Work notes", "firstmate", "Done");
    const answer = await made.callAs("t-docs", "read_note", read);
    expect(answer.refused).toBeUndefined();
    expect(made.ran).toEqual(["read_note"]);
    expect(made.audits).toEqual([expect.objectContaining({ outcome: "ran", approval: "always" })]);
    expect(made.audits[0]?.refusal).toBeUndefined();
  });

  it("names no gate for a call a paused connection stopped while Use on also tightened", async () => {
    const made = given();
    made.during.send = () => {
      made.service.configure("mcp-work-notes", { paused: true });
      made.service.configure("mcp-work-notes", { useOn: ["home-garden"] });
    };
    const answer = await made.callAs("t-docs", "read_note", read);
    expect(answer.refused).toBe("refused");
    expect(made.audits).toEqual([expect.objectContaining({ outcome: "refused" })]);
    expect(made.audits[0]?.refusal).toBeUndefined();
  });

  describe("where the place's question is cancelled by the gate before any work ran", () => {
    const question = { message: "Send?", options: [{ value: "y", label: "Yes" }], state: "s" };

    it("records a refusal naming task-reach", async () => {
      const made = given();
      made.during.run = () => {
        made.service.reach.withdraw("t-docs", "Work notes", "firstmate", "Done");
        return { text: "Send?", confirm: question };
      };
      await made.callAs("t-docs", "read_note", read);
      expect(made.audits).toEqual([
        expect.objectContaining({ outcome: "refused", approval: "none", refusal: "task-reach" }),
      ]);
    });

    it("keeps the run and its approval where the place had already changed something", async () => {
      const made = given();
      made.during.run = () => {
        made.service.reach.withdraw("t-docs", "Work notes", "firstmate", "Done");
        return { text: "Sent.", confirm: { ...question, ran: "changes" } };
      };
      await made.callAs("t-docs", "read_note", read);
      expect(made.audits).toEqual([
        expect.objectContaining({ outcome: "ran", approval: "always" }),
      ]);
      expect(made.audits[0]?.refusal).toBeUndefined();
    });
  });
});
