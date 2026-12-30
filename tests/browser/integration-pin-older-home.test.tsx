import type { IntegrationView } from "@shared/integrations";
import type { InvokeResponse } from "@shared/ipc";
import type { DeviceSignIns } from "@shared/signIns";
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
  const bridge = fakeBridge({
    ...home,
    "inf:integrations:list": {
      ...(home["inf:integrations:list"] as InvokeResponse<"inf:integrations:list">),
      integrations: [NOTES],
    },
    "inf:devices:shown": { shown: true },
    "inf:devices:sign-ins": [MINI],
    "inf:integrations:configure": (_id, patch) => {
      if ("onlyOn" in patch) throw new Error("This home does not know onlyOn.");
      return { integrations: [NOTES], addable: [] };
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

  await userEvent.click(page.getByRole("button", { name: m.projectsPickerSave(), exact: true }));
  await expect.poll(() => bridge.requests("inf:integrations:configure").length).toBe(1);
  const [request] = bridge.requests("inf:integrations:configure");
  expect(request?.[0]).toBe("mcp-notes");
  expect(Object.keys(request?.[1] ?? {})).toEqual(["useOn"]);
});
