import * as m from "@shared/i18n/messages.generated";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { useShellStore } from "../../src/renderer/src/app/store";
import { fakeBridge } from "./bridge";
import { freshHome, subscribed } from "./freshHome";
import { openSize, openWindow } from "./window";

/**
 * Command search lists the delegated reads' turn-off beside the setting's own
 * row (INA-6's approved plan, part 2): choosing it asks the home to turn the
 * policy off, lands on the Settings box when the home did, and says why in
 * the search when the home refused, so the owner never reads a failed
 * turn-off as done.
 */
async function openedSearch(answer: Parameters<ReturnType<typeof fakeBridge>["answer"]>[1]) {
  const bridge = fakeBridge(subscribed(await freshHome()));
  bridge.answer("inf:integrations:delegated-reads:off", answer);
  await openSize();
  await openWindow(bridge);
  await userEvent.click(page.getByRole("button", { name: "Settings", exact: true }));
  bridge.push("inf:keyboard:command", { command: "commands.search" });
  const search = page.getByRole("combobox", { name: m.shellCommandSearchLabel() });
  await expect.element(search).toBeVisible();
  await userEvent.fill(search, "turn off delegated");
  return { bridge, search };
}

test("a refused turn-off stays in the search and says why, and one that took lands on the box", async () => {
  const { bridge, search } = await openedSearch(() => {
    throw new Error("The home refused to turn the policy off.");
  });
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => bridge.requests("inf:integrations:delegated-reads:off")).toEqual([[]]);
  await expect.element(page.getByText("The home refused to turn the policy off.")).toBeVisible();
  await expect.element(search).toBeVisible();
  const off = {
    on: false,
    readable: true,
    mark: "m",
    entries: [],
    decisions: [],
    choices: [],
  };
  // A reply that arrives after its search was dismissed and a later one opened moves nothing.
  let late: (view: typeof off) => void = () => {};
  bridge.answer(
    "inf:integrations:delegated-reads:off",
    () =>
      new Promise<typeof off>((resolve) => {
        late = resolve;
      }),
  );
  useShellStore.setState({ settingsItem: null });
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => bridge.requests("inf:integrations:delegated-reads:off").length).toBe(2);
  await userEvent.keyboard("{Escape}");
  await expect.element(search).not.toBeInTheDocument();
  bridge.push("inf:keyboard:command", { command: "commands.search" });
  await expect.element(search).toBeVisible();
  late(off);
  await userEvent.keyboard("{ArrowDown}");
  await expect.element(search).toBeVisible();
  expect(useShellStore.getState().settingsItem).toBeNull();
  bridge.answer("inf:integrations:delegated-reads:off", () => off);
  await userEvent.fill(search, "turn off delegated");
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => bridge.requests("inf:integrations:delegated-reads:off").length).toBe(3);
  await expect.element(search).not.toBeInTheDocument();
  expect(useShellStore.getState().settingsItem).toEqual({
    section: "integrations",
    item: "delegated-reads",
  });
});
