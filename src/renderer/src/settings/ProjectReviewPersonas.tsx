import * as m from "@shared/i18n/messages.generated";
import type { ReviewPersona } from "@shared/reviewPersonas";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Button, Input, TextArea } from "../design";
import { focusWithRing } from "../design/focus";

/** What the editor holds while a persona is made or changed; `id` is absent for a new one. */
type Draft = { id?: string; name: string; when: string; text: string };
type Phase =
  | { kind: "rest" }
  | { kind: "editing"; draft: Draft }
  | { kind: "saving"; draft: Draft }
  | { kind: "asking"; persona: ReviewPersona }
  | { kind: "deleting"; persona: ReviewPersona };

const patterns = (when: string) =>
  when
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

/**
 * Review personas on a repository's page in Settings -> Projects (docs/runbooks.md,
 * "Review personas"): each persona's name, the files that bring it into a review
 * and its text, with Create, Edit and Delete. Delete turns the row into one
 * question with Cancel focused, so Enter never deletes. Every control is a
 * native button or field; Escape leaves an open editor, and focus returns to
 * the control that opened it.
 */
export function ProjectReviewPersonas({ repoId }: { repoId: string }) {
  const [personas, setPersonas] = useState<ReviewPersona[] | null>(null);
  /** The project's personas could not be read: never drawn as none, since Create would then look safe. */
  const [unreadable, setUnreadable] = useState(false);
  const [phase, setPhase] = useState<Phase>({ kind: "rest" });
  const [error, setError] = useState<string | null>(null);
  /** The control that opened the editor or the question, found again by its mark once the row is drawn. */
  const back = useRef("create");
  const [refocus, setRefocus] = useState(0);
  const box = useRef<HTMLDivElement>(null);

  /** Reads this project's personas alone; the answer of a read that a newer one overtook is dropped. */
  const reads = useRef(0);
  /** Whether the window is at rest: only then may a read change what is drawn, never an open editor or question. */
  const restingNow = useRef(true);
  /** A change or read that arrived while an editor or question was open, caught up with on return to rest. */
  const behind = useRef(false);
  /** Whether focus was inside this page's list when a read replaced it, so that focus lost with a removed row goes to Create. */
  const focusWas = useRef(false);
  const load = useCallback(() => {
    if (!restingNow.current) {
      behind.current = true;
      return;
    }
    const read = ++reads.current;
    window.infinitary.settings.reviewPersonas(repoId).then(
      (all) => {
        if (read !== reads.current) return;
        if (!restingNow.current) {
          behind.current = true;
          return;
        }
        setUnreadable(false);
        // A row the focus is on may be gone in the list that comes: noticed after it is drawn.
        focusWas.current = box.current?.contains(document.activeElement) ?? false;
        setPersonas(all.find((entry) => entry.repoId === repoId)?.personas ?? []);
      },
      () => {
        if (read !== reads.current) return;
        if (!restingNow.current) {
          behind.current = true;
          return;
        }
        setUnreadable(true);
        setPersonas(null);
      },
    );
  }, [repoId]);
  const resting = phase.kind === "rest";
  restingNow.current = resting;
  useEffect(() => {
    load();
  }, [load]);
  // Another window or the first mate may have changed them: read again when this
  // window is back and whenever the runbooks change; what arrives while an
  // editor or question is open waits for it to close, and a read that began
  // before this window's own save or delete is dropped.
  useEffect(() => {
    const stop = window.infinitary.events.on((event) => {
      if (event.type === "runbooks_changed") load();
    });
    window.addEventListener("focus", load);
    return () => {
      stop();
      window.removeEventListener("focus", load);
    };
  }, [load]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs on each new list, and only that
  useEffect(() => {
    if (!focusWas.current) return;
    focusWas.current = false;
    const there = box.current?.contains(document.activeElement);
    const create = box.current?.querySelector<HTMLElement>('[data-persona-control="create"]');
    if (!there && create) focusWithRing(create);
  }, [personas]);
  useEffect(() => {
    if (resting && behind.current) {
      behind.current = false;
      load();
    }
  }, [resting, load]);

  useEffect(() => {
    if (refocus === 0) return;
    const find = (key: string) =>
      box.current?.querySelector<HTMLElement>(`[data-persona-control="${key}"]`);
    const to = find(back.current) ?? find("create");
    if (to) focusWithRing(to);
  }, [refocus]);
  const rest = () => {
    setPhase({ kind: "rest" });
    setRefocus((n) => n + 1);
  };
  const begin = (draft: Draft, from: string) => {
    back.current = from;
    setError(null);
    setPhase({ kind: "editing", draft });
  };
  const save = (draft: Draft) => {
    setPhase({ kind: "saving", draft });
    window.infinitary.settings
      .saveReviewPersona(repoId, {
        ...(draft.id ? { id: draft.id } : {}),
        name: draft.name,
        when: patterns(draft.when),
        text: draft.text,
      })
      .then(
        (change) => {
          reads.current++;
          setPersonas(change.personas);
          rest();
        },
        (caught: unknown) => {
          setError(
            caught instanceof Error ? caught.message : m.settingsProjectsPersonasSaveFailed(),
          );
          setPhase({ kind: "editing", draft });
          load();
        },
      );
  };
  const remove = (persona: ReviewPersona) => {
    setPhase({ kind: "deleting", persona });
    window.infinitary.settings.deleteReviewPersona(repoId, persona.id).then(
      (change) => {
        reads.current++;
        setPersonas(change.personas);
        back.current = "create";
        setPhase({ kind: "rest" });
        setRefocus((n) => n + 1);
      },
      (caught: unknown) => {
        setError(
          caught instanceof Error ? caught.message : m.settingsProjectsPersonasDeleteFailed(),
        );
        setPhase({ kind: "rest" });
        setRefocus((n) => n + 1);
        load();
      },
    );
  };

  const editing = phase.kind === "editing" || phase.kind === "saving" ? phase : null;
  return (
    <div
      ref={box}
      data-review-personas={repoId}
      style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)", padding: "6px 0" }}
    >
      <div style={{ fontSize: "var(--text-sm)", color: "var(--fg-3)" }}>
        {m.settingsProjectsPersonasNote()}
      </div>
      {unreadable && (
        <div
          role="status"
          data-review-personas-unreadable=""
          style={{ fontSize: "var(--text-sm)", color: "var(--danger)" }}
        >
          {m.settingsProjectsPersonasLoadFailed()}
        </div>
      )}
      {personas?.length === 0 && !editing && (
        <div
          data-review-personas-empty=""
          style={{ fontSize: "var(--text-sm)", color: "var(--fg-2)" }}
        >
          {m.settingsProjectsPersonasEmpty()}
        </div>
      )}
      {personas?.map((persona) => {
        const asking =
          (phase.kind === "asking" || phase.kind === "deleting") && phase.persona.id === persona.id;
        return (
          <div
            key={persona.id}
            data-review-persona={persona.id}
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 12,
              flexWrap: "wrap",
            }}
          >
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ fontSize: "var(--text-base)", color: "var(--fg-1)" }}>
                {persona.name}
              </div>
              <div style={{ fontSize: "var(--text-xs)", color: "var(--fg-3)" }}>
                {asking
                  ? m.settingsProjectsPersonasDeleteQuestion({ name: persona.name })
                  : persona.when.length === 0
                    ? m.settingsProjectsPersonasEvery()
                    : m.settingsProjectsPersonasTouching({ files: persona.when.join(", ") })}
              </div>
              <details data-review-persona-text="">
                <summary
                  style={{ fontSize: "var(--text-xs)", color: "var(--fg-2)", cursor: "pointer" }}
                >
                  {m.settingsProjectsPersonasText()}
                </summary>
                <div
                  style={{
                    whiteSpace: "pre-wrap",
                    overflowWrap: "anywhere",
                    fontSize: "var(--text-sm)",
                    color: "var(--fg-2)",
                    padding: "4px 0",
                  }}
                >
                  {persona.text}
                </div>
              </details>
            </div>
            {asking ? (
              <span key="asking" style={{ display: "flex", gap: 8, flexShrink: 0 }}>
                <Button
                  variant="secondary"
                  size="sm"
                  autoFocus
                  disabled={phase.kind === "deleting"}
                  onClick={rest}
                >
                  {m.settingsProjectsPersonasCancel()}
                </Button>
                <Button
                  variant="danger"
                  size="sm"
                  pending={phase.kind === "deleting"}
                  pendingLabel={m.settingsProjectsPersonasDeleting()}
                  onClick={() => remove(persona)}
                >
                  {m.settingsProjectsPersonasDelete()}
                </Button>
              </span>
            ) : (
              !editing && (
                <span key="actions" style={{ display: "flex", gap: 8, flexShrink: 0 }}>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={phase.kind === "deleting"}
                    aria-label={m.settingsProjectsPersonasEditNamed({ name: persona.name })}
                    data-persona-control={`edit:${persona.id}`}
                    onClick={() =>
                      begin(
                        {
                          id: persona.id,
                          name: persona.name,
                          when: persona.when.join("\n"),
                          text: persona.text,
                        },
                        `edit:${persona.id}`,
                      )
                    }
                  >
                    {m.settingsProjectsPersonasEdit()}
                  </Button>
                  <Button
                    variant="danger"
                    size="sm"
                    disabled={phase.kind === "deleting"}
                    aria-label={m.settingsProjectsPersonasDeleteNamed({ name: persona.name })}
                    data-persona-control={`delete:${persona.id}`}
                    onClick={() => {
                      back.current = `delete:${persona.id}`;
                      setError(null);
                      setPhase({ kind: "asking", persona });
                    }}
                  >
                    {m.settingsProjectsPersonasDelete()}
                  </Button>
                </span>
              )
            )}
          </div>
        );
      })}
      {editing && (
        <PersonaEditor
          draft={editing.draft}
          saving={editing.kind === "saving"}
          error={error}
          onSave={save}
          onCancel={rest}
        />
      )}
      {error && !editing && (
        <div role="status" style={{ fontSize: "var(--text-xs)", color: "var(--danger)" }}>
          {error}
        </div>
      )}
      {!editing && phase.kind === "rest" && !unreadable && personas !== null && (
        <div>
          <Button
            variant="secondary"
            size="sm"
            data-persona-control="create"
            onClick={() => begin({ name: "", when: "", text: "" }, "create")}
          >
            {m.settingsProjectsPersonasCreate()}
          </Button>
        </div>
      )}
    </div>
  );
}

function PersonaEditor({
  draft,
  saving,
  error,
  onSave,
  onCancel,
}: {
  draft: Draft;
  saving: boolean;
  error: string | null;
  onSave: (draft: Draft) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(draft);
  const ids = useId();
  const ready = value.name.trim() !== "" && value.text.trim() !== "";
  const submit = () => {
    if (ready && !saving) onSave(value);
  };
  const label = { fontSize: "var(--text-xs)", color: "var(--fg-3)" } as const;
  return (
    <fieldset
      aria-label={m.settingsProjectsPersonasTitle()}
      data-review-persona-editor=""
      onKeyDown={(event) => {
        if (event.key === "Escape" && !saving) {
          event.stopPropagation();
          onCancel();
        }
      }}
      style={{
        display: "flex",
        flexDirection: "column",
        gap: "var(--space-2)",
        border: 0,
        padding: 0,
        margin: 0,
        minWidth: 0,
      }}
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        <label htmlFor={`${ids}-name`} style={label}>
          {m.settingsProjectsPersonasName()}
        </label>
        <Input
          id={`${ids}-name`}
          autoFocus
          value={value.name}
          maxLength={80}
          readOnly={saving}
          onChange={(event) => setValue({ ...value, name: event.target.value })}
          onSend={submit}
        />
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        <label htmlFor={`${ids}-when`} style={label}>
          {m.settingsProjectsPersonasWhen()}
        </label>
        <TextArea
          id={`${ids}-when`}
          rows={3}
          mono
          value={value.when}
          readOnly={saving}
          aria-describedby={`${ids}-hint`}
          onChange={(event) => setValue({ ...value, when: event.target.value })}
        />
        <span id={`${ids}-hint`} style={label}>
          {m.settingsProjectsPersonasWhenHint()}
        </span>
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        <label htmlFor={`${ids}-text`} style={label}>
          {m.settingsProjectsPersonasText()}
        </label>
        <TextArea
          id={`${ids}-text`}
          rows={8}
          value={value.text}
          readOnly={saving}
          onChange={(event) => setValue({ ...value, text: event.target.value })}
        />
      </div>
      {error && (
        <div role="status" style={{ fontSize: "var(--text-xs)", color: "var(--danger)" }}>
          {error}
        </div>
      )}
      <span style={{ display: "flex", gap: 8 }}>
        <Button
          size="sm"
          disabled={!ready}
          onClick={submit}
          pending={saving}
          pendingLabel={m.settingsProjectsPersonasSaving()}
        >
          {m.settingsProjectsPersonasSave()}
        </Button>
        <Button variant="secondary" size="sm" disabled={saving} onClick={onCancel}>
          {m.settingsProjectsPersonasCancel()}
        </Button>
      </span>
    </fieldset>
  );
}
