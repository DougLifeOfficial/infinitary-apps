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
  return { store, asks, outcomes };
}
