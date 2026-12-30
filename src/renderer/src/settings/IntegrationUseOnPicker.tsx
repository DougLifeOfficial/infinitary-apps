import * as m from "@shared/i18n/messages.generated";
import { type IntegrationsView, type IntegrationView, PICKER_STALE } from "@shared/integrations";
import { useState } from "react";
import { UseOnPanel, type UseOnProject } from "../accounts/UseOnPanel";
import { InfoMark } from "./InfoMark";
import { baseOf, limitStartsOn, mustChoose, pickerPatch } from "./taskLimitDraft";

/**
 * A connection's Use on picker with its "Only tasks given it" box inside it,
 * before Save and Cancel. It reads the row once as it opens, whichever
 * surface opened it, and Save sends only what the person decided: a setting
 * that changed meanwhile is refused, never written over.
 */
export function IntegrationUseOnPicker({
  integration,
  projects,
  onSaved,
  onClose,
}: {
  integration: IntegrationView;
  projects: readonly UseOnProject[];
  onSaved: (view: IntegrationsView) => void;
  onClose: () => void;
}) {
  const [base] = useState(() => baseOf(integration));
  const [limit, setLimit] = useState(() => limitStartsOn(integration));
  const [limitTouched, setLimitTouched] = useState(false);
  const wait = mustChoose(base, {
    projects: null,
    useOnChosen: true,
    limit,
    limitTouched,
  });
  return (
    <UseOnPanel
      account={integration.name}
      useOn={base.useOn}
      unread={base.useOnUnread}
      blocked={wait === "limit" ? m.settingsIntegrationsTasksGivenChoose() : undefined}
      offer={{
        projects,
        // The write's own refusal rejects, so the picker stays open with its words.
        // Both settings save in one write, so Cancel leaves both as they were.
        onSave: async (picked, useOnChosen) => {
          const sent = pickerPatch(base, integration, {
            projects: picked,
            useOnChosen,
            limit,
            limitTouched,
          });
          if ("stale" in sent) throw new Error(m.settingsIntegrationsPickerStale());
          if (Object.keys(sent.patch).length === 0) return;
          // The home compares this with what it holds before it writes, so a change this window has not heard of is never overwritten.
          const opened = {
            ref: base.ref ?? "",
            ...(base.useOn ? { useOn: [...base.useOn] } : {}),
            ...(base.useOnUnread ? { useOnUnread: true as const } : {}),
            ...(base.tasksGiven ? { tasksGiven: base.tasksGiven } : {}),
          };
          try {
            onSaved(
              await window.infinitary.integrations.configure(integration.id, {
                ...sent.patch,
                ...(base.ref ? { opened } : {}),
              }),
            );
          } catch (error) {
            // The home refused a save made against settings that changed meanwhile.
            if (String(error).includes(PICKER_STALE))
              throw new Error(m.settingsIntegrationsPickerStale());
            throw error;
          }
        },
      }}
      onClose={onClose}
    >
      {integration.takesTasksGiven && (
        <>
          <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 10 }}>
            <label
              data-tasks-given={integration.id}
              style={{ display: "flex", gap: 8, alignItems: "center" }}
            >
              <input
                type="checkbox"
                checked={limit}
                onChange={(event) => {
                  setLimit(event.currentTarget.checked);
                  setLimitTouched(true);
                }}
              />
              {m.settingsIntegrationsTasksGiven()}
            </label>
            <InfoMark words={m.settingsIntegrationsTasksGivenHint()} />
          </div>
          {base.tasksGiven === "unread" && (
            <p data-tasks-given-unread={integration.id} role="status" style={{ margin: "6px 0 0" }}>
              {m.settingsIntegrationsTasksGivenUnread()}
            </p>
          )}
        </>
      )}
    </UseOnPanel>
  );
}
