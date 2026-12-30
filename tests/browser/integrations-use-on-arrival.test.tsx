import * as m from "@shared/i18n/messages.generated";
import type { IntegrationsView, IntegrationView } from "@shared/integrations";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { freshHome } from "./freshHome";
import { EMPTY } from "./mcpRefill";
import { openSize, openWindow } from "./window";

// INAF-6 part 4, review finding missing-picker-doors: a connection that appears unchosen
// through a door with no form of this window's own (the first mate's MCP add, a Discord
// or Google setup finishing) opens its picker once, exactly once.

const ADDED: IntegrationView = {
  id: "mcp-acme-notes",
  kind: "mcp",
  name: "Acme notes",
  account: null,
  runs: "https://mcp.acme.example/mcp",
  health: "ok",
  paused: false,
  actions: [],
  takesUseOn: true,
  useOnUnchosen: true,
};

const BETA: IntegrationView = { ...ADDED, id: "mcp-beta-notes", name: "Beta notes" };
const ZETA: IntegrationView = { ...ADDED, id: "mcp-zeta-notes", name: "Zeta notes" };
const GAMMA: IntegrationView = {
  ...ADDED,
  id: "mcp-gamma-notes",
  name: "Gamma notes",
  useOnUnchosen: undefined,
  useOn: ["acme-api"],
};

const legend = (account: string) =>
  page.getByRole("group", { name: m.settingsSubscriptionsUseOnLegend({ account }) });

async function openIntegrations(list: IntegrationsView) {
  await openSize();
  const bridge = fakeBridge(freshHome());
  bridge.answer("inf:integrations:list", () => list);
  await openWindow(bridge);
  await userEvent.click(page.getByRole("button", { name: "Settings", exact: true }));
  await userEvent.click(page.getByRole("tab", { name: "Integrations", exact: true }));
  await expect.element(page.getByRole("button", { name: "MCP server" })).toBeVisible();
  return bridge;
}

test("a connection added while Settings was closed asks at the first list, later arrivals wait for a choice in progress, and a closed picker stays closed", async () => {
  const bridge = await openIntegrations({ ...EMPTY, integrations: [ZETA] });
  await expect.element(legend("Zeta notes")).toBeVisible();
  const selected = page.getByRole("radio", { name: m.projectsPickerSelected() });
  await userEvent.click(selected);
  await expect.element(selected).toBeChecked();

  // Two more arrive while Zeta's choice is in progress: it stays as the person left it.
  bridge.push("inf:integrations", { ...EMPTY, integrations: [ZETA, ADDED, BETA] });
  await expect.element(page.getByText("Beta notes").first()).toBeVisible();
  await expect.element(legend("Zeta notes")).toBeVisible();
  await expect.element(selected).toBeChecked();
  expect(legend("Acme notes").elements()).toHaveLength(0);

  // Zeta is removed from elsewhere: the queue goes on with the next, one at a time.
  bridge.push("inf:integrations", { ...EMPTY, integrations: [ADDED, BETA] });
  await expect.element(legend("Acme notes")).toBeVisible();
  expect(legend("Beta notes").elements()).toHaveLength(0);
  const all = page.getByRole("radio", { name: m.projectsPickerAll() });
  await expect.element(all).not.toBeChecked();

  await userEvent.keyboard("{Escape}");
  await expect.element(legend("Beta notes")).toBeVisible();
  expect(legend("Acme notes").elements()).toHaveLength(0);
  await userEvent.keyboard("{Escape}");
  await expect.poll(() => all.elements().length).toBe(0);

  // A later push shows a new row, which proves the window took it, and asks nothing again.
  bridge.push("inf:integrations", { ...EMPTY, integrations: [ADDED, BETA, GAMMA] });
  await expect.element(page.getByText("Gamma notes").first()).toBeVisible();
  expect(all.elements()).toHaveLength(0);
});
