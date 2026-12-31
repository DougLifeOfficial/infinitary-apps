import type { IntegrationView } from "@shared/integrations";
import type { InvokeResponse } from "@shared/ipc";
import type { DeviceSignIns } from "@shared/signIns";
import type { ProjectView } from "@shared/tasks";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import * as m from "../../src/shared/i18n/messages.generated";
import { fakeBridge } from "./bridge";
import { freshHome } from "./freshHome";
import { openSize, openWindow } from "./window";

/**
 * INAF-6's approved plan, part 5: "An older view shows no control and cannot
 * change one." Here the home is the older one: its rows carry no `canPin`, it
 * refuses a patch naming `onlyOn`, and Settings still offers a work computer.
 * Settings draws no computer field in Use on, and Save sends the chosen
 * projects alone.
 */

const NOTES: IntegrationView = {
  id: "mcp-notes",
  kind: "mcp",
  name: "Notes",
  account: null,
  runs: "npx -y notes-mcp",
  runsAt: { kind: "program" },
  runsRevision: "3f9c".repeat(16),
  health: "ok",
  paused: false,
  takesUseOn: true,
  actions: [
    { name: "read_note", label: "Read note", effect: "reads", enabled: true, rule: "allow" },
  ],
};

const MINI: DeviceSignIns = {
  deviceId: "dev-mini",
  name: "Mac mini",
  onThisMac: false,
  reach: "in-reach",
  flows: [],
  signIns: { providers: [], accounts: [], quota: null },
};

test("Use on draws no computer field against a home without canPin, and its save names no onlyOn", async () => {
  await openSize();
  const home = freshHome();
  const wallet: ProjectView = {
    id: "project-wallet",
    key: "WAL",
    name: "wallet",
    repo: null,
    archived: false,
    counts: { needsYou: 0, waitingOnYou: 0, open: 0, active: 0, doneRecent: 0 },
  };
  let kept: string[] | null | undefined;
  const bridge = fakeBridge({
    ...home,
    "inf:integrations:list": {
      ...(home["inf:integrations:list"] as InvokeResponse<"inf:integrations:list">),
      integrations: [NOTES],
    },
    "inf:projects:list": [wallet],
    "inf:devices:shown": { shown: true },
    "inf:devices:sign-ins": [MINI],
    "inf:integrations:configure": (_id, patch) => {
      if ("onlyOn" in patch) throw new Error("This home does not know onlyOn.");
      kept = "useOn" in patch ? patch.useOn : undefined;
      return { integrations: [{ ...NOTES, useOn: kept ?? undefined }], addable: [] };
    },
  });
  await openWindow(bridge);
  await userEvent.click(page.getByRole("button", { name: "Settings", exact: true }));
  await userEvent.click(page.getByRole("tab", { name: "Integrations", exact: true }));
  const label = m.settingsIntegrationsActionsLabel({ name: "Notes" });
  await userEvent.click(page.getByRole("button", { name: label }));
  await userEvent.click(page.getByRole("menuitem", { name: m.settingsSubscriptionsMenuUseOn() }));
  await expect.poll(() => document.querySelector('[data-use-on="Notes"]')).not.toBeNull();
  await expect
    .poll(() => bridge.requests("inf:devices:sign-ins").length, { message: "computers read" })
    .toBeGreaterThan(0);
  expect(page.getByLabelText(m.settingsIntegrationsOnlyOnLabel()).elements()).toHaveLength(0);

  await userEvent.click(page.getByRole("radio", { name: m.projectsPickerSelected() }));
  await userEvent.click(page.getByRole("checkbox", { name: new RegExp(wallet.name) }));
  await userEvent.click(page.getByRole("button", { name: m.projectsPickerSave(), exact: true }));
  await expect.poll(() => bridge.requests("inf:integrations:configure").length).toBe(1);
  expect(bridge.requests("inf:integrations:configure")[0]).toEqual([
    "mcp-notes",
    { useOn: [wallet.id] },
  ]);
  expect(kept).toEqual([wallet.id]);
  await expect.poll(() => document.querySelector('[data-use-on="Notes"]')).toBeNull();
  await expect
    .poll(() => document.querySelector('[data-integration-row="mcp-notes"] [data-use-on-tag]'))
    .not.toBeNull();
});
