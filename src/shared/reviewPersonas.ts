import { z } from "zod";
import { fileNamePatternSchema } from "./fileNamePatterns";

/** The start of the id of a project's persona runbook, which Settings words itself (`runbookWords.ts`). */
export const REVIEW_PERSONA_RUNBOOK_PREFIX = "review-personas-";

/** Whether an id has the exact shape the persona writer gives a project's runbook: the prefix, a slug, a dash and six hex digits of a hash. */
export function isReviewPersonaRunbookId(id: string): boolean {
  return /^review-personas-[a-z0-9-]{1,40}-[0-9a-f]{6}$/.test(id);
}

/**
 * One review persona as Settings -> Projects and the first mate's `review-persona`
 * action carry it: a crew section of the project's personal runbook that a
 * review reads when its change touches a file `when` names, or every review
 * when `when` is empty. `id` names its file and stays when it is renamed.
 */
export const reviewPersonaSchema = z.strictObject({
  id: z.string(),
  name: z.string().trim().min(1).max(80),
  when: z.array(fileNamePatternSchema).max(100),
  text: z.string().trim().min(1),
});
export type ReviewPersona = z.infer<typeof reviewPersonaSchema>;

/** What a save carries: a persona without an id is created. */
export const reviewPersonaDraftSchema = reviewPersonaSchema.extend({ id: z.string().optional() });
export type ReviewPersonaDraft = z.infer<typeof reviewPersonaDraftSchema>;

/** A project's personas, as Settings reads them. */
export const projectReviewPersonasSchema = z.strictObject({
  repoId: z.string(),
  /** The id of the runbook that holds them, so a Runbooks list can word it without the home's list carrying a marker. */
  runbookId: z.string(),
  /** The persona folder's place, and whether the runbook list admits it, so a row is told by its folder and never by its id alone. */
  path: z.string(),
  admitted: z.boolean(),
  personas: z.array(reviewPersonaSchema),
});
export type ProjectReviewPersonas = z.infer<typeof projectReviewPersonasSchema>;

/** What a save or a delete answers: the project's personas now, and which one changed. */
export const reviewPersonaChangeSchema = z.strictObject({
  repoId: z.string(),
  name: z.string(),
  change: z.enum(["saved", "deleted"]),
  personas: z.array(reviewPersonaSchema),
});
export type ReviewPersonaChange = z.infer<typeof reviewPersonaChangeSchema>;
