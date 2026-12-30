import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as m from "@shared/i18n/messages.generated";
import { PolicyLocked } from "@shared/managedPolicy";
import {
  type ProjectReviewPersonas,
  type ReviewPersona,
  type ReviewPersonaChange,
  type ReviewPersonaDraft,
  reviewPersonaDraftSchema,
} from "@shared/reviewPersonas";
import { crewSectionsOf, type RunbookManifest, runbookManifestSchema } from "@shared/runbooks";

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
 * review serves it by the files its change touches, as any crew section.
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
    return `review-personas-${slug ? `${slug.slice(0, 40)}-` : ""}${hash}`;
  }

  /** Every project repository's personas, leaving out those with none. */
  all(): ProjectReviewPersonas[] {
    return this.repositories().flatMap(({ id }) => {
      const personas = this.list(id);
      return personas.length > 0 ? [{ repoId: id, personas }] : [];
    });
  }

  list(repoId: string): ReviewPersona[] {
    const dir = this.dir(repoId);
    const manifest = this.manifest(dir);
    if (!manifest) return [];
    return crewSectionsOf(manifest).flatMap((section) => {
      if (!section.persona) return [];
      try {
        return [
          {
            id: section.file.replace(/\.md$/, ""),
            name: section.persona,
            when: section.when?.changes ?? [],
            text: readFileSync(join(dir, section.file), "utf8").trim(),
          },
        ];
      } catch {
        return [];
      }
    });
  }

  /** Creates a persona (no id) or replaces the one the id names; serves from the next review. */
  save(repoId: string, draft: ReviewPersonaDraft): ReviewPersonaChange {
    const parsed = reviewPersonaDraftSchema.parse(draft);
    const project = this.open(repoId);
    const dir = this.dir(repoId);
    const manifest = this.manifest(dir) ?? this.fresh(repoId, project);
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
    mkdirSync(dir, { recursive: true });
    // The text first: a manifest never names a file that is not there.
    writeFileSync(join(dir, section.file), `${parsed.text}\n`);
    this.writeManifest(dir, { ...manifest, crew: sections });
    this.runbooks.changed();
    return { repoId, name: parsed.name, change: "saved", personas: this.list(repoId) };
  }

  delete(repoId: string, id: string): ReviewPersonaChange {
    this.open(repoId);
    const dir = this.dir(repoId);
    const manifest = this.manifest(dir);
    const sections = manifest ? crewSectionsOf(manifest) : [];
    const removed = sections.find((s) => s.persona && s.file === `${id}.md`);
    const kept = sections.filter((s) => !(s.persona && s.file === `${id}.md`));
    if (!manifest || kept.length === sections.length)
      throw new Error(m.settingsProjectsPersonasGone());
    if (kept.some((s) => s.persona)) {
      this.writeManifest(dir, { ...manifest, crew: kept });
      rmSync(join(dir, `${id}.md`), { force: true });
    } else {
      rmSync(dir, { recursive: true, force: true });
    }
    this.runbooks.changed();
    return {
      repoId,
      name: removed?.persona ?? id,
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
  private fresh(repoId: string, name: string): RunbookManifest {
    // i18n-exempt: written into the person's own runbook file, which a personal runbook's row shows as its own words
    return runbookManifestSchema.parse({
      id: ReviewPersonas.runbookId(repoId),
      name: `Review personas: ${name}`,
      description: `What a review of ${name} also checks, by the files its change touches. Kept in Settings → Projects.`,
      author: "You",
      version: "1.0.0",
      projects: [repoId],
    });
  }
  private manifest(dir: string): RunbookManifest | undefined {
    const file = join(dir, "runbook.json");
    if (!existsSync(file)) return undefined;
    // An unreadable manifest is never overwritten: the person's own edit may be in it.
    return runbookManifestSchema.parse(JSON.parse(readFileSync(file, "utf8")));
  }
  private writeManifest(dir: string, manifest: RunbookManifest): void {
    const temp = join(dir, "runbook.json.tmp");
    writeFileSync(temp, `${JSON.stringify(manifest, null, 2)}\n`);
    renameSync(temp, join(dir, "runbook.json"));
  }
  private freshId(name: string, files: string[]): string {
    const base =
      name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "")
        .slice(0, 40) || "persona";
    let id = base;
    for (let n = 2; files.includes(`${id}.md`); n++) id = `${base}-${n}`;
    return id;
  }
}
