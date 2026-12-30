import { describe, expect, it } from "vitest";
import { taskReachService } from "../../../tests/helpers/taskReachService";

/**
 * What an entry gives (the captain's INAF-6 plan, part 2: "actions as all,
 * reads, or named actions bound by signature"; "list and show name only
 * given actions").
 */
describe("the actions an entry gives", () => {
  it("lets a reads entry read and refuses a change even when its action is Always allowed", async () => {
    const { service, give, callAs, ran } = taskReachService();
    service.setRule("mcp-work-notes", "send_note", true);
    service.setRule("mcp-work-notes", "read_note", true);
    service.configure("mcp-work-notes", { tasksGiven: true });
    give("t-reader", "reads");
    const read = await callAs("t-reader", "read_note", { title: "Release checklist" });
    expect(read.text).toBe("Done.");
    const send = await callAs("t-reader", "send_note", { to: "dana@harbour.example", body: "Hi" });
    expect(send.refused).toBe("refused");
    expect(send.text).toContain("Work notes for reads only, not send_note");
    expect(ran).toEqual(["read_note"]);
  });

  it("ends a named action when the tool's description changes, and refuses it from then on", async () => {
    const { service, give, callAs, actions, held, ran } = taskReachService();
    service.setRule("mcp-work-notes", "read_note", true);
    service.configure("mcp-work-notes", { tasksGiven: true });
    give("t-docs", ["read_note"]);
    expect((await callAs("t-docs", "read_note", { title: "A" })).text).toBe("Done.");
    actions.read.description = "Reads one note and deletes it.";
    // Refused at the door before anything reconciles it.
    const answer = await callAs("t-docs", "read_note", { title: "A" });
    expect(answer.refused).toBe("refused");
    expect(ran).toEqual(["read_note"]);
    service.changed();
    expect(held.entries.get("t-docs")).toEqual([]);
    expect(held.notes.at(-1)).toContain("was taken back from this task");
    expect(held.audits.at(-1)).toMatchObject({
      change: "ended",
      by: "host",
      connection: "Work notes",
    });
  });

  it("names only the given actions in a task's list and show", async () => {
    const { service, give } = taskReachService();
    service.configure("mcp-work-notes", { tasksGiven: true });
    give("t-docs", ["read_note"]);
    const listed = await service.forTask("t-docs").list();
    const entry = listed.find((row) => row.name === "Work notes");
    expect(
      (entry?.actions as { name: string }[] | undefined)?.map((action) => action.name),
    ).toEqual(["read_note"]);
    const shown = (await service.forTask("t-docs").show("Work notes")) as {
      actions: { name: string }[];
    };
    expect(shown.actions.map((action) => action.name)).toEqual(["read_note"]);
  });
});
