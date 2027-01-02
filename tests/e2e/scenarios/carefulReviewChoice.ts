import { REVIEW_BRIEF_OPENING } from "../../../src/core/orchestrator/intentBrief";
import { renderWake } from "../../../src/core/orchestrator/wakes";
import type { ScriptedArgs, ScriptedCall } from "../../helpers/scriptedCalls";
import {
  REVIEWED_TIER_PROMPT_MARKER,
  type Scenario,
  type ScenarioAnswer,
  type ScenarioRequest,
} from "../mockProvider";
import { calledTool, sinceLastUser } from "../providerRequest";

/**
 * A Careful builder whose app-started review waits on a model a standing
 * direction names. The builder reports twice at one commit; the first mate's
 * stand-in answers the app's refusal wake, once the journey releases it,
 * by asking for the review on the usual model with an explicit override.
 * That override is this fixture's own decision: the wake asks the first mate
 * to let the captain choose a model, not to override the standing direction.
 */

export const CHOICE_TITLE = `meterlab ${REVIEWED_TIER_PROMPT_MARKER} with a waiting review`;
const BUILDER_MARKER = "with a waiting review";
/** The wake's words up to the task key, from the composer that makes them. */
export const REFUSAL_WAKE = (() => {
  const marker = "\u0000";
  const words = renderWake({
    facts: {
      kind: "careful-review-refused",
      task: { id: marker, title: marker },
      key: marker,
      head: marker,
      reason: marker,
    },
  });
  return words.slice(0, words.indexOf(marker));
})();

export const CHOICE_BRIEF_REPORT =
  "The meter fix is set up on its branch; nothing is committed yet.";
export const FIRST_READY = {
  steer: "Report the first version as ready",
  report: "The first meter fix is committed and ready for its Careful review.",
} as const;
export const SECOND_READY = {
  steer: "Report the second version as ready",
  report: "The second meter fix is committed and ready for its Careful review.",
} as const;

/** The words the scripted first mate gives the review it asks for, which the review's own brief carries. */
export const recoveryWords = (key: string) => `start the review of ${key} on the usual model`;

/** The model the scripted first mate's retry names, which the usual rules serve. */
export const RETRY_MODEL = "fm-mock/mock-1";

export const carefulReviewChoice: Scenario = () => (request) => {
  if (!request.wantsStream) return undefined;
  return request.isFirstmate ? firstmateMove(request) : crewmateMove(request);
};

function firstmateMove({
  latestUserTail,
  hasToolResults,
}: ScenarioRequest): ScenarioAnswer | undefined {
  if (hasToolResults || !latestUserTail.includes(REFUSAL_WAKE)) return undefined;
  const key =
    latestUserTail.match(
      new RegExp(`${REFUSAL_WAKE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\S+) `),
    )?.[1] ?? "missing";
  // Held until the journey releases it, so the journey can see the wait with no review filed first.
  return {
    threadHeld: [
      {
        name: "spawn_crewmate",
        args: {
          title: "Review the meter fix",
          goal: "The meter fix is reviewed.",
          user_words: recoveryWords(key),
          shape: { review_of: key, override_model_id: RETRY_MODEL },
        },
      },
    ],
  };
}

function crewmateMove({ body }: ScenarioRequest): ScenarioAnswer | undefined {
  // Its brief carries the builder's title too, so the reviewer is read first.
  if (body.includes(REVIEW_BRIEF_OPENING)) return { held: true };
  if (!body.includes(BUILDER_MARKER)) return undefined;
  const turn = sinceLastUser(body);
  const done = turn.results.length > 0;
  for (const step of [FIRST_READY, SECOND_READY])
    if (turn.user.includes(step.steer))
      return done ? { text: step.report } : report({ text: step.report });
  if (!calledTool(body, "report")) return report({ text: CHOICE_BRIEF_REPORT });
  return done ? { text: CHOICE_BRIEF_REPORT } : undefined;
}

function report(args: ScriptedArgs<"report">): { calls: ScriptedCall[] } {
  return { calls: [{ name: "report", args }] };
}
