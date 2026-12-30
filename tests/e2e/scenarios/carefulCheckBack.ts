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
 * A Careful builder that reports while its work still runs (INF-11936).
 * The journey commits on the builder's branch and steers it, and each
 * steer has it report one way: naming a check-back, naming one beside a
 * needs_firstmate ask, ending its turn in closing words while a background
 * job it started still runs, or plainly. The app starts the review only on
 * the plain report, and the reviewer then stays at work, so the review the
 * journey finds is the one the app started.
 */

/** The builder's task: the marker has the stand-in first mate ask for Careful care. */
export const CAREFUL_CHECK_BACK_TITLE = `meterlab ${REVIEWED_TIER_PROMPT_MARKER} with check-backs`;
const BUILDER_MARKER = "with check-backs";

export const BRIEF_REPORT = "The meter fix is set up on its branch; nothing is committed yet.";

/**
 * The four steers, in the order the journey sends them, and what the builder
 * says on each. A steer's words carry no colon or quote: the stand-in first
 * mate reads the message after the task's title and its colon.
 */
export const CHECK_BACK_STEP = {
  steer: "Report the first save point with a check-back",
  report: "The flush is awaited before the read and committed; the meter suite still runs.",
} as const;
export const ASK_STEP = {
  steer: "Report the second save point with a check-back and an ask",
  report: "The empty-state copy is committed too; the meter suite still runs.",
  ask: "Tell the meter owner the flush change lands today while my suite runs.",
} as const;
export const CLOSING_STEP = {
  steer: "Start the long meter suite and end your turn",
  report: "The long meter suite runs in the background, and I will report once it ends.",
} as const;
export const READY_STEP = {
  steer: "Report the last save point as ready",
  report: "The meter fix is committed and ready for its Careful review; the suite passed.",
} as const;

const CHECK_BACK = { minutes: 30, waiting_for: "the meter suite" };

export const carefulCheckBack: Scenario = () => (request) => {
  if (!request.wantsStream) return undefined;
  // The app starts the review itself, so the first mate's stand-in answers its wakes with nothing.
  return request.isFirstmate ? undefined : crewmateMove(request);
};

function crewmateMove({ body }: ScenarioRequest): ScenarioAnswer | undefined {
  // Its brief carries the builder's title too, so the reviewer is read first.
  if (body.includes(REVIEW_BRIEF_OPENING)) return { held: true };
  if (!body.includes(BUILDER_MARKER)) return undefined;
  const turn = sinceLastUser(body);
  const done = turn.results.length > 0;
  if (turn.user.includes(CHECK_BACK_STEP.steer))
    return done
      ? { text: CHECK_BACK_STEP.report }
      : report({ text: CHECK_BACK_STEP.report, check_back: CHECK_BACK });
  if (turn.user.includes(ASK_STEP.steer))
    return done
      ? { text: ASK_STEP.report }
      : report({ text: ASK_STEP.report, check_back: CHECK_BACK, needs_firstmate: ASK_STEP.ask });
  // The job outlives the test: the app's quit stops it.
  if (turn.user.includes(CLOSING_STEP.steer))
    return done
      ? { text: CLOSING_STEP.report }
      : {
          calls: [
            {
              name: "bash",
              args: {
                command: "sleep 300",
                background: true,
                description: "Run the long meter suite",
              },
            },
          ],
        };
  if (turn.user.includes(READY_STEP.steer))
    return done ? { text: READY_STEP.report } : report({ text: READY_STEP.report });
  // Its brief: nothing is committed yet, so this report owes no review.
  if (!calledTool(body, "report")) return report({ text: BRIEF_REPORT });
  return done ? { text: BRIEF_REPORT } : undefined;
}

function report(args: ScriptedArgs<"report">): { calls: ScriptedCall[] } {
  return { calls: [{ name: "report", args }] };
}
