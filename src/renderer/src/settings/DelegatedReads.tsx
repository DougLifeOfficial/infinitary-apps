import {
  type DelegatedChoice,
  type DelegatedEntryRequest,
  type DelegatedLimit,
  type DelegatedReadsView,
  delegatedLimitOver,
  delegatedResourceText,
} from "@shared/delegatedReads";
import { formatDateTime } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import { useEffect, useId, useState } from "react";
import { useUseOnProjects } from "../accounts/UseOnPanel";
import { Button, Switch, TextArea } from "../design";
import { messageOf, SELECT_STYLE } from "./automationParts";
import { SettingError } from "./settingRows";

/**
 * The owner's delegated read policy in Settings -> Integrations
 * (docs/integrations.md, "Delegated reads"): the switch, the entries with
 * Add and Remove, and the first mate's recent decisions. It turns the policy
 * on and edits entries from this window alone; every control is a button, a
 * field or a switch, so the keyboard reaches all of it.
 */

/** The policy as read before the home answers: off, with nothing to list. */
const NOT_READ: DelegatedReadsView = {
  on: false,
  readable: true,
  mark: "",
  entries: [],
  decisions: [],
  choices: [],
};

/** The policy as a window reads it, kept in step with every change the home pushes. */
export function useDelegatedReads(): {
  view: DelegatedReadsView;
  loaded: boolean;
  /** The home answered that it has no such request, as an older one does. */
  absent: boolean;
  set: (view: DelegatedReadsView) => void;
} {
  const [view, set] = useState(NOT_READ);
  const [loaded, setLoaded] = useState(false);
  const [absent, setAbsent] = useState(false);
  useEffect(() => {
    let live = true;
    const read = () =>
      window.infinitary.integrations.delegatedReads.view().then(
        (next) => {
          if (!live) return;
          set(next);
          setLoaded(true);
          setAbsent(false);
        },
        // An older home has no such request; its Settings then draws no policy.
        () => {
          if (live) setAbsent(true);
        },
      );
    void read();
    // Any window's change, the command's turn-off included, pushes the integrations view.
    const off = window.infinitary.integrations.onChange(() => void read());
    return () => {
      live = false;
      off();
    };
  }, []);
  return { view, loaded, absent, set };
}

/** The value a typed line stands for in a field of the type the action declares; a line that is not one stays text, which the home refuses. */
function typed(
  line: string,
  kind: DelegatedChoice["fields"][number]["value"],
): string | number | boolean {
  if (kind === "boolean" && (line === "true" || line === "false")) return line === "true";
  const number = Number(line);
  return kind === "number" && line.trim() !== "" && Number.isFinite(number) ? number : line;
}

/** One exact value per line, spaces kept; only an empty line is skipped. */
function linesOf(values: Record<string, string>, name: string): string[] {
  return (Object.hasOwn(values, name) ? (values[name] ?? "") : "")
    .split("\n")
    .filter((line) => line !== "");
}

type Form = {
  project: string;
  choice: string;
  /** The action's revision when it was chosen: the owner's answers belong to it and no other. */
  revision: string;
  kind: "fields" | "place";
  values: Record<string, string>;
  statement: boolean | null;
  key: boolean | null;
};

const EMPTY_FORM: Form = {
  project: "",
  choice: "",
  revision: "",
  kind: "fields",
  values: {},
  statement: null,
  key: null,
};

/** What to change, naming the limit that was passed; the form cannot split one entry into two. */
function limitText(over: DelegatedLimit): string {
  switch (over.limit) {
    case "fields":
      return m.settingsDelegatedLimitFields({ max: String(over.max), count: String(over.count) });
    case "values":
      return m.settingsDelegatedLimitValues({
        field: over.field,
        max: String(over.max),
        count: String(over.count),
      });
    case "value":
      return m.settingsDelegatedLimitValue({ field: over.field, max: String(over.max) });
    case "total":
      return m.settingsDelegatedLimitTotal({ max: String(over.max), count: String(over.count) });
  }
}

const choiceKey = (choice: DelegatedChoice) => `${choice.connection}\u0000${choice.action}`;

/** The request a form makes, or null while it lacks a project, an action or the owner's two answers. */
function requestOf(form: Form, choice: DelegatedChoice | undefined): DelegatedEntryRequest | null {
  if (!choice || form.project === "") return null;
  if (choice.asksOwner && (form.statement === null || form.key === null)) return null;
  const given = choice.fields.flatMap((field) => {
    const lines = linesOf(form.values, field.name);
    return lines.length > 0 ? [[field, lines] as const] : [];
  });
  const base = {
    project: form.project,
    connection: choice.connection,
    action: choice.action,
    revision: form.revision,
    ...(choice.asksOwner
      ? { ownerSays: { takesStatement: form.statement === true, returnsKey: form.key === true } }
      : {}),
  };
  return form.kind === "place"
    ? {
        ...base,
        resource: {
          kind: "place",
          example: Object.fromEntries(
            given.map(([field, lines]) => [field.name, typed(lines[0] ?? "", field.value)]),
          ),
        },
      }
    : {
        ...base,
        resource: {
          kind: "fields",
          fields: Object.fromEntries(
            given.map(([field, lines]) => [
              field.name,
              lines.map((line) => typed(line, field.value)),
            ]),
          ),
        },
      };
}

export function DelegatedReadsBox() {
  const ids = useId();
  const { view, loaded, absent, set } = useDelegatedReads();
  const projects = useUseOnProjects();
  const [error, setError] = useState<string | null>(null);
  // The switch shows the press at once, until the home answers it.
  const [pressed, setPressed] = useState<boolean | null>(null);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  const [busy, setBusy] = useState(false);
  const on = pressed ?? view.on;
  const choice = view.choices.find((one) => choiceKey(one) === form.choice);
  const projectName = (id: string) => projects.find((project) => project.id === id)?.name ?? id;

  const run = (work: Promise<DelegatedReadsView>): Promise<boolean> => {
    setError(null);
    setBusy(true);
    return work.then(
      (next) => {
        set(next);
        setPressed(null);
        setBusy(false);
        return true;
      },
      (caught) => {
        setError(messageOf(caught));
        setPressed(null);
        setBusy(false);
        return false;
      },
    );
  };

  // A refresh that replaces the chosen action drops the answers given for the old one, which the owner then gives again.
  const [changed, setChanged] = useState(false);
  const stale = choice !== undefined && choice.revision !== form.revision;
  useEffect(() => {
    if (!choice || choice.revision === form.revision) return;
    setChanged(true);
    setForm((now) => ({
      ...now,
      revision: choice.revision,
      kind: "fields",
      values: {},
      statement: null,
      key: null,
    }));
  }, [choice, form.revision]);
  const request = stale ? null : requestOf(form, choice);
  const refusal = choice?.refusal;
  const over =
    request?.resource.kind === "fields" ? delegatedLimitOver(request.resource.fields) : undefined;
  const overText = over && limitText(over);
  if (absent) return null;
  return (
    <section
      className="fm-forges-box fm-integrations-inbox"
      data-setting="delegated-reads"
      data-integrations-delegated=""
      data-delegated-reads={on ? "on" : "off"}
      aria-labelledby={`${ids}-title`}
    >
      <div className="fm-integrations-inbox-head">
        <div>
          <div id={`${ids}-title`} className="fm-integrations-inbox-title">
            {m.settingsDelegatedTitle()}
          </div>
          <p className="fm-integrations-door-lead">{m.settingsDelegatedLead()}</p>
        </div>
        <Switch
          checked={on}
          disabled={!loaded || busy}
          aria-label={m.settingsDelegatedSwitch()}
          onChange={(next) => {
            setPressed(next);
            void run(
              next
                ? window.infinitary.integrations.delegatedReads.turnOn()
                : window.infinitary.integrations.delegatedReads.turnOff(),
            );
          }}
        />
      </div>
      <p className="fm-integrations-door-note" data-delegated-state={on ? "on" : "off"}>
        {on ? m.settingsDelegatedOn() : m.settingsDelegatedOff()}
      </p>
      {loaded && !view.readable && (
        <p className="fm-integrations-door-note" role="status" data-delegated-unreadable="">
          {m.settingsDelegatedUnreadable()} {m.settingsDelegatedUnreadableKept()}
        </p>
      )}
      <p className="fm-integrations-door-note" data-delegated-approvals="">
        {m.settingsDelegatedApprovalsNote()}
      </p>
      <SettingError error={error} surface="delegated-reads" />
      <div className="fm-integrations-keys-head">{m.settingsDelegatedEntries()}</div>
      {view.entries.length === 0 ? (
        <p className="fm-integrations-door-note" data-delegated-none="">
          {m.settingsDelegatedNone()}
        </p>
      ) : (
        <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 8 }}>
          {view.entries.map((entry) => {
            const connection = entry.name ?? m.settingsDelegatedGone();
            const action = entry.label ?? entry.action;
            return (
              <li
                key={entry.id}
                data-delegated-entry={entry.id}
                data-delegated-live={entry.live ? "live" : "ended"}
                style={{ display: "flex", gap: 8, alignItems: "baseline", flexWrap: "wrap" }}
              >
                <span style={{ flex: "1 1 20rem", minWidth: 0 }}>
                  <span style={{ color: "var(--fg-1)" }}>
                    {m.settingsDelegatedEntryLine({ action, connection })}
                  </span>
                  <span style={{ color: "var(--fg-3)" }}>
                    {" · "}
                    {m.settingsDelegatedEntryProject({ project: projectName(entry.project) })}
                  </span>
                  <span
                    className="inf-mono"
                    style={{ display: "block", color: "var(--fg-2)", fontSize: "var(--text-sm)" }}
                  >
                    {delegatedResourceText(entry.resource)}
                  </span>
                  {!entry.live && (
                    <span
                      role="status"
                      style={{ display: "block", color: "var(--warn)", fontSize: "var(--text-sm)" }}
                    >
                      {m.settingsDelegatedEnded()}
                    </span>
                  )}
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  aria-description={m.settingsDelegatedRemoveLabel({ action, connection })}
                  onClick={() =>
                    void run(window.infinitary.integrations.delegatedReads.remove(entry.id))
                  }
                >
                  {m.settingsDelegatedRemove()}
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      {adding ? (
        <form
          className="fm-forges-add"
          data-delegated-form=""
          style={{ display: "grid", gap: "var(--space-2)" }}
          onSubmit={(event) => {
            event.preventDefault();
            if (!request) return;
            void run(window.infinitary.integrations.delegatedReads.add(request)).then((ok) => {
              if (!ok) return;
              setAdding(false);
              setChanged(false);
              setForm(EMPTY_FORM);
            });
          }}
        >
          <div className="fm-forges-field">
            <label htmlFor={`${ids}-project`}>{m.settingsDelegatedProject()}</label>
            <select
              id={`${ids}-project`}
              value={form.project}
              style={SELECT_STYLE}
              onChange={(event) => setForm({ ...form, project: event.target.value })}
            >
              <option value="">{m.settingsDelegatedProjectChoose()}</option>
              {projects
                .filter((project) => !project.archived)
                .map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.name}
                  </option>
                ))}
            </select>
          </div>
          <div className="fm-forges-field">
            <label htmlFor={`${ids}-action`}>{m.settingsDelegatedAction()}</label>
            <select
              id={`${ids}-action`}
              value={form.choice}
              style={SELECT_STYLE}
              onChange={(event) => {
                setChanged(false);
                setForm({
                  ...form,
                  choice: event.target.value,
                  revision:
                    view.choices.find((one) => choiceKey(one) === event.target.value)?.revision ??
                    "",
                  kind: "fields",
                  values: {},
                  statement: null,
                  key: null,
                });
              }}
            >
              <option value="">{m.settingsDelegatedActionChoose()}</option>
              {view.choices.map((one) => (
                <option key={choiceKey(one)} value={choiceKey(one)}>
                  {m.settingsDelegatedActionOption({ connection: one.name, action: one.label })}
                </option>
              ))}
            </select>
          </div>
          {changed && choice && (
            <p role="alert" data-delegated-changed="" className="fm-integrations-door-note">
              {m.integrationsDelegatedChanged({ action: choice.label })}
            </p>
          )}
          {overText && (
            <p
              role="alert"
              data-delegated-limit={over?.limit}
              className="fm-integrations-door-note"
            >
              {overText}
            </p>
          )}
          {refusal && (
            <p role="alert" data-delegated-refusal="" className="fm-integrations-door-note">
              {refusal}
            </p>
          )}
          {choice && !refusal && (
            <>
              {!choice.place && (
                <p className="fm-integrations-door-note" data-delegated-no-place="">
                  {m.settingsDelegatedNoPlaceNote()}
                </p>
              )}
              {choice.place && (
                <fieldset className="fm-forges-field" style={{ border: 0, padding: 0, margin: 0 }}>
                  <legend>{m.settingsDelegatedKind()}</legend>
                  {(["fields", "place"] as const).map((kind) => (
                    <label key={kind} style={{ display: "block" }}>
                      <input
                        type="radio"
                        name={`${ids}-kind`}
                        checked={form.kind === kind}
                        onChange={() => setForm({ ...form, kind })}
                      />{" "}
                      {kind === "fields" ? m.settingsDelegatedExact() : m.settingsDelegatedPlace()}
                    </label>
                  ))}
                </fieldset>
              )}
              <p className="fm-integrations-door-note">
                {form.kind === "place"
                  ? m.settingsDelegatedPlaceHelp()
                  : m.settingsDelegatedFieldHelp()}
              </p>
              {choice.fields.map((field) => (
                <div className="fm-forges-field" key={field.name}>
                  <label htmlFor={`${ids}-f-${field.name}`}>
                    {field.text ? m.settingsDelegatedFieldText({ field: field.name }) : field.name}
                  </label>
                  <TextArea
                    id={`${ids}-f-${field.name}`}
                    rows={2}
                    mono
                    spellCheck={false}
                    value={
                      Object.hasOwn(form.values, field.name) ? (form.values[field.name] ?? "") : ""
                    }
                    onChange={(event) =>
                      setForm({
                        ...form,
                        values: { ...form.values, [field.name]: event.target.value },
                      })
                    }
                  />
                </div>
              ))}
              {choice.asksOwner && (
                <>
                  <p className="fm-integrations-door-note">{m.settingsDelegatedOwnerNote()}</p>
                  {(["statement", "key"] as const).map((which) => (
                    <fieldset
                      key={which}
                      className="fm-forges-field"
                      data-delegated-owner={which}
                      style={{ border: 0, padding: 0, margin: 0 }}
                    >
                      <legend>
                        {which === "statement"
                          ? m.settingsDelegatedStatement()
                          : m.settingsDelegatedKey()}
                      </legend>
                      {[true, false].map((answer) => (
                        <label key={String(answer)} style={{ marginInlineEnd: 12 }}>
                          <input
                            type="radio"
                            name={`${ids}-${which}`}
                            checked={form[which] === answer}
                            onChange={() => setForm({ ...form, [which]: answer })}
                          />{" "}
                          {answer ? m.settingsDelegatedYes() : m.settingsDelegatedNo()}
                        </label>
                      ))}
                    </fieldset>
                  ))}
                </>
              )}
            </>
          )}
          <div style={{ display: "flex", gap: 8 }}>
            <Button
              type="submit"
              variant="primary"
              size="sm"
              disabled={!request || !!refusal || !!over || busy}
            >
              {m.settingsDelegatedSave()}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setAdding(false);
                setChanged(false);
                setForm(EMPTY_FORM);
                setError(null);
              }}
            >
              {m.settingsDelegatedCancel()}
            </Button>
          </div>
        </form>
      ) : (
        <div>
          <Button
            variant="secondary"
            size="sm"
            data-delegated-add=""
            disabled={!loaded}
            onClick={() => setAdding(true)}
          >
            {m.settingsDelegatedAdd()}
          </Button>
        </div>
      )}
      <div className="fm-integrations-keys-head">{m.settingsDelegatedDecisions()}</div>
      {view.decisions.length === 0 ? (
        <p className="fm-integrations-door-note" data-delegated-no-decisions="">
          {m.settingsDelegatedNoDecisions()}
        </p>
      ) : (
        <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 6 }}>
          {view.decisions.map((decision) => (
            <li
              key={`${decision.at}-${decision.action}-${decision.task ?? ""}`}
              data-delegated-decision={decision.decision}
            >
              <span style={{ color: "var(--fg-1)" }}>
                {decision.decision === "allowed"
                  ? m.settingsDelegatedAllowed({
                      action: decision.action,
                      connection: decision.integration,
                    })
                  : m.settingsDelegatedDenied({
                      action: decision.action,
                      connection: decision.integration,
                    })}
              </span>
              <span style={{ color: "var(--fg-3)" }}>
                {" · "}
                {formatDateTime(decision.at)}
              </span>
              <span style={{ display: "block", color: "var(--fg-2)", fontSize: "var(--text-sm)" }}>
                {decision.reason}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
