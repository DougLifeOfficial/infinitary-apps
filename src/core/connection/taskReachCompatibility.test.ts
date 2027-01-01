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

// A connection marked "Only tasks given it" (`task-reach`, INAF-6 part 2): a
// view from before reads each integration row strictly, so it is never
// answered or pushed `tasksGiven` and reads the rows as before; a view naming
// the change reads them.
it("leaves a row's task limit out for a view without the change", async () => {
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
        tasksGiven: true,
        takesTasksGiven: true,
        ref: "mcp-notes-ref",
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
        tasksGiven: "unread",
        takesTasksGiven: true,
        ref: "mcp-calendar-ref",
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
  const older = await connectClient(grant, { changes });
  const current = await connectClient(grant, { changes: [...changes, "task-reach"] });
  const olderView = integrationsViewSchema.extend({
    integrations: z.array(
      integrationViewSchema.omit({ tasksGiven: true, takesTasksGiven: true, ref: true }).strict(),
    ),
  });
  const asOlder = {
    ...listed,
    integrations: listed.integrations.map(
      ({ tasksGiven: _t, takesTasksGiven: _k, ref: _r, ...row }) => row,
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
