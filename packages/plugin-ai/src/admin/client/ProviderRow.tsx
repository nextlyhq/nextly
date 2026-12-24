"use client";

/**
 * One configured provider in "Providers and keys": its name, the address an
 * OpenAI-compatible service is called at, where its key comes from (never
 * the key), which roles use it, each warning that applies, and what can be
 * done with a key saved here.
 *
 * @module admin/client/ProviderRow
 */
import { Button } from "@nextlyhq/plugin-sdk/admin";
import type { JSX } from "react";

import type { ProviderKeyView } from "../../keys/store";
import type { ModelsViewProvider, SettingsProvider } from "../contract";

import { KeyLineParts, WarningLine } from "./parts";
import { keyLine, providerName, warningWords } from "./words";

export interface ProviderRowProps {
  provider: SettingsProvider;
  /** The view route's line for it; absent while that read is out. */
  view: ModelsViewProvider | undefined;
  /** The roles whose model, or fallback, is on this provider, by name. */
  usedBy: readonly string[];
  /** Who saved its key here, by name, where known. */
  savedBy: string | null;
  /** Open the key dialog for it. */
  onEnterKey: (provider: SettingsProvider) => void;
  /** Ask to remove the key saved for it. */
  onRemoveKey: (provider: SettingsProvider) => void;
}

/**
 * The button that saves a key here, by what it does, or null where none is
 * offered: saving is turned off in the config, or the server gives a key
 * that would win over it. A key saved before saving was turned off can
 * still be removed.
 */
function enterKeyButton(
  key: ProviderKeyView,
  name: string
): { text: string; label: string } | null {
  const hasSaved = key.saved !== null;
  if (!key.savingAllowed) return null;
  if (key.source === "environment" && !hasSaved) return null;
  if (key.askAgain) {
    return { text: "Enter key", label: `Enter key for ${name} again` };
  }
  return hasSaved
    ? { text: "Replace key", label: `Replace key for ${name}` }
    : { text: "Save key here", label: `Save key here for ${name}` };
}

/** The lines about a key beside its source: the server's wins, or saving is off. */
function KeyNotes({ keyView }: { keyView: ProviderKeyView }): JSX.Element {
  return (
    <>
      {keyView.serverKeyWins ? (
        <p className="text-sm text-muted-foreground">
          The server’s key is used.
        </p>
      ) : null}
      {keyView.saved !== null && !keyView.savingAllowed ? (
        <p className="text-sm text-muted-foreground">
          The key saved here isn’t used: saving keys is turned off in{" "}
          <code className="font-mono text-xs">nextly.config.ts</code>.
        </p>
      ) : null}
    </>
  );
}

/** What can be done with the provider's key here. */
function KeyActions({
  provider,
  name,
  onEnterKey,
  onRemoveKey,
}: {
  provider: SettingsProvider;
  name: string;
  onEnterKey: (provider: SettingsProvider) => void;
  onRemoveKey: (provider: SettingsProvider) => void;
}): JSX.Element {
  const enter = enterKeyButton(provider.key, name);
  return (
    <div className="flex shrink-0 flex-wrap gap-2">
      {enter === null ? null : (
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label={enter.label}
          onClick={() => onEnterKey(provider)}
        >
          {enter.text}
        </Button>
      )}
      {provider.key.saved === null ? null : (
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label={`Remove saved key for ${name}`}
          onClick={() => onRemoveKey(provider)}
        >
          Remove saved key
        </Button>
      )}
    </div>
  );
}

export function ProviderRow({
  provider,
  view,
  usedBy,
  savedBy,
  onEnterKey,
  onRemoveKey,
}: ProviderRowProps): JSX.Element {
  const name = providerName(provider.id, provider.kind);
  const line = keyLine(provider.key, savedBy);
  return (
    <li className="flex flex-col gap-3 p-4 sm:flex-row sm:items-start sm:justify-between">
      <div className="grid min-w-0 gap-1">
        <p className="font-medium text-foreground">{name}</p>
        {view?.address ? (
          <p className="break-all font-mono text-xs text-muted-foreground">
            {view.address}
          </p>
        ) : null}
        <p
          className={
            line.tone === "problem"
              ? "text-sm text-danger-text"
              : "text-sm text-muted-foreground"
          }
        >
          <KeyLineParts parts={line.parts} />
        </p>
        <KeyNotes keyView={provider.key} />
        <p className="text-sm text-muted-foreground">
          {usedBy.length > 0
            ? `Used by ${usedBy.join(", ")}`
            : "Not used by any role yet"}
        </p>
        {(view?.warnings ?? []).map(warning => (
          <WarningLine key={warning}>
            {warningWords(warning, provider.kind, name)}
          </WarningLine>
        ))}
      </div>
      <KeyActions
        provider={provider}
        name={name}
        onEnterKey={onEnterKey}
        onRemoveKey={onRemoveKey}
      />
    </li>
  );
}
