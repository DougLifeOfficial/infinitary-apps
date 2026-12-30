import { APP_PANEL_TITLE_WORDS } from "./appPanelWords.ts";
import * as m from "./i18n/messages.generated.ts";
import type { RunbookView } from "./runbooks.ts";

/** The Runbooks tab's words, shared with its keyboard journeys. */
export const RUNBOOK_VIEW_NOTE =
  "View a read-only temporary copy. Ask the first mate to customize it for you.";
/** What to ask the first mate for, as Make your own's examples say it. */
export function runbookExamples(): string[] {
  return [
    m.settingsRunbooksExampleSkill(),
    m.settingsRunbooksExampleShort(),
    m.settingsRunbooksExampleCopy({ name: m.settingsRunbookSequencesName() }),
    m.settingsRunbooksExampleAdd(),
  ];
}

/**
 * The built-in runbooks' names and descriptions in the app's words, by id
 * (docs/i18n.md, "The app's own panels"). A runbook's `runbook.json` is its
 * author's format, so a built-in keeps its English there, which a copy made
 * yours or added from elsewhere still reads; Settings words only a built-in
 * from the catalog. `runbookWords.test.ts` holds every built-in folder to
 * this table, its English equal to the catalog's.
 */
export const BUILTIN_RUNBOOK_WORDS: Readonly<
  Record<string, { name: () => string; description: () => string }>
> = {
  architecture: {
    name: m.settingsRunbookArchitectureName,
    description: m.settingsRunbookArchitectureDescription,
  },
  batches: {
    name: m.settingsRunbookBatchesName,
    description: m.settingsRunbookBatchesDescription,
  },
  "bring-secrets": {
    name: m.settingsRunbookBringSecretsName,
    description: m.settingsRunbookBringSecretsDescription,
  },
  care: { name: m.settingsRunbookCareName, description: m.settingsRunbookCareDescription },
  "casual-projects": {
    name: m.settingsRunbookCasualProjectsName,
    description: m.settingsRunbookCasualProjectsDescription,
  },
  "clean-ui": {
    name: m.settingsRunbookCleanUiName,
    description: m.settingsRunbookCleanUiDescription,
  },
  "computer-cleanup": {
    name: m.settingsRunbookComputerCleanupName,
    description: m.settingsRunbookComputerCleanupDescription,
  },
  delivery: {
    name: m.settingsRunbookDeliveryName,
    description: m.settingsRunbookDeliveryDescription,
  },
  feedback: {
    name: m.settingsRunbookFeedbackName,
    description: m.settingsRunbookFeedbackDescription,
  },
  "formal-verification": {
    name: m.settingsRunbookFormalVerificationName,
    description: m.settingsRunbookFormalVerificationDescription,
  },
  "from-firstmate": {
    name: m.settingsRunbookFromFirstmateName,
    description: m.settingsRunbookFromFirstmateDescription,
  },
  heartbeat: {
    name: m.settingsRunbookHeartbeatName,
    description: m.settingsRunbookHeartbeatDescription,
  },
  lessons: {
    name: m.settingsRunbookLessonsName,
    description: m.settingsRunbookLessonsDescription,
  },
  naming: { name: m.settingsRunbookNamingName, description: m.settingsRunbookNamingDescription },
  "outside-work-items": {
    name: m.settingsRunbookOutsideWorkItemsName,
    description: m.settingsRunbookOutsideWorkItemsDescription,
  },
  programs: {
    name: m.settingsRunbookProgramsName,
    description: m.settingsRunbookProgramsDescription,
  },
  "pull-comments": {
    name: m.settingsRunbookPullCommentsName,
    description: m.settingsRunbookPullCommentsDescription,
  },
  "self-improvement": {
    name: m.settingsRunbookSelfImprovementName,
    description: m.settingsRunbookSelfImprovementDescription,
  },
  sequences: {
    name: m.settingsRunbookSequencesName,
    description: m.settingsRunbookSequencesDescription,
  },
  share: {
    name: m.settingsRunbookShareName,
    description: m.settingsRunbookShareDescription,
  },
  testing: {
    name: m.settingsRunbookTestingName,
    description: m.settingsRunbookTestingDescription,
  },
};

/**
 * A built-in runbook's panels' titles in the app's words, by panel id, the
 * same words its rail header shows (`APP_PANEL_TITLE_WORDS`); a panel's
 * manifest keeps its English.
 */
export const BUILTIN_RUNBOOK_PANEL_TITLES: Readonly<Record<string, () => string>> = {
  "batches-panel": APP_PANEL_TITLE_WORDS["batches-panel"],
};

/** A runbook row, marked when it is a project's review personas runbook (`markReviewPersonaRunbooks`). */
type Marked = { reviewPersonas?: true };
type ShownRunbook = Pick<RunbookView, "id" | "name" | "description" | "source" | "panels"> & Marked;

function builtinWords(book: Pick<RunbookView, "id" | "source">) {
  return book.source === "builtin" && Object.hasOwn(BUILTIN_RUNBOOK_WORDS, book.id)
    ? BUILTIN_RUNBOOK_WORDS[book.id]
    : undefined;
}

/** A runbook's name as Settings shows it: a built-in's in the app's words, any other as its author wrote it. */
export function runbookName(book: Pick<RunbookView, "id" | "name" | "source"> & Marked): string {
  if (isPersonaRunbook(book)) return m.settingsProjectsPersonasRunbookName({ name: book.name });
  return builtinWords(book)?.name() ?? book.name;
}

export function runbookDescription(book: ShownRunbook): string {
  if (isPersonaRunbook(book)) return m.settingsProjectsPersonasRunbookDescription();
  return builtinWords(book)?.description() ?? book.description;
}

/** A project's review personas runbook the app's own writer made: its manifest holds the project's name and no words of its own. */
function isPersonaRunbook(book: Marked): boolean {
  return book.reviewPersonas === true;
}

/** Whether a personal runbook sits in the folder its id names, so a same-id row from another folder borrows no mark. */
function foldedInto(book: Pick<RunbookView, "path">, id: string): boolean {
  return book.path === undefined || book.path.split(/[\\/]/).filter(Boolean).pop() === id;
}

/**
 * Marks the personal runbooks named by `runbookIds`, which the home's
 * persona read lists only for folders its writer proved its own. The mark
 * lives on the reader's side so a home's Runbooks reply keeps the shape every
 * desktop that views it already parses.
 */
export function markReviewPersonaRunbooks<T extends Pick<RunbookView, "id" | "source" | "path">>(
  books: T[],
  runbookIds: readonly string[],
): (T & Marked)[] {
  return books.map((book) =>
    book.source === "personal" && runbookIds.includes(book.id) && foldedInto(book, book.id)
      ? { ...book, reviewPersonas: true as const }
      : book,
  );
}

/** The titles of the panels a runbook shows, a built-in's in the app's words. */
export function runbookPanelTitles(book: ShownRunbook): string[] {
  return (book.panels ?? []).map((panel) => {
    const title = Object.hasOwn(BUILTIN_RUNBOOK_PANEL_TITLES, panel.id)
      ? BUILTIN_RUNBOOK_PANEL_TITLES[panel.id]
      : undefined;
    return book.source === "builtin" && title ? title() : panel.title;
  });
}

/** The runbooks in one line, as the phone's Settings row says them: "5 on", then "2 off" when any is. */
export function runbooksSummary(books: readonly { enabled: boolean; error?: string }[]): string {
  const usable = books.filter((book) => !book.error);
  const on = usable.filter((book) => book.enabled).length;
  const off = usable.length - on;
  const onWords = m.settingsPhoneRunbooksOn({ count: on });
  return off > 0 ? m.settingsPhoneRunbooksOff({ on: onWords, count: off }) : onWords;
}
