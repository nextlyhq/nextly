"use client";

/**
 * "Publish design changes", under the Design panel's title while design
 * changes wait to be published: its count, and the list of each change with
 * its old and new value, to publish them all or discard all or one.
 *
 * A change made in the Design panel (a color, a font, a text size, a spacing
 * value, a style) is drawn at once in the builder and in Preview, and reaches
 * visitors only once it is published here, or with a page's Publish, which
 * offers it. Nothing shows while nothing waits.
 *
 * The list is the editor's read of the site style, made fresh as it opens,
 * once every save still held for the author's pause is written, so it lists
 * the edit just made. A publish names each change as listed: where someone
 * changed one since, the server refuses the whole publish and says who, and
 * the list shows the site as it is now.
 *
 * Someone who may not change the site's design sees the list without its
 * buttons: the builder draws these changes for them too.
 *
 * @module admin/editor/design/publish-design-changes
 */
import { BuilderPopoverContent } from "@nextlyhq/builder/shell";
import { Button, Popover, PopoverTrigger } from "@nextlyhq/ui";
import { ArrowRight } from "lucide-react";
import * as React from "react";
import { createPortal } from "react-dom";

import type { SiteStyleData } from "../../../site-style";

import {
  useDesignChanges,
  useSettle,
  type DesignChangeItem,
  type DesignChanges,
} from "./design-changes";
import { useDesignChangesSlot } from "./design-panel";

/** The words this control says, in one place for its tests. */
export const DESIGN_CHANGES_WORDS = {
  button: (count: number): string =>
    `Publish design changes · ${String(count)}`,
  title: "Design changes not published",
  hint: "You see these in the builder and in Preview. Visitors see them after you publish.",
  readOnly: "Only someone who can change the site's design can publish these.",
  discard: "Discard",
  discardName: (name: string): string => `Discard the change to ${name}`,
  discardAll: "Discard all",
  discardAllAsk: (count: number): string =>
    count === 1
      ? "Discard this change? The builder goes back to the published value."
      : `Discard all ${String(count)} changes? The builder goes back to the published values.`,
  keep: "Keep",
  publish: (count: number): string =>
    count === 1 ? "Publish 1 change" : `Publish ${String(count)} changes`,
  working: "Working…",
  retry: "Try again",
} as const;

/**
 * The control where the site's design is edited: in a Design panel, drawn
 * into its row under the title, with the panel keeping whether its list is
 * open; elsewhere (the Fonts page), drawn where it is placed.
 */
export function PublishDesignChangesInHeader({
  defaults,
}: {
  defaults: SiteStyleData | undefined;
}): React.JSX.Element | null {
  const place = useDesignChangesSlot();
  const changes = useDesignChanges(defaults);
  if (place === undefined) {
    return <PublishDesignChangesView changes={changes} />;
  }
  if (place.element === null) return null;
  return createPortal(
    <PublishDesignChangesView
      changes={changes}
      open={place.open}
      onOpenChange={place.setOpen}
    />,
    place.element
  );
}

/** What is in flight: a publish, a discard of all, or of one by key. */
type Busy = null | "publish" | "discard-all" | { readonly one: string };

/** The control over a given set of changes: drawn by tests as it is. */
export function PublishDesignChangesView({
  changes,
  open: shown,
  onOpenChange,
}: {
  changes: DesignChanges;
  /** Whether the list is open, where its owner keeps it; else kept here. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}): React.JSX.Element | null {
  const { items, mayChange, settle, publish, discard } = changes;
  const [ownOpen, setOwnOpen] = React.useState(false);
  const open = shown ?? ownOpen;
  const setOpen = onOpenChange ?? setOwnOpen;
  const [busy, setBusy] = React.useState<Busy>(null);
  const [problem, setProblem] = React.useState<string | null>(null);
  const [asking, setAsking] = React.useState(false);
  // While the list opens, every held save is written and the site style read
  // again: nothing is published or discarded from the list before that read
  // is made, nor after it fails, until it is made again.
  const read = useSettle(settle);
  const { phase, start, reset } = read;
  // A list open as it mounts (the panel keeps it open across a discard's
  // remount) makes its read as it appears.
  React.useEffect(() => {
    if (open && phase === "idle") start();
  }, [open, phase, start]);
  const trigger = React.useRef<HTMLButtonElement>(null);

  const run = React.useCallback(
    async (what: Exclude<Busy, null>, act: () => Promise<void>) => {
      setBusy(what);
      setProblem(null);
      try {
        await act();
      } catch (error) {
        setProblem(error instanceof Error ? error.message : String(error));
      } finally {
        setBusy(null);
        setAsking(false);
      }
    },
    []
  );

  // Nothing waits, and the list is not open: nothing to show.
  if (items.length === 0 && !open) return null;

  const changeOpen = (next: boolean) => {
    setOpen(next);
    setAsking(false);
    if (!next) {
      setProblem(null);
      reset();
      return;
    }
    // Every held save written first, so the list holds the edit just made.
    start();
  };
  const settling = phase !== "ready";
  const working = busy !== null || settling;

  return (
    <div className="nx-pb-design-changes">
      <Popover open={open} onOpenChange={changeOpen}>
        <PopoverTrigger asChild>
          <button
            ref={trigger}
            type="button"
            className="nx-pb-design-changes__button"
            disabled={items.length === 0}
          >
            {DESIGN_CHANGES_WORDS.button(items.length)}
          </button>
        </PopoverTrigger>
        <BuilderPopoverContent
          align="start"
          className="nx-pb-design-changes__list-pop"
          aria-label={DESIGN_CHANGES_WORDS.title}
        >
          <p className="nx-pb-design-changes__title">
            {DESIGN_CHANGES_WORDS.title}
          </p>
          <p className="nx-pb-design-changes__hint">
            {DESIGN_CHANGES_WORDS.hint}
          </p>
          <ul className="nx-pb-design-changes__rows">
            {items.map(item => (
              <ChangeRow
                key={item.key}
                item={item}
                mayChange={mayChange}
                disabled={working}
                busy={
                  typeof busy === "object" &&
                  busy !== null &&
                  busy.one === item.key
                }
                onDiscard={() =>
                  void run({ one: item.key }, () => discard([item]))
                }
              />
            ))}
          </ul>
          {problem === null ? null : (
            <p role="alert" className="nx-pb-design-changes__problem">
              {problem}
            </p>
          )}
          {phase === "failed" ? (
            <div className="nx-pb-design-changes__footer">
              <p role="alert" className="nx-pb-design-changes__problem">
                {read.problem}
              </p>
              <Button type="button" variant="outline" size="sm" onClick={start}>
                {DESIGN_CHANGES_WORDS.retry}
              </Button>
            </div>
          ) : null}
          <ChangesFooter
            mayChange={mayChange}
            asking={asking}
            setAsking={setAsking}
            count={items.length}
            busy={busy}
            settling={settling}
            onDiscardAll={() => void run("discard-all", () => discard(items))}
            onPublish={() =>
              void run("publish", async () => {
                await publish(items);
                // With nothing left waiting the button goes, so focus
                // goes to the panel's open tab rather than the page.
                const tab = trigger.current
                  ?.closest("section")
                  ?.querySelector<HTMLElement>(
                    '[role="tab"][aria-selected="true"]'
                  );
                setOpen(false);
                requestAnimationFrame(() => tab?.focus());
              })
            }
          />
        </BuilderPopoverContent>
      </Popover>
    </div>
  );
}

/**
 * The list's foot: Discard all and Publish, the question Discard all asks
 * first, or, for someone who may not change the design, why there is none.
 */
function ChangesFooter({
  mayChange,
  asking,
  setAsking,
  count,
  busy,
  settling,
  onDiscardAll,
  onPublish,
}: {
  mayChange: boolean;
  asking: boolean;
  setAsking: (asking: boolean) => void;
  count: number;
  busy: Busy;
  /** The list is still being read as it opens. */
  settling: boolean;
  onDiscardAll: () => void;
  onPublish: () => void;
}): React.JSX.Element {
  const working = busy !== null || settling;
  if (!mayChange) {
    return (
      <p className="nx-pb-design-changes__hint">
        {DESIGN_CHANGES_WORDS.readOnly}
      </p>
    );
  }
  if (asking) {
    return (
      <div className="nx-pb-design-changes__footer">
        <p className="nx-pb-design-changes__ask">
          {DESIGN_CHANGES_WORDS.discardAllAsk(count)}
        </p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={working}
          onClick={() => setAsking(false)}
        >
          {DESIGN_CHANGES_WORDS.keep}
        </Button>
        <Button
          type="button"
          variant="destructive"
          size="sm"
          disabled={working}
          onClick={onDiscardAll}
        >
          {busy === "discard-all"
            ? DESIGN_CHANGES_WORDS.working
            : DESIGN_CHANGES_WORDS.discardAll}
        </Button>
      </div>
    );
  }
  return (
    <div className="nx-pb-design-changes__footer">
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={working || count === 0}
        onClick={() => setAsking(true)}
      >
        {DESIGN_CHANGES_WORDS.discardAll}
      </Button>
      <Button
        type="button"
        size="sm"
        disabled={working || count === 0}
        onClick={onPublish}
      >
        {busy === "publish"
          ? DESIGN_CHANGES_WORDS.working
          : DESIGN_CHANGES_WORDS.publish(count)}
      </Button>
    </div>
  );
}

/** One change: its name, its old and new value, and its Discard. */
function ChangeRow({
  item,
  mayChange,
  disabled,
  busy,
  onDiscard,
}: {
  item: DesignChangeItem;
  mayChange: boolean;
  disabled: boolean;
  busy: boolean;
  onDiscard: () => void;
}): React.JSX.Element {
  return (
    <li className="nx-pb-design-changes__row" data-design-change={item.key}>
      <DesignChangeText item={item} />
      {mayChange ? (
        <button
          type="button"
          className="nx-pb-design-changes__discard"
          aria-label={DESIGN_CHANGES_WORDS.discardName(item.name)}
          disabled={disabled}
          onClick={onDiscard}
        >
          {busy ? DESIGN_CHANGES_WORDS.working : DESIGN_CHANGES_WORDS.discard}
        </button>
      ) : null}
    </li>
  );
}

/**
 * One change's name and its old and new value, a line per part that
 * differs: what the list and the page's Publish both say of a change.
 */
export function DesignChangeText({
  item,
}: {
  item: DesignChangeItem;
}): React.JSX.Element {
  return (
    <div className="nx-pb-design-changes__change">
      <span className="nx-pb-design-changes__name">{item.name}</span>
      {item.lines.map((line, at) => (
        <span key={at} className="nx-pb-design-changes__line">
          {line.part === "" ? null : (
            <span className="nx-pb-design-changes__part">{line.part}</span>
          )}
          {line.from === "" && line.to === "" ? null : (
            <>
              <span className="nx-pb-design-changes__from">{line.from}</span>
              <ArrowRight
                role="img"
                aria-label="to"
                size={12}
                className="nx-pb-design-changes__arrow"
              />
              <span className="nx-pb-design-changes__to">{line.to}</span>
            </>
          )}
        </span>
      ))}
    </div>
  );
}
