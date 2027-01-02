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
 * separate ask for the first mate. The first report declares the builder's
 * own stop; the second comes after the captain starts it again.
 */

export const START_TITLE = `meterlab ${REVIEWED_TIER_PROMPT_MARKER} with a stopped report`;
const BUILDER_MARKER = "with a stopped report";
export const START_BRIEF_REPORT =
  "The meter fix is set up on its branch; nothing is committed yet.";
export const START_STOP = {
  why: "The captain asked to pause until the flush owner answers.",
  until: "the captain starts it again",
  owner: "captain",
} as const;
export const START_ASK = "Steer the flush owner.";
export const FIRST_READY = {
  steer: "Report the meter fix as ready first",
  report: "The meter fix is committed. The upload is asked.",
} as const;
export const SECOND_READY = {
  steer: "Report the meter fix as ready again",
  report: "The upload is asked again at the same commit.",
} as const;

export const HELD_READY = {
  steer: "Report the meter fix with a check-back",
  report: "The upload is asked at the same commit; the meter suite still runs.",
} as const;
const CHECK_BACK = { minutes: 30, waiting_for: "the meter suite" };

export const carefulReviewStart: Scenario = () => (request) => {
  if (!request.wantsStream || request.isFirstmate) return undefined;
  return crewmateMove(request);
};

function crewmateMove({ body }: ScenarioRequest): ScenarioAnswer | undefined {
  if (!body.includes(BUILDER_MARKER)) return undefined;
  const turn = sinceLastUser(body);
  const done = turn.results.length > 0;
  if (turn.user.includes(FIRST_READY.steer))
    return done
      ? { text: FIRST_READY.report }
      : report({
          text: FIRST_READY.report,
          needs_firstmate: START_ASK,
          stop: { ...START_STOP },
        });
  if (turn.user.includes(HELD_READY.steer))
    return done
      ? { text: HELD_READY.report }
      : report({ text: HELD_READY.report, check_back: CHECK_BACK });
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
