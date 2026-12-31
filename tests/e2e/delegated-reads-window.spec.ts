import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { SAMPLE_NOTES } from "../helpers/mcpStandIn";
import { scratchDir } from "../helpers/scratchDirs";
import { type LaunchedApp, launchApp } from "./launch";
import { MCP_NOTES_NAME, mcpNotes } from "./scenarios/mcpNotes";

/**
 * Settings' delegated reads in the real window, across a restart, on a
 * hermetic launch with a scratch data folder and no sign-in.
 *
 * - Saved off over an unreadable policy: a turn-off saved before the policy
 *   file is corrupted still reads off after the restart, and the window
 *   reads the policy as unreadable.
 * - A restart keeps an entry live: an entry added on a Notes stand-in
 *   connection still reads live after the restart, since nothing it was
 *   added under has changed.
 * - Completion signal: the view the window answers after each restart.
 * - Platform prerequisites: none beyond the hermetic launcher; run on a
 *   headless Wayland display, never the captain's desktop.
 * - Shared resources: none; the app, its folder and the stand-in are this
 *   test's own.
 */

const STAND_IN = join(process.cwd(), "tests", "helpers", "mcpStandIn.ts");

let launched: LaunchedApp | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
});

test("a saved off over an unreadable policy still reads off after a restart, and reads unreadable", async () => {
  const userDataDir = scratchDir("infinitary-delegated-off-");
  launched = await launchApp({ userDataDir });
  await launched.page.evaluate(() => window.infinitary.integrations.delegatedReads.turnOn());
  await launched.page.evaluate(() => window.infinitary.integrations.delegatedReads.turnOff());
  await launched.close();
  launched = undefined;

  writeFileSync(join(userDataDir, "integrations", "delegated-reads.json"), "{ not json");

  launched = await launchApp({ userDataDir });
  const view = await launched.page.evaluate(() =>
    window.infinitary.integrations.delegatedReads.view(),
  );
  expect(view.on).toBe(false);
  expect(view.readable).toBe(false);
});

test("a restart keeps a delegated entry live instead of reading it as ended", async () => {
  test.setTimeout(180_000);
  const userDataDir = scratchDir("infinitary-delegated-restart-");
  const notes = join(scratchDir("infinitary-delegated-notes-"), "notes.json");
  writeFileSync(notes, JSON.stringify({ notes: SAMPLE_NOTES }));
  const runs = `'${process.execPath}' '${STAND_IN}' stdio modern '${notes}'`;
  launched = await launchApp({ userDataDir, withMockProvider: true, scenarios: [mcpNotes] });
  await launched.page.evaluate(
    async ({ name, runs }) => {
      await window.infinitary.repos.setup({ kind: "init", name: "acme-api" });
      await window.infinitary.integrations.addMcp({ name, runs });
      await window.infinitary.integrations.delegatedReads.turnOn();
      const view = await window.infinitary.integrations.delegatedReads.view();
      const projectId = (await window.infinitary.projects.list()).find(
        (project) => project.name === "acme-api",
      )?.id;
      const choice = view.choices.find((row) => !row.refusal && row.fields.length > 0);
      if (!projectId || !choice) {
        throw new Error(
          `No project or delegatable read to add: project ${projectId ?? "none"}, choices ${JSON.stringify(view.choices.map((row) => [row.name, row.action, row.fields.length, row.refusal ?? null]))}`,
        );
      }
      const field = choice.fields[0];
      const sample = field?.value === "number" ? 1 : "README.md";
      const fields = field ? { [field.name]: [sample] } : {};
      await window.infinitary.integrations.delegatedReads.add({
        project: projectId,
        connection: choice.connection,
        action: choice.action,
        revision: choice.revision,
        resource: { kind: "fields", fields },
        ownerSays: { takesStatement: false, returnsKey: false },
      });
    },
    { name: MCP_NOTES_NAME, runs },
  );
  await launched.close();
  launched = undefined;

  launched = await launchApp({ userDataDir, withMockProvider: true, scenarios: [mcpNotes] });
  const view = await launched.page.evaluate(() =>
    window.infinitary.integrations.delegatedReads.view(),
  );
  expect(view.entries).toHaveLength(1);
  expect(view.entries[0]?.live).toBe(true);
});
