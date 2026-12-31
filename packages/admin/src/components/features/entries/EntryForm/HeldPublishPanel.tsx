"use client";

/**
 * "Ready to publish?" in its held state: what a held Publish opens when it is
 * pressed. It says what blocks publishing (the part not approved yet, or not
 * submitted), where the part stands and since when, and who can move it on;
 * then "Publish without review…" for a person who may publish past the
 * workflow, and Close.
 *
 * Where it opens follows the editor's width (`document-panel-mode`):
 *
 * - docked (a screen wide enough for the Document panel): under the header,
 *   its right edge on Publish's, so the title and status line stay in view;
 * - floating (a narrower screen, such as 1024px with the sidebar): hanging
 *   from Publish;
 * - sheet (a phone): a sheet from the bottom of the screen.
 *
 * It is a modal dialog at every width, as WAI-ARIA's dialog pattern draws
 * one: focus moves into it as it opens, so a screen reader says its name and
 * what blocks publishing; Tab and Shift+Tab stay inside it; and Escape, Close,
 * or a press outside it (Publish again among them) close it and hand focus
 * back to Publish.
 *
 * @module components/features/entries/EntryForm/HeldPublishPanel
 */

import { Popover, PopoverAnchor, PopoverContent } from "@nextlyhq/ui";
import {
  useId,
  useRef,
  type JSX,
  type KeyboardEvent,
  type RefObject,
} from "react";

import { Users, X, XCircle, Zap } from "@admin/components/icons";
import {
  Button,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from "@admin/components/ui";
import { useAdminDateFormatter } from "@admin/hooks/useAdminDateFormatter";

import { STATUS_LINE_ATTRIBUTE } from "../review/ReviewStatusLine";

import type { PublishHold } from "./document-actions";
import type { DocumentPanelMode } from "./document-panel-mode";

/** The way past the workflow the panel offers, where the person holds it. */
export interface HeldPanelEscape {
  label: string;
  onSelect: () => void;
}

export interface HeldPublishPanelProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  hold: PublishHold;
  /** "Publish without review…", where it is offered and nothing holds it. */
  escape: HeldPanelEscape | undefined;
  /** How the editor lays out at its width, which decides where it opens. */
  panelMode: DocumentPanelMode;
  /** Publish's own press, which it hangs from and hands focus back to. */
  pressRef: RefObject<HTMLButtonElement | null>;
}

/** How wide it opens beside Publish, as the design draws it, never past the screen. */
const PANEL_WIDTH = "w-[26rem] max-w-[calc(100vw-2rem)]";

export function HeldPublishPanel(props: HeldPublishPanelProps): JSX.Element {
  const titleId = useId();
  const summaryId = useId();
  const blockId = useId();
  const contentRef = useRef<HTMLDivElement | null>(null);
  const close = () => props.onOpenChange(false);
  const body = (
    <PanelBody {...props} ids={{ titleId, summaryId, blockId }} close={close} />
  );
  // Focus goes to the panel itself rather than its first button, so what is
  // read on opening is its name and what blocks publishing, not "Close".
  const focusPanel = (event: Event) => {
    event.preventDefault();
    contentRef.current?.focus();
  };
  const described = `${summaryId} ${blockId}`;
  // Every way it closes hands focus back to Publish, the control that opened
  // it: a modal dialog leaves nothing else focused to return to.
  const backToPublish = (event: Event) => {
    event.preventDefault();
    props.pressRef.current?.focus();
  };
  // A press on Publish itself closes it by the press's own toggle; dismissed
  // here as well, the same press would open it again.
  const pressOnPublish = (event: Event) => {
    const target = event.target;
    if (target instanceof Node && props.pressRef.current?.contains(target)) {
      event.preventDefault();
    }
  };
  // Focus first lands on the panel itself, ahead of its controls: Shift+Tab
  // from there goes round to the last of them, as Tab from the last comes
  // round to the first.
  const wrapFromPanel = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Tab" || !event.shiftKey) return;
    if (event.target !== contentRef.current) return;
    const controls = tabbableIn(contentRef.current);
    const last = controls[controls.length - 1];
    if (last === undefined) return;
    event.preventDefault();
    last.focus();
  };

  if (props.panelMode === "sheet") {
    return (
      <Sheet open={props.open} onOpenChange={props.onOpenChange}>
        <SheetContent
          ref={contentRef}
          side="bottom"
          tabIndex={-1}
          // Named and described by the panel's own words, whose ids the
          // body sets in place of the sheet's.
          aria-labelledby={titleId}
          aria-describedby={described}
          data-held-publish="sheet"
          // As tall as its words, up to most of the screen: beyond that the
          // list scrolls between the heading and the buttons.
          className="flex max-h-[85dvh] flex-col gap-0 rounded-t-xl p-0 pb-[env(safe-area-inset-bottom)]"
          onOpenAutoFocus={focusPanel}
          onCloseAutoFocus={backToPublish}
          onKeyDown={wrapFromPanel}
        >
          {body}
        </SheetContent>
      </Sheet>
    );
  }

  return (
    <Popover open={props.open} onOpenChange={props.onOpenChange} modal>
      <PopoverAnchor
        virtualRef={{
          current: {
            getBoundingClientRect: () =>
              anchorRect(props.pressRef.current, props.panelMode),
          },
        }}
      />
      <PopoverContent
        ref={contentRef}
        side="bottom"
        align="end"
        sideOffset={8}
        tabIndex={-1}
        aria-labelledby={titleId}
        aria-describedby={described}
        data-held-publish={props.panelMode === "docked" ? "below" : "hanging"}
        // Never taller than the room below Publish: a long list of who it
        // waits for scrolls between the heading and the buttons, which stay
        // on screen.
        className={`${PANEL_WIDTH} flex max-h-[var(--radix-popover-content-available-height)] flex-col p-0`}
        onOpenAutoFocus={focusPanel}
        onInteractOutside={pressOnPublish}
        onCloseAutoFocus={backToPublish}
        onKeyDown={wrapFromPanel}
      >
        {body}
      </PopoverContent>
    </Popover>
  );
}

/**
 * The point the panel hangs from: the right edge of Publish (with its arrow,
 * which reads as one control), at the foot of the header's status line where
 * the editor docks its Document panel, and at Publish's own foot otherwise or
 * where no status line is drawn.
 */
function anchorRect(
  press: HTMLButtonElement | null,
  panelMode: DocumentPanelMode
): DOMRect {
  if (press === null) return new DOMRect();
  const control = press.closest("[data-publish-split]") ?? press;
  const { right, bottom } = control.getBoundingClientRect();
  const line =
    panelMode === "docked"
      ? press.ownerDocument.querySelector(`[${STATUS_LINE_ATTRIBUTE}]`)
      : null;
  const top = line === null ? bottom : line.getBoundingClientRect().bottom;
  return new DOMRect(right, Math.max(top, bottom), 0, 0);
}

/** The controls inside `root` that Tab reaches, in order. */
function tabbableIn(root: HTMLElement | null): HTMLElement[] {
  if (root === null) return [];
  return [
    ...root.querySelectorAll<HTMLElement>(
      'button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'
    ),
  ];
}

/** The panel's words and controls, the same in the sheet and beside Publish. */
function PanelBody({
  hold,
  escape,
  panelMode,
  ids,
  close,
}: HeldPublishPanelProps & {
  ids: { titleId: string; summaryId: string; blockId: string };
  close: () => void;
}): JSX.Element {
  const Title = panelMode === "sheet" ? SheetTitle : "h2";
  const Summary = panelMode === "sheet" ? SheetDescription : "p";
  return (
    <>
      <div className="flex shrink-0 items-start justify-between gap-3 border-b border-border px-5 py-4">
        <div className="min-w-0 space-y-0.5">
          <Title
            id={ids.titleId}
            className="text-base font-semibold text-foreground"
          >
            Ready to publish?
          </Title>
          <Summary id={ids.summaryId} className="text-sm text-muted-foreground">
            One thing blocks publishing.
          </Summary>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="-mr-2 -mt-1 h-8 w-8 shrink-0"
          // Named for what it closes: the footer's Close is the one "Close".
          aria-label="Close Ready to publish?"
          onClick={close}
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </Button>
      </div>
      {/* Focusable, so a list taller than the panel scrolls by keyboard too. */}
      <ul
        aria-label="Checks"
        tabIndex={0}
        className="min-h-0 overflow-y-auto px-5 py-4"
      >
        <li className="flex items-start gap-3">
          <XCircle
            className="mt-0.5 h-4 w-4 shrink-0 text-danger-text"
            aria-hidden="true"
          />
          <HoldWords hold={hold} id={ids.blockId} />
        </li>
      </ul>
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border px-5 py-3">
        {escape === undefined ? (
          <span />
        ) : (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="gap-1.5"
            onClick={() => {
              close();
              escape.onSelect();
            }}
          >
            <Zap className="h-3.5 w-3.5" aria-hidden="true" />
            {escape.label}
          </Button>
        )}
        <Button type="button" variant="outline" size="sm" onClick={close}>
          Close
        </Button>
      </div>
    </>
  );
}

/**
 * What blocks publishing, in the words read on opening: its title, that it
 * blocks, where the part stands and since when, and who can move it on.
 */
function HoldWords({ hold, id }: { hold: PublishHold; id: string }) {
  const { formatDate } = useAdminDateFormatter();
  const stage = hold.stage;
  const since =
    stage?.enteredAt == null
      ? ""
      : ` since ${formatDate(stage.enteredAt, { dateStyle: "medium", timeStyle: "short" }, stage.enteredAt)}`;
  const due =
    stage?.dueAt == null
      ? ""
      : `, due ${formatDate(stage.dueAt, { dateStyle: "medium" }, stage.dueAt)}`;
  const waiting =
    stage?.waitingFor == null ? "" : `, waiting for ${stage.waitingFor}`;
  return (
    <div id={id} className="min-w-0 flex-1 space-y-1">
      <p className="text-sm font-medium text-foreground">{hold.title}</p>
      <p className="text-xs font-medium text-danger-text">Blocks publishing</p>
      {stage === undefined ? null : (
        <p className="text-sm text-muted-foreground">
          {`${stage.label}${since}${waiting}${due}.`}
        </p>
      )}
      {hold.unblock === undefined ? null : (
        <p className="flex items-start gap-1.5 text-sm text-foreground">
          <Users className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          {hold.unblock}
        </p>
      )}
    </div>
  );
}
