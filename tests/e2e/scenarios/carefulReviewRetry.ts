import { REVIEW_BRIEF_OPENING } from "../../../src/core/orchestrator/intentBrief";
import type { ScriptedArgs, ScriptedCall } from "../../helpers/scriptedCalls";
import {
  REVIEWED_TIER_PROMPT_MARKER,
  type Scenario,
  type ScenarioAnswer,
  type ScenarioRequest,
} from "../mockProvider";
import { calledTool, sinceLastUser } from "../providerRequest";

/**
 * A Careful builder that reports one ready version, with an ask for the
 * first mate, while a review of it already stands filed with its start
 * refused and its recorded live proof waits for a reader. The first mate's stand-in
 * answers the wake that names that review by starting it, once, which is
 * what the wake tells it to do instead of filing another review.
 */

export const RETRY_TITLE = `meterlab ${REVIEWED_TIER_PROMPT_MARKER} with a refused review`;
const BUILDER_MARKER = "with a refused review";
export const RETRY_BRIEF_REPORT =
  "The meter fix is set up on its branch; nothing is committed yet.";
export const RETRY_READY = {
  steer: "Report the meter fix as ready",
  report: "The meter fix is committed and ready for its Careful review.",
} as const;

/** The ask the ready report carries beside the refused review and the unread proof. */
export const RETRY_ASK = "Tell the meter owner the flush change lands today.";

export const RETRY_HELD = {
  steer: "Report the meter fix with a check-back",
  report: "The meter fix is committed; the meter suite still runs.",
} as const;
const CHECK_BACK = { minutes: 30, waiting_for: "the meter suite" };

export const carefulReviewRetry: Scenario = () => {
  let started = false;
  return (request) => {
    if (!request.wantsStream) return undefined;
    if (!request.isFirstmate) return crewmateMove(request);
    const key = startedKey(request);
    if (!key || started) return undefined;
    started = true;
    const call: ScriptedCall = { name: "update_task", args: { task: key, start_now: true } };
    return { calls: [call] };
  };
};

/** The review a wake names as refused, from the words that wake carries. */
function startedKey({ latestUserTail, hasToolResults }: ScenarioRequest): string | undefined {
  if (hasToolResults) return undefined;
  return latestUserTail.match(/start ([A-Z][A-Z0-9]*-\d+)(?:,| when it can)/)?.[1];
}

function crewmateMove({ body }: ScenarioRequest): ScenarioAnswer | undefined {
  // Its brief carries the builder's title too, so the reviewer is read first.
  if (body.includes(REVIEW_BRIEF_OPENING)) return { held: true };
  if (!body.includes(BUILDER_MARKER)) return undefined;
  const turn = sinceLastUser(body);
  const done = turn.results.length > 0;
  if (turn.user.includes(RETRY_HELD.steer))
    return done
      ? { text: RETRY_HELD.report }
      : report({ text: RETRY_HELD.report, check_back: CHECK_BACK });
  if (turn.user.includes(RETRY_READY.steer))
    return done
      ? { text: RETRY_READY.report }
      : report({ text: RETRY_READY.report, needs_firstmate: RETRY_ASK });
  if (!calledTool(body, "report")) return report({ text: RETRY_BRIEF_REPORT });
  return done ? { text: RETRY_BRIEF_REPORT } : undefined;
}

function report(args: ScriptedArgs<"report">): { calls: ScriptedCall[] } {
  return { calls: [{ name: "report", args }] };
}
