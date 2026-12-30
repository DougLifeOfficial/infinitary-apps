import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { openDatabase } from "../../src/core/storage/db";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import * as m from "../../src/shared/i18n/messages.generated";
import { SAMPLE_NOTES } from "../helpers/mcpStandIn";
import { scratchDir } from "../helpers/scratchDirs";
import { type LaunchedApp, launchApp } from "./launch";
import { resizeWindow } from "./layout";
import { regionShot } from "./pictures";
import { expandDock, expectRecordBody, nowFrame, pressRow, recordCard, recordFrame } from "./rails";
import { MCP_NOTES_NAME } from "./scenarios/mcpNotes";
import { settingsSection } from "./settings";
import { pressKey, runFromSearch } from "./windowKeys";

/**
 * A connection the captain limits to "Only tasks given it" reaches only the
 * tasks the first mate gives it (INAF-6's approved plan, part 2;
 * docs/integrations.md, "Only tasks given it").
 *
 * - Promised result: by keys alone the captain ticks "Only tasks given it" on
 *   the Notes row's Use on and saves; the task the first mate gave Notes and a
 *   second connection lists both under Connections, its ungiven sibling lists none, and the captain
 *   removes them from the given task by keys: a removal the home refuses
 *   leaves focus on the row that failed, a removal that goes leaves focus on
 *   the next Remove while rows remain and on the facts strip after the last.
 * - Data: two backlog tasks, one given two connections, both the Notes
 *   stand-in server (`tests/helpers/mcpStandIn.ts`) under two names.
 * - Completion signal: the task's detail, read back from the home.
 * - Platform prerequisites: none.
 * - Shared resources: none.
 */

const SECOND_NAME = "Second notes";
const STAND_IN = join(process.cwd(), "tests", "helpers", "mcpStandIn.ts");

let launched: LaunchedApp | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
});

test("a connection limited to given tasks lists on the task it was given to and goes by keys alone", async () => {
  test.setTimeout(240_000);
  const userDataDir = scratchDir("infinitary-task-connections-");
  const db = openDatabase(userDataDir);
  const tasks = new TaskService({ db, strict: true });
  const given = seedTask(tasks, {
    id: "tc-given",
    title: "Summarize the notes",
    status: "queued",
    startPolicy: "on-request",
    intent: { goal: "Summarize my notes.", userWords: "Summarize my notes." },
  });
  const sibling = seedTask(tasks, {
    id: "tc-sibling",
    title: "Tidy the chart",
    status: "queued",
    startPolicy: "on-request",
    intent: { goal: "Tidy the harbour chart.", userWords: "Tidy the harbour chart." },
  });
  db.close();
  const notes = join(scratchDir("infinitary-task-connections-notes-"), "notes.json");
  writeFileSync(notes, JSON.stringify({ notes: SAMPLE_NOTES }));
  const runs = `'${process.execPath}' '${STAND_IN}' stdio modern '${notes}'`;
  launched = await launchApp({ userDataDir, withMockProvider: true });
  const { app, page } = launched;
  const evidenceDir = process.env.INFINITARY_TASK_EVIDENCE_DIR;
  await resizeWindow(app, page, { width: 1280, height: 860 });
  await page.evaluate(
    async ({ names, runs }) => {
      for (const name of names) await window.infinitary.integrations.addMcp({ name, runs });
    },
    { names: [MCP_NOTES_NAME, SECOND_NAME], runs },
  );

  await test.step("the captain ticks Only tasks given it in Use on and saves, by keys", async () => {
    await runFromSearch(app, page, "settings.integrations");
    const tab = settingsSection(page, "integrations");
    const row = tab.locator('[data-integration-row="mcp-notes"]');
    await expect(row).toBeVisible();
    const label = m.settingsIntegrationsActionsLabel({ name: MCP_NOTES_NAME });
    await pressKey(row.getByRole("button", { name: label }), "Enter");
    const item = page
      .getByRole("menu", { name: label })
      .getByRole("menuitem", { name: m.settingsSubscriptionsMenuUseOn() });
    await pressKey(item, "Enter");
    const picker = tab.locator(`[data-use-on="${MCP_NOTES_NAME}"]`);
    const tick = picker.getByRole("checkbox", { name: m.settingsIntegrationsTasksGiven() });
    await expect(tick).not.toBeChecked();
    if (evidenceDir) await regionShot(picker, join(evidenceDir, "picker-tick-after.png"));
    await pressKey(tick, "Space");
    await expect(tick).toBeChecked();
    await pressKey(
      picker.getByRole("button", { name: m.projectsPickerSave(), exact: true }),
      "Enter",
    );
    await expect(picker).toHaveCount(0);
    expect(
      (await page.evaluate(() => window.infinitary.integrations.list())).integrations.find(
        (entry) => entry.name === MCP_NOTES_NAME,
      )?.tasksGiven,
    ).toBe(true);
    await page.keyboard.press("Escape");
  });

  // The second connection is limited through the home's own settings write; the keyboard path above is the first's.
  const gave = await page.evaluate(
    async ({ task, names }) => {
      const given: number[] = [];
      for (const name of names) {
        const row = (await window.infinitary.integrations.list()).integrations.find(
          (entry) => entry.name === name,
        );
        if (name !== names[0])
          await window.infinitary.integrations.configure(row?.id ?? name, { tasksGiven: true });
        const fresh = (await window.infinitary.integrations.list()).integrations.find(
          (entry) => entry.name === name,
        );
        given.push(
          (
            await window.infinitary.integrations.reach(
              task,
              fresh?.ref ?? name,
              "reads",
              "Its brief only reads the notes.",
            )
          ).length,
        );
      }
      return given;
    },
    { task: given.id, names: [MCP_NOTES_NAME, SECOND_NAME] },
  );

  expect(gave[1]).toBe(2);
  const connections = () =>
    recordCard(page).locator('[data-record-cell="connections"] [data-record-connection]');
  const detailEntries = (id: string) =>
    page.evaluate(
      async (wanted) => (await window.infinitary.tasks.detail(wanted))?.connections?.length ?? 0,
      id,
    );

  await test.step("the given task lists Notes and its ungiven sibling lists none", async () => {
    await expandDock(page, "now");
    await nowFrame(page)
      .locator('[data-now-group-header="backlog"]')
      .evaluate((el) => (el as HTMLElement).click());
    await pressRow(page, sibling.key);
    await expect(recordCard(page)).toHaveAttribute("data-task-record", sibling.id);
    await expectRecordBody(page);
    await expect(connections()).toHaveCount(0);
    await pressRow(page, given.key);
    await expect(recordCard(page)).toHaveAttribute("data-task-record", given.id);
    await expectRecordBody(page);
    await expect(connections()).toHaveCount(2);
    await expect(connections().first()).toContainText(MCP_NOTES_NAME);
    if (evidenceDir)
      await regionShot(recordCard(page), join(evidenceDir, "task-connections-after.png"));
  });

  await test.step("Remove by keys moves focus to the remaining Remove, then to the strip after the last", async () => {
    const removeOf = (name: string) =>
      recordCard(page).getByRole("button", { name: m.cardRecordConnectionRemove({ name }) });
    // The home refuses the first press, as it does when the task's computer cannot be reached; the press has handed focus to the neighbour by then.
    await app.evaluate(({ ipcMain }) => {
      const handlers = (
        ipcMain as unknown as {
          _invokeHandlers: Map<string, (...args: unknown[]) => unknown>;
        }
      )._invokeHandlers;
      const real = handlers.get("inf:integrations:reach");
      if (!real) throw new Error("no reach handler");
      ipcMain.removeHandler("inf:integrations:reach");
      let calls = 0;
      // The first press and the last row's first press are refused; each retry goes through.
      ipcMain.handle("inf:integrations:reach", (event, ...args) => {
        calls += 1;
        if (calls === 1 || calls === 3) {
          throw new Error("the task's computer could not be reached");
        }
        return real(event, ...args);
      });
    });
    await pressKey(removeOf(MCP_NOTES_NAME), "Enter");
    await expect(recordCard(page).getByRole("alert")).toBeVisible();
    await expect(connections()).toHaveCount(2);
    // Focus returns to the row that failed, so Enter tries that row again rather than removing the other.
    await expect(removeOf(MCP_NOTES_NAME)).toBeFocused();
    await pressKey(removeOf(MCP_NOTES_NAME), "Enter");
    await expect(connections()).toHaveCount(1);
    await expect.poll(() => detailEntries(given.id)).toBe(1);
    await expect(removeOf(SECOND_NAME)).toBeFocused();
    await pressKey(removeOf(SECOND_NAME), "Enter");
    // The last row's press parks focus on the strip; a refusal must bring it back to Remove, not leave it on a container.
    await expect(recordCard(page).getByRole("alert")).toBeVisible();
    await expect(connections()).toHaveCount(1);
    await expect(removeOf(SECOND_NAME)).toBeFocused();
    await pressKey(removeOf(SECOND_NAME), "Enter");
    await expect(connections()).toHaveCount(0);
    await expect.poll(() => detailEntries(given.id)).toBe(0);
    // The last row's removal unmounts its list, so focus must have gone to the strip around it, never to the page body.
    await expect(recordCard(page).locator("[data-record-strip]")).toBeFocused();
  });
});
