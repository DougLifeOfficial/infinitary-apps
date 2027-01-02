import * as m from "@shared/i18n/messages.generated";
import type { IntegrationsView, IntegrationView } from "@shared/integrations";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { freshHome } from "./freshHome";
import { arrive, EMPTY } from "./mcpRefill";
import { openSize, openWindow } from "./window";

// INAF-6 part 4 (the captain approved it): a connection just added takes no
// task until the captain picks where it may be used, so the add form's own
// Use on picker opens with neither All projects nor Selected projects chosen.

const SERVER = { name: "Acme notes", runs: "https://mcp.acme.example/mcp" };
const ADDED: IntegrationView = {
  id: "mcp-acme-notes",
  kind: "mcp",
  name: SERVER.name,
  account: null,
  runs: SERVER.runs,
  health: "ok",
  paused: false,
  actions: [],
  takesUseOn: true,
  useOnUnchosen: true,
};

async function addedServer() {
  await openSize();
  const bridge = fakeBridge(freshHome());
  let view: IntegrationsView = EMPTY;
  bridge.answer("inf:integrations:list", () => view);
  bridge.answer("inf:integrations:add", () => {
    view = { ...EMPTY, integrations: [ADDED] };
    queueMicrotask(() => bridge.push("inf:integrations", view));
    return { id: ADDED.id, view };
  });
  bridge.answer("inf:integrations:configure", () => {
    view = {
      ...view,
      integrations: view.integrations.map(({ useOnUnchosen: _chosen, ...rest }) => rest),
    };
    bridge.push("inf:integrations", view);
    return view;
  });
  await openWindow(bridge);
  await userEvent.click(page.getByRole("button", { name: "Settings", exact: true }));
  await userEvent.click(page.getByRole("tab", { name: "Integrations", exact: true }));
  arrive(SERVER);
  const form = page.getByRole("form", { name: /MCP server/i });
  await userEvent.click(form.getByRole("button", { name: "Connect", exact: true }));
  await expect.element(page.getByRole("radio", { name: m.projectsPickerAll() })).toBeVisible();
  return bridge;
}

test("a connection just added opens its Use on picker with nothing chosen, and a pick saves", async () => {
  const bridge = await addedServer();
  const all = page.getByRole("radio", { name: m.projectsPickerAll() });
  const save = page.getByRole("button", { name: "Save", exact: true });
  await expect.element(all).not.toBeChecked();
  await expect
    .element(page.getByRole("radio", { name: m.projectsPickerSelected() }))
    .not.toBeChecked();
  await expect.element(save).toHaveAttribute("aria-disabled", "true");
  await expect.element(save).toHaveAccessibleDescription(m.projectsPickerChoose());
  expect(bridge.requests("inf:integrations:configure")).toEqual([]);

  await userEvent.click(all);
  await userEvent.click(save);
  await expect
    .poll(() => bridge.requests("inf:integrations:configure"))
    .toEqual([[ADDED.id, { useOn: null }]]);
});
