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

test("a connection that appears unchosen opens its picker once, and Escape closes it for good", async () => {
  await openSize();
  const bridge = fakeBridge(freshHome());
  const view: IntegrationsView = { ...EMPTY, integrations: [ADDED] };
  bridge.answer("inf:integrations:list", () => EMPTY);
  await openWindow(bridge);
  await userEvent.click(page.getByRole("button", { name: "Settings", exact: true }));
  await userEvent.click(page.getByRole("tab", { name: "Integrations", exact: true }));
  await expect.element(page.getByRole("button", { name: "MCP server" })).toBeVisible();
  const all = page.getByRole("radio", { name: m.projectsPickerAll() });
  await expect.poll(() => all.elements().length).toBe(0);

  bridge.push("inf:integrations", view);
  await expect.element(all).toBeVisible();
  await expect.element(all).not.toBeChecked();

  await userEvent.keyboard("{Escape}");
  await expect.poll(() => all.elements().length).toBe(0);

  bridge.push("inf:integrations", { ...view });
  await expect.element(page.getByText("Acme notes").first()).toBeVisible();
  await expect.poll(() => all.elements().length).toBe(0);
});
