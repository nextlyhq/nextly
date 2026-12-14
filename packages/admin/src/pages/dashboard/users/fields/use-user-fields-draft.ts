/**
 * The user fields page's draft and its one save: the fields as the person
 * has arranged them, kept against the saved fields as those change, checked
 * before anything is sent, deletes confirmed, and each change's outcome
 * reported.
 *
 * @module pages/dashboard/users/fields/use-user-fields-draft
 */
import { useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";

import { problemsIn } from "@admin/components/features/settings/UserFieldForm";
import { toast } from "@admin/components/ui/toaster";
import { userFieldKeys } from "@admin/hooks/queries/useUserFields";
import {
  createField,
  deleteField,
  reorderFields,
  updateField,
  type UserFieldDefinitionRecord,
} from "@admin/services/userFieldsApi";

import {
  changesOf,
  draftFromSaved,
  rebaseDraft,
  saveChanges,
  type UserFieldsChange,
  type UserFieldsDraft,
  type UserFieldsOutcome,
} from "./user-fields-draft";

/** The routes the one save sends its changes through. */
const ROUTES_OF_THE_SAVE = {
  createField,
  updateField,
  deleteField,
  reorderFields,
};

/** What blocked a save: a field whose values the server would refuse. */
export interface Refused {
  key: string;
  label: string;
  problems: string[];
}

/**
 * The first new or edited field the server would refuse, with what is wrong,
 * or null when every one would be accepted.
 */
function firstRefused(
  draft: UserFieldsDraft,
  changes: readonly UserFieldsChange[]
): Refused | null {
  for (const item of changes) {
    if (item.kind !== "create" && item.kind !== "update") continue;
    const field = draft.find(entry =>
      item.kind === "create" ? entry.key === item.key : entry.id === item.id
    );
    if (!field) continue;
    const mode = item.kind === "create" ? "create" : "edit";
    const { problems } = problemsIn(mode, field.values);
    if (problems.length > 0) {
      return { key: field.key, label: item.label, problems };
    }
  }
  return null;
}

/** Whether any change that changes the database's schema was made. */
const changedSchema = (outcomes: readonly UserFieldsOutcome[]) =>
  outcomes.some(
    outcome =>
      outcome.ok &&
      (outcome.change.kind === "create" || outcome.change.kind === "delete")
  );

function sayHowItWent(outcomes: readonly UserFieldsOutcome[]): void {
  const failed = outcomes.filter(outcome => !outcome.ok).length;
  if (failed === 0) {
    toast.success(
      outcomes.length === 1
        ? "1 change saved"
        : `${outcomes.length} changes saved`
    );
  } else {
    toast.error(`${failed} of ${outcomes.length} changes could not be saved`);
  }
}

/**
 * The draft, kept against the saved fields as they change: taken up whole
 * while nothing is pending, or right after a save that did everything
 * (`retakeNext`); otherwise rebased onto them, naming any field that vanished.
 */
function useDraftAgainst(saved: readonly UserFieldDefinitionRecord[]) {
  const [draft, setDraft] = useState<UserFieldsDraft>(() =>
    draftFromSaved(saved)
  );
  const [baseline, setBaseline] = useState(saved);
  const [retake, setRetake] = useState(false);
  const [vanished, setVanished] = useState<string[]>([]);
  if (saved !== baseline) {
    const takeWhole = retake || changesOf(draft, baseline).length === 0;
    const rebased = takeWhole ? null : rebaseDraft(draft, baseline, saved);
    setDraft(rebased ? rebased.draft : draftFromSaved(saved));
    if (rebased && rebased.vanished.length > 0) setVanished(rebased.vanished);
    setBaseline(saved);
    setRetake(false);
  }
  return {
    draft,
    setDraft,
    baseline,
    retakeNext: setRetake,
    vanished,
    clearVanished: () => setVanished([]),
  };
}

export function useUserFieldsDraft(
  saved: readonly UserFieldDefinitionRecord[],
  selection: {
    selected: string | null;
    select: (key: string | null) => void;
  }
) {
  const queryClient = useQueryClient();
  const { draft, setDraft, baseline, retakeNext, vanished, clearVanished } =
    useDraftAgainst(saved);

  const changes = useMemo(() => changesOf(draft, baseline), [draft, baseline]);
  const deletes = changes.filter(item => item.kind === "delete");
  const [saving, setSaving] = useState(false);
  const [refused, setRefused] = useState<Refused | null>(null);
  const [failures, setFailures] = useState<UserFieldsOutcome[]>([]);
  const [schemaChanged, setSchemaChanged] = useState(false);
  const [confirmingDeletes, setConfirmingDeletes] = useState(false);

  const change = (next: UserFieldsDraft) => {
    setDraft(next);
    setRefused(null);
  };

  const send = async () => {
    setConfirmingDeletes(false);
    setSaving(true);
    // Where the open field stands, so its drawer follows it to the new key a
    // field gets when it is created.
    const openAt = draft.findIndex(field => field.key === selection.selected);
    const result = await saveChanges(draft, changes, ROUTES_OF_THE_SAVE);
    setDraft(result.draft);
    if (openAt !== -1) selection.select(result.draft[openAt].key);
    const failed = result.outcomes.filter(outcome => !outcome.ok);
    setFailures(failed);
    if (changedSchema(result.outcomes)) setSchemaChanged(true);
    // Everything done: the saved fields the refresh brings become the draft.
    // Anything failed stays pending against them. Asked of that one refresh
    // only, so a later one never replaces edits made after this save.
    retakeNext(failed.length === 0);
    await queryClient.invalidateQueries({ queryKey: userFieldKeys.all() });
    retakeNext(false);
    setSaving(false);
    sayHowItWent(result.outcomes);
  };

  const save = () => {
    // Checked as the server checks them, before anything is sent: a field it
    // would refuse is opened, with what is wrong, and nothing is saved.
    const blocked = firstRefused(draft, changes);
    if (blocked) {
      setRefused(blocked);
      selection.select(blocked.key);
      return;
    }
    // Deleting a field removes its values on every account: asked first.
    if (deletes.length > 0) {
      setConfirmingDeletes(true);
      return;
    }
    void send();
  };

  const discard = () => {
    change(draftFromSaved(baseline));
    setFailures([]);
    selection.select(null);
  };

  return {
    draft,
    changes,
    deletes,
    saving,
    refused,
    failures,
    vanished,
    schemaChanged,
    confirmingDeletes,
    change,
    save,
    send,
    discard,
    cancelDeletes: () => setConfirmingDeletes(false),
    dismissVanished: clearVanished,
    dismissSchemaChanged: () => setSchemaChanged(false),
  };
}
