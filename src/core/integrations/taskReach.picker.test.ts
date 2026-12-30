import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { taskReachService } from "../../../tests/helpers/taskReachService";
import { IntegrationSettingsStore } from "./store";

/**
 * The settings picker saves Use on and "Only tasks given it" as one write
 * (the INAF-6 plan, part 2: both live in `use-on.json`, written by one owner),
 * so a save cut short never leaves one changed and the other not.
 */
describe("saving Use on and the task limit together", () => {
  afterEach(() => vi.restoreAllMocks());

  it("writes the pair to the file once, so a failure between them cannot split it", () => {
    const w = taskReachService();
    const write = vi.spyOn(IntegrationSettingsStore.prototype, "writeUseOn");
    w.service.configure("mcp-work-notes", { useOn: ["home-site"], tasksGiven: true });
    expect(write).toHaveBeenCalledTimes(1);
    const saved = JSON.parse(readFileSync(join(w.root, "use-on.json"), "utf8"));
    expect(saved["mcp-work-notes"]).toEqual(["home-site"]);
    expect(saved["~mcp-work-notes"]).toEqual(["tasks"]);
  });

  it("starts an unreadable file again with this pair and every other connection unread, in one write", () => {
    const w = taskReachService();
    writeFileSync(join(w.root, "use-on.json"), "{not json");
    const write = vi.spyOn(IntegrationSettingsStore.prototype, "writeUseOn");
    w.service.configure("mcp-work-notes", { useOn: null, tasksGiven: true });
    expect(write).toHaveBeenCalledTimes(1);
    const saved = JSON.parse(readFileSync(join(w.root, "use-on.json"), "utf8"));
    expect(saved["mcp-work-notes"]).toBeUndefined();
    expect(saved["~mcp-work-notes"]).toEqual(["tasks"]);
  });

  it("refuses a save made against settings that changed since the picker opened, and writes nothing", () => {
    const w = taskReachService();
    const ref = w.service.view().integrations.find((row) => row.id === "mcp-work-notes")?.ref ?? "";
    expect(ref).not.toBe("");
    // Another window saved Use on first; this picker still shows All projects.
    w.service.configure("mcp-work-notes", { useOn: ["home-site"] });
    const write = vi.spyOn(IntegrationSettingsStore.prototype, "writeUseOn");
    expect(() =>
      w.service.configure("mcp-work-notes", { tasksGiven: true, opened: { ref } }),
    ).toThrow("stale");
    expect(write).not.toHaveBeenCalled();
  });

  it("refuses a save whose connection was replaced under the same id, and takes one made against what is saved", () => {
    const w = taskReachService();
    const ref = w.service.view().integrations.find((row) => row.id === "mcp-work-notes")?.ref ?? "";
    expect(() =>
      w.service.configure("mcp-work-notes", { tasksGiven: true, opened: { ref: `${ref}-old` } }),
    ).toThrow("stale");
    w.service.configure("mcp-work-notes", { tasksGiven: true, opened: { ref } });
    expect(
      w.service.view().integrations.find((row) => row.id === "mcp-work-notes")?.tasksGiven,
    ).toBe(true);
  });

  it("writes only Use on's file for a picker-only change, never the settings file", () => {
    const w = taskReachService();
    const write = vi.spyOn(IntegrationSettingsStore.prototype, "write");
    w.service.configure("mcp-work-notes", { useOn: ["home-site"], tasksGiven: true });
    expect(write).not.toHaveBeenCalled();
  });
});
