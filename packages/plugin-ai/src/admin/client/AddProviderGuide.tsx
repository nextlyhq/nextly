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
import type { KeyVariableSet, ProviderKindGuide } from "../contract";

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

/** Code as the guide writes it. */
function Code({ children }: { children: string }): JSX.Element {
  return <code className="font-mono text-xs">{children}</code>;
}

/** Variables as code, joined in words: `A` and `B`. */
function Variables({ names }: { names: readonly string[] }): JSX.Element {
  return (
    <>
      {names.map((name, index) => (
        <span key={name}>
          {index === 0 ? "" : index === names.length - 1 ? " and " : ", "}
          <Code>{name}</Code>
        </span>
      ))}
    </>
  );
}

/**
 * A kind's credential variables: each set named whole, the sets as
 * alternatives ("A, or B and C"), and where `temporary` is asked for, the
 * variable temporary credentials also need.
 */
function KeySets({
  sets,
  temporary,
}: {
  sets: readonly KeyVariableSet[];
  temporary: boolean;
}): JSX.Element {
  return (
    <>
      {sets.map((set, index) => (
        <span key={set.variables.join(" ")}>
          {index === 0 ? "" : ", or "}
          <Variables names={set.variables} />
          {temporary && set.temporary !== undefined ? (
            <>
              {" "}
              (and <Code>{set.temporary}</Code> for temporary credentials)
            </>
          ) : null}
        </span>
      ))}
    </>
  );
}

/** A labelled text field of the guide's. */
function GuideField({
  label,
  value,
  help,
  onChange,
}: {
  label: string;
  value: string;
  help?: string;
  onChange: (value: string) => void;
}): JSX.Element {
  const field = useId();
  const helpId = useId();
  return (
    <div className="grid gap-2">
      <Label htmlFor={field}>{label}</Label>
      <Input
        id={field}
        value={value}
        spellCheck={false}
        aria-describedby={help === undefined ? undefined : helpId}
        onChange={event => onChange(event.target.value)}
      />
      {help === undefined ? null : (
        <p id={helpId} className="text-sm text-muted-foreground">
          {help}
        </p>
      )}
    </div>
  );
}

/** How a key on the server is set, for the kind picked. */
function ServerKeyWords({
  sets,
  compatible,
}: {
  sets: readonly KeyVariableSet[];
  compatible: boolean;
}): JSX.Element {
  if (sets.length > 0) {
    return (
      <>
        Set <KeySets sets={sets} temporary />
        {/* Alternatives are a list, closed with a comma. */}
        {sets.length > 1 ? "," : ""} where the site is deployed, then restart
        the site.
      </>
    );
  }
  if (compatible) {
    return (
      <>
        Name the variable its key is read from with <Code>apiKeyEnv</Code>, or
        leave it out for a service that needs none, such as Ollama or LM Studio.
      </>
    );
  }
  return <>Set its key where the site is deployed, then restart the site.</>;
}

/** How a key saved here works, or why saving here is off. */
function SavedKeyWords({
  storedKeys,
  sets,
}: {
  storedKeys: boolean;
  sets: readonly KeyVariableSet[];
}): JSX.Element {
  if (!storedKeys) {
    return (
      <>
        Saving keys here is turned off in <Code>nextly.config.ts</Code> (
        <Code>storedKeys: false</Code>).
      </>
    );
  }
  return (
    <>
      For hosts where you can’t set environment variables. Once the provider is
      in nextly.config.ts and the site has restarted, save its key in Providers
      and keys.
      {sets.length > 0 ? (
        <>
          {" "}
          If the server also has <KeySets sets={sets} temporary={false} />, the
          server’s key is used.
        </>
      ) : null}
    </>
  );
}

/** One answer to "Where is the key?". */
function WhereChoice({
  value,
  checked,
  disabled,
  title,
  children,
  onChoose,
}: {
  value: "server" | "saved";
  checked: boolean;
  disabled: boolean;
  title: string;
  children: JSX.Element;
  onChoose: () => void;
}): JSX.Element {
  const help = useId();
  return (
    <label className="flex gap-3 text-sm">
      <input
        type="radio"
        name="ai-key-where"
        value={value}
        checked={checked}
        disabled={disabled}
        aria-describedby={help}
        onChange={onChoose}
        className="mt-1"
      />
      <span className="grid gap-1">
        <span className="font-medium text-foreground">{title}</span>
        <span id={help} className="text-muted-foreground">
          {children}
        </span>
      </span>
    </label>
  );
}

/** "Where is the key?": on the server, or saved here once the provider is configured. */
function KeyWhere({
  sets,
  compatible,
  storedKeys,
  secretPresent,
}: {
  sets: readonly KeyVariableSet[];
  compatible: boolean;
  storedKeys: boolean;
  secretPresent: boolean;
}): JSX.Element {
  const [where, setWhere] = useState<"server" | "saved">("server");
  const saved = storedKeys && where === "saved";
  return (
    <fieldset className="grid gap-3">
      <legend className="mb-2 text-sm font-medium text-foreground">
        Where is the key?
      </legend>
      <WhereChoice
        value="server"
        checked={!saved}
        disabled={false}
        title="On the server (recommended)"
        onChoose={() => setWhere("server")}
      >
        <ServerKeyWords sets={sets} compatible={compatible} />
      </WhereChoice>
      <WhereChoice
        value="saved"
        checked={saved}
        disabled={!storedKeys}
        title="Saved here, encrypted"
        onChoose={() => setWhere("saved")}
      >
        <SavedKeyWords storedKeys={storedKeys} sets={sets} />
      </WhereChoice>
      {saved && !secretPresent ? (
        <Refusal>
          Keys can’t be saved here: this site has no secret. Set{" "}
          <Code>NEXTLY_SECRET</Code> where the site is deployed, then restart.
          Until then, put the key on the server.
        </Refusal>
      ) : null}
    </fieldset>
  );
}

/** The line to add to nextly.config.ts, with a way to copy it. */
function ConfigLineBlock({ line }: { line: string }): JSX.Element {
  const [copied, setCopied] = useState("");
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(line);
      setCopied("Copied the line to the clipboard.");
    } catch {
      setCopied("Couldn’t copy. Select the line and copy it yourself.");
    }
  };
  return (
    // `min-w-0` down to the line: a grid item is as wide as its content by
    // default, so the unwrapped line would widen the dialog past a phone's
    // screen instead of scrolling inside its box.
    <div className="grid min-w-0 gap-2">
      <p className="text-sm font-medium text-foreground">
        Add it to nextly.config.ts
      </p>
      <p className="text-sm text-muted-foreground">
        Add this entry to the providers the site’s <Code>ai()</Code> plugin
        lists, then restart the site. It shows in Providers and keys, and Test
        my key checks it.
      </p>
      <pre className="min-w-0 overflow-x-auto rounded-md border border-border bg-muted p-3 font-mono text-xs text-foreground">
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
  const [id, setId] = useState("ollama");
  const [address, setAddress] = useState("http://localhost:11434/v1");
  const kindField = useId();
  const guide = kinds.find(each => each.kind === kind);
  const compatible = kind === "openai-compatible";
  const warnings = [
    ...(guide?.warnings ?? []),
    ...(compatible ? addressWarnings(kind, address) : []),
  ];

  const line = configLine(kind, { id, address });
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
        <div className="grid min-w-0 gap-5">
          <div className="grid gap-2">
            <Label htmlFor={kindField}>Provider</Label>
            <select
              id={kindField}
              value={kind}
              onChange={event => setKind(event.target.value as AIProviderKind)}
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
              <GuideField label="Name" value={id} onChange={setId} />
              <GuideField
                label="Address"
                value={address}
                help="The address of its OpenAI-compatible API, ending in /v1."
                onChange={setAddress}
              />
            </div>
          ) : null}
          {warnings.map(warning => (
            <WarningLine key={warning}>
              {warningWords(warning, kind, KIND_NAMES[kind])}
            </WarningLine>
          ))}
          <KeyWhere
            sets={guide?.keySets ?? []}
            compatible={compatible}
            storedKeys={storedKeys}
            secretPresent={secretPresent}
          />
          {/* Keyed by the line: a new line is a new block, so a copied note
              (or a copy still on its way) never speaks for another line. */}
          <ConfigLineBlock key={line} line={line} />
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
