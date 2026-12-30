import { describe, expect, it } from "vitest";
import { limitPatch, limitStartsOn } from "./taskLimitDraft";

/** INAF-20's unread-recovery finding: an ordinary Save never opens a closed connection to every task. */
describe("the picker's task limit", () => {
  it("opens ticked for an unread limit, so an untouched Save keeps the connection closed", () => {
    const row = { takesTasksGiven: true as const, tasksGiven: "unread" as const };
    expect(limitStartsOn(row)).toBe(true);
    expect(limitPatch(row, limitStartsOn(row))).toEqual({ tasksGiven: true });
  });

  it("writes an unticked unread limit only when the captain unticked it", () => {
    const row = { takesTasksGiven: true as const, tasksGiven: "unread" as const };
    expect(limitPatch(row, false)).toEqual({ tasksGiven: false });
  });

  it("writes nothing for a limit that was not touched, on or off", () => {
    expect(limitPatch({ takesTasksGiven: true, tasksGiven: true }, true)).toEqual({});
    expect(limitPatch({ takesTasksGiven: true }, false)).toEqual({});
  });

  it("writes nothing on a home that cannot keep the limit", () => {
    expect(limitPatch({}, true)).toEqual({});
  });
});
