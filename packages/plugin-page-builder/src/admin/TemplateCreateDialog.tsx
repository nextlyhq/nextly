"use client";

/**
 * "Design how each post looks": the short dialog a collection's first
 * template starts from, on an entry's Design card and in the builder's Pages
 * panel. Nothing is made until "Create and open builder".
 *
 * It holds three things:
 *
 * - **The address** each entry gets its page under. Read-only where the
 *   collection's address is set in code; editable for someone who may
 *   manage template routing, offered filled with the collection's own name;
 *   otherwise "Ask an admin to set the address",
 *   and no address is sent. What is typed is shown in its one spelling
 *   ("My Blog" is saved as `/my-blog`), and judged by the server through a
 *   dry run of the create, a moment after typing stops, so the dialog says
 *   exactly what the create would refuse, in the site's own words. The
 *   newest typed value wins: an earlier answer arriving late is dropped.
 * - **The start**: "Article" or "Blank". The same dry run answers which the
 *   site would choose (Article where the collection has a title field), so
 *   the dialog offers the server's default rather than guessing it.
 * - **"Create and open builder"**: the template is made as a draft, never
 *   published, and opens in the builder, previewing the entry it was asked
 *   from where there is one, else the most recent.
 *
 * While it creates, nothing in it can change and it cannot be dismissed:
 * the template is made from exactly what was submitted. A refusal is said
 * in the dialog, which stays open with what was typed. Where the builder
 * does not open (the admin asked about unsaved work, and the author
 * stayed), the dialog offers to open the template it made rather than
 * making another.
 *
 * It decides nothing: the server asks the routing permission before
 * anything else whenever an address is sent, and judges the address by the
 * rules every template address is judged by.
 *
 * @module admin/TemplateCreateDialog
 */
import {
  navigateTo,
  useCurrentUserId,
  usePluginRoute,
} from "@nextlyhq/plugin-sdk/admin";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  RadioGroup,
  RadioGroupItem,
  Spinner,
} from "@nextlyhq/ui";
import { Info, Lock } from "lucide-react";
import { useEffect, useId, useRef, useState, type JSX } from "react";

import { PAGE_BUILDER_PLUGIN_NAME } from "../library-contract";
import {
  TEMPLATE_ROUTING_ROUTE_PATH,
  type TemplateAction,
  type TemplateRoutingAccess,
  type TemplateStart,
} from "../templates/template-actions-contract";

import {
  rememberEntry,
  templatePreviewStore,
} from "./editor/template-preview-memory";
import {
  builderHref,
  reasonOf,
  runTemplateAction,
  TEMPLATE_CREATE_WORDS as WORDS,
} from "./entry-designs-client";
import { routingAnswerOf, type RoutingAnswer } from "./TemplateAddressField";

/** What the dialog needs to know of the collection it makes a template for. */
export interface TemplateCreateFacts {
  /** The collection, by slug. */
  readonly collection: string;
  /** Its names, for the words: "Post", "Posts". */
  readonly singular: string;
  readonly plural: string;
  /**
   * The address its code gives it (`servedAddressOf` with no template yet),
   * read-only here; null where none is set in code.
   */
  readonly declaredAddress: string | null;
  /** The templates collection's slug, as the site resolved it. */
  readonly templatesCollection: string;
  /** The entry the builder previews; null for the most recent. */
  readonly previewEntry: string | null;
}

/** How the address is offered, from the facts and the routing answer. */
export type AddressMode = "code" | "edit" | "ask" | "pending";

/**
 * The address's mode: read-only where code sets it, whatever the person
 * may do; editable once the server has said the person may manage template
 * routing; asked of an admin where it said not, or could not say; and held
 * while it has not answered, since an input turning read-only under the
 * cursor would lose what was typed.
 */
export function addressModeOf(
  declared: string | null,
  routing: RoutingAnswer
): AddressMode {
  if (declared !== null) return "code";
  if (routing.state === "pending") return "pending";
  return routing.state === "answered" && routing.mayManageRouting
    ? "edit"
    : "ask";
}

/**
 * A typed address in its one spelling, as a path: lowercased, each run of
 * anything but letters, digits, hyphens and slashes made one hyphen, with no
 * empty segment and no slash or hyphen at either end. `""` for nothing
 * typed, null where nothing usable is left. The server still judges it.
 */
export function addressOfTyped(typed: string): string | null {
  const raw = typed.trim();
  if (raw === "") return "";
  const path = raw
    .toLowerCase()
    .replace(/[^a-z0-9/-]+/g, "-")
    .replace(/\/{2,}/g, "/")
    .replace(/^[-/]+|[-/]+$/g, "")
    .split("/")
    .map(segment => segment.replace(/^-+|-+$/g, ""))
    .filter(segment => segment !== "")
    .join("/");
  return path === "" ? null : `/${path}`;
}

/** What the site says of the create as it stands, from its dry run. */
export type CreateJudgement =
  | { readonly kind: "judging" }
  | {
      readonly kind: "judged";
      readonly start: TemplateStart;
      readonly refusals: readonly string[];
    }
  | { readonly kind: "failed"; readonly message: string };

/** How long typing rests before the address is judged. */
const JUDGE_AFTER_MS = 300;

/**
 * The create's dry run for `collection` with `address` (or none), asked
 * again a moment after `address` stops changing and on each `attempt`. Only
 * the newest question's answer is kept. Held while `asking` is false.
 */
export function useCreateJudgement(
  collection: string,
  address: string | null,
  asking: boolean,
  attempt: number
): CreateJudgement {
  const [held, setHeld] = useState<{
    readonly key: string;
    readonly judgement: CreateJudgement;
  } | null>(null);
  const key = JSON.stringify([collection, address, attempt]);
  const first = useRef(true);
  useEffect(() => {
    if (!asking) return undefined;
    let live = true;
    // The first question goes at once: the dialog waits on it for its start.
    const wait = first.current ? 0 : JUDGE_AFTER_MS;
    first.current = false;
    const timer = setTimeout(() => {
      const action: TemplateAction = {
        kind: "create-template",
        collection,
        ...(address === null ? {} : { address }),
      };
      runTemplateAction(action, true).then(
        result => {
          if (!live) return;
          setHeld({
            key,
            judgement:
              result?.start === undefined
                ? { kind: "failed", message: WORDS.checkFailed }
                : {
                    kind: "judged",
                    start: result.start,
                    refusals: result.refusals,
                  },
          });
        },
        (error: unknown) => {
          if (!live) return;
          setHeld({
            key,
            judgement: {
              kind: "failed",
              message: reasonOf(error, WORDS.checkFailed),
            },
          });
        }
      );
    }, wait);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [asking, collection, address, key]);
  return held !== null && held.key === key
    ? held.judgement
    : { kind: "judging" };
}

/** The dialog, opened by "Design how each post looks". */
export function TemplateCreateDialog({
  open,
  onOpenChange,
  facts,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  facts: TemplateCreateFacts;
}): JSX.Element {
  // Not dismissed while the template is being made: its opening would come
  // after the author had closed the dialog and gone back to work.
  const [creating, setCreating] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={next => {
        if (!next && creating) return;
        onOpenChange(next);
      }}
    >
      <DialogContent
        className={[
          "gap-5 sm:max-w-[520px]",
          creating
            ? "[&>[data-slot=dialog-close]]:pointer-events-none [&>[data-slot=dialog-close]]:opacity-50"
            : "",
        ].join(" ")}
        data-slot="template-create-dialog"
        aria-busy={creating || undefined}
      >
        <div className="grid gap-1 pr-6">
          <DialogTitle className="text-lg">
            {WORDS.title(facts.singular)}
          </DialogTitle>
          <DialogDescription className="text-[13px]">
            {WORDS.says(facts.singular)}
          </DialogDescription>
        </div>
        {/* Mounted only while open, so each opening starts afresh. */}
        {open ? (
          <CreateForm
            facts={facts}
            creating={creating}
            onCreating={setCreating}
            onCancel={() => onOpenChange(false)}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

/** The dialog's body: the address, the start and the buttons. */
function CreateForm({
  facts,
  creating,
  onCreating,
  onCancel,
}: {
  facts: TemplateCreateFacts;
  creating: boolean;
  onCreating: (creating: boolean) => void;
  onCancel: () => void;
}): JSX.Element {
  const routing = routingAnswerOf(
    usePluginRoute<TemplateRoutingAccess>({
      plugin: PAGE_BUILDER_PLUGIN_NAME,
      path: TEMPLATE_ROUTING_ROUTE_PATH,
      // Fresh on every opening, as the Address field asks it.
      staleTime: 0,
    })
  );
  const mode = addressModeOf(facts.declaredAddress, routing);
  // Offered filled with the collection's own name, the address most
  // collections take; emptied, the template is made with none.
  const [typed, setTyped] = useState(facts.collection);
  const [attempt, setAttempt] = useState(0);
  const typedAddress = mode === "edit" ? addressOfTyped(typed) : "";
  // What a create would send: an address only where one may be typed.
  const sent =
    typedAddress === "" || typedAddress === null ? null : typedAddress;
  const judgement = useCreateJudgement(
    facts.collection,
    sent,
    mode !== "pending" && typedAddress !== null,
    attempt
  );
  // The site's default, from its first answer, until the author chooses.
  const [chosen, setChosen] = useState<TemplateStart | null>(null);
  const [defaulted, setDefaulted] = useState<TemplateStart | null>(null);
  if (defaulted === null && judgement.kind === "judged") {
    setDefaulted(judgement.start);
  }
  const start = chosen ?? defaulted;
  const userId = useCurrentUserId();
  const [refusal, setRefusal] = useState<string | null>(null);
  // The template once made, so a builder that did not open is opened again
  // rather than a second template asked for.
  const [made, setMade] = useState<{ id: string; title: string } | null>(null);

  const open = (id: string): void => {
    navigateTo(builderHref(facts.templatesCollection, id));
  };

  const create = (): void => {
    if (made !== null) {
      open(made.id);
      return;
    }
    if (start === null) return;
    onCreating(true);
    setRefusal(null);
    runTemplateAction({
      kind: "create-template",
      collection: facts.collection,
      start,
      ...(sent === null ? {} : { address: sent }),
    })
      .then(
        result => {
          const template = result?.template;
          if (template?.id === undefined) {
            setRefusal(WORDS.failed);
            return;
          }
          // The builder previews the entry the author came from: remembered
          // as this template's, as the Previewing strip remembers a choice.
          if (facts.previewEntry !== null) {
            rememberEntry(
              templatePreviewStore(userId),
              template.id,
              facts.previewEntry
            );
          }
          setMade({ id: template.id, title: template.title });
          open(template.id);
        },
        (error: unknown) => setRefusal(reasonOf(error, WORDS.failed))
      )
      .finally(() => onCreating(false));
  };

  // Nothing changes while the template is made, or once it is.
  const frozen = creating || made !== null;
  // The address line says the site's answer only for an address typed.
  const saidAtAddress =
    mode === "edit" && typedAddress !== "" && typedAddress !== null;
  const blocked =
    mode === "pending" ||
    typedAddress === null ||
    start === null ||
    judgement.kind !== "judged" ||
    judgement.refusals.length > 0;
  return (
    <form
      className="grid gap-5"
      onSubmit={event => {
        event.preventDefault();
        if (!blocked || made !== null) create();
      }}
    >
      <AddressSection
        facts={facts}
        mode={mode}
        typed={typed}
        onType={setTyped}
        typedAddress={typedAddress}
        judgement={judgement}
        onRetry={() => setAttempt(attempt + 1)}
        frozen={frozen}
      />
      <StartSection
        start={start}
        // Until the site has said, the line names the title, as most
        // collections have one.
        hasTitle={defaulted !== "blank"}
        onChoose={setChosen}
        frozen={frozen}
      />
      {/* What the site says of the create where the address line does not
          say it: a refusal of anything but a typed address (the collection
          has a template by now, say), or a check that could not be made. */}
      {saidAtAddress ? null : (
        <JudgementAlert
          judgement={judgement}
          onRetry={() => setAttempt(attempt + 1)}
        />
      )}
      {refusal === null ? null : (
        <p role="alert" className="m-0 text-sm text-destructive">
          {refusal}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <span className="mr-auto text-xs text-muted-foreground">
          {WORDS.savedDraft}
        </span>
        <Button
          type="button"
          variant="outline"
          disabled={creating}
          onClick={onCancel}
        >
          {WORDS.cancel}
        </Button>
        <Button type="submit" disabled={creating || (blocked && made === null)}>
          {creating ? (
            <>
              <Spinner size="sm" aria-hidden="true" />
              {WORDS.creating}
            </>
          ) : made === null ? (
            WORDS.create
          ) : (
            WORDS.open(made.title)
          )}
        </Button>
      </div>
    </form>
  );
}

/** The address, in the mode the facts and the routing answer give it. */
function AddressSection({
  facts,
  mode,
  typed,
  onType,
  typedAddress,
  judgement,
  onRetry,
  frozen,
}: {
  facts: TemplateCreateFacts;
  mode: AddressMode;
  typed: string;
  onType: (typed: string) => void;
  typedAddress: string | null;
  judgement: CreateJudgement;
  onRetry: () => void;
  frozen: boolean;
}): JSX.Element {
  const inputId = useId();
  const noteId = useId();
  const { singular, plural } = facts;
  const heading = (
    <span className="text-[13px] font-semibold">{WORDS.address}</span>
  );
  if (mode === "code" && facts.declaredAddress !== null) {
    return (
      <div className="grid gap-2">
        {heading}
        <div className="flex h-9 items-center rounded-md border border-border bg-muted px-2.5 font-mono text-[13px]">
          <span className="text-foreground">
            {facts.declaredAddress.replace(/\/+$/, "")}
          </span>
          <span className="text-muted-foreground">
            {WORDS.entryPart(singular)}
          </span>
          <Lock
            className="ml-auto size-3.5 shrink-0 text-muted-foreground"
            aria-hidden="true"
          />
        </div>
        <p className="m-0 text-xs text-muted-foreground">
          {WORDS.pageAt(singular, facts.declaredAddress)} {WORDS.setInCode}
        </p>
      </div>
    );
  }
  if (mode === "ask") {
    return (
      <div className="grid gap-2">
        {heading}
        <div className="grid gap-0.5 rounded-md border border-dashed border-border bg-muted px-3 py-2.5">
          <b className="text-[13px] font-semibold">{WORDS.askAdmin}</b>
          <span className="text-xs text-muted-foreground">
            {WORDS.askAdminSays(plural)}
          </span>
        </div>
      </div>
    );
  }
  if (mode === "pending") {
    return (
      <div className="grid gap-2" aria-busy="true">
        {heading}
        <div className="h-9 animate-pulse rounded-md bg-muted" />
      </div>
    );
  }
  const refusals =
    judgement.kind === "judged" && typedAddress !== ""
      ? judgement.refusals
      : [];
  const wrong = typedAddress === null || refusals.length > 0;
  return (
    <div className="grid gap-2">
      <label htmlFor={inputId} className="text-[13px] font-semibold">
        {WORDS.address}
      </label>
      <div
        className={[
          "flex h-9 items-center overflow-hidden rounded-md border bg-background font-mono text-[13px] focus-within:ring-2 focus-within:ring-ring",
          wrong ? "border-destructive" : "border-input",
        ].join(" ")}
      >
        <span className="pl-2.5 text-muted-foreground">/</span>
        <input
          id={inputId}
          value={typed}
          onChange={event => onType(event.target.value)}
          disabled={frozen}
          aria-describedby={noteId}
          aria-invalid={wrong || undefined}
          spellCheck={false}
          autoComplete="off"
          autoFocus
          // As wide as what is typed, so the entry's part of the address
          // follows it, as the page's address reads.
          className="h-full w-[110px] min-w-[3ch] max-w-[260px] bg-transparent px-0.5 text-foreground outline-none [field-sizing:content]"
        />
        <span className="whitespace-nowrap pr-2.5 pl-0.5 text-muted-foreground">
          {WORDS.entryPart(singular)}
        </span>
      </div>
      <AddressNote
        id={noteId}
        singular={singular}
        plural={plural}
        typedAddress={typedAddress}
        typed={typed}
        judgement={judgement}
        onRetry={onRetry}
      />
    </div>
  );
}

/** The line under an editable address: what it will be, or why not. */
function AddressNote({
  id,
  singular,
  plural,
  typed,
  typedAddress,
  judgement,
  onRetry,
}: {
  id: string;
  singular: string;
  plural: string;
  typed: string;
  typedAddress: string | null;
  judgement: CreateJudgement;
  onRetry: () => void;
}): JSX.Element {
  const line = "m-0 flex items-start gap-1.5 text-xs";
  if (typedAddress === "") {
    return (
      <p id={id} className={`${line} text-muted-foreground`}>
        <Info className="mt-px size-3.5 shrink-0" aria-hidden="true" />
        {WORDS.leaveEmpty(plural)}
      </p>
    );
  }
  if (typedAddress === null) {
    return (
      <p id={id} role="alert" className={`${line} text-destructive`}>
        {WORDS.unusable}
      </p>
    );
  }
  if (judgement.kind === "judged" && judgement.refusals.length > 0) {
    return (
      <p id={id} role="alert" className={`${line} text-destructive`}>
        {judgement.refusals.join(" ")}
      </p>
    );
  }
  if (judgement.kind === "failed") {
    return (
      <p id={id} role="alert" className={`${line} text-destructive`}>
        {judgement.message}{" "}
        <button
          type="button"
          className="underline underline-offset-2"
          onClick={onRetry}
        >
          {WORDS.retry}
        </button>
      </p>
    );
  }
  const respelled = `/${typed.trim()}` !== typedAddress;
  return (
    <p id={id} className={`${line} text-muted-foreground`}>
      <span>
        {respelled ? `${WORDS.savedAs(typedAddress)} ` : null}
        {WORDS.pageAt(singular, typedAddress)}
        {respelled ? null : ` ${WORDS.onlyRouting}`}
        {judgement.kind === "judging" ? (
          <span className="sr-only"> {WORDS.checking}</span>
        ) : null}
      </span>
    </p>
  );
}

/** The site's refusal of the create, or a check that failed, with Retry. */
function JudgementAlert({
  judgement,
  onRetry,
}: {
  judgement: CreateJudgement;
  onRetry: () => void;
}): JSX.Element | null {
  if (judgement.kind === "judged" && judgement.refusals.length > 0) {
    return (
      <p role="alert" className="m-0 text-sm text-destructive">
        {judgement.refusals.join(" ")}
      </p>
    );
  }
  if (judgement.kind !== "failed") return null;
  return (
    <p role="alert" className="m-0 text-sm text-destructive">
      {judgement.message}{" "}
      <button
        type="button"
        className="underline underline-offset-2"
        onClick={onRetry}
      >
        {WORDS.retry}
      </button>
    </p>
  );
}

/** "Start from": Article or Blank, each a card with a small picture. */
function StartSection({
  start,
  hasTitle,
  onChoose,
  frozen,
}: {
  start: TemplateStart | null;
  hasTitle: boolean;
  onChoose: (start: TemplateStart) => void;
  frozen: boolean;
}): JSX.Element {
  const labelId = useId();
  return (
    <div className="grid gap-2">
      <span id={labelId} className="text-[13px] font-semibold">
        {WORDS.startFrom}
      </span>
      <RadioGroup
        aria-labelledby={labelId}
        value={start ?? ""}
        onValueChange={value => onChoose(value as TemplateStart)}
        disabled={frozen}
        className="grid grid-cols-2 gap-2.5"
      >
        <StartCard
          value="article"
          label={WORDS.article}
          says={WORDS.articleSays(hasTitle)}
          picture={<ArticlePicture title={hasTitle} />}
        />
        <StartCard
          value="blank"
          label={WORDS.blank}
          says={WORDS.blankSays}
          picture={<BlankPicture />}
        />
      </RadioGroup>
    </div>
  );
}

/** One start: its radio, its name, its picture and what it makes. */
function StartCard({
  value,
  label,
  says,
  picture,
}: {
  value: TemplateStart;
  label: string;
  says: string;
  picture: JSX.Element;
}): JSX.Element {
  const id = useId();
  return (
    <label
      htmlFor={id}
      className="grid cursor-pointer content-start gap-2 rounded-lg border border-border bg-card p-2.5 has-[[data-state=checked]]:border-foreground has-[[data-state=checked]]:shadow-[inset_0_0_0_1px_var(--foreground)] has-[:disabled]:cursor-default"
    >
      <span className="flex items-center gap-2 text-[13px] font-semibold">
        <RadioGroupItem id={id} value={value} />
        {label}
      </span>
      {picture}
      <span className="text-xs leading-4 text-muted-foreground">{says}</span>
    </label>
  );
}

/** Article's picture: a date, the title where there is one, an image, text. */
function ArticlePicture({ title }: { title: boolean }): JSX.Element {
  return (
    <span
      aria-hidden="true"
      className="grid h-[84px] content-start gap-1 rounded-md border border-border bg-background px-[18px] py-2"
    >
      <i className="block h-[3px] w-[30%] rounded-sm bg-muted-foreground/50" />
      {title ? (
        <i className="block h-[7px] w-3/4 rounded-sm bg-foreground/80" />
      ) : null}
      <i className="block h-[26px] rounded-sm bg-muted-foreground/25" />
      <i className="block h-[3px] rounded-sm bg-border" />
      <i className="block h-[3px] w-4/5 rounded-sm bg-border" />
    </span>
  );
}

/** Blank's picture: an empty canvas. */
function BlankPicture(): JSX.Element {
  return (
    <span
      aria-hidden="true"
      className="grid h-[84px] place-items-center rounded-md border border-border bg-background p-2"
    >
      <span className="grid size-full place-items-center rounded-[5px] border border-dashed border-border text-[11px] text-muted-foreground">
        +
      </span>
    </span>
  );
}
