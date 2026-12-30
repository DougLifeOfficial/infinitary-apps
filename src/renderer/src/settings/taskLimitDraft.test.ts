import { describe, expect, it } from "vitest";
import { baseOf, mustChoose, pickerPatch } from "./taskLimitDraft";

/**
 * The picker's one Save sends only what the person decided, from the row as it
 * was when the picker opened (the INAF-6 plan, part 2: "kept in use-on.json by
 * the same writer with the same unread rule"). A field left alone is never
 * written back over what changed meanwhile, and a field the app could not read
 * is written only once the person chose it.
 */
const readable = {
  takesTasksGiven: true as const,
  useOn: ["home-site"],
  tasksGiven: true as const,
};
const unreadMark = {
  takesTasksGiven: true as const,
  useOn: undefined,
  tasksGiven: "unread" as const,
};
const unreadUseOn = { takesTasksGiven: true as const, useOnUnread: true as const };
const keep = { projects: ["home-site"], useOnChosen: false, limit: true, limitTouched: false };

describe("what the picker's Save sends", () => {
  it("sends nothing for a field left as it was", () => {
    expect(pickerPatch(baseOf(readable), readable, keep)).toEqual({ patch: {} });
  });

  it("sends Use on alone when only the projects changed", () => {
    expect(
      pickerPatch(baseOf(readable), readable, { ...keep, projects: ["home-site", "docs"] }),
    ).toEqual({ patch: { useOn: ["home-site", "docs"] } });
  });

  it("sends the limit alone when only it changed", () => {
    expect(
      pickerPatch(baseOf(readable), readable, { ...keep, limit: false, limitTouched: true }),
    ).toEqual({ patch: { tasksGiven: false } });
  });

  it("refuses a change to a field that changed since the picker opened, never writing over it", () => {
    const base = baseOf({ takesTasksGiven: true, useOn: undefined });
    const live = { takesTasksGiven: true as const, useOn: undefined, tasksGiven: true as const };
    expect(
      pickerPatch(base, live, {
        projects: null,
        useOnChosen: false,
        limit: true,
        limitTouched: true,
      }),
    ).toEqual({ stale: true });
  });

  it("leaves a field left alone out even when the other changed since", () => {
    const live = { ...readable, tasksGiven: undefined };
    expect(pickerPatch(baseOf(readable), live, { ...keep, projects: ["docs"] })).toEqual({
      patch: { useOn: ["docs"] },
    });
  });

  it("writes an unread mark only once the person has chosen the limit, and an unread Use on only once chosen", () => {
    expect(mustChoose(baseOf(unreadMark), { ...keep, projects: null, limitTouched: false })).toBe(
      "limit",
    );
    expect(mustChoose(baseOf(unreadUseOn), { ...keep, projects: null, useOnChosen: false })).toBe(
      "useOn",
    );
    expect(
      mustChoose(baseOf(unreadMark), { ...keep, projects: null, limitTouched: true }),
    ).toBeNull();
    expect(
      pickerPatch(baseOf(unreadMark), unreadMark, {
        projects: null,
        useOnChosen: false,
        limit: true,
        limitTouched: true,
      }),
    ).toEqual({ patch: { tasksGiven: true } });
  });

  it("sends a choice for an unread Use on even when the choice is All projects", () => {
    expect(
      pickerPatch(baseOf(unreadUseOn), unreadUseOn, {
        projects: null,
        useOnChosen: true,
        limit: false,
        limitTouched: false,
      }),
    ).toEqual({ patch: { useOn: null } });
  });

  it("sends nothing for a connection that takes no limit", () => {
    const row = { useOn: undefined };
    expect(
      pickerPatch(baseOf(row), row, {
        projects: null,
        useOnChosen: false,
        limit: true,
        limitTouched: true,
      }),
    ).toEqual({ patch: {} });
  });

  it("refuses a save once the row was replaced under the same id, though its settings read alike", () => {
    const opened = { takesTasksGiven: true as const, useOn: ["home-site"], ref: "notes-1" };
    const replaced = { ...opened, ref: "notes-2" };
    expect(
      pickerPatch(baseOf(opened), replaced, { ...keep, projects: ["docs"], useOnChosen: true }),
    ).toEqual({ stale: true });
  });
});
