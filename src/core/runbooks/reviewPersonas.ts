import { createHash, randomBytes } from "node:crypto";
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  rmdir,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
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

/** The manifest keys the writer makes; any other key means the folder carries something it did not write. */
const OWN_KEYS = new Set(["id", "name", "description", "author", "version", "projects", "crew"]);
const PERSONA_FILE = /^[a-z0-9-]+\.md$/;

/**
 * A project's review personas, kept as one personal runbook limited to that
 * project (docs/runbooks.md, "Review personas"). This is the only writer of
 * its folder: each persona is a review crew section naming `persona`, so a
 * review serves it as any crew section. A folder is the writer's only when it
 * is proven absent or its manifest has exactly the shape `fresh` makes, and
 * anything else at that place is refused and left as it is. A change is staged
 * and checked by the runbook rules before it is published by one rename of the
 * manifest, and the changes of one project run one after another.
 */
export class ReviewPersonas {
  /** The end of each project's queue of changes, so two windows never write from the same read. */
  private readonly queues = new Map<string, Promise<unknown>>();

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

  /** Whether a manifest is one this writer made: its shape, its project's id and nothing but personas. */
  static owns(manifest: RunbookManifest): boolean {
    const repoId = manifest.projects?.length === 1 ? manifest.projects[0] : undefined;
    return (
      repoId !== undefined &&
      manifest.id === ReviewPersonas.runbookId(repoId) &&
      Object.keys(manifest).every((key) => OWN_KEYS.has(key)) &&
      crewSectionsOf(manifest).every(
        (section) => section.persona && PERSONA_FILE.test(section.file),
      )
    );
  }

  /** Every project repository's personas, leaving out those with none or that cannot be read. */
  async all(): Promise<ProjectReviewPersonas[]> {
    const found: ProjectReviewPersonas[] = [];
    for (const { id } of this.repositories()) {
      try {
        const personas = await this.list(id);
        if (personas.length > 0) found.push({ repoId: id, personas });
      } catch {
        // One unreadable folder leaves that project out; its own page says why.
      }
    }
    return found;
  }

  /** One project's personas; throws when the folder at its place is not this writer's, so an unreadable one never reads as none. */
  async list(repoId: string): Promise<ReviewPersona[]> {
    this.open(repoId);
    const manifest = await this.owned(this.dir(repoId), repoId);
    return manifest ? this.read(this.dir(repoId), manifest) : [];
  }

  /** Creates a persona (no id) or replaces the one the id names; serves from the next review. */
  save(repoId: string, draft: ReviewPersonaDraft): Promise<ReviewPersonaChange> {
    return this.serial(repoId, async () => {
      const parsed = reviewPersonaDraftSchema.parse(draft);
      const project = this.open(repoId);
      const unknown = findUnknownAppToolPlaceholders(parsed.text);
      if (unknown.length > 0)
        throw new Error(m.settingsProjectsPersonasTextRefused({ tool: unknown[0] ?? "" }));
      const dir = this.dir(repoId);
      const manifest = (await this.owned(dir, repoId)) ?? this.fresh(repoId, project);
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
      const next = { ...manifest, crew: sections };
      const texts = await this.texts(dir, crewSectionsOf(manifest));
      texts.set(section.file, `${parsed.text}\n`);
      await this.check(next, texts);
      await this.publish(dir, next, section.file, texts.get(section.file) as string);
      this.heard();
      return {
        repoId,
        name: parsed.name,
        change: "saved" as const,
        personas: this.personas(next, texts),
      };
    });
  }

  delete(repoId: string, id: string): Promise<ReviewPersonaChange> {
    return this.serial(repoId, async () => {
      this.open(repoId);
      const dir = this.dir(repoId);
      const manifest = await this.owned(dir, repoId);
      const sections = manifest ? crewSectionsOf(manifest) : [];
      const removed = sections.find((s) => s.persona && s.file === `${id}.md`);
      if (!manifest || !removed) throw new Error(m.settingsProjectsPersonasGone());
      const kept = sections.filter((s) => s.file !== removed.file);
      const next = { ...manifest, crew: kept };
      const texts = await this.texts(dir, kept);
      if (kept.length > 0) await this.writeManifest(dir, next);
      else await unlink(join(dir, "runbook.json"));
      // Published: what follows only tidies, and a failure of it never turns the change into a refusal.
      await rm(join(dir, removed.file), { force: true }).catch(() => {});
      if (kept.length === 0) await rmdir(dir).catch(() => {});
      this.heard();
      return {
        repoId,
        name: removed.persona ?? id,
        change: "deleted" as const,
        personas: this.personas(next, texts),
      };
    });
  }

  /** Runs `change` for a project after every earlier change of it has settled, refused or not. */
  private serial<T>(repoId: string, change: () => Promise<T>): Promise<T> {
    const run = (this.queues.get(repoId) ?? Promise.resolve()).then(change, change);
    this.queues.set(
      repoId,
      run.catch(() => {}),
    );
    return run;
  }
  /** Tells the runbook list; a listener's failure is not the change's. */
  private heard(): void {
    try {
      this.runbooks.changed();
    } catch (error) {
      console.warn("Review personas changed, but the runbook list could not be told", error);
    }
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
   * The manifest at this project's place when it is this writer's. Only a
   * place proven absent, or a folder with nothing in it, is none; a link, an
   * unreadable place, another runbook's folder or a manifest this writer did
   * not make is refused whole, before anything is written.
   */
  private async owned(dir: string, repoId: string): Promise<RunbookManifest | undefined> {
    const refuse = () => new Error(m.settingsProjectsPersonasFolderTaken());
    const found = await lstat(dir).then(
      (stat) => stat,
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return undefined;
        throw refuse();
      },
    );
    if (!found) return undefined;
    if (!found.isDirectory()) throw refuse();
    if ((await readdir(dir)).length === 0) return undefined;
    let manifest: RunbookManifest;
    try {
      manifest = checkRunbookFiles(dir);
    } catch {
      throw refuse();
    }
    if (manifest.projects?.[0] !== repoId || !ReviewPersonas.owns(manifest)) throw refuse();
    return manifest;
  }
  private async texts(
    dir: string,
    sections: ReturnType<typeof crewSectionsOf>,
  ): Promise<Map<string, string>> {
    const texts = new Map<string, string>();
    for (const section of sections)
      texts.set(section.file, await readFile(join(dir, section.file), "utf8"));
    return texts;
  }
  private read(dir: string, manifest: RunbookManifest): Promise<ReviewPersona[]> {
    return this.texts(dir, crewSectionsOf(manifest)).then((texts) =>
      this.personas(manifest, texts),
    );
  }
  private personas(manifest: RunbookManifest, texts: Map<string, string>): ReviewPersona[] {
    return crewSectionsOf(manifest).flatMap((section) =>
      section.persona
        ? [
            {
              id: section.file.replace(/\.md$/, ""),
              name: section.persona,
              when: section.when?.changes ?? [],
              text: (texts.get(section.file) ?? "").trim(),
            },
          ]
        : [],
    );
  }
  /** Stages the whole runbook as it would stand and puts it through the admission the serving reader uses. */
  private async check(manifest: RunbookManifest, texts: Map<string, string>): Promise<void> {
    const stage = await mkdtemp(join(tmpdir(), "review-personas-"));
    try {
      await writeFile(join(stage, "runbook.json"), JSON.stringify(manifest));
      for (const [file, text] of texts) await writeFile(join(stage, file), text);
      checkRunbookFiles(stage);
    } catch {
      throw new Error(m.settingsProjectsPersonasSaveFailed());
    } finally {
      await rm(stage, { recursive: true, force: true });
    }
  }
  /**
   * Puts a staged change in place: the text under an exclusive temporary name
   * and renamed, then the manifest by one rename, which is what a review sees.
   * A failure before that rename puts the earlier text back and leaves the
   * earlier manifest serving.
   */
  private async publish(
    dir: string,
    manifest: RunbookManifest,
    file: string,
    text: string,
  ): Promise<void> {
    const made = await mkdir(dir, { recursive: true });
    const textPath = join(dir, file);
    const earlier = await readFile(textPath, "utf8").catch(() => undefined);
    try {
      await this.place(dir, textPath, text);
      await this.writeManifest(dir, manifest);
    } catch (error) {
      if (earlier === undefined) await rm(textPath, { force: true }).catch(() => {});
      else await writeFile(textPath, earlier).catch(() => {});
      if (made !== undefined) await rmdir(dir).catch(() => {});
      throw error;
    }
  }
  private async writeManifest(dir: string, manifest: RunbookManifest): Promise<void> {
    await this.place(dir, join(dir, "runbook.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  }
  /** Writes `text` to a name no one else has, then renames it over `path`. */
  private async place(dir: string, path: string, text: string): Promise<void> {
    const temp = join(dir, `.${randomBytes(6).toString("hex")}.md`);
    try {
      await writeFile(temp, text, { flag: "wx" });
      await rename(temp, path);
    } catch (error) {
      await rm(temp, { force: true }).catch(() => {});
      throw error;
    }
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
