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

// A row's pin to one computer (`integration-only-on`, INAF-6's approved plan,
// part 5): a view that does not list the change reads each row strictly, so
// it is never answered or pushed `onlyOn` or `canPin` and offers no pin; a
// view naming it reads both, which is how its Settings knows the home can
// save one.
it("leaves a row's pin out for a view without the change", async () => {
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
        canPin: true,
        onlyOn: "dev-laptop",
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
  const current = await connectClient(grant, { changes: [...changes, "integration-only-on"] });
  const olderView = integrationsViewSchema.extend({
    integrations: z.array(integrationViewSchema.omit({ onlyOn: true, canPin: true }).strict()),
  });
  const asOlder = {
    ...listed,
    integrations: listed.integrations.map(({ onlyOn: _o, canPin: _c, ...row }) => row),
  };
  expect(olderView.parse(await older.invoke("inf:integrations:list", []))).toEqual(asOlder);
  expect(await current.invoke("inf:integrations:list", [])).toEqual(listed);
  at.events.emit("inf:integrations", listed);
  expect(
    olderView.parse((await older.push((push) => push.channel === "inf:integrations")).payload),
  ).toEqual(asOlder);
  expect((await current.push((push) => push.channel === "inf:integrations")).payload).toEqual(
    listed,
  );
  await older.close();
  await current.close();
});
