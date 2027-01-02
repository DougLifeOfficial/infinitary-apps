import * as m from "@shared/i18n/messages.generated";
import { OWNER_WINDOW_CHANNELS } from "@shared/ipc";
import { askedFromTheCommand } from "../askedFromTheCommand";
import type { CoreActor } from "../dispatcher";

/**
 * The owner's delegated read policy turns on and changes its entries for the
 * person's own window alone (docs/integrations.md, "Delegated reads"): the
 * first mate, a crewmate's computer, a panel's press, a phone and the command are
 * refused here, whatever route carried the request.
 */
export function ownerWindowRefusal(
  channel: string,
  actor: CoreActor | undefined,
): Error | undefined {
  if (!(OWNER_WINDOW_CHANNELS as readonly string[]).includes(channel)) return undefined;
  const window =
    actor === undefined ||
    (actor.kind === "captain" && !actor.window && !actor.panel && !actor.phone);
  return window && !askedFromTheCommand()
    ? undefined
    : new Error(m.integrationsDelegatedWindowOnly());
}
