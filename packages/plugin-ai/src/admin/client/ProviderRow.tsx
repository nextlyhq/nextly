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

export function ProviderRow({
  provider,
  view,
  usedBy,
  savedBy,
  onEnterKey,
  onRemoveKey,
}: ProviderRowProps): JSX.Element {
  const name = providerName(provider.id, provider.kind);
  const key = provider.key;
  const line = keyLine(key, savedBy);
  const hasSaved = key.saved !== null;
  // Saving is offered only where the config allows it, and not beside a key
  // the server already gives, which would win over it; a key saved before
  // saving was turned off can still be removed.
  const canEnter =
    key.savingAllowed && (key.source !== "environment" || hasSaved);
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
        {key.serverKeyWins ? (
          <p className="text-sm text-muted-foreground">
            The server’s key is used.
          </p>
        ) : null}
        {hasSaved && !key.savingAllowed ? (
          <p className="text-sm text-muted-foreground">
            The key saved here isn’t used: saving keys is turned off in{" "}
            <code className="font-mono text-xs">nextly.config.ts</code>.
          </p>
        ) : null}
        <p className="text-sm text-muted-foreground">
          {usedBy.length > 0
            ? `Used by ${usedBy.join(", ")}`
            : "Not used by any role yet"}
        </p>
        {(view?.warnings ?? []).map(warning => (
          <WarningLine key={warning}>{warningWords(warning, name)}</WarningLine>
        ))}
      </div>
      <div className="flex shrink-0 flex-wrap gap-2">
        {canEnter ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label={
              key.askAgain
                ? `Enter ${name}’s key again`
                : hasSaved
                  ? `Replace ${name}’s saved key`
                  : `Save a key for ${name} here`
            }
            onClick={() => onEnterKey(provider)}
          >
            {key.askAgain
              ? "Enter key"
              : hasSaved
                ? "Replace key"
                : "Save key here"}
          </Button>
        ) : null}
        {hasSaved ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label={`Remove ${name}’s saved key`}
            onClick={() => onRemoveKey(provider)}
          >
            Remove saved key
          </Button>
        ) : null}
      </div>
    </li>
  );
}
