import { describe, expect, it } from "vitest";
import { taskReachService } from "../../../tests/helpers/taskReachService";
import { integrationHandlers } from "./integrationHandlers";

/**
 * INAF-6 plan, part 2: only the first mate gives a connection; the captain's
 * own press may take one back. A request cannot name another giver.
 */
function handlers() {
  const w = taskReachService();
  w.service.configure("mcp-work-notes", { tasksGiven: true });
  const handler = integrationHandlers({ integrations: w.service } as never, undefined, () => {})[
    "inf:integrations:reach"
  ];
  return { w, handler };
}

describe("the reach channel's attribution", () => {
  it("records a give as the first mate's, whoever the request names", () => {
    const { w, handler } = handlers();
    handler("t-docs", "Work notes", "reads", "Its brief needs the notes.", "captain");
    expect(w.service.reach.view("t-docs")).toMatchObject([{ by: "firstmate" }]);
  });

  it("records a take back as the captain's when the request says so", () => {
    const { w, handler } = handlers();
    handler("t-docs", "Work notes", "all", "Its brief needs the notes.");
    handler("t-docs", "Work notes", "none", "Taken back in the task's page.", "captain");
    expect(w.held.audits).toMatchObject([
      { change: "given" },
      { change: "withdrawn", by: "captain" },
    ]);
  });
});
