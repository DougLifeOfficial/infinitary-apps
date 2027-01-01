import { isIntegrationAskId } from "../integrations";
import { SET_ASIDE_TAG, withoutCutFile } from "../overflow";
import type { InboxRow } from "../storage/inboxStore";
import type { CrewSupervisorOptions } from "./crewSupervisorOptions";
import type { WriteAnswered } from "./deliveryWakes";
import { IntegrationAsks, type IntegrationAsksHost } from "./integrationAsks";
import { waitingExcerpt } from "./waitingGuidance";
import { innerFactsOf, mapGuidance, type WakeFacts } from "./wakes";

// Apart from integrationAsks.ts, which startWakes.ts reaches through
// lostQuestions.ts: wakes.ts builds its words from startWakes.ts as it loads,
// so a value import of wakes.ts there, when startWakes.ts loads first, builds
// them before startWakes.ts has finished and leaves its kinds unworded.

export type { IntegrationAsks };

/**
 * The crew supervisor's integration asks, made once at start with the
 * receipts an earlier version saved in the inbox redacted wherever they are
 * told again (docs/integrations.md, "Keys"), before either lane serves a row.
 */
export function integrationAsksAtStart(
  options: CrewSupervisorOptions,
  host: IntegrationAsksHost,
): IntegrationAsks {
  redactSavedReceipts(options);
  return new IntegrationAsks(options, host);
}

function redactSavedReceipts(options: Pick<CrewSupervisorOptions, "inbox" | "integrations">): void {
  const { inbox } = options;
  const redactKept = (text: string): string => options.integrations?.redactKept?.(text) ?? text;
  const redactQuote = (text: string): string => options.integrations?.redactQuote?.(text) ?? text;

  /**
   * `facts` with a receipt an earlier version recorded as the place wrote it
   * passed through `redactKept`, so it keeps no key; the same object when
   * that changes nothing. In a `write-answered` wake, beneath whatever
   * carries it (`mapGuidance`), that is each integration's refused or
   * unknown outcome's why, in its first row or in `also`; the ask is known
   * by its id (`isIntegrationAskId`), as the task's list may have let it go.
   * The first mate's own wakes about waiting messages hold an earlier
   * version's quote of such a wake, as it was served then, beside the
   * captain's words. A reminder's quote of a message its task's lane still
   * keeps is read from that message again (`waitingExcerpt`). Any other
   * quote has no saved row to read, so it passes through `redactQuote`, and
   * a set-aside notice's line names no file (`withoutCutFile`), as nothing
   * shows the file it names is the notice's own.
   */
  const redactedFacts = (facts: WakeFacts): WakeFacts => {
    if (facts.kind === "guidance-set-aside") {
      const excerpt = redactQuote(withoutCutFile(facts.excerpt, SET_ASIDE_TAG));
      return excerpt === facts.excerpt ? facts : { ...facts, excerpt };
    }
    if (facts.kind === "finished-open") {
      const waiting = facts.waiting.map((message) => {
        const row = inbox.get(message.id);
        const excerpt =
          row?.recipient === facts.task.id
            ? waitingExcerpt(inbox, row)
            : redactQuote(message.excerpt);
        return excerpt === message.excerpt ? message : { ...message, excerpt };
      });
      return waiting.some((message, at) => message !== facts.waiting[at])
        ? { ...facts, waiting }
        : facts;
    }
    const answer = innerFactsOf(facts);
    if (answer?.kind !== "write-answered") return facts;
    const { also, ...first } = answer;
    let changed = false;
    const redacted = <T extends Omit<WriteAnswered, "kind" | "to" | "also">>(one: T): T => {
      if (!isIntegrationAskId(one.ask) || one.why === undefined) return one;
      if (one.outcome !== "refused" && one.outcome !== "unknown") return one;
      const why = redactKept(one.why);
      changed ||= why !== one.why;
      return { ...one, why };
    };
    const next = { ...redacted(first), ...(also ? { also: also.map(redacted) } : {}) };
    return changed ? mapGuidance(facts, () => next) : facts;
  };

  /**
   * Waiting rows an earlier version queued are written again as
   * `redactedFacts` reads them, in place (`InboxStore.revise`): each keeps
   * its id, its place in the lane and its once-name, and nothing is sent or
   * told again. Rows in flight are left as they are, as their turn was
   * handed them: each is passed here again as it comes back to its lane
   * (`InboxStore.onReturned`), whether its computer caught up or its turn
   * ended without it, before the lane can serve it again.
   */
  const redactQueued = (rows: readonly InboxRow[]): void => {
    for (const row of rows) {
      const facts = row.facts && redactedFacts(row.facts);
      if (facts && facts !== row.facts)
        inbox.revise(row.id, { facts, ...(row.ways ? { ways: row.ways } : {}) });
    }
  };

  // A row a turn still holds is never rewritten: the first mate's excerpt
  // of it reads it redacted (`waitingGuidance`). Set before the start pass
  // below, which reads a reminder's quote of such a row again through it.
  inbox.tellFactsAs(redactedFacts);
  // Every waiting row is read, since no one kind names where an earlier
  // version put a receipt (`redactedFacts`).
  redactQueued(inbox.recipientsWithRows().flatMap((lane) => inbox.allFor(lane)));
  // Kept for the store's life: rows the quit's cut turns put back are
  // redacted too, before the next start reads them.
  inbox.onReturned((ids) => redactQueued(ids.flatMap((id) => inbox.get(id) ?? [])));
}
