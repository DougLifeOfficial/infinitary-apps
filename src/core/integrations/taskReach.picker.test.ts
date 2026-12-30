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
});
