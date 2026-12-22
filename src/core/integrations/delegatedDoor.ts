import type {
  DelegatedDecision,
  DelegatedEntryRequest,
  DelegatedReadsView,
} from "@shared/delegatedReads";
import type { IntegrationYeses } from "../yeses/integrationYeses";
import type { IntegrationActionSpec } from "./binding";
import { actionRevision } from "./delegatedEligibility";
import { DelegatedReadPolicy } from "./delegatedReads";
import type { IntegrationsServiceOptions } from "./serviceTypes";

/** What the door needs of a connection row, whatever `IntegrationsService` keeps besides. */
type DoorRow = {
  ref: string;
  connection: { id: string; actions: readonly IntegrationActionSpec[] };
};

/**
 * The owner's delegated read policy behind `IntegrationsService`, the only
 * thing that builds it: every write pushes the integrations view again, so
 * every window draws the change (docs/integrations.md, "Delegated reads").
 */
export class DelegatedReadsDoor<R extends DoorRow> {
  private readonly policy: DelegatedReadPolicy;

  constructor(
    options: Pick<IntegrationsServiceOptions, "store" | "now" | "projects">,
    yeses: Pick<IntegrationYeses, "ruleMark">,
    names: { rowName: (row: R) => string },
    rows: () => readonly R[],
    private readonly changed: () => void,
  ) {
    this.policy = new DelegatedReadPolicy(
      options.store,
      {
        rows: () =>
          rows().map((row) => ({
            ref: row.ref,
            id: row.connection.id,
            name: names.rowName(row),
            actions: row.connection.actions,
          })),
        projects: () => options.projects?.() ?? [],
        revision: actionRevision,
        bound: (row, spec) => ({
          signature: actionRevision(spec),
          mark: yeses.ruleMark(row.ref, spec),
        }),
      },
      options.now ?? Date.now,
    );
  }

  view(): DelegatedReadsView {
    return this.policy.view();
  }

  /** The person's own turn on, from a window alone (`DelegatedReadPolicy.turnOn`). */
  turnOn(): DelegatedReadsView {
    this.policy.turnOn();
    this.changed();
    return this.policy.view();
  }

  /** Off from any window, the command, command search or the first mate; the mark moves with it. */
  turnOff(): DelegatedReadsView {
    if (this.policy.turnOff()) this.changed();
    return this.policy.view();
  }

  add(request: DelegatedEntryRequest): DelegatedReadsView {
    this.policy.add(request);
    this.changed();
    return this.policy.view();
  }

  remove(id: string): DelegatedReadsView {
    this.policy.remove(id);
    this.changed();
    return this.policy.view();
  }

  /** What the first mate decided inside the policy, for Settings' recent list and the project pages. */
  record(decision: DelegatedDecision): void {
    this.policy.record(decision);
    this.changed();
  }
}
