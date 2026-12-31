import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { SAMPLE_NOTES } from "../helpers/mcpStandIn";
import { scratchDir } from "../helpers/scratchDirs";
import { type LaunchedApp, launchApp } from "./launch";
import { MCP_NOTES_NAME, mcpNotes } from "./scenarios/mcpNotes";

/**
 * Settings' delegated reads in the real window, across restarts, on a
 * hermetic launch with a scratch data folder and no sign-in.
 *
 * - Saved off over an unreadable policy: a turn-off made while the policy
 *   file cannot be read is saved beside it, so after a restart that file
 *   parses and still reads off and unreadable; turning on again keeps the
 *   unreadable bytes beside the new policy.
 * - A restart ends a delegated entry: an entry added on a Notes stand-in
 *   connection reads ended after the restart ("Require fresh entries"), and
 *   adding the same read again makes a live entry.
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
  const integrations = join(userDataDir, "integrations");
  const policy = join(integrations, "delegated-reads.json");
  const savedOff = join(integrations, "delegated-reads.off-mark.json");
  const kept = join(integrations, "delegated-reads.unreadable-1.json");

  launched = await launchApp({ userDataDir });
  await launched.page.evaluate(() => window.infinitary.integrations.delegatedReads.turnOn());
  await launched.close();
  launched = undefined;
  const parsed = readFileSync(policy, "utf8");

  const unreadable = "{ not json";
  // e2e-fixture: mutation -- the policy file corrupted in scratch, the unreadable state under test.
  writeFileSync(policy, unreadable);
  launched = await launchApp({ userDataDir });
  await launched.page.evaluate(() => window.infinitary.integrations.delegatedReads.turnOff());
  expect(readFileSync(policy, "utf8")).toBe(unreadable);
  expect(existsSync(savedOff)).toBe(true);
  await launched.close();
  launched = undefined;

  // e2e-fixture: mutation -- the kept bytes put back in scratch, so the policy parses and says on.
  writeFileSync(policy, parsed);
  launched = await launchApp({ userDataDir });
  const afterRestart = await launched.page.evaluate(() =>
    window.infinitary.integrations.delegatedReads.view(),
  );
  expect(afterRestart.on).toBe(false);
  expect(afterRestart.readable).toBe(false);

  await launched.page.evaluate(() => window.infinitary.integrations.delegatedReads.turnOn());
  const turnedOn = await launched.page.evaluate(() =>
    window.infinitary.integrations.delegatedReads.view(),
  );
  expect(turnedOn.on).toBe(true);
  expect(readFileSync(kept, "utf8")).toBe(parsed);
});

test("a restart ends a delegated entry, and adding the same read again makes it live", async () => {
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
    },
    { name: MCP_NOTES_NAME, runs },
  );
  const addRead = async ({ name }: { name: string }) => {
    const view = await window.infinitary.integrations.delegatedReads.view();
    const projectId = (await window.infinitary.projects.list()).find(
      (project) => project.name === "acme-api",
    )?.id;
    const choice = view.choices.find((row) => !row.refusal && row.fields.length > 0);
    if (!projectId || !choice) {
      throw new Error(
        `No project or delegatable read to add for ${name}: project ${projectId ?? "none"}, choices ${JSON.stringify(view.choices.map((row) => [row.name, row.action, row.fields.length, row.refusal ?? null]))}`,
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
  };
  await launched.page.evaluate(addRead, { name: MCP_NOTES_NAME });
  const beforeRestart = await launched.page.evaluate(() =>
    window.infinitary.integrations.delegatedReads.view(),
  );
  expect(beforeRestart.entries).toHaveLength(1);
  expect(beforeRestart.entries[0]?.live).toBe(true);
  await launched.close();
  launched = undefined;

  launched = await launchApp({ userDataDir, withMockProvider: true, scenarios: [mcpNotes] });
  const afterRestart = await launched.page.evaluate(() =>
    window.infinitary.integrations.delegatedReads.view(),
  );
  expect(afterRestart.entries).toHaveLength(1);
  expect(afterRestart.entries[0]?.live).toBe(false);

  await launched.page.evaluate(addRead, { name: MCP_NOTES_NAME });
  const readded = await launched.page.evaluate(() =>
    window.infinitary.integrations.delegatedReads.view(),
  );
  expect(readded.entries.filter((entry) => entry.live)).toHaveLength(1);
});
