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
 * A Careful builder that reports one ready version while the first mate is
 * asked for the review of the same work, so the app's start and the first
 * mate's `review_of` ask meet. The first mate's stand-in sends the ask at
 * once when the captain's words name the builder (`ASK_NOW`); the journey
 * holds and releases the two decision-model responses inside review intake
 * to choose which request files first.
 */

export const OVERLAP_TITLE = `meterlab ${REVIEWED_TIER_PROMPT_MARKER} with overlapping review asks`;
const BUILDER_MARKER = "with overlapping review asks";
export const ASK_NOW = "ask now for the review of";
export const OVERLAP_BRIEF_REPORT =
  "The meter fix is set up on its branch; nothing is committed yet.";
export const OVERLAP_READY = {
  steer: "Report the meter fix as ready",
  report: "The meter fix is committed and ready for its Careful review.",
} as const;
/** The same ready version reported again while the first start still waits on its model choice. */
export const LATER_READY = {
  steer: "Report the same version as ready again",
  report: "The same meter fix is ready again for its Careful review.",
} as const;
/** The report of a commit made after the version the first report read, with no start waiting. */
export const NEWER_READY = {
  steer: "Report the newer commit as ready",
  report: "The newer meter commit is ready for its Careful review.",
} as const;
/** A check-back reported while the first start still waits on its model choice. */
export const WHILE_WAITING = {
  steer: "Report the same version with a check-back",
  report: "The meter suite still runs on the same version.",
} as const;
/** A ready report that also asks the first mate, at a commit made after the first report. */
export const ASKED_READY = {
  steer: "Report the newer commit as ready with an ask",
  report: "The newer meter commit is ready for its Careful review.",
  ask: "Tell the meter owner the flush change lands today.",
} as const;
/**
 * A ready report whose closing line the model takes its time over, so the
 * journey can commit on the builder's branch after the report call read
 * the version and before the turn ends.
 */
export const COMMIT_BETWEEN = {
  steer: "Report the version and keep thinking over the closing line",
  report: "The meter fix is ready; one last line to write.",
  closingMs: 8_000,
} as const;
const CHECK_BACK = { minutes: 30, waiting_for: "the meter suite" };
export const OVERLAP_ASK_WORDS = "the first mate filed this review on its own ask";

export const carefulReviewOverlap: Scenario = () => {
  // The captain's words stay in a later turn's tail, so each ask is made once.
  const made = new Set<string>();
  return (request) => {
    if (!request.wantsStream) return undefined;
    return request.isFirstmate ? firstmateMove(request, made) : crewmateMove(request);
  };
};

function firstmateMove(
  { latestUserTail, hasToolResults }: ScenarioRequest,
  made: Set<string>,
): ScenarioAnswer | undefined {
  if (hasToolResults || made.has(ASK_NOW)) return undefined;
  const key = latestUserTail.match(new RegExp(`${ASK_NOW} ([A-Z][A-Z0-9]*-\\d+)`))?.[1];
  if (!key) return undefined;
  made.add(ASK_NOW);
  return {
    calls: [
      {
        name: "spawn_crewmate",
        args: {
          title: "Review the meter fix",
          goal: "The meter fix is reviewed.",
          user_words: OVERLAP_ASK_WORDS,
          shape: { review_of: key },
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
  if (turn.user.includes(COMMIT_BETWEEN.steer))
    return done
      ? { text: COMMIT_BETWEEN.report, afterMs: COMMIT_BETWEEN.closingMs }
      : report({ text: COMMIT_BETWEEN.report });
  if (turn.user.includes(ASKED_READY.steer))
    return done
      ? { text: ASKED_READY.report }
      : report({ text: ASKED_READY.report, needs_firstmate: ASKED_READY.ask });
  if (turn.user.includes(NEWER_READY.steer))
    return done ? { text: NEWER_READY.report } : report({ text: NEWER_READY.report });
  if (turn.user.includes(LATER_READY.steer))
    return done ? { text: LATER_READY.report } : report({ text: LATER_READY.report });
  if (turn.user.includes(WHILE_WAITING.steer))
    return done
      ? { text: WHILE_WAITING.report }
      : report({ text: WHILE_WAITING.report, check_back: CHECK_BACK });
  if (turn.user.includes(OVERLAP_READY.steer))
    return done ? { text: OVERLAP_READY.report } : report({ text: OVERLAP_READY.report });
  if (!calledTool(body, "report")) return report({ text: OVERLAP_BRIEF_REPORT });
  return done ? { text: OVERLAP_BRIEF_REPORT } : undefined;
}

function report(args: ScriptedArgs<"report">): { calls: ScriptedCall[] } {
  return { calls: [{ name: "report", args }] };
}
