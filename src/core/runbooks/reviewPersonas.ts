import { createHash, randomBytes } from "node:crypto";
import {
  link,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  rmdir,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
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
  /** The folder of the runbook the list admits under an id, which is the one reviews read; none when no runbook holds it. */
  holderOf(id: string): string | undefined;
}

/** The manifest keys the writer makes; any other key means the folder carries something it did not write. */
const OWN_KEYS = ["author", "crew", "description", "id", "name", "projects", "version"];
const SECTION_KEYS = ["file", "persona", "when"];
/** A persona's text file: its id, then a revision tail that every save renews, so a save never rewrites a file a review may be reading. */
const PERSONA_FILE = /^[a-z0-9-]+\.[0-9a-f]{6}\.md$/;
const personaId = (file: string): string => file.slice(0, file.indexOf("."));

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

  /**
   * Whether a manifest has exactly the shape this writer makes: its project's
   * id, no words of its own, and one persona section per distinct text file
   * with the writer's selectors. It authorizes every write, so a runbook
   * someone authored at this place is never taken over.
   */
  static owns(manifest: RunbookManifest): boolean {
    const repoId = manifest.projects?.length === 1 ? manifest.projects[0] : undefined;
    const sections = crewSectionsOf(manifest);
    const files = new Set(sections.map((section) => section.file));
    const ids = new Set(sections.map((section) => personaId(section.file)));
    return (
      repoId !== undefined &&
      manifest.id === ReviewPersonas.runbookId(repoId) &&
      manifest.description === "" &&
      manifest.author === "You" &&
      manifest.version === "1.0.0" &&
      Array.isArray(manifest.crew) &&
      Object.keys(manifest).sort().join() === OWN_KEYS.join() &&
      files.size === sections.length &&
      ids.size === sections.length &&
      sections.every(
        (section) =>
          Object.keys(section)
            .sort()
            .every((key) => SECTION_KEYS.includes(key)) &&
          section.persona !== undefined &&
          PERSONA_FILE.test(section.file) &&
          Object.keys(section.when ?? {}).every((key) => key === "kind" || key === "changes") &&
          section.when?.kind?.length === 1 &&
          section.when.kind[0] === "review",
      )
    );
  }

  /** Whether a manifest is the writer's own with no persona left: what a last delete beside a person's file keeps, never served or listed. */
  static isEmpty(manifest: RunbookManifest): boolean {
    return ReviewPersonas.owns(manifest) && crewSectionsOf(manifest).length === 0;
  }

  /** Every project repository's personas, leaving out those with none or that cannot be read. */
  async all(): Promise<ProjectReviewPersonas[]> {
    const found: ProjectReviewPersonas[] = [];
    for (const { id } of this.repositories()) {
      try {
        const personas = await this.list(id);
        if (personas.length > 0)
          found.push({ repoId: id, runbookId: ReviewPersonas.runbookId(id), personas });
      } catch {
        // One unreadable folder leaves that project out; its own page says why.
      }
    }
    return found;
  }

  /** One project's personas; throws when the folder at its place is not this writer's, so an unreadable one never reads as none. */
  list(repoId: string): Promise<ReviewPersona[]> {
    // Behind this project's writes, so a read never holds a manifest whose text a write then removes.
    return this.serial(repoId, async () => {
      this.open(repoId);
      const manifest = await this.owned(this.dir(repoId), repoId);
      return manifest ? this.read(this.dir(repoId), manifest) : [];
    });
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
      const owned = await this.owned(dir, repoId);
      const manifest = owned ?? this.fresh(repoId, project);
      const sections = [...crewSectionsOf(manifest)];
      const named = (name: string) => name.trim().toLowerCase();
      const at = parsed.id
        ? sections.findIndex((s) => s.persona && personaId(s.file) === parsed.id)
        : -1;
      if (parsed.id && at < 0) throw new Error(m.settingsProjectsPersonasGone());
      if (sections.some((s, i) => i !== at && s.persona && named(s.persona) === named(parsed.name)))
        throw new Error(m.settingsProjectsPersonasNameTaken());
      const id =
        at >= 0
          ? (parsed.id as string)
          : this.freshId(
              parsed.name,
              sections.map((s) => personaId(s.file)),
            );
      const earlierFile = at >= 0 ? sections[at]?.file : undefined;
      const section = {
        file: `${id}.${randomBytes(3).toString("hex")}.md`,
        persona: parsed.name,
        when: { kind: ["review"], ...(parsed.when.length > 0 ? { changes: parsed.when } : {}) },
      };
      if (at >= 0) sections[at] = section;
      else sections.push(section);
      const next = { ...manifest, crew: sections };
      const texts = await this.texts(dir, crewSectionsOf(manifest));
      if (earlierFile) texts.delete(earlierFile);
      texts.set(section.file, `${parsed.text}\n`);
      await this.check(next, texts);
      await this.publish(
        dir,
        owned ? next : undefined,
        next,
        section.file,
        texts.get(section.file) as string,
      );
      // Published: a text the manifest before this one named is this writer's to retire, and a failure to is not the save's.
      if (owned && earlierFile) await this.retire(dir, [earlierFile]);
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
      const removed = sections.find((s) => s.persona && personaId(s.file) === id);
      if (!manifest || !removed) throw new Error(m.settingsProjectsPersonasGone());
      const kept = sections.filter((s) => s.file !== removed.file);
      const next = { ...manifest, crew: kept };
      const texts = await this.texts(dir, kept);
      if (kept.length > 0) {
        await this.writeManifest(dir, next);
        await this.retire(dir, [removed.file]);
      } else
        await this.remove(
          dir,
          next,
          sections.map((section) => section.file),
        );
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
    if (!found) {
      this.unclaimed(dir, repoId);
      return undefined;
    }
    if (!found.isDirectory()) throw refuse();
    if ((await readdir(dir)).length === 0) {
      this.unclaimed(dir, repoId);
      return undefined;
    }
    let manifest: RunbookManifest;
    try {
      manifest = checkRunbookFiles(dir);
    } catch {
      throw refuse();
    }
    if (manifest.projects?.[0] !== repoId || !ReviewPersonas.owns(manifest)) throw refuse();
    this.unclaimed(dir, repoId);
    return manifest;
  }
  /**
   * Refuses while the runbook list admits another runbook under this project's
   * persona runbook id (an installed one, or a personal one with rules, included):
   * the list keeps the first it admits, so a save here would report guidance no
   * review reads. The list owns that decision; neither folder is touched.
   */
  private unclaimed(dir: string, repoId: string): void {
    const holder = this.runbooks.holderOf(ReviewPersonas.runbookId(repoId));
    if (holder !== undefined && holder !== dir)
      throw new Error(m.settingsProjectsPersonasFolderTaken());
  }
  /**
   * Removes text files the superseded manifest named: only what this writer
   * published is retired, never a file found at the place by its name. The
   * folder's other files are left as they are.
   */
  private async retire(dir: string, files: string[]): Promise<void> {
    for (const file of files) await rm(join(dir, file), { force: true }).catch(() => {});
  }
  /**
   * Removes a last persona without moving a file it did not write. The manifest
   * is left with no sections first, which the runbook list hides, then the texts
   * it named go by name. When nothing else is in the folder, the folder is
   * moved aside whole by one rename, so no reader meets a folder without its
   * manifest, and removed there; a file that arrived meanwhile puts the folder
   * back as it was. Any other file stays where it is beside the empty manifest,
   * which keeps the place this writer's so a persona can be created again.
   */
  private async remove(dir: string, manifest: RunbookManifest, files: string[]): Promise<void> {
    await this.writeManifest(dir, manifest);
    await this.retire(dir, files);
    const entries = await readdir(dir).catch(() => [] as string[]);
    if (entries.length !== 1 || entries[0] !== "runbook.json") return;
    // Tidying only: the persona is already gone, so a failure here leaves the empty manifest and never fails the delete.
    const aside = this.sibling("retired");
    try {
      await rename(dir, aside);
    } catch {
      return;
    }
    await rm(join(aside, "runbook.json"), { force: true }).catch(() => {});
    await rmdir(aside).catch(async () => {
      await this.writeManifest(aside, manifest).catch(() => {});
      await rename(aside, dir).catch(() => {});
    });
  }
  /** A name beside the runbooks folder, which the runbook list never reads, for what is staged or retired whole. */
  private sibling(kind: string): string {
    return join(dirname(this.root), `.review-personas-${kind}-${randomBytes(6).toString("hex")}`);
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
              id: personaId(section.file),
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
   * Puts a checked change in place. A first persona is built whole in a folder
   * beside the runbooks and moved in by one rename, so an interrupted write
   * leaves nothing at the place. A later one puts the new text under a name no
   * manifest names yet, then the manifest by one rename, which is what a review
   * sees: a file a review may be reading is never rewritten, and a failure
   * before that rename removes only what this call made.
   */
  private async publish(
    dir: string,
    earlier: RunbookManifest | undefined,
    manifest: RunbookManifest,
    file: string,
    text: string,
  ): Promise<void> {
    if (!earlier) {
      await mkdir(this.root, { recursive: true });
      const stage = this.sibling("staging");
      // Exclusive: a name another run holds refuses here, before this call has anything to clean up.
      await mkdir(stage);
      try {
        await writeFile(join(stage, file), text);
        await writeFile(join(stage, "runbook.json"), `${JSON.stringify(manifest, null, 2)}\n`);
        await rmdir(dir).catch(() => {});
        await rename(stage, dir);
      } catch (error) {
        await this.retire(stage, [file, "runbook.json"]);
        await rmdir(stage).catch(() => {});
        throw error;
      }
      return;
    }
    let wrote = false;
    try {
      await this.place(dir, join(dir, file), text, false);
      wrote = true;
      await this.writeManifest(dir, manifest);
    } catch (error) {
      if (wrote) await rm(join(dir, file), { force: true }).catch(() => {});
      throw error;
    }
  }
  private async writeManifest(dir: string, manifest: RunbookManifest): Promise<void> {
    await this.place(dir, join(dir, "runbook.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  }
  /** Writes `text` to a name no one else has, then puts it at `path`: over what is there, or, when `replace` is false, only where nothing is. */
  private async place(dir: string, path: string, text: string, replace = true): Promise<void> {
    const temp = join(dir, `.${randomBytes(6).toString("hex")}.md`);
    let created = false;
    try {
      await writeFile(temp, text, { flag: "wx" });
      created = true;
      if (replace) await rename(temp, path);
      else await link(temp, path);
    } catch (error) {
      if (created) await rm(temp, { force: true }).catch(() => {});
      throw error;
    }
    if (!replace) await rm(temp, { force: true }).catch(() => {});
  }
  /** A name's slug and a random tail: an id is never given twice, so a stale window's edit finds no replacement under it. */
  private freshId(name: string, ids: string[]): string {
    const base =
      name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "")
        .slice(0, 40) || "persona";
    let id = `${base}-${randomBytes(4).toString("hex")}`;
    while (ids.includes(id)) id = `${base}-${randomBytes(4).toString("hex")}`;
    return id;
  }
}
