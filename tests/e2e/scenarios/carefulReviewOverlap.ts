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
 * mate's `review_of` ask meet. The first mate's stand-in files the ask the
 * moment the captain's words name the builder (`ASK_NOW`), or holds the
 * filing until the journey releases it (`ASK_HELD`).
 */

export const OVERLAP_TITLE = `meterlab ${REVIEWED_TIER_PROMPT_MARKER} with overlapping review asks`;
const BUILDER_MARKER = "with overlapping review asks";
export const ASK_NOW = "ask now for the review of";
export const ASK_HELD = "ask later for the review of";
export const OVERLAP_BRIEF_REPORT =
  "The meter fix is set up on its branch; nothing is committed yet.";
export const OVERLAP_READY = {
  steer: "Report the meter fix as ready",
  report: "The meter fix is committed and ready for its Careful review.",
} as const;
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
  if (hasToolResults) return undefined;
  for (const marker of [ASK_NOW, ASK_HELD]) {
    if (made.has(marker)) continue;
    const key = latestUserTail.match(new RegExp(`${marker} ([A-Z][A-Z0-9]*-\\d+)`))?.[1];
    if (!key) continue;
    made.add(marker);
    const call: ScriptedCall = {
      name: "spawn_crewmate",
      args: {
        title: "Review the meter fix",
        goal: "The meter fix is reviewed.",
        user_words: OVERLAP_ASK_WORDS,
        shape: { review_of: key },
      },
    };
    return marker === ASK_NOW ? { calls: [call] } : { threadHeld: [call] };
  }
  return undefined;
}

function crewmateMove({ body }: ScenarioRequest): ScenarioAnswer | undefined {
  // Its brief carries the builder's title too, so the reviewer is read first.
  if (body.includes(REVIEW_BRIEF_OPENING)) return { held: true };
  if (!body.includes(BUILDER_MARKER)) return undefined;
  const turn = sinceLastUser(body);
  const done = turn.results.length > 0;
  if (turn.user.includes(OVERLAP_READY.steer))
    return done ? { text: OVERLAP_READY.report } : report({ text: OVERLAP_READY.report });
  if (!calledTool(body, "report")) return report({ text: OVERLAP_BRIEF_REPORT });
  return done ? { text: OVERLAP_BRIEF_REPORT } : undefined;
}

function report(args: ScriptedArgs<"report">): { calls: ScriptedCall[] } {
  return { calls: [{ name: "report", args }] };
}
