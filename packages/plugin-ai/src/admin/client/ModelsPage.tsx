"use client";

/**
 * Settings › AI › Models: whether AI works and Test my key, the configured
 * providers and their keys, and the model for each role.
 *
 * Every read and write goes to the route that owns its part; the page keeps
 * no copy of a key, and a save's answer is followed by a fresh read of the
 * settings, which answer each key's source and last four characters alone.
 *
 * @module admin/client/ModelsPage
 */
import {
  apiErrorMessage,
  Button,
  PageFrame,
  PageHeader,
  usePluginRoute,
  writePluginRoute,
} from "@nextlyhq/plugin-sdk/admin";
import type { AIModelRole } from "nextly/ai-contract";
import { useRef, useState, type JSX } from "react";

import {
  AI_PACKAGE,
  AI_ROUTES,
  ROLE_ORDER,
  type KeyTestAnswer,
  type ModelsView,
  type PeopleView,
  type SettingsProvider,
  type SettingsStatus,
} from "../contract";

import { AddProviderGuide } from "./AddProviderGuide";
import { useDraftOpen } from "./fresh-draft";
import { KeyDialog, RemoveKeyDialog } from "./KeyDialogs";
import { KeyLineParts, Panel, Refusal, Section } from "./parts";
import { ProviderRow } from "./ProviderRow";
import { RoleDialog, type RolePick } from "./RoleDialog";
import { RoleRow } from "./RoleRow";
import {
  StatusCard,
  type FinishedTest,
  type KeyTestOutcome,
  type StatusFacts,
} from "./StatusCard";
import { providerName, ROLE_WORDS } from "./words";
import { refusalOf, sendWrite } from "./writes";

/** The page's intro, as the AI settings' wording has it. */
const INTRO =
  "The AI that runs on this site, with your own key. Content goes only to the providers you add; Nextly receives nothing.";

/** The dialog open on the page, if any. */
type OpenDialog =
  | { readonly kind: "key"; readonly provider: SettingsProvider }
  | { readonly kind: "remove"; readonly provider: SettingsProvider }
  | { readonly kind: "role"; readonly role: AIModelRole }
  | { readonly kind: "add" }
  | null;

/** The roles whose model or fallback is on `provider`, by name. */
function rolesUsing(status: SettingsStatus, provider: string): string[] {
  return ROLE_ORDER.filter(role => {
    const model = status.roles[role];
    return (
      model !== null &&
      (model.provider === provider || model.fallback?.provider === provider)
    );
  }).map(role => ROLE_WORDS[role].name);
}

/** The status's facts, from the settings. */
function factsOf(status: SettingsStatus): StatusFacts {
  const waiting = status.providers.find(
    provider => provider.key.source === "none" && provider.key.variable !== null
  );
  const unreadable = status.providers.find(provider => provider.key.askAgain);
  return {
    providers: status.providers.length,
    rolesWithModel: ROLE_ORDER.filter(role => status.roles[role] !== null)
      .length,
    waitingFor: waiting?.key.variable ?? null,
    unreadable:
      unreadable === undefined
        ? null
        : providerName(unreadable.id, unreadable.kind),
  };
}

/** The people who saved the keys shown, once each. */
function keySavers(status: SettingsStatus | null): string[] {
  const ids = (status?.providers ?? []).flatMap(provider =>
    provider.key.saved?.setBy ? [provider.key.saved.setBy] : []
  );
  return [...new Set(ids)];
}

/** A part that couldn't be read, with a way to ask again. */
function ReadFailure({
  error,
  retry,
}: {
  error: Error;
  retry: () => void;
}): JSX.Element {
  return (
    <div className="grid justify-items-start gap-2">
      <Refusal>{apiErrorMessage(error, "This couldn’t be read.")}</Refusal>
      <Button type="button" variant="outline" size="sm" onClick={retry}>
        Try again
      </Button>
    </div>
  );
}

/** Focus goes back to what opened a dialog once it closes. */
function useFocusReturn(): { remember: () => void; restore: () => void } {
  const opener = useRef<HTMLElement | null>(null);
  return {
    remember: () => {
      opener.current =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
    },
    restore: () => {
      const target = opener.current;
      opener.current = null;
      // After the dialog's own focus return, in case the list re-rendered.
      requestAnimationFrame(() => {
        if (target?.isConnected) target.focus();
      });
    },
  };
}

/** Keys saved for providers the config no longer names, each with its removal. */
/** Why removing an unused key was refused, for the row it belongs to. */
interface UnusedRefusal {
  readonly provider: string;
  readonly text: string;
}

function UnusedKeys({
  status,
  refused,
  onRemove,
}: {
  status: SettingsStatus;
  refused: UnusedRefusal | null;
  onRemove: (provider: string) => void;
}): JSX.Element | null {
  if (status.unusedKeys.length === 0) return null;
  return (
    <ul className="grid gap-2 border-t border-border p-4">
      {status.unusedKeys.map(unused => (
        <li
          key={unused.provider}
          className="flex flex-col gap-2 text-sm text-muted-foreground sm:flex-row sm:flex-wrap sm:items-center sm:justify-between"
        >
          <span>
            A key saved for {unused.provider}{" "}
            <KeyLineParts parts={[{ lastFour: unused.lastFour }]} /> isn’t used:{" "}
            {unused.provider} isn’t in nextly.config.ts.
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label={`Remove saved key for ${unused.provider}`}
            onClick={() => onRemove(unused.provider)}
          >
            Remove saved key
          </Button>
          {refused?.provider === unused.provider ? (
            <div className="sm:basis-full">
              <Refusal>{refused.text}</Refusal>
            </div>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

/** "Providers and keys": each provider, the unused keys, and the Add provider guide's button. */
function ProvidersSection({
  status,
  view,
  people,
  open,
  unusedRefused,
  onRemoveUnused,
}: {
  status: SettingsStatus;
  view: ModelsView | undefined;
  people: Readonly<Record<string, string | null>>;
  open: (dialog: OpenDialog) => void;
  unusedRefused: UnusedRefusal | null;
  onRemoveUnused: (provider: string) => void;
}): JSX.Element {
  return (
    <Panel>
      <ul className="divide-y divide-border">
        {status.providers.map(provider => (
          <ProviderRow
            key={provider.id}
            provider={provider}
            view={view?.providers.find(each => each.id === provider.id)}
            usedBy={rolesUsing(status, provider.id)}
            savedBy={people[provider.key.saved?.setBy ?? ""] ?? null}
            onEnterKey={one => open({ kind: "key", provider: one })}
            onRemoveKey={one => open({ kind: "remove", provider: one })}
          />
        ))}
      </ul>
      <UnusedKeys
        status={status}
        refused={unusedRefused}
        onRemove={onRemoveUnused}
      />
      <div className="flex flex-col gap-2 border-t border-border p-4 sm:flex-row sm:items-center">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => open({ kind: "add" })}
        >
          Add provider
        </Button>
        <p className="text-sm text-muted-foreground">
          Providers are added in nextly.config.ts. This shows how.
        </p>
      </div>
    </Panel>
  );
}

/**
 * Removing a key saved for a provider the config no longer names. No dialog
 * asks for it, so a refusal is kept for its row to show rather than lost.
 */
function useUnusedKeyRemoval(
  removeKey: (provider: string) => Promise<string | null>
) {
  const [refused, setRefused] = useState<UnusedRefusal | null>(null);
  const remove = async (provider: string) => {
    setRefused(null);
    const text = await removeKey(provider);
    if (text !== null) setRefused({ provider, text });
  };
  return { refused, remove };
}

/** The page's writes, each to the route that owns its part. */
function useModelsWrites(
  refetch: () => void,
  clearTest: () => void,
  nameOf: (provider: string) => string
) {
  // Each save that changes a key or role is a new revision of the settings;
  // a test that began before it tested settings that are gone.
  const revision = useRef(0);
  const after = () => {
    // A changed key or role makes the last test's result stale.
    revision.current += 1;
    clearTest();
    refetch();
  };
  return {
    runTest: async (): Promise<KeyTestOutcome> => {
      const began = revision.current;
      try {
        const answer = await writePluginRoute<KeyTestAnswer>({
          plugin: AI_PACKAGE,
          path: AI_ROUTES.test,
          method: "POST",
        });
        // A passed check marks its model tested on the server: read the
        // settings again so its role loses Untested. Not `after`, which would
        // clear the report this test just made.
        refetch();
        return {
          checks: answer?.report.checks ?? [],
          stillCurrent: () => revision.current === began,
        };
      } catch (error) {
        return { refused: refusalOf(error) };
      }
    },
    saveKey: (provider: string, key: string) =>
      sendWrite(
        {
          plugin: AI_PACKAGE,
          path: AI_ROUTES.key(provider),
          method: "PUT",
          body: { key },
        },
        `${nameOf(provider)}’s key saved. Saved encrypted and recorded in the activity log. Press Test my key to check it.`,
        after
      ),
    removeKey: (provider: string) =>
      sendWrite(
        { plugin: AI_PACKAGE, path: AI_ROUTES.key(provider), method: "DELETE" },
        `${nameOf(provider)}’s saved key removed. Recorded in the activity log.`,
        after
      ),
    saveRole: (role: AIModelRole, pick: RolePick) =>
      sendWrite(
        {
          plugin: AI_PACKAGE,
          path: AI_ROUTES.role(role),
          method: "PUT",
          body: pick,
        },
        `${ROLE_WORDS[role].name} now uses ${pick.model}. Recorded in the activity log.`,
        after
      ),
  };
}

/** The dialog open on the page, drawn from what the page read. */
/** What every dialog of the page is handed. */
interface DialogParts {
  status: SettingsStatus;
  view: ModelsView | undefined;
  writes: ReturnType<typeof useModelsWrites>;
  nameOf: (provider: string) => string;
  close: () => void;
}

/** The key dialog for one provider. */
function KeyDialogFor({
  provider,
  view,
  writes,
  nameOf,
  close,
}: DialogParts & { provider: SettingsProvider }): JSX.Element {
  return (
    <KeyDialog
      name={nameOf(provider.id)}
      askAgain={provider.key.askAgain}
      replacing={provider.key.saved !== null}
      variable={provider.key.variable}
      secretPresent={view?.secretPresent ?? true}
      onSave={key => writes.saveKey(provider.id, key)}
      onClose={close}
    />
  );
}

/** The dialog that removes one provider's saved key. */
function RemoveKeyDialogFor({
  provider,
  writes,
  nameOf,
  close,
}: DialogParts & { provider: SettingsProvider }): JSX.Element {
  return (
    <RemoveKeyDialog
      name={nameOf(provider.id)}
      variable={provider.key.variable}
      serverHasKey={
        provider.key.serverKeyWins || provider.key.source === "environment"
      }
      onRemove={() => writes.removeKey(provider.id)}
      onClose={close}
    />
  );
}

/** The dialog that chooses one role's model, from each provider's candidates for it. */
function RoleDialogFor({
  role,
  status,
  view,
  writes,
  close,
}: DialogParts & { role: AIModelRole }): JSX.Element {
  return (
    <RoleDialog
      role={role}
      current={status.roles[role]}
      providers={status.providers.map(provider => ({
        id: provider.id,
        name: providerName(provider.id, provider.kind),
        models:
          view?.providers.find(each => each.id === provider.id)?.candidates[
            role
          ] ?? [],
      }))}
      onSave={pick => writes.saveRole(role, pick)}
      onClose={close}
    />
  );
}

/** The Add provider guide, with the kinds and key rules the page read. */
function AddGuideFor({ status, view, close }: DialogParts): JSX.Element {
  return (
    <AddProviderGuide
      open
      kinds={view?.kinds ?? []}
      storedKeys={status.storedKeys}
      secretPresent={view?.secretPresent ?? true}
      onClose={close}
    />
  );
}

/**
 * A role's draft: it starts from the mapping in hand and keeps what is
 * chosen, so it opens only once the settings are freshly read (during the
 * read after a save, the mapping in hand is the old one), then stays open.
 */
function RoleDraft({
  dialog,
  settingsFresh,
  ...parts
}: DialogParts & {
  dialog: Extract<OpenDialog, { kind: "role" }>;
  settingsFresh: boolean;
}): JSX.Element | null {
  const open = useDraftOpen(dialog, settingsFresh);
  return open ? <RoleDialogFor role={dialog.role} {...parts} /> : null;
}

/** The page's open dialog, if any. */
function ModelsDialogs({
  dialog,
  settingsFresh,
  ...parts
}: DialogParts & {
  dialog: OpenDialog;
  /** Whether the settings in hand are a finished, successful read. */
  settingsFresh: boolean;
}): JSX.Element | null {
  if (dialog === null) return null;
  switch (dialog.kind) {
    case "key":
      return <KeyDialogFor provider={dialog.provider} {...parts} />;
    case "remove":
      return <RemoveKeyDialogFor provider={dialog.provider} {...parts} />;
    case "role":
      return (
        <RoleDraft dialog={dialog} settingsFresh={settingsFresh} {...parts} />
      );
    case "add":
      return <AddGuideFor {...parts} />;
  }
}

/** Before the first settings arrive: being read, or why they couldn't be. */
function FirstRead({
  error,
  retry,
}: {
  error: Error | null;
  retry: () => void;
}): JSX.Element {
  if (error) return <ReadFailure error={error} retry={retry} />;
  return (
    <p role="status" className="text-sm text-muted-foreground">
      Loading the AI settings…
    </p>
  );
}

/** A provider's name as the pages show it, or its id where the config doesn't name it. */
function providerNameIn(status: SettingsStatus | null, id: string): string {
  const provider = status?.providers.find(each => each.id === id);
  return provider === undefined ? id : providerName(id, provider.kind);
}

/** The key dialog for a configured provider, or none for an id the config doesn't name. */
function keyDialogFor(status: SettingsStatus, id: string): OpenDialog {
  const provider = status.providers.find(each => each.id === id);
  return provider === undefined ? null : { kind: "key", provider };
}

/** The page's reads: the settings, the providers' view, and who saved each key. */
function useModelsReads() {
  const settings = usePluginRoute<SettingsStatus>({
    plugin: AI_PACKAGE,
    path: AI_ROUTES.settings,
    staleTime: 0,
  });
  const view = usePluginRoute<ModelsView>({
    plugin: AI_PACKAGE,
    path: AI_ROUTES.modelsView,
    staleTime: 0,
  });
  const status = settings.data ?? null;
  const savers = keySavers(status);
  const people = usePluginRoute<PeopleView>({
    plugin: AI_PACKAGE,
    path: `${AI_ROUTES.people}?ids=${savers.map(encodeURIComponent).join(",")}`,
    enabled: savers.length > 0,
  });
  return { settings, view, status, people };
}

export function AIModelsPage(): JSX.Element {
  const { settings, view, status, people } = useModelsReads();
  const [test, setTest] = useState<FinishedTest | null>(null);
  const [dialog, setDialog] = useState<OpenDialog>(null);
  const focus = useFocusReturn();
  const nameOf = (id: string): string => providerNameIn(status, id);
  const writes = useModelsWrites(settings.refetch, () => setTest(null), nameOf);
  const unused = useUnusedKeyRemoval(writes.removeKey);
  const open = (next: OpenDialog) => {
    focus.remember();
    setDialog(next);
  };
  const close = () => {
    setDialog(null);
    focus.restore();
  };

  return (
    <PageFrame type="form">
      <PageHeader title="AI models" description={INTRO} />
      <div className="grid gap-8">
        {status === null ? (
          <FirstRead error={settings.error} retry={settings.refetch} />
        ) : (
          <>
            {/* A later read that failed: said above the page, which stays,
                open dialogs and their drafts with it. */}
            {settings.error ? (
              <ReadFailure error={settings.error} retry={settings.refetch} />
            ) : null}
            <StatusCard
              facts={factsOf(status)}
              nameOf={nameOf}
              runTest={writes.runTest}
              test={test}
              onTested={setTest}
              onEnterKeyAgain={id => open(keyDialogFor(status, id))}
            />
            <Section id="ai-providers" title="Providers and keys">
              {view.error ? (
                <ReadFailure error={view.error} retry={view.refetch} />
              ) : null}
              <ProvidersSection
                status={status}
                view={view.data}
                people={people.data?.people ?? {}}
                open={open}
                unusedRefused={unused.refused}
                onRemoveUnused={provider => void unused.remove(provider)}
              />
            </Section>
            <Section id="ai-roles" title="Models for each role">
              <Panel>
                <ul className="divide-y divide-border">
                  {ROLE_ORDER.map(role => (
                    <RoleRow
                      key={role}
                      role={role}
                      model={status.roles[role]}
                      nameOf={nameOf}
                      canChoose={status.providers.length > 0}
                      onChange={one => open({ kind: "role", role: one })}
                    />
                  ))}
                </ul>
              </Panel>
            </Section>
            <ModelsDialogs
              dialog={dialog}
              settingsFresh={!settings.fetching && settings.error === null}
              status={status}
              view={view.data}
              writes={writes}
              nameOf={nameOf}
              close={close}
            />
          </>
        )}
      </div>
    </PageFrame>
  );
}
