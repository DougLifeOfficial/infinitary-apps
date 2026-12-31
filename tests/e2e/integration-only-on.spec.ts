import { writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { joinHome } from "../../src/core/helper/join";
import { catalogRefreshesSettled } from "../../src/core/pi/modelRuntime";
import * as m from "../../src/shared/i18n/messages.generated";
import { SAMPLE_NOTES } from "../helpers/mcpStandIn";
import { scratchDir } from "../helpers/scratchDirs";
import { FIRST_CONTACT_TIMEOUT_MS } from "./helperContact";
import { type HelperRun, startHelper } from "./helperRun";
import { type LaunchedApp, launchApp } from "./launch";
import { minimumWindowSize, resizeWindow } from "./layout";
import { heroShot, regionShot } from "./pictures";
import { MCP_NOTES_NAME } from "./scenarios/mcpNotes";
import { settingsSection } from "./settings";
import { pressKey, runFromSearch } from "./windowKeys";

/**
 * A connection's pin to one computer (INAF-6's approved plan, part 5; the
 * captain's "Only tasks running on" in Use on's picker, docs/integrations.md,
 * "Use on").
 *
 * - Promised result: the picker's computer field sits before Save and Cancel,
 *   Cancel leaves the pin as it was, Save keeps it and the row says where, and
 *   choosing Any computer lifts it. Opening the picker, Tab from the field to
 *   Save, and Save and Cancel go by key; the choice itself is made with the
 *   select's own `selectOption`, so picking an option by key is not covered here.
 * - Data: the Notes stand-in server and one paired computer that runs work,
 *   joined as another macOS user and made reachable by its helper.
 * - Completion signal: the row's saved view and its tag.
 * - Platform prerequisites: none.
 * - Shared resources: none.
 */

const STAND_IN = join(process.cwd(), "tests", "helpers", "mcpStandIn.ts");
const BUILDER = { name: "builder", uid: (process.getuid?.() ?? userInfo().uid) + 1000 };

const runs: HelperRun[] = [];
let launched: LaunchedApp | undefined;
test.afterEach(async () => {
  await Promise.all(runs.splice(0).map((run) => run.stop()));
  await catalogRefreshesSettled();
  await launched?.close();
  launched = undefined;
});

const pinned = (page: Page): Promise<string | undefined> =>
  page.evaluate(
    async (name) =>
      (await window.infinitary.integrations.list()).integrations.find((row) => row.name === name)
        ?.onlyOn,
    MCP_NOTES_NAME,
  );

test("the picker holds the computer choice until Save, Cancel drops it, and Any computer lifts the pin", async () => {
  test.setTimeout(300_000);
  process.env.PI_OFFLINE = "1";
  const notes = join(scratchDir("infinitary-only-on-notes-"), "notes.json");
  writeFileSync(notes, JSON.stringify({ notes: SAMPLE_NOTES }));
  launched = await launchApp({
    userDataDir: scratchDir("infinitary-only-on-"),
    withMockProvider: true,
  });
  const { app, page } = launched;
  const computerDir = scratchDir("infinitary-only-on-computer-");
  const invite = await page.evaluate(() => window.infinitary.devices.invite({ kind: "work" }));
  const joined = await joinHome({
    text: invite.link,
    dataDir: computerDir,
    io: { say: () => {}, ask: async () => "yes" },
    device: { name: "Mac mini", user: BUILDER },
    timeoutMs: 5_000,
  });
  if (!joined.ok) throw new Error(joined.reason);
  const started = startHelper({
    dataDir: computerDir,
    say: () => {},
    retryMs: [50],
    log: () => {},
  });
  if (!started.ok) throw new Error(started.reason);
  runs.push(started.run);
  await expect
    .poll(() => started.run.state().contact, { timeout: FIRST_CONTACT_TIMEOUT_MS })
    .toBe("in-reach");
  const deviceId = joined.grant.deviceId;
  const runsCommand = `'${process.execPath}' '${STAND_IN}' stdio modern '${notes}'`;
  await page.evaluate(({ name, runs }) => window.infinitary.integrations.addMcp({ name, runs }), {
    name: MCP_NOTES_NAME,
    runs: runsCommand,
  });
  const evidenceDir = process.env.INFINITARY_TASK_EVIDENCE_DIR;
  if (evidenceDir) await resizeWindow(app, page, { width: 1280, height: 860 });
  await runFromSearch(app, page, "settings.integrations");
  const tab = settingsSection(page, "integrations");
  const row = tab.locator('[data-integration-row="mcp-notes"]');
  await expect(row).toBeVisible();
  const label = m.settingsIntegrationsActionsLabel({ name: MCP_NOTES_NAME });
  const openPicker = async () => {
    await pressKey(row.getByRole("button", { name: label }), "Enter");
    const item = page
      .getByRole("menu", { name: label })
      .getByRole("menuitem", { name: m.settingsSubscriptionsMenuUseOn() });
    await pressKey(item, "Enter");
    return tab.locator(`[data-use-on="${MCP_NOTES_NAME}"]`);
  };
  const save = (picker: ReturnType<typeof tab.locator>) =>
    picker.getByRole("button", { name: m.projectsPickerSave(), exact: true });
  const cancel = (picker: ReturnType<typeof tab.locator>) =>
    picker.getByRole("button", { name: m.projectsPickerCancel(), exact: true });

  await test.step("the computer field is inside the picker, before Save and Cancel", async () => {
    const picker = await openPicker();
    const select = picker.getByLabel(m.settingsIntegrationsOnlyOnLabel());
    await expect(select).toBeVisible();
    const above = await select.boundingBox();
    const below = await save(picker).boundingBox();
    if (!above || !below) throw new Error("The field and Save are drawn.");
    expect(above.y).toBeLessThan(below.y);
    // Tab from the field reaches Save before the picker is left.
    await pressKey(select, "Tab");
    await expect(save(picker)).toBeFocused();
    await select.selectOption(deviceId);
    expect(await pinned(page)).toBeUndefined();
    if (evidenceDir) {
      await regionShot(picker, join(evidenceDir, "only-on-picker-after.png"));
      await heroShot(app, page, { region: picker, name: "integration-only-on" });
    }
    await pressKey(cancel(picker), "Enter");
    await expect(picker).toHaveCount(0);
    expect(await pinned(page)).toBeUndefined();
  });

  await test.step("Save keeps the pin and the row names the computer", async () => {
    const picker = await openPicker();
    await picker.getByLabel(m.settingsIntegrationsOnlyOnLabel()).selectOption(deviceId);
    await pressKey(save(picker), "Enter");
    await expect(picker).toHaveCount(0);
    expect(await pinned(page)).toBe(deviceId);
    await expect(row.locator("[data-only-on-tag]")).toBeVisible();
    if (evidenceDir)
      await regionShot(row.locator("xpath=.."), join(evidenceDir, "only-on-row-after.png"));
    if (evidenceDir) {
      const smallest = await minimumWindowSize(app);
      await resizeWindow(app, page, smallest);
      await regionShot(row.locator("xpath=.."), join(evidenceDir, "only-on-row-minimum-after.png"));
      const reopened = await openPicker();
      await regionShot(reopened, join(evidenceDir, "only-on-picker-minimum-after.png"));
      await pressKey(cancel(reopened), "Enter");
    }
  });

  await test.step("Any computer lifts the pin", async () => {
    const picker = await openPicker();
    await picker.getByLabel(m.settingsIntegrationsOnlyOnLabel()).selectOption("");
    await pressKey(save(picker), "Enter");
    await expect(picker).toHaveCount(0);
    expect(await pinned(page)).toBeUndefined();
    await expect(row.locator("[data-only-on-tag]")).toHaveCount(0);
  });
});
