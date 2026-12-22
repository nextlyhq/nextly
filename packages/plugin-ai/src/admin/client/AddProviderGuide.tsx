"use client";

/**
 * "Add provider" as a short guide: providers are named in
 * `nextly.config.ts`, where content's destinations are reviewed in code, so
 * the admin shows how to add one rather than adding it. Pick a provider, read
 * what to know about it, decide where its key lives, and copy the exact line
 * to add; once the site restarts with it, its key can be saved here.
 *
 * @module admin/client/AddProviderGuide
 */
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
} from "@nextlyhq/plugin-sdk/admin";
import { useId, useState, type JSX } from "react";

import type { AIProviderKind } from "../../options";
import { addressWarnings } from "../../providers/address-warnings";
import type { ProviderKindGuide } from "../contract";

import { Refusal, WarningLine } from "./parts";
import { configLine, KIND_NAMES, KIND_ORDER, warningWords } from "./words";

export interface AddProviderGuideProps {
  open: boolean;
  kinds: readonly ProviderKindGuide[];
  /** Whether the config lets keys be saved here (`storedKeys`). */
  storedKeys: boolean;
  /** Whether the site has a secret to save keys under. */
  secretPresent: boolean;
  onClose: () => void;
}

/** What the guide's provider list calls a kind. */
function optionName(kind: AIProviderKind): string {
  return kind === "openai-compatible"
    ? `${KIND_NAMES[kind]} (Ollama, LM Studio, OpenRouter…)`
    : KIND_NAMES[kind];
}

/** Variables as code, joined in words: `A` and `B`. */
function Variables({ names }: { names: readonly string[] }): JSX.Element {
  return (
    <>
      {names.map((name, index) => (
        <span key={name}>
          {index === 0 ? "" : index === names.length - 1 ? " and " : ", "}
          <code className="font-mono text-xs">{name}</code>
        </span>
      ))}
    </>
  );
}

export function AddProviderGuide({
  open,
  kinds,
  storedKeys,
  secretPresent,
  onClose,
}: AddProviderGuideProps): JSX.Element {
  const [kind, setKind] = useState<AIProviderKind>("openai");
  const [where, setWhere] = useState<"server" | "saved">("server");
  const [id, setId] = useState("ollama");
  const [address, setAddress] = useState("http://localhost:11434/v1");
  const [copied, setCopied] = useState("");
  const kindField = useId();
  const idField = useId();
  const addressField = useId();
  const addressHelp = useId();
  const savedHelp = useId();

  const guide = kinds.find(each => each.kind === kind);
  const name = KIND_NAMES[kind];
  const compatible = kind === "openai-compatible";
  const warnings = [
    ...(guide?.warnings ?? []),
    ...(compatible ? addressWarnings(kind, address) : []),
  ];
  const variables = guide?.keyVariables ?? [];
  const line = configLine(kind, { id, address });
  const savedChosen = storedKeys && where === "saved";

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(line);
      setCopied("Copied the line to the clipboard.");
    } catch {
      setCopied("Couldn’t copy. Select the line and copy it yourself.");
    }
  };

  return (
    <Dialog open={open} onOpenChange={next => (next ? undefined : onClose())}>
      <DialogContent
        size="lg"
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
      >
        <DialogHeader>
          <DialogTitle>Add a provider</DialogTitle>
          <DialogDescription>
            Providers are added in nextly.config.ts, so where content is sent is
            reviewed with the site’s code. Content goes only to the providers
            there; Nextly receives nothing.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-5">
          <div className="grid gap-2">
            <Label htmlFor={kindField}>Provider</Label>
            <select
              id={kindField}
              value={kind}
              onChange={event => {
                setKind(event.target.value as AIProviderKind);
                setCopied("");
              }}
              className="h-[var(--nx-control-height)] rounded-md border border-input bg-background px-3 text-sm text-foreground"
            >
              {KIND_ORDER.map(each => (
                <option key={each} value={each}>
                  {optionName(each)}
                </option>
              ))}
            </select>
          </div>
          {compatible ? (
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="grid gap-2">
                <Label htmlFor={idField}>Name</Label>
                <Input
                  id={idField}
                  value={id}
                  spellCheck={false}
                  onChange={event => setId(event.target.value)}
                />
              </div>
              <div className="grid gap-2">
                <Label htmlFor={addressField}>Address</Label>
                <Input
                  id={addressField}
                  value={address}
                  spellCheck={false}
                  aria-describedby={addressHelp}
                  onChange={event => setAddress(event.target.value)}
                />
                <p id={addressHelp} className="text-sm text-muted-foreground">
                  The address of its OpenAI-compatible API, ending in /v1.
                </p>
              </div>
            </div>
          ) : null}
          {warnings.length > 0 ? (
            <div className="grid gap-2">
              {warnings.map(warning => (
                <WarningLine key={warning}>
                  {warningWords(warning, name)}
                </WarningLine>
              ))}
            </div>
          ) : null}
          <fieldset className="grid gap-3">
            <legend className="mb-2 text-sm font-medium text-foreground">
              Where is the key?
            </legend>
            <label className="flex gap-3 text-sm">
              <input
                type="radio"
                name="ai-key-where"
                value="server"
                checked={where === "server" || !storedKeys}
                onChange={() => setWhere("server")}
                className="mt-1"
              />
              <span className="grid gap-1">
                <span className="font-medium text-foreground">
                  On the server (recommended)
                </span>
                <span className="text-muted-foreground">
                  {variables.length > 0 ? (
                    <>
                      Set <Variables names={variables} /> where the site is
                      deployed, then restart the site.
                    </>
                  ) : compatible ? (
                    <>
                      Name the variable its key is read from with{" "}
                      <code className="font-mono text-xs">apiKeyEnv</code>, or
                      leave it out for a service that needs none, such as Ollama
                      or LM Studio.
                    </>
                  ) : (
                    "Set its key where the site is deployed, then restart the site."
                  )}
                </span>
              </span>
            </label>
            <label className="flex gap-3 text-sm">
              <input
                type="radio"
                name="ai-key-where"
                value="saved"
                checked={savedChosen}
                disabled={!storedKeys}
                aria-describedby={savedHelp}
                onChange={() => setWhere("saved")}
                className="mt-1"
              />
              <span className="grid gap-1">
                <span className="font-medium text-foreground">
                  Saved here, encrypted
                </span>
                <span id={savedHelp} className="text-muted-foreground">
                  {storedKeys ? (
                    <>
                      For hosts where you can’t set environment variables. Once
                      the provider is in nextly.config.ts and the site has
                      restarted, save its key in Providers and keys.
                      {variables.length > 0 ? (
                        <>
                          {" "}
                          If the server also has <Variables names={variables} />
                          , the server’s key is used.
                        </>
                      ) : null}
                    </>
                  ) : (
                    <>
                      Saving keys here is turned off in{" "}
                      <code className="font-mono text-xs">
                        nextly.config.ts
                      </code>{" "}
                      (
                      <code className="font-mono text-xs">
                        storedKeys: false
                      </code>
                      ).
                    </>
                  )}
                </span>
              </span>
            </label>
            {savedChosen && !secretPresent ? (
              <Refusal>
                Keys can’t be saved here: this site has no secret. Set{" "}
                <code className="font-mono text-xs">NEXTLY_SECRET</code> where
                the site is deployed, then restart. Until then, put the key on
                the server.
              </Refusal>
            ) : null}
          </fieldset>
          <div className="grid gap-2">
            <p className="text-sm font-medium text-foreground">
              Add it to nextly.config.ts
            </p>
            <p className="text-sm text-muted-foreground">
              Add this entry to the providers the site’s{" "}
              <code className="font-mono text-xs">ai()</code> plugin lists, then
              restart the site. It shows in Providers and keys, and Test my key
              checks it.
            </p>
            <pre className="overflow-x-auto rounded-md border border-border bg-muted p-3 font-mono text-xs text-foreground">
              <code>{line}</code>
            </pre>
            <div className="flex items-center gap-3">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void copy()}
              >
                Copy the line
              </Button>
              <p role="status" className="text-sm text-muted-foreground">
                {copied}
              </p>
            </div>
          </div>
          <p className="text-sm text-muted-foreground">
            A provider added to the config is recorded in the activity log when
            the site starts with it.
          </p>
        </div>
        <DialogFooter>
          <Button type="button" onClick={onClose}>
            Done
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
