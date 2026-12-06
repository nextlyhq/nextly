"use client";

/**
 * Settings → Site → Code: the code every published page carries, in its head
 * and at the end of its body, and the site's own CSS, in a box above them.
 *
 * The CSS is plain CSS, checked on a save by the one checker the server runs
 * too: what it refuses is named by line under the box and nothing is saved,
 * the code beside it included. It is saved before the code, so CSS someone
 * else saved since it was read stops the save before anything is stored, and
 * the draft is kept to save over theirs.
 *
 * What is saved is described in plain words until Edit code opens the code
 * itself. A save checks the code on the server first: what can't be stored is
 * named under the place it is in and nothing is saved; what the site's
 * security policy would block is shown, with what to add to the policy, and
 * is saved only once the person says they understand; with no policy known
 * the person is told so before saving, rather than shown a pass.
 *
 * @module admin/editor/site-settings/site-code-settings
 * @experimental
 */
import { SITE_CODE_POLICY_DOCS_HREF } from "@nextlyhq/builder/shell";
import {
  isApiError,
  usePluginRoute,
  validationIssues,
} from "@nextlyhq/plugin-sdk/admin";
import {
  Alert,
  AlertDescription,
  Button,
  Checkbox,
  Textarea,
} from "@nextlyhq/ui";
import { Check, Copy, Info, Loader2, TriangleAlert } from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type JSX,
  type ReactNode,
  type RefObject,
} from "react";

import {
  PAGE_BUILDER_PLUGIN_NAME,
  SITE_CODE_ROUTE_PATH,
  type SiteCodeChecked,
  type SiteCodeRead,
  type SiteCodeSaved,
} from "../../../library-contract";
import type { CspAddition, CspFinding } from "../../../site-code/csp";
import { SITE_CODE_LIMITS } from "../../../site-code/limits";
import type { SiteCssRead } from "../../../site-css-contract";
import {
  checkSiteCode,
  readLivePolicy,
  readSiteCss,
  saveSiteCode,
  saveSiteCss,
  type SiteCodeDraft,
} from "../../site-code-client";
import { siteCssSaved } from "../../site-css-read";

/** The two places site code goes, in the order a page has them. */
export const PLACES = [
  { slot: "head", label: "Head" },
  { slot: "body", label: "End of body" },
] as const;

type Place = (typeof PLACES)[number]["slot"];

/** Where the section is: shown, being edited, or being checked before a save. */
export type Step =
  | { readonly kind: "view"; readonly saved?: SiteCodeChecked }
  | { readonly kind: "edit"; readonly refused?: SiteCodeChecked }
  | {
      readonly kind: "csp";
      readonly checked: SiteCodeChecked;
      readonly draft: SiteCodeDraft;
    }
  | {
      // Saveable, with something to see first: what won't be kept, what a
      // Report-Only policy reports, or that no policy is known.
      readonly kind: "review";
      readonly checked: SiteCodeChecked;
      readonly draft: SiteCodeDraft;
    };

/** What the section tells the Site tab while the code is open. */
export interface SiteCodeSectionProps {
  /** Open with changes not yet saved: leaving asks first. */
  readonly onEditingChange: (editing: boolean) => void;
  /** A save is in flight: leaving waits for it. */
  readonly onSavingChange: (saving: boolean) => void;
  /** The code is open, so the other Site sections step aside. */
  readonly onOpenChange: (open: boolean) => void;
}

/** Whether no policy was known to check the code against. */
function noPolicyKnown(checked: SiteCodeChecked): boolean {
  return checked.csp.every(policy => !policy.check.checked);
}

/** Whether a check has anything to show before a save it allows. */
function worthAReview(checked: SiteCodeChecked): boolean {
  return (
    noPolicyKnown(checked) ||
    notesOf(checked).length > 0 ||
    findingsOf(checked).length > 0
  );
}

/**
 * Where a check leads: back to the code with what it refused, to what a
 * policy blocks, to what is worth seeing before saving, or straight to a save.
 */
export function stepAfter(
  checked: SiteCodeChecked,
  draft: SiteCodeDraft
): Step | "save" {
  if (checked.head.refusals.length + checked.body.refusals.length > 0) {
    return { kind: "edit", refused: checked };
  }
  if (checked.cspKey !== null) return { kind: "csp", checked, draft };
  return worthAReview(checked) ? { kind: "review", checked, draft } : "save";
}

/** Why a check or a save failed, in words. */
function failureOf(reason: unknown): string {
  return reason instanceof Error
    ? reason.message
    : "The site code could not be saved.";
}

/**
 * Tell the Site tab what the section is doing: open (the other sections step
 * aside), changed (leaving asks first) and saving (leaving waits). Taken off
 * the tab, by a breakpoint step that has it to itself, it leaves nothing open.
 */
function useTellTheTab(
  { onEditingChange, onSavingChange, onOpenChange }: SiteCodeSectionProps,
  state: { open: boolean; changed: boolean; working: boolean }
): void {
  useEffect(() => onOpenChange(state.open), [state.open, onOpenChange]);
  useEffect(
    () => onEditingChange(state.changed),
    [state.changed, onEditingChange]
  );
  useEffect(
    () => onSavingChange(state.working),
    [state.working, onSavingChange]
  );
  useEffect(
    () => () => {
      onOpenChange(false);
      onEditingChange(false);
      onSavingChange(false);
    },
    [onOpenChange, onEditingChange, onSavingChange]
  );
}

/** The site's CSS as last read: still being read, unreadable, or read. */
type SiteCssLoad =
  | { readonly kind: "loading" }
  | { readonly kind: "failed" }
  | { readonly kind: "read"; readonly read: SiteCssRead };

/**
 * The site's CSS, read apart from the code since it is stored apart: a
 * failure to read it leaves the code as editable as ever, and is said beside
 * it with a way to read it again.
 */
function useSiteCssRead() {
  const [load, setLoad] = useState<SiteCssLoad>({ kind: "loading" });
  const [asked, setAsked] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    readSiteCss(controller.signal).then(
      read => {
        if (!controller.signal.aborted) setLoad({ kind: "read", read });
      },
      () => {
        if (!controller.signal.aborted) setLoad({ kind: "failed" });
      }
    );
    return () => controller.abort();
  }, [asked]);
  return {
    load,
    /** Read it again; one that failed shows as being read meanwhile. */
    reread: (): void => {
      setLoad(current =>
        current.kind === "failed" ? { kind: "loading" } : current
      );
      setAsked(count => count + 1);
    },
    /** What a save stored, shown until the read again answers. */
    saved: (read: SiteCssRead): void => setLoad({ kind: "read", read }),
  };
}

/**
 * What a save made from CSS someone else has replaced since is told. Nothing
 * was saved, the draft stays, and the next save is made over theirs.
 */
const CSS_SAVED_BY_SOMEONE_ELSE =
  "Someone else saved the site CSS while you were editing, so nothing was saved. Your CSS is still here: save again to replace theirs, or cancel to see what they saved.";

/**
 * What the one checker refuses in the site's CSS, each naming its line: the
 * browser's early word, which the server's own check on the save repeats.
 * Loaded when a save asks, as its CSS parser is large, and the page's Code
 * tab, which shares this module, has no use for it.
 */
async function cssRefusalsIn(css: string): Promise<string[]> {
  const { checkCustomCss, customCssProblemText } = await import(
    "../../../site-code/css-check"
  );
  return checkCustomCss(css, "site").map(customCssProblemText);
}

/** The lines the server's checker refused, each as it names them. */
function cssRefusalsOf(reason: unknown): string[] {
  return validationIssues(reason)
    .filter(issue => issue.code === "SITE_CSS_REFUSED")
    .flatMap(issue => (issue.message === undefined ? [] : [issue.message]));
}

/**
 * The CSS as opened to edit: the read it was made from, by whose hash it is
 * saved; what the checker refused in it; and whether a save stored it.
 */
function useCssDraft(
  css: ReturnType<typeof useSiteCssRead>,
  editing: boolean,
  typed: string,
  fill: (css: string) => void
) {
  // None while the CSS isn't open, or couldn't be read.
  const [base, setBase] = useState<SiteCssRead | null>(null);
  const [refused, setRefused] = useState<readonly string[]>([]);
  const [saved, setSaved] = useState(false);
  // CSS read only after the code was opened fills its box when it answers:
  // the box isn't drawn before, so nothing typed is replaced.
  const lateRead =
    editing && base === null && css.load.kind === "read"
      ? css.load.read
      : undefined;
  useEffect(() => {
    if (lateRead === undefined) return;
    setBase(lateRead);
    fill(lateRead.css);
  }, [lateRead, fill]);

  /** Save what is typed over `from`: "refused" where the server's checker refused it. */
  const save = async (from: SiteCssRead): Promise<"saved" | "refused"> => {
    try {
      const answer = await saveSiteCss(typed, from.sha256);
      const now = { ...from, css: typed, sha256: answer.sha256 };
      setBase(now);
      css.saved(now);
      setSaved(true);
      // The canvas draws the site's CSS: it reads the new CSS now.
      siteCssSaved();
      return "saved";
    } catch (reason) {
      const refusals = cssRefusalsOf(reason);
      if (refusals.length > 0) {
        setRefused(refusals);
        return "refused";
      }
      if (!isApiError(reason) || reason.status !== 409) throw reason;
      // Theirs is what the draft is saved over if the person saves again.
      const theirs = await readSiteCss().catch(() => undefined);
      if (theirs !== undefined) setBase(theirs);
      css.reread();
      throw new Error(CSS_SAVED_BY_SOMEONE_ELSE);
    }
  };
  return {
    base,
    changed: base !== null && typed !== base.css,
    refused,
    setRefused,
    saved,
    save,
    /** Open it from the read in hand, if any; answers the CSS it holds. */
    open: (): string => {
      const now = css.load.kind === "read" ? css.load.read : null;
      setBase(now);
      setRefused([]);
      setSaved(false);
      return now?.css ?? "";
    },
    close: (): void => setBase(null),
  };
}

/** The section's reads, its step, the code and CSS as typed, and what can be done. */
function useSiteCodeFlow(props: SiteCodeSectionProps) {
  const read = usePluginRoute<SiteCodeRead>({
    plugin: PAGE_BUILDER_PLUGIN_NAME,
    path: SITE_CODE_ROUTE_PATH,
    staleTime: 0,
  });
  const css = useSiteCssRead();
  const [step, setStep] = useState<Step>({ kind: "view" });
  const [text, setText] = useState({ head: "", body: "", css: "" });
  const fillCss = useCallback(
    (value: string) => setText(current => ({ ...current, css: value })),
    []
  );
  const cssDraft = useCssDraft(css, step.kind !== "view", text.css, fillCss);
  // The version the open code was read at; a save made since refuses it.
  const [version, setVersion] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const stored = read.data;
  const codeChanged =
    text.head !== (stored?.head ?? "") || text.body !== (stored?.body ?? "");
  useTellTheTab(props, {
    open: step.kind !== "view",
    changed:
      step.kind !== "view" &&
      (step.kind !== "edit" || codeChanged || cssDraft.changed),
    working,
  });

  // The CSS is saved first: refused, or replaced since it was read, it
  // stops the save before the code is saved, so nothing is.
  const save = async (
    draft: SiteCodeDraft | undefined,
    acknowledgeCsp: string | null
  ): Promise<void> => {
    const from = cssDraft.changed ? cssDraft.base : null;
    if (from !== null && (await cssDraft.save(from)) === "refused") {
      setStep({ kind: "edit" });
      return;
    }
    let saved: SiteCodeSaved | undefined;
    if (draft !== undefined) {
      saved = await saveSiteCode(draft, version, acknowledgeCsp).catch(
        (reason: unknown) => {
          if (from === null) throw reason;
          throw new Error(
            `The site CSS was saved, but the code wasn't. ${failureOf(reason)}`
          );
        }
      );
      read.refetch();
    }
    if (from !== null) css.reread();
    cssDraft.close();
    setStep(saved === undefined ? { kind: "view" } : { kind: "view", saved });
  };
  // Every save is checked first: the code with the policy the site sends
  // read now, the CSS by the one checker the server also runs. The code is
  // checked and saved when it changed, and when nothing did, as Save code
  // always has; the CSS only when it changed.
  const check = async (): Promise<void> => {
    const refusedCss = cssDraft.changed ? await cssRefusalsIn(text.css) : [];
    cssDraft.setRefused(refusedCss);
    const draft =
      codeChanged || !cssDraft.changed ? await codeDraftOf(text) : undefined;
    const next =
      draft === undefined
        ? "save"
        : stepAfter(await checkSiteCode(draft), draft);
    if (refusedCss.length > 0) {
      // Refused CSS saves nothing, the code beside it included, and what
      // the code's check refused is named with it.
      setStep(
        next !== "save" && next.kind === "edit" ? next : { kind: "edit" }
      );
    } else if (next === "save") await save(draft, null);
    else setStep(next);
  };
  const run = (work: () => Promise<void>): void => {
    setWorking(true);
    setProblem(null);
    work().then(
      () => setWorking(false),
      (reason: unknown) => {
        setWorking(false);
        setProblem(failureOf(reason));
      }
    );
  };
  return {
    read,
    css: css.load,
    rereadCss: css.reread,
    cssOpen: cssDraft.base !== null,
    cssRefused: cssDraft.refused,
    cssSaved: cssDraft.saved,
    step,
    text,
    setText,
    working,
    problem,
    edit: (): void => {
      // Never from a read being refreshed: it may predate a save.
      // Nor from one whose refresh failed: what it holds may be stale.
      if (stored === undefined || read.fetching || read.error !== null) return;
      setText({ head: stored.head, body: stored.body, css: cssDraft.open() });
      setVersion(stored.version);
      setProblem(null);
      setStep({ kind: "edit" });
    },
    back: (): void => setStep({ kind: "edit" }),
    cancel: (): void => {
      cssDraft.close();
      setStep({ kind: "view" });
    },
    check: (): void => run(check),
    save: (draft: SiteCodeDraft, acknowledgeCsp: string | null): void =>
      run(() => save(draft, acknowledgeCsp)),
  };
}

/** The code as typed, with the policy the site sends read now, to check. */
async function codeDraftOf(text: {
  head: string;
  body: string;
}): Promise<SiteCodeDraft> {
  const livePolicy = await readLivePolicy();
  return {
    head: text.head,
    body: text.body,
    ...(livePolicy === undefined ? {} : { livePolicy }),
  };
}

type SiteCodeFlow = ReturnType<typeof useSiteCodeFlow>;

/** The site's code, in Settings → Site. */
export function SiteCodeSection(props: SiteCodeSectionProps): JSX.Element {
  const flow = useSiteCodeFlow(props);
  const sectionRef = useRef<HTMLElement>(null);
  const open = flow.step.kind !== "view";
  // Opened, the other sections step aside: the tab starts again from its
  // top, the banner whole above the code, rather than where it was scrolled.
  useEffect(() => {
    if (!open) return;
    const tab = sectionRef.current?.closest('[role="tabpanel"]');
    if (tab instanceof HTMLElement) tab.scrollTop = 0;
  }, [open]);
  return (
    <section
      ref={sectionRef}
      aria-labelledby="settings-code-title"
      className="nx-pb-site-code"
    >
      <h3 id="settings-code-title" className="nx-pb-setting__title">
        Code
      </h3>
      <p className="nx-pb-setting__note">
        Added to every published page: analytics, tag managers, verification
        tags.
      </p>
      {flow.read.data === undefined ? (
        <ReadState read={flow.read} />
      ) : (
        <StepView flow={flow} stored={flow.read.data} />
      )}
    </section>
  );
}

/** What the section shows at its step. */
function StepView({
  flow,
  stored,
}: {
  flow: SiteCodeFlow;
  stored: SiteCodeRead;
}): JSX.Element {
  const { step, working, problem } = flow;
  switch (step.kind) {
    case "view":
      return (
        <Summary
          stored={stored}
          saved={step.saved}
          css={flow.css}
          cssSaved={flow.cssSaved}
          onRereadCss={flow.rereadCss}
          refresh={flow.read}
          onEdit={flow.edit}
        />
      );
    case "edit":
      return (
        <Editor
          text={flow.text}
          onText={flow.setText}
          css={{
            load: flow.css,
            open: flow.cssOpen,
            refused: flow.cssRefused,
            onReread: flow.rereadCss,
          }}
          refused={step.refused}
          policyDeclared={stored.policyDeclared}
          working={working}
          problem={problem}
          onCancel={flow.cancel}
          onSave={flow.check}
        />
      );
    case "csp":
      return (
        <PolicyFindings
          checked={step.checked}
          working={working}
          problem={problem}
          onBack={flow.back}
          onSave={() => flow.save(step.draft, step.checked.cspKey)}
        />
      );
    case "review":
      return (
        <Review
          checked={step.checked}
          working={working}
          problem={problem}
          onBack={flow.back}
          onSave={() => flow.save(step.draft, null)}
        />
      );
  }
}

/** While the stored code is read, or why it could not be. */
function ReadState({
  read,
}: {
  read: ReturnType<typeof usePluginRoute<SiteCodeRead>>;
}): JSX.Element | null {
  if (read.error === null) return null;
  return (
    <div className="nx-pb-site-code__unread">
      <span>{"The site's code could not be loaded."}</span>
      <Button type="button" variant="outline" size="sm" onClick={read.refetch}>
        Retry
      </Button>
    </div>
  );
}

/** A count of elements, in words: "1 element", "3 elements". */
function elements(count: number): string {
  return `${count} ${count === 1 ? "element" : "elements"}`;
}

/** The site's CSS in plain words: how long it is, never the CSS itself. */
function cssInWords(css: string): string {
  if (css.trim() === "") return "Nothing yet";
  const lines = css.replace(/\n+$/, "").split("\n").length;
  return `${lines} ${lines === 1 ? "line" : "lines"} of CSS`;
}

/** The CSS row of the summary: what is saved, or why it can't be said. */
function CssSummary({
  css,
  onReread,
}: {
  css: SiteCssLoad;
  onReread: () => void;
}): JSX.Element {
  return (
    <div className="nx-pb-site-code__summary-row">
      <dt className="nx-pb-site-code__summary-term">CSS</dt>
      <dd className="nx-pb-site-code__summary-css">
        {css.kind === "read" ? cssInWords(css.read.css) : null}
        {css.kind === "loading" ? "Reading…" : null}
        {css.kind === "failed" ? <CssUnread onReread={onReread} /> : null}
      </dd>
    </div>
  );
}

/** That the site's CSS could not be read, with Retry. */
function CssUnread({ onReread }: { onReread: () => void }): JSX.Element {
  return (
    <>
      <span>{"The site's CSS could not be loaded."}</span>
      <Button type="button" variant="outline" size="sm" onClick={onReread}>
        Retry
      </Button>
    </>
  );
}

/** What is saved, in plain words, with the way into the code. */
function Summary({
  stored,
  saved,
  css,
  cssSaved,
  onRereadCss,
  refresh,
  onEdit,
}: {
  stored: SiteCodeRead;
  saved: SiteCodeChecked | undefined;
  /** The site's CSS, read apart from the code. */
  css: SiteCssLoad;
  /** The CSS was saved by the save that closed the code. */
  cssSaved: boolean;
  onRereadCss: () => void;
  /**
   * The read, refreshed: the code opens only once it has answered, so never
   * from what may predate a save; a failed refresh offers Retry.
   */
  refresh: Pick<
    ReturnType<typeof usePluginRoute<SiteCodeRead>>,
    "fetching" | "error" | "refetch"
  >;
  onEdit: () => void;
}): JSX.Element {
  const empty =
    stored.described.head.length === 0 &&
    stored.described.body.length === 0 &&
    (css.kind !== "read" || css.read.css.trim() === "");
  return (
    <div className="nx-pb-site-code__summary">
      {refresh.error === null ? null : (
        <div className="nx-pb-site-code__unread">
          <span>
            {
              "The site's code could not be read again, so it can't be edited yet."
            }
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={refresh.refetch}
          >
            Retry
          </Button>
        </div>
      )}
      {saved === undefined ? null : (
        <StatusRow
          icon={
            <Check
              className="nx-pb-setting__icon nx-pb-setting__icon--success"
              aria-hidden="true"
            />
          }
          title="Site code saved"
          role="status"
        >
          It runs on every published page from the next visit.{" "}
          {elements(saved.head.elements)} in the head, {saved.body.elements} at
          the end of the body.
        </StatusRow>
      )}
      {cssSaved ? (
        <StatusRow
          icon={
            <Check
              className="nx-pb-setting__icon nx-pb-setting__icon--success"
              aria-hidden="true"
            />
          }
          title="Site CSS saved"
          role="status"
        >
          It applies to every published page at once.
        </StatusRow>
      ) : null}
      <dl className="nx-pb-site-code__summary-list">
        <CssSummary css={css} onReread={onRereadCss} />
        {PLACES.map(place => (
          <div key={place.slot} className="nx-pb-site-code__summary-row">
            <dt className="nx-pb-site-code__summary-term">{place.label}</dt>
            <dd className="nx-pb-site-code__summary-value">
              {stored.described[place.slot].length === 0
                ? "Nothing yet"
                : stored.described[place.slot].join(", ")}
            </dd>
          </div>
        ))}
      </dl>
      <div className="nx-pb-site-code__summary-actions">
        <Button
          type="button"
          variant="outline"
          onClick={onEdit}
          disabled={refresh.fetching || refresh.error !== null}
        >
          {empty ? "Add code" : "Edit code"}
        </Button>
        <LastChanged stored={stored} />
      </div>
    </div>
  );
}

/** "Last changed 6 November by …", where the code has been saved. */
function LastChanged({ stored }: { stored: SiteCodeRead }): JSX.Element | null {
  if (stored.changedAt === null) return null;
  const at = new Date(stored.changedAt);
  if (Number.isNaN(at.getTime())) return null;
  const sameYear = at.getFullYear() === new Date().getFullYear();
  const day = at.toLocaleDateString(undefined, {
    day: "numeric",
    month: "long",
    ...(sameYear ? {} : { year: "numeric" }),
  });
  return (
    <span className="nx-pb-site-code__changed">
      Last changed {day}
      {stored.changedBy === null ? "" : ` by ${stored.changedBy}`}
    </span>
  );
}

/** The CSS box's line, under its label. */
const CSS_LINE = (
  <>
    CSS for every page of the site. Write plain CSS; no <code>{"<style>"}</code>{" "}
    tags needed.
  </>
);

/** The CSS box, the editor's first, as the site's CSS is read. */
interface CssBox {
  readonly load: SiteCssLoad;
  /** The CSS is open to edit: it was read when the code was opened, or since. */
  readonly open: boolean;
  /** What the checker refused in it, each naming its line. */
  readonly refused: readonly string[];
  readonly onReread: () => void;
}

/** The code and CSS as typed. */
interface Typed {
  readonly head: string;
  readonly body: string;
  readonly css: string;
}

/** The CSS box, or why it isn't there: not read yet, or not readable. */
function CssEditor({
  css,
  value,
  onChange,
  firstRefusal,
  working,
}: {
  css: CssBox;
  value: string;
  onChange: (value: string) => void;
  firstRefusal: RefObject<HTMLLIElement | null> | undefined;
  working: boolean;
}): JSX.Element {
  if (css.open) {
    return (
      <PlaceEditor
        place="css"
        label="CSS"
        hint={CSS_LINE}
        value={value}
        onChange={onChange}
        refusals={css.refused}
        firstRefusal={firstRefusal}
        working={working}
      />
    );
  }
  return (
    <div className="nx-pb-site-code__reading">
      {css.load.kind === "failed" ? (
        <CssUnread onReread={css.onReread} />
      ) : (
        "Reading the site's CSS…"
      )}
    </div>
  );
}

/** The CSS and the two places' code, the warning above them, and Save. */
function Editor({
  text,
  onText,
  css,
  refused,
  policyDeclared,
  working,
  problem,
  onCancel,
  onSave,
}: {
  text: Typed;
  onText: (text: Typed) => void;
  css: CssBox;
  refused: SiteCodeChecked | undefined;
  policyDeclared: boolean;
  working: boolean;
  problem: string | null;
  onCancel: () => void;
  onSave: () => void;
}): JSX.Element {
  const firstRefusal = useRef<HTMLLIElement>(null);
  // Each check that refuses moves focus to the first thing it refused, so a
  // keyboard or screen reader user hears why nothing was saved.
  // The CSS box comes first, so its refusals are the first thing refused.
  const cssRefused = css.refused.length > 0;
  useEffect(() => {
    if (refused !== undefined || css.refused.length > 0) {
      firstRefusal.current?.focus();
    }
  }, [refused, css.refused]);
  const firstPlace = cssRefused
    ? undefined
    : PLACES.find(place => (refused?.[place.slot].refusals.length ?? 0) > 0)
        ?.slot;
  return (
    <div className="nx-pb-site-code__editor">
      <Alert variant="warning">
        <TriangleAlert className="nx-pb-setting__icon" aria-hidden="true" />
        <AlertDescription>
          <strong className="nx-pb-site-code__warning-lead">
            Code here runs on every page, with the access of whoever views it.
          </strong>{" "}
          Only add code from sources you trust.
        </AlertDescription>
      </Alert>
      <CssEditor
        css={css}
        value={text.css}
        onChange={value => onText({ ...text, css: value })}
        firstRefusal={cssRefused ? firstRefusal : undefined}
        working={working}
      />
      {PLACES.map(place => (
        <PlaceEditor
          key={place.slot}
          place={place.slot}
          label={place.label}
          value={text[place.slot]}
          onChange={value => onText({ ...text, [place.slot]: value })}
          refusals={refused?.[place.slot].refusals ?? []}
          firstRefusal={place.slot === firstPlace ? firstRefusal : undefined}
          working={working}
        />
      ))}
      <p className="nx-pb-site-code__policy">
        <span
          aria-hidden="true"
          className={
            policyDeclared
              ? "nx-pb-site-code__policy-dot nx-pb-site-code__policy-dot--declared"
              : "nx-pb-site-code__policy-dot"
          }
        />
        {policyDeclared
          ? "Checked against the policy this site declares, and the one it sends."
          : "Checked against the policy the site sends, if it sends one."}
      </p>
      <Actions
        hint={
          refused === undefined && !cssRefused
            ? "Saving checks the code first. Nothing runs inside the admin or in previews."
            : "Nothing was saved."
        }
        working={working}
        problem={problem}
      >
        <Button
          type="button"
          variant="outline"
          onClick={onCancel}
          disabled={working}
        >
          Cancel
        </Button>
        <Button type="button" onClick={onSave} disabled={working}>
          Save code
        </Button>
      </Actions>
    </div>
  );
}

/** One place's code, its length, and what in it can't be stored. */
export function PlaceEditor({
  place,
  label,
  hint,
  value,
  onChange,
  refusals,
  firstRefusal,
  working,
}: {
  /** Where it goes on a page; `css` is the site's CSS box. */
  place: Place | "css";
  label: string;
  /** A line under the label saying what the box is for. */
  hint?: ReactNode;
  value: string;
  onChange: (value: string) => void;
  refusals: readonly string[];
  firstRefusal: RefObject<HTMLLIElement | null> | undefined;
  /** A check or save is in flight with this text: it can't change under it. */
  working: boolean;
}): JSX.Element {
  const id = useId();
  const refusedId = `${id}-refused`;
  const countId = `${id}-count`;
  const hintId = `${id}-hint`;
  const over = value.length > SITE_CODE_LIMITS.slotChars;
  // The line first, then the length, then what was refused, as read aloud.
  const describedBy = [
    ...(hint === undefined ? [] : [hintId]),
    countId,
    ...(refusals.length > 0 ? [refusedId] : []),
  ].join(" ");
  return (
    <div className="nx-pb-site-code__place">
      <div className="nx-pb-site-code__place-head">
        <label htmlFor={id} className="nx-pb-site-code__place-label">
          {label}
        </label>
        <span
          id={countId}
          className={
            over
              ? "nx-pb-site-code__count nx-pb-site-code__count--over"
              : "nx-pb-site-code__count"
          }
        >
          {value.length.toLocaleString()} of{" "}
          {SITE_CODE_LIMITS.slotChars.toLocaleString()} characters
        </span>
      </div>
      {hint === undefined ? null : (
        <p id={hintId} className="nx-pb-site-code__hint">
          {hint}
        </p>
      )}
      <Textarea
        id={id}
        value={value}
        onChange={event => onChange(event.target.value)}
        readOnly={working}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        wrap="off"
        rows={place === "body" ? 4 : 8}
        aria-invalid={refusals.length > 0 || over}
        aria-describedby={describedBy}
        // Red-edged while it holds what can't be stored, as its list below.
        className={
          refusals.length > 0 || over
            ? "nx-pb-site-code__box nx-pb-site-code__box--refused"
            : "nx-pb-site-code__box"
        }
      />
      {refusals.length === 0 ? null : (
        <div id={refusedId} className="nx-pb-site-code__refused">
          <p className="nx-pb-site-code__refused-title">
            {"This can't be saved yet"}
          </p>
          <ul className="nx-pb-site-code__refused-list">
            {refusals.map((refusal, index) => (
              <li
                key={`${index}-${refusal}`}
                ref={index === 0 ? firstRefusal : undefined}
                tabIndex={index === 0 ? -1 : undefined}
                className="nx-pb-site-code__refusal"
              >
                {refusal}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/** An ordinal in words for a place's element: "1st", "2nd", "11th". */
function ordinal(index: number): string {
  const n = index + 1;
  const teen = n % 100 >= 11 && n % 100 <= 13;
  const suffix = teen ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th");
  return `${n}${suffix}`;
}

/** One block, with every policy that makes it. */
interface Seen {
  finding: CspFinding;
  readonly sources: string[];
}

/** The findings of every policy checked, each block once with its sources. */
function findingsOf(checked: SiteCodeChecked): Seen[] {
  const seen = new Map<string, Seen>();
  for (const { source, check } of checked.csp) {
    if (!check.checked) continue;
    for (const finding of check.findings) {
      const key = `${finding.slot} ${finding.index} ${finding.directive} ${finding.message}`;
      const known = seen.get(key);
      if (known === undefined) {
        seen.set(key, { finding, sources: [source] });
        continue;
      }
      if (!known.sources.includes(source)) known.sources.push(source);
      // A block one policy enforces is a block, whatever another reports.
      if (finding.level === "error") known.finding = finding;
    }
  }
  return [...seen.values()];
}

/** What to add to one policy: which it is, and a line per directive. */
interface AllowGroup {
  readonly label: string;
  readonly lines: readonly string[];
}

/** A policy known to the check, in words. */
const POLICY_WORDS: Readonly<
  Record<SiteCodeChecked["csp"][number]["source"], string>
> = {
  declared: "the policy this site declares",
  live: "the policy the site sends",
};

/** One directive's addition as the line a policy is given. */
function lineOf({ directive, sources }: CspAddition): string {
  return `${directive} ${sources.join(" ")}`;
}

/** A group of advice, with the part of its header it names, if any. */
interface PartGroup extends AllowGroup {
  readonly part: string;
}

/**
 * One check's additions, grouped by the header's policy they are for, and
 * named by its place wherever the header carries several, even when only
 * one of them needs anything.
 */
function groupsOfCheck({
  source,
  additions,
  policies,
}: SiteCodeChecked["csp"][number]): PartGroup[] {
  const byPolicy = new Map<number, string[]>();
  for (const addition of additions) {
    byPolicy.set(addition.policy, [
      ...(byPolicy.get(addition.policy) ?? []),
      lineOf(addition),
    ]);
  }
  return [...byPolicy].map(([policy, lines]) => {
    const part = policies > 1 ? `, the ${ordinal(policy)} in its header` : "";
    return { label: `${POLICY_WORDS[source]}${part}`, part, lines };
  });
}

/**
 * What to add, kept with the policy it is for: the declared and the sent
 * policy, and each policy of a header carrying several, are given apart,
 * since one's needs added to another would widen it for nothing. Advice the
 * same for both, to the same part, is given once, for the site's policy.
 */
function allowGroupsOf(checked: SiteCodeChecked): AllowGroup[] {
  const groups = checked.csp.flatMap(groupsOfCheck);
  const [first, second, ...rest] = groups;
  if (first === undefined || second === undefined || rest.length > 0) {
    return groups;
  }
  return sameAdvice(first, second)
    ? [{ label: `the site's policy${first.part}`, lines: first.lines }]
    : groups;
}

/** Whether two groups give the same advice, to the same part of a header. */
function sameAdvice(first: PartGroup, second: PartGroup): boolean {
  return (
    first.part === second.part &&
    first.lines.join("\n") === second.lines.join("\n")
  );
}

/**
 * A finding's message as the start of a line: capitalised, unless it starts
 * with an address, which is shown as written.
 */
function sentence(message: string): string {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(message)) return message;
  return message.charAt(0).toUpperCase() + message.slice(1);
}

/** Each block or report once: where, why, and which policy makes it. */
function FindingsList({
  findings,
}: {
  findings: readonly Seen[];
}): JSX.Element {
  return (
    <ul className="nx-pb-site-code__findings">
      {findings.map(({ finding, sources }) => (
        <li
          key={`${finding.slot}-${finding.index}-${finding.directive}-${finding.message}`}
          className="nx-pb-site-code__finding"
        >
          <span className="nx-pb-site-code__finding-place">
            {finding.slot === "head" ? "Head" : "End of body"},{" "}
            {ordinal(finding.index)} element
          </span>
          <span className="nx-pb-site-code__finding-message">
            {sentence(finding.message)}
            {finding.level === "warning" ? " (reported only)" : ""}
          </span>
          <span className="nx-pb-site-code__finding-source">
            {finding.directive} · {sources.join(", ")}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** What the sanitiser left out of each place, as "Head: …" lines. */
function notesOf(checked: SiteCodeChecked): string[] {
  return PLACES.flatMap(place =>
    checked[place.slot].notes.map(note => `${place.label}: ${note}`)
  );
}

/** What won't be kept, said before the save rather than after it. */
function NotesRow({
  checked,
}: {
  checked: SiteCodeChecked;
}): JSX.Element | null {
  const notes = notesOf(checked);
  if (notes.length === 0) return null;
  return (
    <StatusRow
      icon={
        <Info
          className="nx-pb-setting__icon nx-pb-setting__icon--muted"
          aria-hidden="true"
        />
      }
      title="Some of what you wrote won't be kept"
    >
      {notes.join(" ")}
    </StatusRow>
  );
}

/** What the site's policy would block, and the choice to save anyway. */
export function PolicyFindings({
  checked,
  working,
  problem,
  onBack,
  onSave,
  saveLabel = "Save anyway",
}: {
  checked: SiteCodeChecked;
  working: boolean;
  problem: string | null;
  onBack: () => void;
  onSave: () => void;
  /** The save button's words, where what it keeps is not saved at once. */
  saveLabel?: string;
}): JSX.Element {
  const [understood, setUnderstood] = useState(false);
  const understoodId = useId();
  const findings = findingsOf(checked);
  const allow = allowGroupsOf(checked);
  return (
    <div className="nx-pb-site-code__review">
      <NotesRow checked={checked} />
      <div className="nx-pb-site-code__finding-box nx-pb-site-code__finding-box--blocked">
        <h4 className="nx-pb-site-code__finding-title">
          {"The site's security policy would block some of this code"}
        </h4>
        <p className="nx-pb-site-code__finding-lead">
          {
            "Pages keep loading, but these parts won't run until the policy allows them."
          }
        </p>
        <FindingsList findings={findings} />
        {allow.length === 0 ? null : (
          <div className="nx-pb-site-code__allow">
            {allow.map(group => (
              <ToAllow key={group.label} group={group} />
            ))}
            <a
              href={SITE_CODE_POLICY_DOCS_HREF}
              target="_blank"
              rel="noreferrer"
              className="nx-pb-site-code__allow-link"
            >
              How site code and your policy work
            </a>
          </div>
        )}
        <div className="nx-pb-site-code__understood">
          <Checkbox
            id={understoodId}
            checked={understood}
            onCheckedChange={value => setUnderstood(value === true)}
            className="nx-pb-site-code__understood-box"
          />
          <label htmlFor={understoodId}>
            {
              "I understand this code won't run on pages until the policy allows it."
            }
          </label>
        </div>
      </div>
      <Actions working={working} problem={problem}>
        <Button
          type="button"
          variant="outline"
          onClick={onBack}
          disabled={working}
        >
          Back to the code
        </Button>
        <Button
          type="button"
          onClick={onSave}
          disabled={!understood || working}
        >
          {saveLabel}
        </Button>
      </Actions>
    </div>
  );
}

/** "To allow it, add to the site's policy: …", with a Copy button. */
function ToAllow({ group }: { group: AllowGroup }): JSX.Element {
  const [copied, setCopied] = useState(false);
  const { lines } = group;
  const copy = (): void => {
    void navigator.clipboard?.writeText(lines.join("; ")).then(
      () => setCopied(true),
      () => setCopied(false)
    );
  };
  return (
    <div>
      <div className="nx-pb-site-code__allow-head">
        <span>
          <strong className="nx-pb-site-code__allow-lead">To allow it,</strong>{" "}
          add to {group.label}:
        </span>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={copy}
          aria-label={copied ? "Copied" : `Copy what to add to ${group.label}`}
        >
          {copied ? (
            <Check className="nx-pb-setting__icon" aria-hidden="true" />
          ) : (
            <Copy className="nx-pb-setting__icon" aria-hidden="true" />
          )}
          {copied ? "Copied" : "Copy"}
        </Button>
      </div>
      <ul className="nx-pb-site-code__allow-lines">
        {lines.map(line => (
          <li key={line}>
            <code className="nx-pb-site-code__allow-line">{line}</code>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * What is worth seeing before a save the check allows: what won't be kept,
 * what a Report-Only policy would report, and, said plainly rather than
 * shown as a pass, that no policy is known.
 */
export function Review({
  checked,
  working,
  problem,
  onBack,
  onSave,
  saveLabel = "Save code",
}: {
  checked: SiteCodeChecked;
  working: boolean;
  problem: string | null;
  onBack: () => void;
  onSave: () => void;
  /** The save button's words, where what it keeps is not saved at once. */
  saveLabel?: string;
}): JSX.Element {
  const reported = findingsOf(checked);
  return (
    <div className="nx-pb-site-code__review">
      <NotesRow checked={checked} />
      {reported.length === 0 ? null : (
        <div className="nx-pb-site-code__finding-box">
          <h4 className="nx-pb-site-code__finding-title">
            {"The site's report-only policy would report some of this code"}
          </h4>
          <p className="nx-pb-site-code__finding-lead">
            It blocks nothing, but reports these parts each time they run.
          </p>
          <FindingsList findings={reported} />
        </div>
      )}
      {noPolicyKnown(checked) ? (
        <StatusRow
          icon={
            <Info
              className="nx-pb-setting__icon nx-pb-setting__icon--muted"
              aria-hidden="true"
            />
          }
          title="No security policy is known for this site, so nothing was checked against one"
        >
          {
            "The code is otherwise ready to save. If your site sends a Content Security Policy, declare it in the page builder's settings so code is checked against it."
          }
        </StatusRow>
      ) : null}
      <Actions working={working} problem={problem}>
        <Button
          type="button"
          variant="outline"
          onClick={onBack}
          disabled={working}
        >
          Back to the code
        </Button>
        <Button type="button" onClick={onSave} disabled={working}>
          {saveLabel}
        </Button>
      </Actions>
    </div>
  );
}

/** A bordered row: an icon, a line, and what it means. */
function StatusRow({
  icon,
  title,
  role,
  children,
}: {
  icon: ReactNode;
  title: string;
  role?: "status";
  children: ReactNode;
}): JSX.Element {
  return (
    <div role={role} className="nx-pb-site-code__status-row">
      <span className="nx-pb-site-code__status-icon">{icon}</span>
      <div className="nx-pb-site-code__status-words">
        <p className="nx-pb-site-code__status-title">{title}</p>
        <p className="nx-pb-site-code__status-detail">{children}</p>
      </div>
    </div>
  );
}

/**
 * The buttons, with a hint before them and why a save failed: a footer held to
 * the bottom of the tab as its content scrolls, so a long check never leaves
 * Save out of view or apart from what it saves. It spans the tab's padding,
 * with the dialog's own spacing below it; a sticky box keeps inside its
 * scroller's padding, so it is held that padding lower to sit on the edge.
 */
function Actions({
  hint,
  working,
  problem,
  children,
}: {
  hint?: string;
  working: boolean;
  problem: string | null;
  children: ReactNode;
}): JSX.Element {
  return (
    <div className="nx-pb-site-code__actions">
      {/* The hint takes what room is left and wraps; the buttons stay
          together on its line. */}
      <div className="nx-pb-site-code__actions-row">
        <span className="nx-pb-site-code__actions-hint">{hint}</span>
        <div className="nx-pb-site-code__actions-buttons">
          {working ? (
            <Loader2
              className="nx-pb-setting__icon nx-pb-setting__icon--working nx-pb-setting__icon--muted"
              aria-label="Checking"
            />
          ) : null}
          {children}
        </div>
      </div>
      {problem === null ? null : (
        <p role="alert" className="nx-pb-site-code__actions-problem">
          {problem}
        </p>
      )}
    </div>
  );
}
