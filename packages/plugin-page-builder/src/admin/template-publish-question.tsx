"use client";

/**
 * The question asked before a collection's template is published: what the
 * publish does to the collection's entries, in the site's own numbers.
 *
 * - A first publish: "Publish the Post template? 37 published posts get pages
 *   at /blog/…", with one of them as an example, and that drafts get their
 *   page when they're published.
 * - A later one: "Changes show on 40 posts."
 * - No address yet: "Posts won't get pages until an address is set.", and who
 *   can set it.
 *
 * The numbers come from the publish's own dry run (`publish-template`, run
 * as the caller and rolled back), so the number asked is the number that
 * happens; Publish waits for it. A dry run the site refuses says why and
 * offers only Cancel; one that could not be made says so, and Publish still
 * goes ahead, as the server judges the publish itself.
 *
 * Nothing is asked for an entry's own design, whose dry run answers no reach.
 *
 * @module admin/template-publish-question
 */
import { useDocumentValues } from "@nextlyhq/plugin-sdk/admin";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  Spinner,
} from "@nextlyhq/ui";
import { useCallback, useEffect, useRef, useState, type JSX } from "react";

import type {
  TemplateActionResult,
  TemplatePublishReach,
} from "../templates/template-actions-contract";
import { TEMPLATE_ADDRESS_FIELD } from "../templates/template-preview-contract";
import { TEMPLATE_ROUTING_WORDS } from "../templates/template-routing-words";

import {
  inSentence,
  reasonOf,
  runTemplateAction,
} from "./entry-designs-client";

/** The words the question says. "post" stands for the collection's own name. */
const TEMPLATE_PUBLISH_WORDS = {
  /** "Publish the Post template?" */
  title: (template: string): string =>
    `Publish ${templateNamed(template.trim() === "" ? "" : template)}?`,
  checking: "Checking what publishing changes…",
  firstPublish: (reach: TemplatePublishReach, address: string): string =>
    reach.entries === 1
      ? `1 published ${inSentence(reach.singular)} gets a page at ${pathUnder(address)}`
      : `${String(reach.entries)} published ${inSentence(reach.plural)} get pages at ${pathUnder(address)}`,
  example: "For example,",
  drafts: "Drafts get their page when they're published.",
  laterPublish: (reach: TemplatePublishReach): string =>
    `Changes show on ${String(reach.entries)} ${inSentence(reach.entries === 1 ? reach.singular : reach.plural)}.`,
  noAddress: (reach: TemplatePublishReach): string =>
    `${reach.plural} won't get pages until an address is set.`,
  youCanSet: "You can set it in the template's settings.",
  // Who may set it, by the permission's name, as every place says it.
  adminCanSet: TEMPLATE_ROUTING_WORDS.theyCanSetIt,
  readyWhenSet: "The design is published, ready for when it is.",
  refused: "This template can't be published as it is:",
  failed: "What publishing changes couldn't be checked.",
  /** Said in place of a count while the form holds an unsaved address. */
  unsavedAddress:
    "You changed the address. Save first to see what publishing will do.",
  cancel: "Cancel",
  publish: "Publish",
} as const;

/** "the Post template", for a template titled "Post template" or "Post". */
function templateNamed(title: string): string {
  if (title === "") return "this template";
  return /\btemplate$/i.test(title) ? `the ${title}` : `the ${title} template`;
}

/**
 * Whether the form holds an address other than the one the template stores,
 * as the publish leaves it. Nothing is unsaved where the form has no
 * address field, or none is read (outside a document editor).
 */
function addressUnsaved(
  values: Readonly<Record<string, unknown>> | null,
  reach: TemplatePublishReach
): boolean {
  if (values === null || !(TEMPLATE_ADDRESS_FIELD in values)) return false;
  // An emptied field is no address, as the template stores it.
  const held = values[TEMPLATE_ADDRESS_FIELD];
  const typed = typeof held === "string" && held !== "" ? held : null;
  return typed !== reach.storedAddress;
}

/** "/blog/…": where each entry's page is, under the collection's address. */
function pathUnder(address: string): string {
  return `${address.replace(/\/+$/, "")}/…`;
}

/** What the dry run answered, as the question shows it. */
export type TemplatePublishState =
  | { readonly kind: "checking"; readonly title: string }
  | {
      readonly kind: "reach";
      readonly title: string;
      readonly reach: TemplatePublishReach;
    }
  | {
      readonly kind: "refused";
      readonly title: string;
      readonly refusals: readonly string[];
    }
  | {
      readonly kind: "failed";
      readonly title: string;
      readonly message: string;
    }
  | { readonly kind: "unsaved"; readonly title: string };

/**
 * The question, while `state` is set. `onAnswer(true)` publishes;
 * `onAnswer(false)` calls the publish off.
 */
export function TemplatePublishDialog({
  state,
  onAnswer,
}: {
  state: TemplatePublishState | null;
  onAnswer: (publish: boolean) => void;
}): JSX.Element {
  const words = TEMPLATE_PUBLISH_WORDS;
  const mayPublish =
    state !== null &&
    (state.kind === "reach" ||
      state.kind === "failed" ||
      state.kind === "unsaved");
  return (
    <AlertDialog
      open={state !== null}
      onOpenChange={open => {
        if (!open) onAnswer(false);
      }}
    >
      <AlertDialogContent className="max-w-md">
        <AlertDialogHeader className="text-left sm:text-left">
          <AlertDialogTitle>
            {state === null ? "" : words.title(state.title)}
          </AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="grid gap-2 text-sm">
              {state === null ? null : <TemplatePublishBody state={state} />}
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{words.cancel}</AlertDialogCancel>
          <Button
            type="button"
            disabled={!mayPublish}
            onClick={() => onAnswer(true)}
          >
            {words.publish}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** What the question says, by what the dry run answered. */
function TemplatePublishBody({
  state,
}: {
  state: TemplatePublishState;
}): JSX.Element {
  const words = TEMPLATE_PUBLISH_WORDS;
  switch (state.kind) {
    case "checking":
      return (
        <p
          role="status"
          className="flex items-center gap-2 text-muted-foreground"
        >
          {/* The line itself is the status; the spinner only shows it. */}
          <Spinner aria-hidden className="size-4" />
          {words.checking}
        </p>
      );
    case "failed":
      return (
        <p role="alert" className="text-muted-foreground">
          {state.message}
        </p>
      );
    case "refused":
      return (
        <div role="alert" className="grid gap-1 text-destructive">
          <p className="font-medium">{words.refused}</p>
          {state.refusals.map((each, index) => (
            <p key={`${String(index)}-${each}`}>{each}</p>
          ))}
        </div>
      );
    case "unsaved":
      return <p className="text-foreground">{words.unsavedAddress}</p>;
    case "reach":
      return <ReachWords reach={state.reach} />;
  }
}

/** The reach, in the words of a first publish, a later one, or no address. */
function ReachWords({ reach }: { reach: TemplatePublishReach }): JSX.Element {
  const words = TEMPLATE_PUBLISH_WORDS;
  if (reach.address === null) {
    return (
      <>
        <div className="grid gap-0.5 rounded-md border border-warning-border bg-warning-surface px-3 py-2 text-warning-text">
          <p className="font-medium">{words.noAddress(reach)}</p>
          <p>{reach.mayManageRouting ? words.youCanSet : words.adminCanSet}</p>
        </div>
        <p className="text-foreground">{words.readyWhenSet}</p>
      </>
    );
  }
  if (!reach.first) {
    return <p className="text-foreground">{words.laterPublish(reach)}</p>;
  }
  return (
    <>
      <p className="text-foreground">
        {words.firstPublish(reach, reach.address)}
      </p>
      {reach.example === undefined ? null : (
        // One post and its page, set apart as the prototype draws it.
        <div className="grid gap-0.5 rounded-md border border-border bg-muted/50 px-3 py-2">
          <span className="text-xs text-muted-foreground">
            {words.example} {reach.example.title} at
          </span>
          <span className="font-mono text-[13px] text-foreground">
            {reach.example.path}
          </span>
        </div>
      )}
      <p className="text-muted-foreground">{words.drafts}</p>
    </>
  );
}

/**
 * Ask before a template's publish, and the dialog that asks: `ask` runs the
 * publish's dry run for template `id` titled `title`, puts the question, and
 * settles once the author answers, throwing an `AbortError` where they call
 * the publish off. Nothing is asked where the dry run answers no reach (an
 * entry's own design).
 */
export function useTemplatePublishQuestion(): {
  ask: (id: string, title: string) => Promise<void>;
  dialog: JSX.Element;
} {
  const [state, setState] = useState<TemplatePublishState | null>(null);
  // The template's address as the form holds it now, saved or not; null
  // outside a document editor.
  const values = useDocumentValues([TEMPLATE_ADDRESS_FIELD]);
  const typed = useRef(values);
  useEffect(() => {
    typed.current = values;
  });
  const [answer, setAnswer] = useState<((publish: boolean) => void) | null>(
    null
  );
  const ask = useCallback(async (id: string, title: string): Promise<void> => {
    // What the author said, the moment they say it: a Cancel pressed while
    // the check is out calls the publish off, whatever the check answers.
    let said: boolean | null = null;
    const answered = new Promise<boolean>(resolve => {
      setAnswer(() => (publish: boolean) => {
        said = publish;
        resolve(publish);
      });
    });
    setState({ kind: "checking", title });
    let result: TemplateActionResult | undefined;
    let failure: string | null = null;
    try {
      result = await runTemplateAction({ kind: "publish-template", id }, true);
    } catch (error) {
      failure = reasonOf(error, TEMPLATE_PUBLISH_WORDS.failed);
    }
    // An answer with no verdict is no number: said as a check that failed.
    if (result === undefined) {
      setState({
        kind: "failed",
        title,
        message: failure ?? TEMPLATE_PUBLISH_WORDS.failed,
      });
    } else {
      const named = result.template?.title ?? title;
      if (result.refusals.length > 0) {
        setState({ kind: "refused", title: named, refusals: result.refusals });
      } else if (result.publishing === undefined && said === null) {
        // An entry's own design: nothing to ask, unless the author already
        // called the publish off while the check was out.
        setState(null);
        setAnswer(null);
        return;
      } else if (result.publishing !== undefined) {
        // An address typed but not saved: the dry run judged the saved
        // one, so its count is not what this publish would do.
        setState(
          addressUnsaved(typed.current, result.publishing)
            ? { kind: "unsaved", title: named }
            : { kind: "reach", title: named, reach: result.publishing }
        );
      }
    }
    const publish = await answered;
    setState(null);
    setAnswer(null);
    if (!publish) {
      throw new DOMException("Publishing was cancelled.", "AbortError");
    }
  }, []);
  return {
    ask,
    dialog: (
      <TemplatePublishDialog
        state={state}
        onAnswer={publish => answer?.(publish)}
      />
    ),
  };
}
