import type { DelegatedChoice, DelegatedReadsView } from "@shared/delegatedReads";
import type { ProjectView } from "@shared/tasks";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { DelegatedReadsBox } from "../../src/renderer/src/settings/DelegatedReads";
import { ProjectDelegatedReads } from "../../src/renderer/src/settings/ProjectIntegrations";
import { fakeBridge } from "./bridge";
import { held, shown } from "./devicesTab";
import { openSize } from "./window";

/**
 * Settings -> Integrations' Delegated reads box and each project's list of
 * its entries (INA-6's approved plan, part 2): the switch draws off until
 * the owner presses it and shows the press at once, an action the policy
 * would refuse says why in the form and cannot be added, an entry is added
 * and removed from the keyboard, and a project's page lists only its own
 * entries. The home's answers are the policy's own view shape; the
 * request channels are the ones the contract names.
 */

const GITHUB = "c-9f2b7a10";
const READ: DelegatedChoice = {
  connection: GITHUB,
  integration: "github",
  name: "GitHub · octo",
  action: "read",
  label: "Read from GitHub",
  revision: "rev-read",
  fields: [
    { name: "path", text: true, required: true, value: "string" },
    { name: "method", text: false, required: false, value: "string" },
  ],
  place: true,
  asksOwner: false,
};
const SECRET: DelegatedChoice = {
  connection: GITHUB,
  integration: "github",
  name: "GitHub · octo",
  action: "show_secret",
  label: "Show a secret",
  revision: "rev-secret",
  fields: [{ name: "name", text: false, required: true, value: "string" }],
  place: false,
  asksOwner: false,
  refusal: "Show a secret can return a credential, so it cannot be delegated.",
};
const OFF: DelegatedReadsView = {
  on: false,
  readable: true,
  mark: "mark-1",
  entries: [],
  decisions: [],
  choices: [READ, SECRET],
};
const ENTRY = {
  id: "e-1",
  project: "p-acme",
  connection: GITHUB,
  name: "GitHub · octo",
  action: "read",
  label: "Read from GitHub",
  resource: { kind: "fields" as const, fields: { path: ["/repos/acme/api/issues"] } },
  live: true,
  at: 1_767_000_000_000,
};
const COUNTS = { needsYou: 0, waitingOnYou: 0, open: 0, active: 0, doneRecent: 0 };
const PROJECTS: ProjectView[] = [
  { id: "p-acme", name: "Acme API", key: "ACME", repo: null, archived: false, counts: COUNTS },
  {
    id: "p-harbour",
    name: "Harbour site",
    key: "HAR",
    repo: null,
    archived: false,
    counts: COUNTS,
  },
];

let root: Root | undefined;
afterEach(() => {
  root?.unmount();
  root = undefined;
  document.body.replaceChildren();
});

/** Reaches a button by focusing it and pressing Enter, as a person at the keyboard does. */
async function pressed(name: string) {
  const button = page.getByRole("button", { name });
  await expect.element(button).toBeVisible();
  (button.element() as HTMLElement).focus();
  await userEvent.keyboard("{Enter}");
}

function mounted(view: DelegatedReadsView, node = <DelegatedReadsBox />) {
  const bridge = fakeBridge({});
  let current = view;
  bridge.answer("inf:integrations:delegated-reads", () => current);
  bridge.answer("inf:projects:list", () => PROJECTS);
  Object.defineProperty(window, "infinitary", { configurable: true, value: bridge.api });
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  root.render(node);
  return {
    bridge,
    set: (next: DelegatedReadsView) => {
      current = next;
    },
  };
}

test("draws off with no entries, and a press shows on at once while the home has not answered", async () => {
  await openSize();
  const home = mounted(OFF);
  const box = await shown('[data-delegated-reads="off"]');
  expect(box.innerText).toContain("Off: nothing is delegated.");
  expect(box.innerText).toContain("No entries. Nothing is delegated.");
  const answer = held<DelegatedReadsView>();
  home.bridge.answer("inf:integrations:delegated-reads:on", () => answer.promise);
  const press = page.getByRole("switch", { name: "Delegated reads" });
  await expect.element(press).toHaveAttribute("aria-checked", "false");
  (press.element() as HTMLElement).focus();
  await userEvent.keyboard(" ");
  await expect.element(press).toHaveAttribute("aria-checked", "true");
  expect(home.bridge.requests("inf:integrations:delegated-reads:on")).toEqual([[]]);
  answer.resolve({ ...OFF, on: true, mark: "mark-2" });
  await shown('[data-delegated-reads="on"]');
});

test("draws off again when the home refuses to turn it on, saying why", async () => {
  await openSize();
  const home = mounted(OFF);
  home.bridge.answer("inf:integrations:delegated-reads:on", () => {
    throw new Error(
      "Only the owner can change delegated reads, by pressing a control in an Infinitary window.",
    );
  });
  const press = page.getByRole("switch", { name: "Delegated reads" });
  await expect.element(press).toHaveAttribute("aria-checked", "false");
  (press.element() as HTMLElement).focus();
  await userEvent.keyboard(" ");
  await expect.element(page.getByText(/Only the owner can change delegated reads/)).toBeVisible();
  await expect.element(press).toHaveAttribute("aria-checked", "false");
});

test("says why an action cannot be delegated and keeps its entry from being added", async () => {
  await openSize();
  mounted(OFF);
  await pressed("Add an entry");
  await userEvent.selectOptions(page.getByLabelText("Action"), "Show a secret (GitHub · octo)");
  const alert = await shown("[data-delegated-refusal]");
  expect(alert.innerText).toContain("cannot be delegated");
  expect(page.getByRole("button", { name: "Add entry" }).element()).toHaveProperty(
    "disabled",
    true,
  );
});

test("adds an exact-values entry from the keyboard, keeping each value as typed", async () => {
  await openSize();
  const home = mounted(OFF);
  home.bridge.answer("inf:integrations:delegated-reads:add", () => ({
    ...OFF,
    entries: [ENTRY],
  }));
  await pressed("Add an entry");
  await userEvent.selectOptions(page.getByLabelText("Project"), "Acme API");
  await userEvent.selectOptions(page.getByLabelText("Action"), "Read from GitHub (GitHub · octo)");
  await userEvent.fill(
    page.getByLabelText("Values for path"),
    " /repos/acme/api/issues \n/repos/acme/api/pulls",
  );
  await userEvent.keyboard("{Tab}");
  await pressed("Add entry");
  await expect
    .poll(() => home.bridge.requests("inf:integrations:delegated-reads:add"))
    .toEqual([
      [
        {
          project: "p-acme",
          connection: GITHUB,
          action: "read",
          revision: "rev-read",
          resource: {
            kind: "fields",
            fields: { path: [" /repos/acme/api/issues ", "/repos/acme/api/pulls"] },
          },
        },
      ],
    ]);
  const entry = await shown('[data-delegated-entry="e-1"]');
  expect(entry.innerText).toContain("Read from GitHub on GitHub · octo");
  expect(entry.innerText).toContain("Project: Acme API");
  expect(entry.innerText).toContain("path = /repos/acme/api/issues");
});

test("removes an entry, and says an entry ended once its action changed", async () => {
  await openSize();
  const home = mounted({ ...OFF, on: true, entries: [{ ...ENTRY, live: false }] });
  const entry = await shown('[data-delegated-entry="e-1"]');
  expect(entry.getAttribute("data-delegated-live")).toBe("ended");
  expect(entry.innerText).toContain("Ended: the connection or the action changed");
  home.bridge.answer("inf:integrations:delegated-reads:remove", () => ({ ...OFF, on: true }));
  await pressed("Remove");
  await expect
    .poll(() => home.bridge.requests("inf:integrations:delegated-reads:remove"))
    .toEqual([["e-1"]]);
  await shown("[data-delegated-none]");
});

test("lists the recent decisions", async () => {
  await openSize();
  mounted({
    ...OFF,
    on: true,
    decisions: [
      {
        at: 1_767_000_000_000,
        decision: "allowed",
        project: "p-acme",
        integration: "GitHub · octo",
        action: "read",
        reason: "The task reads the project's issues.",
      },
    ],
  });
  await expect.element(page.getByText("Ran read on GitHub · octo")).toBeVisible();
});

test("draws no box at all for a home that has no such request", async () => {
  await openSize();
  const bridge = fakeBridge({});
  bridge.answer("inf:integrations:delegated-reads", () => {
    throw new Error("The home does not know this request.");
  });
  Object.defineProperty(window, "infinitary", { configurable: true, value: bridge.api });
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  root.render(<DelegatedReadsBox />);
  await expect.poll(() => bridge.requests("inf:integrations:delegated-reads").length).toBe(1);
  await expect.poll(() => document.querySelector("[data-setting='delegated-reads']")).toBeNull();
});

test("a project's page lists its own entries and says the switch is off, and lists nothing for another project", async () => {
  await openSize();
  mounted(
    {
      ...OFF,
      entries: [ENTRY, { ...ENTRY, id: "e-2", project: "p-harbour", action: "show_secret" }],
    },
    <ProjectDelegatedReads projectId="p-acme" />,
  );
  const list = await shown("[data-project-delegated-reads]");
  expect(list.innerText).toContain("The switch is off.");
  expect(document.querySelector("[data-setting='project-delegated-reads']")).not.toBeNull();
  expect(list.querySelectorAll("[data-project-delegated-entry]")).toHaveLength(1);
  expect(list.innerText).toContain("path = /repos/acme/api/issues");
});

test("a project with no entry draws no row", async () => {
  await openSize();
  const home = mounted(OFF, <ProjectDelegatedReads projectId="p-acme" />);
  await expect.poll(() => home.bridge.requests("inf:integrations:delegated-reads").length).toBe(1);
  expect(document.querySelector("[data-setting='project-delegated-reads']")).toBeNull();
});
