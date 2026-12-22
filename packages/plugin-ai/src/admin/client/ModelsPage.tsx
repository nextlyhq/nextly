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
  toastMutationResult,
  usePluginRoute,
  writePluginRoute,
} from "@nextlyhq/plugin-sdk/admin";
import type { AIKeyTestCheck, AIModelRole } from "nextly/ai-contract";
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
import { KeyDialog, RemoveKeyDialog } from "./KeyDialogs";
import { KeyLineParts, Panel, Refusal, Section } from "./parts";
import { ProviderRow } from "./ProviderRow";
import { RoleDialog, type RolePick } from "./RoleDialog";
import { RoleRow } from "./RoleRow";
import { StatusCard, type FinishedTest, type StatusFacts } from "./StatusCard";
import { providerName, ROLE_WORDS } from "./words";

/** The page's intro, as the AI settings' wording has it. */
const INTRO =
  "The AI that runs on this site, with your own key. Content goes only to the providers you add; Nextly receives nothing.";

/** What a refused write says, from the admin's parsed error. */
function refusalOf(error: unknown): string {
  return apiErrorMessage(error, "It couldn’t be saved. Try again.");
}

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

export function AIModelsPage(): JSX.Element {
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
  const savers = [
    ...new Set(
      (status?.providers ?? []).flatMap(provider =>
        provider.key.saved?.setBy ? [provider.key.saved.setBy] : []
      )
    ),
  ];
  const people = usePluginRoute<PeopleView>({
    plugin: AI_PACKAGE,
    path: `${AI_ROUTES.people}?ids=${savers.map(encodeURIComponent).join(",")}`,
    enabled: savers.length > 0,
  });

  const [test, setTest] = useState<FinishedTest | null>(null);
  const [keyFor, setKeyFor] = useState<SettingsProvider | null>(null);
  const [removeFor, setRemoveFor] = useState<SettingsProvider | null>(null);
  // The role whose dialog is open, held as the dialog's subject.
  const [roleFor, setRoleFor] = useState<{ readonly role: AIModelRole } | null>(
    null
  );
  const [adding, setAdding] = useState(false);
  // Where focus goes back to once a dialog closes.
  const opener = useRef<HTMLElement | null>(null);
  const remember = () => {
    opener.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
  };
  const restore = () => {
    const target = opener.current;
    opener.current = null;
    // After the dialog's own focus return, in case the list re-rendered.
    requestAnimationFrame(() => target?.isConnected && target.focus());
  };

  const nameOf = (id: string): string => {
    const provider = status?.providers.find(each => each.id === id);
    return provider === undefined ? id : providerName(id, provider.kind);
  };

  const runTest = async (): Promise<readonly AIKeyTestCheck[] | null> => {
    try {
      const answer = await writePluginRoute<KeyTestAnswer>({
        plugin: AI_PACKAGE,
        path: AI_ROUTES.test,
        method: "POST",
      });
      return answer?.report.checks ?? [];
    } catch (error) {
      toastMutationResult(refusalOf(error), undefined);
      return null;
    }
  };

  const saveKey = async (
    provider: SettingsProvider,
    key: string
  ): Promise<string | null> => {
    try {
      await writePluginRoute({
        plugin: AI_PACKAGE,
        path: AI_ROUTES.key(provider.id),
        method: "PUT",
        body: { key },
      });
      // A changed key makes the last test's result stale.
      setTest(null);
      settings.refetch();
      toastMutationResult(
        `${nameOf(provider.id)}’s key saved. Saved encrypted and recorded in the activity log. Press Test my key to check it.`,
        undefined
      );
      return null;
    } catch (error) {
      return refusalOf(error);
    }
  };

  const removeKey = async (
    provider: Pick<SettingsProvider, "id">
  ): Promise<string | null> => {
    try {
      await writePluginRoute({
        plugin: AI_PACKAGE,
        path: AI_ROUTES.key(provider.id),
        method: "DELETE",
      });
      setTest(null);
      settings.refetch();
      toastMutationResult(
        `${nameOf(provider.id)}’s saved key removed. Recorded in the activity log.`,
        undefined
      );
      return null;
    } catch (error) {
      return refusalOf(error);
    }
  };

  const saveRole = async (
    role: AIModelRole,
    pick: RolePick
  ): Promise<string | null> => {
    try {
      await writePluginRoute({
        plugin: AI_PACKAGE,
        path: AI_ROUTES.role(role),
        method: "PUT",
        body: pick,
      });
      setTest(null);
      settings.refetch();
      toastMutationResult(
        `${ROLE_WORDS[role].name} now uses ${pick.model}. Recorded in the activity log.`,
        undefined
      );
      return null;
    } catch (error) {
      return refusalOf(error);
    }
  };

  const choices = (role: AIModelRole) =>
    (status?.providers ?? []).map(provider => ({
      id: provider.id,
      name: providerName(provider.id, provider.kind),
      models:
        view.data?.providers.find(each => each.id === provider.id)?.candidates[
          role
        ] ?? [],
    }));

  return (
    <PageFrame type="form">
      <PageHeader title="AI models" description={INTRO} />
      <div className="grid gap-8">
        {settings.error ? (
          <ReadFailure error={settings.error} retry={settings.refetch} />
        ) : status === null ? (
          <p role="status" className="text-sm text-muted-foreground">
            Loading the AI settings…
          </p>
        ) : (
          <>
            <StatusCard
              facts={factsOf(status)}
              nameOf={nameOf}
              runTest={runTest}
              test={test}
              onTested={setTest}
              onEnterKeyAgain={id => {
                const provider = status.providers.find(each => each.id === id);
                if (provider) {
                  remember();
                  setKeyFor(provider);
                }
              }}
            />
            <Section id="ai-providers" title="Providers and keys">
              {view.error ? (
                <ReadFailure error={view.error} retry={view.refetch} />
              ) : null}
              <Panel>
                <ul className="divide-y divide-border">
                  {status.providers.map(provider => (
                    <ProviderRow
                      key={provider.id}
                      provider={provider}
                      view={view.data?.providers.find(
                        each => each.id === provider.id
                      )}
                      usedBy={rolesUsing(status, provider.id)}
                      savedBy={
                        provider.key.saved?.setBy
                          ? (people.data?.people[provider.key.saved.setBy] ??
                            null)
                          : null
                      }
                      onEnterKey={one => {
                        remember();
                        setKeyFor(one);
                      }}
                      onRemoveKey={one => {
                        remember();
                        setRemoveFor(one);
                      }}
                    />
                  ))}
                </ul>
                {status.unusedKeys.length === 0 ? null : (
                  <ul className="grid gap-2 border-t border-border p-4">
                    {status.unusedKeys.map(unused => (
                      <li
                        key={unused.provider}
                        className="flex flex-col gap-2 text-sm text-muted-foreground sm:flex-row sm:items-center sm:justify-between"
                      >
                        <span>
                          A key saved for {unused.provider}{" "}
                          <KeyLineParts
                            parts={[{ lastFour: unused.lastFour }]}
                          />{" "}
                          isn’t used: {unused.provider} isn’t in
                          nextly.config.ts.
                        </span>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          aria-label={`Remove the key saved for ${unused.provider}`}
                          onClick={() => {
                            void removeKey({ id: unused.provider });
                          }}
                        >
                          Remove saved key
                        </Button>
                      </li>
                    ))}
                  </ul>
                )}
                <div className="flex flex-col gap-2 border-t border-border p-4 sm:flex-row sm:items-center">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      remember();
                      setAdding(true);
                    }}
                  >
                    Add provider
                  </Button>
                  <p className="text-sm text-muted-foreground">
                    Providers are added in nextly.config.ts. This shows how.
                  </p>
                </div>
              </Panel>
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
                      onChange={one => {
                        remember();
                        setRoleFor({ role: one });
                      }}
                    />
                  ))}
                </ul>
              </Panel>
            </Section>
            {keyFor === null ? null : (
              <KeyDialog
                open
                name={nameOf(keyFor.id)}
                askAgain={keyFor.key.askAgain}
                replacing={keyFor.key.saved !== null}
                variable={keyFor.key.variable}
                secretPresent={view.data?.secretPresent ?? true}
                onSave={key => saveKey(keyFor, key)}
                onClose={() => {
                  setKeyFor(null);
                  restore();
                }}
              />
            )}
            {removeFor === null ? null : (
              <RemoveKeyDialog
                open
                name={nameOf(removeFor.id)}
                variable={removeFor.key.variable}
                serverHasKey={
                  removeFor.key.serverKeyWins ||
                  removeFor.key.source === "environment"
                }
                onRemove={() => removeKey(removeFor)}
                onClose={() => {
                  setRemoveFor(null);
                  restore();
                }}
              />
            )}
            {roleFor === null ? null : (
              <RoleDialog
                open
                role={roleFor.role}
                current={status.roles[roleFor.role]}
                providers={choices(roleFor.role)}
                onSave={pick => saveRole(roleFor.role, pick)}
                onClose={() => {
                  setRoleFor(null);
                  restore();
                }}
              />
            )}
            <AddProviderGuide
              open={adding}
              kinds={view.data?.kinds ?? []}
              storedKeys={status.storedKeys}
              secretPresent={view.data?.secretPresent ?? true}
              onClose={() => {
                setAdding(false);
                restore();
              }}
            />
          </>
        )}
      </div>
    </PageFrame>
  );
}
