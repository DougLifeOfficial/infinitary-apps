import { createHash, randomBytes } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import * as m from "@shared/i18n/messages.generated";
import { PolicyLocked } from "@shared/managedPolicy";
import {
  type ProjectReviewPersonas,
  REVIEW_PERSONA_RUNBOOK_PREFIX,
  type ReviewPersona,
  type ReviewPersonaChange,
  type ReviewPersonaDraft,
  reviewPersonaDraftSchema,
} from "@shared/reviewPersonas";
import { crewSectionsOf, type RunbookManifest, runbookManifestSchema } from "@shared/runbooks";
import { findUnknownAppToolPlaceholders } from "../axi/appToolWords";
import { checkRunbookFiles } from "./runbookFiles";

/** The files of one project's review personas, written only here. */
export interface PersonaRunbooks {
  /** Whether the person's own runbooks may be served on this computer (`disablePersonalResources`). */
  allowed(): boolean;
  /** Reads the personal folder again and tells the runbook list and the project registry. */
  changed(): void;
}

/**
 * A project's review personas, kept as one personal runbook limited to that
 * project (docs/runbooks.md, "Review personas"). This is the only writer of
 * its folder: each persona is a review crew section naming `persona`, so a
 * review serves it as any crew section. The folder is this writer's only when
 * its manifest is the one `fresh` makes and holds nothing but personas;
 * anything else at that place is refused and left as it is.
 */
export class ReviewPersonas {
  constructor(
    private readonly root: string,
    private readonly runbooks: PersonaRunbooks,
    /** The repositories of the person's projects, never the personal workspace. */
    private readonly repositories: () => { id: string; name: string }[],
  ) {}

  /** The runbook folder's id for a project: readable, and never shared by two project ids. */
  static runbookId(repoId: string): string {
    const slug = repoId
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
    const hash = createHash("sha256").update(repoId).digest("hex").slice(0, 6);
    return `${REVIEW_PERSONA_RUNBOOK_PREFIX}${slug ? `${slug.slice(0, 40)}-` : ""}${hash}`;
  }

  /** Every project repository's personas, leaving out those with none or that cannot be read. */
  all(): ProjectReviewPersonas[] {
    return this.repositories().flatMap(({ id }) => {
      try {
        const personas = this.list(id);
        return personas.length > 0 ? [{ repoId: id, personas }] : [];
      } catch {
        return [];
      }
    });
  }

  /** One project's personas; throws when the folder at its place is not this writer's, so an unreadable one never reads as none. */
  list(repoId: string): ReviewPersona[] {
    this.open(repoId);
    const dir = this.dir(repoId);
    const manifest = this.owned(dir, repoId);
    if (!manifest) return [];
    return crewSectionsOf(manifest).flatMap((section) =>
      section.persona
        ? [
            {
              id: section.file.replace(/\.md$/, ""),
              name: section.persona,
              when: section.when?.changes ?? [],
              text: readFileSync(join(dir, section.file), "utf8").trim(),
            },
          ]
        : [],
    );
  }

  /** Creates a persona (no id) or replaces the one the id names; serves from the next review. */
  save(repoId: string, draft: ReviewPersonaDraft): ReviewPersonaChange {
    const parsed = reviewPersonaDraftSchema.parse(draft);
    const project = this.open(repoId);
    const unknown = findUnknownAppToolPlaceholders(parsed.text);
    if (unknown.length > 0)
      throw new Error(m.settingsProjectsPersonasTextRefused({ tool: unknown[0] ?? "" }));
    const dir = this.dir(repoId);
    const manifest = this.owned(dir, repoId) ?? this.fresh(repoId, project);
    const sections = [...crewSectionsOf(manifest)];
    const named = (name: string) => name.trim().toLowerCase();
    const at = parsed.id
      ? sections.findIndex((s) => s.persona && s.file === `${parsed.id}.md`)
      : -1;
    if (parsed.id && at < 0) throw new Error(m.settingsProjectsPersonasGone());
    if (sections.some((s, i) => i !== at && s.persona && named(s.persona) === named(parsed.name)))
      throw new Error(m.settingsProjectsPersonasNameTaken());
    const id =
      at >= 0
        ? (parsed.id as string)
        : this.freshId(
            parsed.name,
            sections.map((s) => s.file),
          );
    const section = {
      file: `${id}.md`,
      persona: parsed.name,
      when: { kind: ["review"], ...(parsed.when.length > 0 ? { changes: parsed.when } : {}) },
    };
    if (at >= 0) sections[at] = section;
    else sections.push(section);
    this.apply(dir, section.file, `${parsed.text}\n`, { ...manifest, crew: sections });
    this.runbooks.changed();
    return { repoId, name: parsed.name, change: "saved", personas: this.list(repoId) };
  }

  delete(repoId: string, id: string): ReviewPersonaChange {
    this.open(repoId);
    const dir = this.dir(repoId);
    const manifest = this.owned(dir, repoId);
    const sections = manifest ? crewSectionsOf(manifest) : [];
    const removed = sections.find((s) => s.persona && s.file === `${id}.md`);
    const kept = sections.filter((s) => !(s.persona && s.file === `${id}.md`));
    if (!manifest || !removed) throw new Error(m.settingsProjectsPersonasGone());
    if (kept.length > 0) {
      this.writeManifest(dir, { ...manifest, crew: kept });
      rmSync(join(dir, removed.file), { force: true });
    } else {
      // Only what this writer made: the manifest, which stops serving, then its one text file.
      rmSync(join(dir, "runbook.json"), { force: true });
      rmSync(join(dir, removed.file), { force: true });
      try {
        rmdirSync(dir);
      } catch {
        // The person put something of their own in the folder; it stays.
      }
    }
    this.runbooks.changed();
    return {
      repoId,
      name: removed.persona ?? id,
      change: "deleted",
      personas: this.list(repoId),
    };
  }

  private open(repoId: string): string {
    if (!this.runbooks.allowed())
      throw new PolicyLocked("disablePersonalResources", m.settingsRunbooksPersonalPolicy());
    const repo = this.repositories().find(({ id }) => id === repoId);
    if (!repo) throw new Error(m.settingsProjectsPersonasNoProject());
    return repo.name;
  }
  private dir(repoId: string): string {
    return join(this.root, ReviewPersonas.runbookId(repoId));
  }
  /** Written once, in the project's own name: Settings words the runbook's name and description itself (`runbookWords.ts`). */
  private fresh(repoId: string, name: string): RunbookManifest {
    return runbookManifestSchema.parse({
      id: ReviewPersonas.runbookId(repoId),
      name,
      description: "",
      // i18n-exempt: the manifest's author field, a name no one reads as a sentence
      author: "You",
      version: "1.0.0",
      projects: [repoId],
    });
  }
  /**
   * The manifest at this project's place when it is this writer's: the plain
   * files the runbook rules admit, this project's id and place, and nothing
   * but personas. An absent folder is none; anything else is refused whole.
   */
  private owned(dir: string, repoId: string): RunbookManifest | undefined {
    if (!existsSync(join(dir, "runbook.json"))) return undefined;
    const refuse = () => new Error(m.settingsProjectsPersonasFolderTaken());
    let manifest: RunbookManifest;
    try {
      manifest = checkRunbookFiles(dir);
    } catch {
      throw refuse();
    }
    if (
      manifest.id !== ReviewPersonas.runbookId(repoId) ||
      manifest.projects?.length !== 1 ||
      manifest.projects[0] !== repoId ||
      crewSectionsOf(manifest).some((s) => !s.persona) ||
      lstatSync(join(dir, "runbook.json")).isSymbolicLink()
    )
      throw refuse();
    return manifest;
  }
  /** Writes the persona's text, then the manifest that names it; any failure puts every file back as it was. */
  private apply(dir: string, file: string, text: string, manifest: RunbookManifest): void {
    const textPath = join(dir, file);
    const manifestPath = join(dir, "runbook.json");
    const hadDir = existsSync(dir);
    const hadText = existsSync(textPath) ? readFileSync(textPath, "utf8") : undefined;
    const hadManifest = existsSync(manifestPath) ? readFileSync(manifestPath, "utf8") : undefined;
    try {
      mkdirSync(dir, { recursive: true });
      // The text first: a manifest never names a file that is not there.
      writeFileSync(textPath, text);
      this.writeManifest(dir, manifest);
      checkRunbookFiles(dir);
    } catch (error) {
      if (hadText === undefined) rmSync(textPath, { force: true });
      else writeFileSync(textPath, hadText);
      if (hadManifest === undefined) rmSync(manifestPath, { force: true });
      else writeFileSync(manifestPath, hadManifest);
      rmSync(join(dir, "runbook.tmp.json"), { force: true });
      if (!hadDir) rmSync(dir, { recursive: true, force: true });
      throw error;
    }
  }
  private writeManifest(dir: string, manifest: RunbookManifest): void {
    const temp = join(dir, "runbook.tmp.json");
    writeFileSync(temp, `${JSON.stringify(manifest, null, 2)}\n`);
    renameSync(temp, join(dir, "runbook.json"));
  }
  /** A name's slug and a random tail: an id is never given twice, so a stale window's edit finds no replacement under it. */
  private freshId(name: string, files: string[]): string {
    const base =
      name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "")
        .slice(0, 40) || "persona";
    let id = `${base}-${randomBytes(4).toString("hex")}`;
    while (files.includes(`${id}.md`)) id = `${base}-${randomBytes(4).toString("hex")}`;
    return id;
  }
}
