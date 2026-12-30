import type { ScriptedArgs, ScriptedCall } from "../../helpers/scriptedCalls";
import {
  REVIEWED_TIER_PROMPT_MARKER,
  type Scenario,
  type ScenarioAnswer,
  type ScenarioRequest,
} from "../mockProvider";
import { calledTool, sinceLastUser } from "../providerRequest";

/**
 * A Careful builder whose committed version owes a review for an exact
 * effect it asked (the journey seeds that), reporting it ready beside a
 * separate ask for the first mate. The first report's turn is held open
 * after its report call so the journey can stop the builder inside it; the
 * second report comes after the captain starts it again.
 */

export const START_TITLE = `meterlab ${REVIEWED_TIER_PROMPT_MARKER} with a stopped report`;
const BUILDER_MARKER = "with a stopped report";
export const START_BRIEF_REPORT =
  "The meter fix is set up on its branch; nothing is committed yet.";
export const START_ASK = "Steer the flush owner.";
export const FIRST_READY = {
  steer: "Report the meter fix as ready first",
  report: "The meter fix is committed. The upload is asked.",
} as const;
export const SECOND_READY = {
  steer: "Report the meter fix as ready again",
  report: "The upload is asked again at the same commit.",
} as const;

export const carefulReviewStart: Scenario = () => (request) => {
  if (!request.wantsStream || request.isFirstmate) return undefined;
  return crewmateMove(request);
};

function crewmateMove({ body }: ScenarioRequest): ScenarioAnswer | undefined {
  if (!body.includes(BUILDER_MARKER)) return undefined;
  const turn = sinceLastUser(body);
  const done = turn.results.length > 0;
  if (turn.user.includes(FIRST_READY.steer))
    // The turn stays open after its report call, until the journey stops the builder.
    return done ? { held: true } : report({ text: FIRST_READY.report, needs_firstmate: START_ASK });
  if (turn.user.includes(SECOND_READY.steer))
    return done
      ? { text: SECOND_READY.report }
      : report({ text: SECOND_READY.report, needs_firstmate: START_ASK });
  if (!calledTool(body, "report")) return report({ text: START_BRIEF_REPORT });
  return done ? { text: START_BRIEF_REPORT } : undefined;
}

function report(args: ScriptedArgs<"report">): { calls: ScriptedCall[] } {
  return { calls: [{ name: "report", args }] };
}
