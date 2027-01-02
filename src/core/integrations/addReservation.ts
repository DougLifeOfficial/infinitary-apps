import { AsyncLocalStorage } from "node:async_hooks";
import type { IntegrationKind } from "@shared/integrations";

/**
 * The add door a provider is saving a new connection under. A provider calls
 * `reserveNewRow` with the row's id just before it first persists the row, so
 * the denial Use on keeps for a connection nobody has chosen for is saved
 * before the row can be read, by this build or one before this part.
 */
export type RowReserver = (kind: IntegrationKind, id: string) => void;

const reserving = new AsyncLocalStorage<RowReserver>();

/** Runs `door`, whose providers reserve the rows they add through `reserver`. */
export function reservingRows<R>(reserver: RowReserver, door: () => Promise<R>): Promise<R> {
  return reserving.run(reserver, door);
}

/**
 * Holds the denial of a row about to be saved for the first time; throws when
 * it cannot be held, so nothing is saved. Returns true, for a `claim` callback.
 */
export function reserveNewRow(kind: IntegrationKind, id: string): true {
  reserving.getStore()?.(kind, id);
  return true;
}
