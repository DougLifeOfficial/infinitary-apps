import {
  type IntegrationsView,
  integrationsViewSchema,
  integrationViewSchema,
} from "@shared/integrations";
import { expect, it } from "vitest";
import { z } from "zod";
import { connectClient } from "../../../tests/helpers/connectionClient";
import { home } from "../../../tests/helpers/connectionHome";
import type { CoreDispatch } from "../dispatcher";

// A row's Use on (`integration-use-on`, an integration account limited to
// chosen projects): a view from before reads each integration row strictly,
// so it is never answered or pushed the Use on fields and reads the rows as
// before; a view naming the change reads them.
it("leaves a row's Use on out for a view without the change", async () => {
  const listed: IntegrationsView = {
    integrations: [
      {
        id: "mcp-notes",
        kind: "mcp",
        name: "Notes",
        account: null,
        health: "ok",
        paused: false,
        takesUseOn: true,
        several: true,
        actions: [],
      },
      {
        id: "mcp-work-notes",
        kind: "mcp",
        name: "Work notes",
        account: null,
        health: "ok",
        paused: false,
        takesUseOn: true,
        useOn: ["acme-api"],
        several: true,
        actions: [],
      },
      {
        id: "mcp-calendar",
        kind: "mcp",
        name: "Calendar",
        account: null,
        health: "ok",
        paused: false,
        takesUseOn: true,
        useOnUnread: true,
        actions: [],
      },
    ],
    addable: [],
  };
  const at = await home({
    dispatch: (async (channel) => {
      if (channel === "inf:integrations:list") return listed;
      throw new Error("Unexpected request");
    }) as CoreDispatch,
  });
  const grant = await at.join();
  const changes = ["mcp-command-edit", "integration-sign-in-attempts", "integration-runs-at"];
  const older = await connectClient(grant, { changes });
  const current = await connectClient(grant, { changes: [...changes, "integration-use-on"] });
  const olderView = integrationsViewSchema.extend({
    integrations: z.array(
      integrationViewSchema
        .omit({ takesUseOn: true, useOn: true, useOnUnread: true, several: true })
        .strict(),
    ),
  });
  const asOlder = {
    ...listed,
    integrations: listed.integrations.map(
      ({ takesUseOn: _t, useOn: _u, useOnUnread: _r, several: _s, ...row }) => row,
    ),
  };
  expect(olderView.parse(await older.invoke("inf:integrations:list", []))).toEqual(asOlder);
  expect(await current.invoke("inf:integrations:list", [])).toEqual(listed);
  at.events.emit("inf:integrations", listed);
  const pushed = await older.push((push) => push.channel === "inf:integrations");
  expect(olderView.parse(pushed.payload)).toEqual(asOlder);
  expect((await current.push((push) => push.channel === "inf:integrations")).payload).toEqual(
    listed,
  );
  await older.close();
  await current.close();
});

// `integration-use-on-unchosen` (a just-added row whose Use on is not chosen): a view that reads
// Use on but not the empty choice would read the row as All projects and offer it preselected,
// so it is given no Use on control for that row, and the rest of its rows as before.
it("gives a view that cannot show an unchosen Use on no control for that row", async () => {
  const listed: IntegrationsView = {
    integrations: [
      {
        id: "mcp-notes",
        kind: "mcp",
        name: "Notes",
        account: null,
        health: "ok",
        paused: false,
        takesUseOn: true,
        useOn: ["acme-api"],
        actions: [],
      },
      {
        id: "mcp-fresh",
        kind: "mcp",
        name: "Fresh notes",
        account: null,
        health: "ok",
        paused: false,
        takesUseOn: true,
        useOnUnchosen: true,
        actions: [],
      },
      {
        id: "mcp-held",
        kind: "mcp",
        name: "Held notes",
        account: null,
        health: "ok",
        paused: true,
        takesUseOn: true,
        useOnUnchosen: true,
        actions: [],
      },
    ],
    addable: [],
  };
  const at = await home({
    dispatch: (async (channel) => {
      if (channel === "inf:integrations:list") return listed;
      throw new Error("Unexpected request");
    }) as CoreDispatch,
  });
  const grant = await at.join();
  const changes = [
    "mcp-command-edit",
    "integration-sign-in-attempts",
    "integration-runs-at",
    "integration-use-on",
  ];
  const knowsUseOn = await connectClient(grant, { changes });
  const knowsUnchosen = await connectClient(grant, {
    changes: [...changes, "integration-use-on-unchosen"],
  });
  const [notes] = listed.integrations;
  // Limited and unreadable in the older view's own fields, with no Use on control to save from; its real Pause is left as it is.
  const asKnowsUseOn = [
    notes,
    {
      id: "mcp-fresh",
      kind: "mcp",
      name: "Fresh notes",
      account: null,
      health: "ok",
      paused: false,
      useOnUnread: true,
      actions: [],
    },
    {
      id: "mcp-held",
      kind: "mcp",
      name: "Held notes",
      account: null,
      health: "ok",
      paused: true,
      useOnUnread: true,
      actions: [],
    },
  ];
  expect((await knowsUseOn.invoke("inf:integrations:list", [])).integrations).toEqual(asKnowsUseOn);
  at.events.emit("inf:integrations", listed);
  const pushed = await knowsUseOn.push((push) => push.channel === "inf:integrations");
  expect((pushed.payload as IntegrationsView).integrations).toEqual(asKnowsUseOn);
  expect(await knowsUnchosen.invoke("inf:integrations:list", [])).toEqual(listed);
  await knowsUseOn.close();
  await knowsUnchosen.close();
});
