import { REVIEW_HANDOFF_NEXT } from "../../../src/core/orchestrator/reportWakes";
import type { KeptValidationInput } from "../../../src/shared/liveValidation";
import { noSurfaceProof } from "../../helpers/liveValidation";
import type { Scenario, ScenarioAnswer } from "../mockProvider";
import { providerMessages, sinceLastUser } from "../providerRequest";
import { MOCK_REVIEWED_CHANGE, REVIEW_BRIEF_MARKER, reviewedTier } from "./reviewedTier";

export type PersonaReviewFixture = {
  paymentsId: string;
  guidesId: string;
  safetyId: string;
  unavailableId: string;
  phase: "initial" | "fixed" | "touched" | "rewritten" | "revision" | "removed";
  turns: string[];
  cardHandoffs: string[];
  duplicateRefusals: string[];
  duplicateChecked: boolean;
  initialResult?: string[];
  unavailableResult?: string;
  accepted: string[];
  onFixedTurn?: (head: string) => void;
  onTouchedTurn?: (head: string) => void;
  onRewrittenTurn?: (head: string) => void;
  onRemovedTurn?: (head: string) => void;
};

export const PERSONA_CARD_TITLE = "Choose the meter copy";
const CARD_RULES = JSON.stringify(REVIEW_HANDOFF_NEXT.card).slice(1, -1);

/** The model is scripted; assignments, checklists, verdicts and cards all go through the host. */
export function personaReview(fixture: PersonaReviewFixture): Scenario {
  return () => {
    const fallback = reviewedTier();
    let reviewStarted = false;
    let unavailableRequested = false;
    const completedHeads = new Set<string>();
    let firstReview: Extract<KeptValidationInput, { kind: "review" }> | undefined;
    return (request) => {
      if (!request.wantsStream) return undefined;
      if (request.isFirstmate || !request.body.includes(REVIEW_BRIEF_MARKER)) {
        const answer = fallback(request);
        if (answer && "calls" in answer) {
          if (request.isFirstmate && answer.calls.some((call) => call.name === "spawn_crewmate")) {
            if (reviewStarted) return { text: "The existing review remains open." };
            reviewStarted = true;
          }
          const requestId = sinceLastUser(request.body).user.match(
            /Response requested: ([\w-]+)/,
          )?.[1];
          const calls = answer.calls.map((call) =>
            call.name === "bash" && call.args.command.includes("git commit --allow-empty")
              ? {
                  name: "bash" as const,
                  args: {
                    command: `mkdir -p src && printf 'export const total = 1;\\n' > src/meter.ts && git add src/meter.ts && git commit -m "${MOCK_REVIEWED_CHANGE.title}"`,
                  },
                }
              : call.name === "report" &&
                  call.args.text.startsWith("Took check_change") &&
                  requestId
                ? {
                    ...call,
                    args: {
                      ...call.args,
                      responses: [
                        {
                          request_id: requestId,
                          response_id: requestId,
                          status: "answered" as const,
                        },
                      ],
                    },
                  }
                : call,
          );
          return { ...answer, calls };
        }
        return answer;
      }
      const { body, hasToolResults, latestUserTail } = request;
      if (latestUserTail.includes(CARD_RULES)) {
        fixture.cardHandoffs.push(latestUserTail);
        const results = sinceLastUser(body).results;
        if (results.length === 0) {
          if (!firstReview) throw new Error("The initial typed verdict is missing.");
          return {
            calls: [
              {
                name: "report",
                args: { text: "The same auto-fix is still open.", validation: firstReview },
              },
            ],
          };
        }
        fixture.duplicateRefusals.push(
          ...results.filter((result) =>
            result.includes("Finding F1 already went to the builder as auto-fix"),
          ),
        );
        fixture.duplicateChecked = true;
        if (hasToolResults && results.length > 1) return { text: "The tagged choice is ready." };
        return {
          calls: [
            {
              name: "emit_card",
              args: {
                id: "persona-meter-choice",
                title: PERSONA_CARD_TITLE,
                asking: true,
                body: '<p>The review found one copy choice.</p><fieldset data-inf-options-only><legend>Keep the empty meter label?</legend><label><input type="radio" name="copy" value="keep" data-inf-current> Keep it, no change</label><label><input type="radio" name="copy" value="change" data-inf-recommended> Change it, clearer copy</label></fieldset><details><summary>The findings</summary><p>F2 [Payments] The empty meter label is unclear.</p><p>F3 [Guides] The meter example is unclear.</p><p>F4 [Safety] The meter label may mislead.</p></details>',
                actions: [
                  { id: "keep", label: "Keep the label", default: true },
                  { id: "change", label: "Change the label" },
                ],
              },
            },
          ],
        };
      }
      const messages = providerMessages(body);
      const turn = sinceLastUser(body);
      const missingCoverage = (result: string) =>
        result.includes(fixture.paymentsId) && /needs .*coverage/.test(result);
      if (fixture.phase === "initial" && turn.results.length && !fixture.initialResult)
        fixture.initialResult = turn.results;
      if (unavailableRequested && !fixture.unavailableResult) {
        const unavailable = turn.results.find(
          (result) =>
            result.includes(`Persona ${fixture.unavailableId} at its assigned revision`) ||
            result.includes(`Review persona ${fixture.unavailableId}`),
        );
        if (unavailable) {
          fixture.unavailableResult = unavailable;
          if (unavailable.includes(`Review persona ${fixture.unavailableId}`))
            return { text: "The unavailable revision was served." };
        }
      }
      const assignment = [
        ...messages
          .filter((message) => message.role === "user")
          .flatMap((message) => [
            ...message.text.matchAll(/with kind review, head ([a-f0-9]{40}) and revision (\d+)/g),
          ]),
      ].at(-1);
      const head = assignment?.[1];
      const revision = assignment?.[2];
      if (!head || revision === undefined)
        throw new Error("The reviewer needs its assigned head and revision.");
      const all = messages.map((message) => message.text).join("\n");
      const pinned = (id: string): string => {
        const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const hashes = [
          ...all.matchAll(new RegExp(`${escaped}[^\\n]*revision ([a-f0-9]{64})`, "g")),
        ];
        const hash = hashes.at(-1)?.[1];
        if (!hash) throw new Error(`The reviewer was not served ${id} at a revision.`);
        return hash;
      };
      const report = (
        coverage: unknown[],
        findings: unknown[],
        code: "findings" | "clear",
      ): ScenarioAnswer => {
        const review = noSurfaceProof(
          head,
          "fixture-reviewer",
          "The disposable checkout contains a data-only meter module, not a runnable product.",
        ).reviews[0];
        if (!review) throw new Error("The fixture has no review template.");
        const {
          reviewer: _reviewer,
          at: _at,
          scenarioRevision: _scenarioRevision,
          ...input
        } = review;
        const validation = {
          ...input,
          revision: Number(revision),
          code,
          findings: findings as never,
          personaCoverage: coverage as never,
        };
        if (fixture.phase === "initial" && code === "findings") firstReview = validation;
        return {
          calls: [
            { name: "report", args: { text: "Reviewed the assigned meter change.", validation } },
          ],
        };
      };
      if (
        turn.results.some((result) => result.includes("Validation recorded at evidence revision"))
      ) {
        completedHeads.add(head);
        fixture.accepted.push(fixture.phase);
        return { text: "Reviewed the assigned meter change." };
      }
      if (fixture.phase !== "initial" && completedHeads.has(head))
        return { text: "The recorded review remains open." };
      if (
        fixture.phase !== "initial" &&
        turn.results.some((result) => result.includes("Live validation refused"))
      )
        return { text: "The review record was refused." };
      if (fixture.phase === "removed") {
        fixture.onRemovedTurn?.(head);
        return report([], [], "clear");
      }
      const payment = {
        id: fixture.paymentsId,
        head,
        textRevision: pinned(fixture.paymentsId),
        state: "findings" as const,
      };
      if (fixture.phase !== "initial") {
        if (fixture.phase === "fixed") fixture.onFixedTurn?.(head);
        if (fixture.phase === "touched") fixture.onTouchedTurn?.(head);
        if (fixture.phase === "rewritten") fixture.onRewrittenTurn?.(head);
        fixture.turns.push(all);
        return report(
          [
            payment,
            { id: fixture.guidesId, head, textRevision: pinned(fixture.guidesId), state: "clear" },
          ],
          [
            {
              id: `F-${fixture.phase}`,
              severity: "warning",
              action: "auto-fix",
              file: "src/meter.ts",
              line: 1,
              text: "The rewritten meter still needs a check.",
              personas: ["Payments"],
            },
          ],
          "findings",
        );
      }
      if (turn.results.length === 0) return report([], [], "clear");
      if (
        !turn.results.some(missingCoverage) &&
        !turn.results.some((result) => result.includes(`Review persona ${fixture.guidesId}`))
      ) {
        fixture.turns.push(all);
        return { text: "The missing coverage was not refused." };
      }
      if (
        turn.results.some(missingCoverage) &&
        !turn.results.some((result) => result.includes("Review persona "))
      ) {
        return {
          calls: [
            {
              name: "review_persona",
              args: { id: fixture.guidesId, reason: "The change needs its examples checked." },
            },
          ],
        };
      }
      if (
        turn.results.some((result) => result.includes(`Review persona ${fixture.guidesId}`)) &&
        !unavailableRequested
      ) {
        unavailableRequested = true;
        return {
          threadHeld: [
            {
              name: "review_persona",
              args: { id: fixture.unavailableId, reason: "The tests may need this checklist." },
            },
          ],
        };
      }
      fixture.turns.push(all);
      const guides = {
        id: fixture.guidesId,
        head,
        textRevision: pinned(fixture.guidesId),
        state: "findings" as const,
      };
      const safety = {
        id: fixture.safetyId,
        head,
        textRevision: pinned(fixture.safetyId),
        state: "findings" as const,
      };
      return report(
        [payment, guides, safety],
        [
          {
            id: "F1",
            severity: "warning",
            action: "auto-fix",
            file: "src/meter.ts",
            line: 1,
            text: "The total needs checking.",
            personas: ["Payments"],
          },
          {
            id: "F1",
            severity: "error",
            action: "auto-fix",
            file: "src/meter.ts",
            line: 1,
            text: "The total needs checking.",
            personas: ["Guides"],
          },
          {
            id: "F2",
            severity: "warning",
            action: "ask-user",
            file: "src/meter.ts",
            line: 2,
            text: "The empty meter label is unclear.",
            personas: ["Payments"],
          },
          {
            id: "F3",
            severity: "warning",
            action: "ask-user",
            file: "src/meter.ts",
            line: 3,
            text: "The meter example is unclear.",
            personas: ["Guides"],
          },
          {
            id: "F4",
            severity: "warning",
            action: "ask-user",
            file: "src/meter.ts",
            line: 4,
            text: "The meter label may mislead.",
            personas: ["Safety"],
          },
        ],
        "findings",
      );
    };
  };
}
