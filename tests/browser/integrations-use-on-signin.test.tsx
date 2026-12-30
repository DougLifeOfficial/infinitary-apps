import * as m from "@shared/i18n/messages.generated";
import type { IntegrationsView, IntegrationView } from "@shared/integrations";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { freshHome } from "./freshHome";
import { EMPTY } from "./mcpRefill";
import { openSize, openWindow } from "./window";

// INAF-6 part 4, review finding missing-picker-doors: one add shows one first choice,
// whichever of its arrivals comes second.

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

// A Google sign-in that finishes for a row the push already offered, which the person
// closed unsaved, does not ask again: the row stays unchosen and the picker stays shut.
test("a sign-in finishing after a push offered the same unchosen row does not reopen its picker", async () => {
  const GOOGLE: IntegrationView = {
    id: "google",
    kind: "google",
    name: "Google",
    account: "octo@example.com",
    health: "needs_reauth",
    paused: false,
    actions: [],
    takesUseOn: true,
    useOnUnchosen: true,
  };
  const list: IntegrationsView = { ...EMPTY, integrations: [GOOGLE] };
  const bridge = await openIntegrations(list);
  const all = page.getByRole("radio", { name: m.projectsPickerAll() });
  await expect.element(legend("Google")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.poll(() => all.elements().length).toBe(0);

  bridge.answer("inf:integrations:sign-in", () => ({ id: GOOGLE.id, view: list }));
  await userEvent.click(page.getByRole("button", { name: m.settingsIntegrationsSignInAgain() }));
  await userEvent.click(page.getByRole("button", { name: /accept|continue/i }));
  await expect.poll(() => bridge.requests("inf:integrations:sign-in").length).toBe(1);
  // The sign-in's own answer was taken by the window: a later push shows a new row and asks nothing.
  bridge.push("inf:integrations", { ...list, integrations: [GOOGLE, ADDED] });
  await expect.element(legend("Acme notes")).toBeVisible();
  expect(legend("Google").elements()).toHaveLength(0);
});
