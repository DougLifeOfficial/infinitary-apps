import type { IntegrationAllowance, IntegrationAsk, WriteAskOutcome } from "@shared/writeAsk";
import type { IntegrationAskStore } from "../../src/core/integrations/askStore";

/** An approval store that keeps asks, allowances and outcomes in memory, as the task record does. */
export function memoryAsks() {
  const asks = new Map<string, IntegrationAsk>();
  const allowances = new Map<string, IntegrationAllowance[]>();
  const outcomes: WriteAskOutcome[] = [];
  const keep = (ask: IntegrationAsk) => asks.set(ask.id, ask);
  const store: IntegrationAskStore = {
    keep: (_taskId, ask) => {
      keep(ask);
    },
    keepForFirstmate: (ask) => {
      keep(ask);
      return `card-${ask.id}`;
    },
    keepForPanel: (ask) => {
      keep(ask);
      return { card: `card-${ask.id}` };
    },
    take: (_taskId, askId) => {
      const ask = asks.get(askId);
      if (!ask) return { refused: "no such ask" };
      asks.delete(askId);
      return { ask };
    },
    record: (_taskId, _askId, outcome) => {
      outcomes.push(outcome);
    },
    allow: (taskId, allowance) => {
      allowances.set(taskId, [...(allowances.get(taskId) ?? []), allowance]);
    },
    allowances: (taskId) => allowances.get(taskId) ?? [],
  };
  /** What `TaskDeliveries.revokeIntegrationYeses` does on the task record. */
  const revoke = (taskId: string, connection: string, keep: (action: string) => boolean) => {
    for (const [id, ask] of asks)
      if (ask.connection === connection && !keep(ask.action)) asks.delete(id);
    allowances.set(
      taskId,
      (allowances.get(taskId) ?? []).filter(
        (one) => one.connection !== connection || keep(one.action),
      ),
    );
  };
  return { store, asks, outcomes, revoke };
}
