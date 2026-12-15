"use client";

/**
 * The Page Builder's Settings: the site's homepage, header and footer
 * (General), its breakpoints (Screen sizes) and its code (Code), each tab
 * with one way to save. One component, drawn by the admin's Settings page
 * and, in a dialog, by the builder's gear, so the two cannot disagree; the
 * page's own settings stay in the builder.
 *
 * In the dialog, leaving while a tab holds a draft asks first, and nothing
 * closes while a save is in flight. Enter in a field never saves the page:
 * the dialog is drawn inside the page's form.
 *
 * @module admin/editor/site-settings/settings-site
 */
import type { BreakpointSet } from "@nextlyhq/blocks-engine";
import { SCREEN_SIZE_WORDS } from "@nextlyhq/builder";
import { BASE_DEVICE_LABEL, BreakpointManager } from "@nextlyhq/builder/shell";
import type { usePluginRoute } from "@nextlyhq/plugin-sdk/admin";
import { useCan } from "@nextlyhq/plugin-sdk/client";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@nextlyhq/ui";
import { AlertCircle } from "lucide-react";
import {
  useEffect,
  useState,
  type ComponentProps,
  type JSX,
  type KeyboardEvent,
} from "react";

import type { SiteSettingsRead } from "../../../library-contract";
import { SiteFontsTab } from "../../fonts/fonts-tab";
import { lazyPart } from "../../lazy-part";
import { GeneralTab } from "../../settings/general-tab";
import {
  FOR_DEVELOPERS,
  SETTINGS_INTRO,
  SETTINGS_NOT_YOURS,
  SETTINGS_TABS,
  SETTINGS_TITLE,
  type SettingsTab,
} from "../../settings/settings-words";

import { RemovalStatusRow, RemovalStepPanel } from "./breakpoint-removal-step";
import { undoableHint } from "./breakpoint-undo-flow";
import { UndoStatusRow, UndoStepPanel } from "./breakpoint-undo-step";
import type { SiteCodeSection as SiteCodeSectionPart } from "./site-code-settings";
import { SiteCssPrefixSetting } from "./site-css-prefix-setting";
import {
  useBreakpointRemoval,
  type BreakpointRemoval,
} from "./use-breakpoint-removal";
import {
  useBreakpointUndo,
  type BreakpointUndo,
  type UndoStep,
} from "./use-breakpoint-undo";

/**
 * The site's code, fetched when Site settings first draws it rather than with
 * the editor: it carries the code's own checks and words, which an author
 * who never opens it has no use for.
 */
const SiteCodeSection: typeof SiteCodeSectionPart = lazyPart(() =>
  import("./site-code-settings").then(m => m.SiteCodeSection)
);

/** The site's settings read, as Page settings asks for it. */
export type SiteSettingsQuery = ReturnType<
  typeof usePluginRoute<SiteSettingsRead>
>;

/**
 * The site's breakpoints: what is saved, how to save, whether it is read,
 * and how to read the site's style again once a removal has changed it.
 */
export type SettingsBreakpoints = Pick<
  ComponentProps<typeof BreakpointManager>,
  "value" | "onSave" | "status"
> & { refresh: () => void };

/**
 * Enter in a field submits the form it sits in, and this dialog is drawn inside
 * the page's form. Stopped once the field has had its turn, so a control that
 * uses Enter itself still does.
 */
export function keepEnterFromThePage(event: KeyboardEvent<HTMLElement>): void {
  if (event.key !== "Enter") return;
  // An IME uses Enter to accept a candidate; that is not a submission.
  if (event.nativeEvent.isComposing) return;
  if (event.target instanceof HTMLInputElement) event.preventDefault();
}

export interface SiteSettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The site's settings read, while the dialog is open. */
  site: SiteSettingsQuery;
  breakpoints: SettingsBreakpoints;
  /** The tab it opens on: General unless asked for another. */
  initialTab?: SettingsTab;
  /** The control focus returns to when it closes, where one is named. */
  returnFocus?: () => HTMLElement | null;
}

/**
 * Settings in the builder: the same tabs the admin's Settings page draws,
 * in a dialog the left bar's gear opens, so the two cannot disagree.
 */
export function SiteSettingsDialog({
  open,
  onOpenChange,
  site,
  breakpoints,
  initialTab = "general",
  returnFocus,
}: SiteSettingsDialogProps): JSX.Element {
  const leave = useLeaveGuard(onOpenChange, open);
  return (
    <>
      <Dialog
        open={open}
        onOpenChange={next =>
          next ? onOpenChange(true) : leave.request({ kind: "close" })
        }
      >
        <DialogContent
          // The builder's tokens, which site code and Advanced are drawn with.
          className="nx-builder-tokens nx-pb-site-settings"
          // The site's own fields (the breakpoints, the code).
          onKeyDown={keepEnterFromThePage}
          {...(returnFocus === undefined
            ? {}
            : {
                onCloseAutoFocus: (event: Event) => {
                  const target = returnFocus();
                  if (target === null) return;
                  event.preventDefault();
                  target.focus();
                },
              })}
        >
          <DialogHeader className="nx-pb-site-settings__header">
            <DialogTitle>{SETTINGS_TITLE}</DialogTitle>
            <DialogDescription className="nx-pb-setting__note">
              {SETTINGS_INTRO}
            </DialogDescription>
          </DialogHeader>
          <div className="nx-pb-site-settings__body">
            <SiteSettingsTabs
              site={site}
              breakpoints={breakpoints}
              initialTab={initialTab}
              guard={leave}
              onClose={() => leave.request({ kind: "close" })}
            />
          </div>
        </DialogContent>
      </Dialog>
      <AlertDialog
        open={leave.asking}
        onOpenChange={asking => {
          if (!asking) leave.keepEditing();
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {DISCARD_WORDS[leave.discarding].title}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {DISCARD_WORDS[leave.discarding].description}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep editing</AlertDialogCancel>
            <AlertDialogAction onClick={leave.discard}>
              Discard
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/** Where leaving goes: closing. */
interface Leave {
  kind: "close";
}

/** What leaving would discard, and how the question says so. */
const DISCARD_WORDS = {
  breakpoints: {
    title: "Discard your screen size changes?",
    description:
      "They have not been saved. The site keeps the screen sizes it has.",
  },
  code: {
    title: "Discard your code changes?",
    description: "They have not been saved. The site keeps the code it has.",
  },
  both: {
    title: "Discard your screen size and code changes?",
    description:
      "Neither has been saved. The site keeps the screen sizes and the code it has.",
  },
  general: {
    title: "Discard your changes?",
    description:
      "They have not been saved. The site keeps the settings it has.",
  },
} as const;

/** Which drafts leaving would discard. */
function discardingOf(
  breakpoints: boolean,
  code: boolean,
  general: boolean
): keyof typeof DISCARD_WORDS {
  if (general) return "general";
  if (breakpoints && code) return "both";
  return code ? "code" : "breakpoints";
}

/**
 * What each tab tells the screen around it: whether it holds a draft, and
 * whether a save is in flight. The dialog asks before closing over a draft
 * and stays open while a save runs; the admin page has nothing to close.
 */
export interface SettingsGuard {
  setEditing: (editing: boolean) => void;
  setSaving: (saving: boolean) => void;
  setEditingCode: (editing: boolean) => void;
  setSavingCode: (saving: boolean) => void;
  setEditingGeneral: (editing: boolean) => void;
  setSavingGeneral: (saving: boolean) => void;
}

/**
 * Closing Settings while a tab holds a draft asks first, since closing takes
 * the draft away. While a save is in flight it does not close: the write
 * must answer on screen, and a "discard" could not stop it reaching the site.
 */
function useLeaveGuard(onOpenChange: (open: boolean) => void, open: boolean) {
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editingCode, setEditingCode] = useState(false);
  const [savingCode, setSavingCode] = useState(false);
  const [editingGeneral, setEditingGeneral] = useState(false);
  const [savingGeneral, setSavingGeneral] = useState(false);
  const [pending, setPending] = useState<Leave | null>(null);
  // Closed from outside (the editor giving way to its narrow-window notice),
  // the drafts went with the dialog, so nothing is left to guard.
  useEffect(() => {
    if (open) return;
    setEditing(false);
    setSaving(false);
    setEditingCode(false);
    setSavingCode(false);
    setEditingGeneral(false);
    setSavingGeneral(false);
    setPending(null);
  }, [open]);
  return {
    asking: pending !== null,
    // What a discard would throw away: every draft open, as a breakpoint
    // draft stays while the code is open over it.
    discarding: discardingOf(editing, editingCode, editingGeneral),
    setEditing,
    setSaving,
    setEditingCode,
    setSavingCode,
    setEditingGeneral,
    setSavingGeneral,
    request: (leave: Leave): void => {
      if (saving || savingCode || savingGeneral) return;
      if (editing || editingCode || editingGeneral) {
        setPending(leave);
        return;
      }
      onOpenChange(false);
    },
    keepEditing: (): void => setPending(null),
    discard: (): void => {
      setEditing(false);
      setEditingCode(false);
      setEditingGeneral(false);
      if (pending !== null) onOpenChange(false);
      setPending(null);
    },
  };
}

/**
 * The Settings screen's tabs, General, Screen sizes and Code, each with one
 * way to save: drawn by the admin's Settings page and by the builder's
 * dialog alike. Every tab stays mounted while another is shown, so a draft
 * on one survives a look at another.
 */
export function SiteSettingsTabs({
  site,
  breakpoints,
  initialTab = "general",
  guard,
  onClose,
}: {
  site: SiteSettingsQuery;
  breakpoints: SettingsBreakpoints;
  initialTab?: SettingsTab;
  guard: SettingsGuard;
  /** Closes the screen, where it can be closed (the builder's dialog). */
  onClose: () => void;
}): JSX.Element | null {
  const [asked, setTab] = useState<SettingsTab>(initialTab);
  // Fonts is shown by the right to change the site's design, which every
  // font write asks; the other tabs by the right to manage the site.
  const mayChangeDesign = useCan("update-site-style");
  // Without the tabs (a read that failed, or answered "not yours") nothing
  // is drafted or saving any more: a tab gone mid-save can no longer say so.
  const showsTabs = site.data?.mayManageSite === true;
  useEffect(() => {
    if (showsTabs) return;
    for (const clear of [
      guard.setEditing,
      guard.setSaving,
      guard.setEditingCode,
      guard.setSavingCode,
      guard.setEditingGeneral,
      guard.setSavingGeneral,
    ]) {
      clear(false);
    }
  }, [showsTabs, guard]);
  if (site.data === undefined) {
    return site.error === null ? null : (
      <div className="nx-pb-site-tab__failed">
        <AlertCircle
          className="nx-pb-setting__icon nx-pb-setting__icon--fixed nx-pb-site-tab__failed-icon"
          aria-hidden="true"
        />
        <span>{"The site's settings could not be loaded."}</span>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={site.refetch}
        >
          Retry
        </Button>
      </div>
    );
  }
  const read = site.data;
  const shown = settingsTabsShown({
    manageSite: read.mayManageSite,
    changeDesign: mayChangeDesign,
  });
  // Someone who may change none of them is told so, rather than meeting a
  // gear that does nothing.
  const first = shown[0];
  if (first === undefined) {
    return <p className="nx-pb-setting__note">{SETTINGS_NOT_YOURS}</p>;
  }
  // The tab asked for where it is shown, else the first one shown: a link
  // to a tab this person may not see lands on one they may.
  const tab = shown.includes(asked) ? asked : first;
  const manager: SettingsBreakpoints = {
    // Read with the site permission, as their write is, so a role that may
    // manage them sees them without Design's read.
    value: read.breakpoints ?? breakpoints.value,
    // Not while the read is refreshing: a cached set opened as a draft and
    // saved later would overwrite a newer one.
    status: site.fetching ? "loading" : "ready",
    onSave: async next => {
      const answer = await breakpoints.onSave(next);
      site.refetch();
      return typeof answer === "string" ? answer : undefined;
    },
    refresh: breakpoints.refresh,
  };
  return (
    <Tabs
      value={tab}
      onValueChange={next => setTab(next as SettingsTab)}
      className="nx-pb-settings-tabs"
    >
      <TabsList className="nx-pb-settings-tabs__list">
        {shown.map(id => (
          <TabsTrigger key={id} value={id}>
            {SETTINGS_TABS[id]}
          </TabsTrigger>
        ))}
      </TabsList>
      {/* A tab this person may not see is not drawn at all. */}
      {shown.includes("general") ? (
        <TabsContent value="general" forceMount hidden={tab !== "general"}>
          <GeneralTab
            onEditingChange={guard.setEditingGeneral}
            onSavingChange={guard.setSavingGeneral}
          />
        </TabsContent>
      ) : null}
      {shown.includes("fonts") ? (
        <TabsContent value="fonts" forceMount hidden={tab !== "fonts"}>
          <SiteFontsTab />
        </TabsContent>
      ) : null}
      {shown.includes("screenSizes") ? (
        <TabsContent
          value="screenSizes"
          forceMount
          hidden={tab !== "screenSizes"}
        >
          <ScreenSizesTab
            read={read}
            reread={site.refetch}
            breakpoints={manager}
            onEditingBreakpoints={guard.setEditing}
            onSavingBreakpoints={guard.setSaving}
            onClose={onClose}
          />
        </TabsContent>
      ) : null}
      {shown.includes("code") ? (
        <TabsContent value="code" forceMount hidden={tab !== "code"}>
          <CodeTab
            read={read}
            reread={site.refetch}
            refreshStyle={breakpoints.refresh}
            code={{
              onEditingChange: guard.setEditingCode,
              onSavingChange: guard.setSavingCode,
            }}
          />
        </TabsContent>
      ) : null}
    </Tabs>
  );
}

/** The tabs, in the order the screen shows them. */
const SETTINGS_TAB_ORDER: readonly SettingsTab[] = [
  "general",
  "fonts",
  "screenSizes",
  "code",
];

/**
 * The tabs this person may see, in the screen's order: Fonts by the right to
 * change the site's design, the others by the right to manage the site. The
 * one place a tab's gate is decided; each write still asks its own
 * permission on the server, so this is what is drawn, not what is allowed.
 *
 * @param may - The two rights the tabs are shown by
 * @returns The tabs shown, none for someone with neither
 */
export function settingsTabsShown(may: {
  manageSite: boolean;
  changeDesign: boolean;
}): SettingsTab[] {
  return SETTINGS_TAB_ORDER.filter(id =>
    id === "fonts" ? may.changeDesign : may.manageSite
  );
}

/** Screen sizes: the site's breakpoints, saved with the editor's own Save. */
function ScreenSizesTab({
  read,
  reread,
  breakpoints,
  onEditingBreakpoints,
  onSavingBreakpoints,
  onClose,
}: {
  read: SiteSettingsRead;
  reread: () => void;
  breakpoints: SettingsBreakpoints;
  onEditingBreakpoints: (editing: boolean) => void;
  onSavingBreakpoints: (saving: boolean) => void;
  onClose: () => void;
}): JSX.Element {
  const { refresh, ...manager } = breakpoints;
  const removal = useBreakpointRemoval({
    current: manager.value,
    save: async next => {
      const answer = await manager.onSave(next);
      return typeof answer === "string" ? answer : undefined;
    },
    removals: read.removals,
    undoable: read.undoable,
    reread,
    refreshStyle: refresh,
  });
  const undo = useBreakpointUndo({
    undoable: read.undoable,
    removals: read.removals,
    reread,
    refreshStyle: refresh,
  });
  // A step that asks or works has the tab to itself: a removal's first, then
  // an undo's.
  const takesOver = removal.takesOver || undo.takesOver;
  // Counted up to open the breakpoint editor from a step, once it gives way.
  const [editRequest, setEditRequest] = useState(0);
  // The editor's own save is hidden under a removal's steps while they ask
  // before saving: then leaving waits only on a request a step has out, and
  // a confirmation on screen can be left, asking first as a draft is.
  const [editorSaving, setEditorSaving] = useState(false);
  const saving = takesOver ? removal.inFlight || undo.inFlight : editorSaving;
  useEffect(() => {
    onSavingBreakpoints(saving);
  }, [saving, onSavingBreakpoints]);
  // Reloaded, the editor starts again from the stored set, with no draft.
  const steps = {
    ...removal,
    reload: (): void => {
      onEditingBreakpoints(false);
      removal.reload();
    },
  };
  return (
    <div className="nx-pb-site-tab">
      <section
        aria-labelledby="settings-breakpoints-title"
        className="nx-pb-page-settings__section"
      >
        <h3 id="settings-breakpoints-title" className="nx-pb-setting__title">
          {SCREEN_SIZE_WORDS.screenSizes}
        </h3>
        <p className="nx-pb-setting__note">
          Widths your styles can change at. Each applies at that width and
          below.
        </p>
        <BreakpointSteps
          removal={steps}
          undo={undo}
          current={manager.value}
          onClose={onClose}
          onEditBreakpoints={() => setEditRequest(value => value + 1)}
        />
        {/* Kept mounted under a step, so Back returns to the draft as it was. */}
        <div hidden={takesOver}>
          <BreakpointManager
            key={removal.generation}
            {...manager}
            onSave={removal.save}
            {...(removal.blocked === undefined
              ? {}
              : { blocked: removal.blocked })}
            tags={undo.putBack}
            editRequest={editRequest}
            onEditingChange={editing => {
              onEditingBreakpoints(editing);
              removal.editing(editing);
              undo.editing(editing);
            }}
            onSavingChange={setEditorSaving}
          />
        </div>
      </section>
    </div>
  );
}

/**
 * Code: the site's own code, then, closed until opened, "For developers"
 * with the CSS variable prefix, which steps aside while the code is open.
 */
function CodeTab({
  read,
  reread,
  refreshStyle,
  code,
}: {
  read: SiteSettingsRead;
  /** Reads the settings again, after the prefix is saved. */
  reread: () => void;
  /** Reads the site style again, so the canvas follows a new prefix. */
  refreshStyle: () => void;
  code: Omit<ComponentProps<typeof SiteCodeSection>, "onOpenChange">;
}): JSX.Element {
  // While the code is open, "For developers" steps aside.
  const [codeOpen, setCodeOpen] = useState(false);
  return (
    <div className="nx-pb-site-tab">
      <SiteCodeSection {...code} onOpenChange={setCodeOpen} />
      {codeOpen || read.prefix === undefined ? null : (
        <details className="nx-pb-settings-developers">
          <summary className="nx-pb-settings-developers__summary">
            {FOR_DEVELOPERS}
          </summary>
          <SiteCssPrefixSetting
            prefix={read.prefix}
            reread={reread}
            refreshStyle={refreshStyle}
          />
        </details>
      )}
    </div>
  );
}

/** Whether an undo, going or finished, puts back removal `runId`. */
function undoes(step: UndoStep, runId: string): boolean {
  return (
    (step.kind === "undoing" ||
      step.kind === "undone" ||
      step.kind === "left") &&
    step.undoes === runId
  );
}

/**
 * What the Site tab shows of a removal and its undo above the breakpoint
 * list: the step that takes the list's place while one asks or works (a
 * removal's first), else their rows. The removal's own finished row offers
 * its undo where it is the one on offer; otherwise the undo's row does.
 */
function BreakpointSteps({
  removal,
  undo,
  current,
  onClose,
  onEditBreakpoints,
}: {
  removal: BreakpointRemoval;
  undo: BreakpointUndo;
  current: BreakpointSet;
  onClose: () => void;
  onEditBreakpoints: () => void;
}): JSX.Element {
  if (removal.takesOver) {
    return (
      <RemovalStepPanel
        removal={removal}
        current={current}
        baseLabel={BASE_DEVICE_LABEL}
        onClose={onClose}
      />
    );
  }
  if (undo.takesOver) {
    return (
      <UndoStepPanel
        undo={undo}
        onClose={onClose}
        onEditBreakpoints={onEditBreakpoints}
      />
    );
  }
  const shownRun =
    removal.step.kind === "done" || removal.step.kind === "left"
      ? removal.step.runId
      : undefined;
  const offered = undo.offered;
  // A finished removal this tab saw gives way to its undo, going or done, so
  // the tab never says at once that a breakpoint was removed and is back.
  const undoneHere = shownRun !== undefined && undoes(undo.step, shownRun);
  return (
    <>
      {undoneHere ? null : (
        <RemovalStatusRow
          removal={removal}
          {...(offered !== undefined && shownRun === offered.runId
            ? {
                offer: {
                  hint: undoableHint(offered),
                  undo: () => undo.ask(offered),
                },
              }
            : {})}
        />
      )}
      <UndoStatusRow
        undo={undo}
        offerHere={shownRun === undefined && removal.step.kind !== "resumed"}
      />
    </>
  );
}
