/**
 * Help: the editor's keyboard shortcuts and where its documentation is.
 *
 * A modal rather than a panel, so it never reserves a region and shrinks the
 * canvas. It holds the keyboard while it is open, so a key pressed in it does
 * not edit the page behind it, and Radix keeps focus inside it and closes it on
 * Escape; focus then goes back to the control that opened it.
 *
 * @module help-dialog
 */
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  detectApplePlatform,
  useActiveShortcuts,
  type ActiveShortcut,
} from "@nextlyhq/ui";
import * as React from "react";

import { EDITOR_WORDS } from "../glossary/editor-words";

import { PAGE_BUILDER_DOCS } from "./docs-links";
import { helpShortcuts, type ShortcutRow } from "./help-shortcuts";
import { useModalKeyboardHold } from "./modal-keyboard-hold";

/**
 * Keys that are not bindings in any registry, so no registry can report them:
 * the platform's own context-menu key, which the browser turns into the same
 * event a right-click sends. Listed by hand, and only these.
 *
 * The row says where it works because it does not work everywhere: the event
 * comes from whatever holds focus, and reaches a block's menu only when that is
 * a link or button inside the block. With focus on the canvas or on a block
 * with no control in it, the key does nothing, and a row promising the menu
 * would mislead.
 */
const PLATFORM_KEYS: readonly ShortcutRow[] = [
  {
    description: "Open the block's menu from a link or button inside it",
    keys: ["Shift+F10", "Menu key"],
  },
];

function ShortcutList({ rows }: { rows: readonly ShortcutRow[] }) {
  const headingId = React.useId();
  return (
    <section aria-labelledby={headingId} className="space-y-2">
      <h2 id={headingId} className="text-sm font-semibold">
        Keyboard shortcuts
      </h2>
      <dl className="space-y-1.5 text-sm">
        {rows.map(row => (
          <div
            key={row.description}
            className="flex items-baseline justify-between gap-4"
          >
            <dt>{row.description}</dt>
            <dd className="flex shrink-0 gap-1">
              {row.keys.map(key => (
                <kbd
                  key={key}
                  className="rounded border border-[color:var(--nx-builder-border)] px-1.5 py-0.5 font-mono text-xs"
                >
                  {key}
                </kbd>
              ))}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

/** The rail's single-letter panel keys: whether they are on, and the setter. */
export interface PanelKeysSetting {
  on: boolean;
  onChange: (on: boolean) => void;
  /**
   * The keys this editor's rail registers while they are on. Help lists these
   * rather than the panel keys the shared manager holds, which include a
   * second editor's on the same page.
   */
  shortcuts: readonly ActiveShortcut[];
  /** The layer they register in: this editor's own. */
  layer: string;
  /**
   * The name every editor's panel-key layer begins with. Help leaves all of
   * them to `shortcuts`, a second editor's included.
   */
  family: string;
}

/**
 * The bindings Help lists: the manager's, with the panel keys taken from this
 * editor alone, and only while they are on. Last, so a binding above them that
 * takes the same key still wins its row, as it wins the key.
 */
function listedShortcuts(
  active: readonly ActiveShortcut[],
  panelKeys: PanelKeysSetting | undefined
): readonly ActiveShortcut[] {
  if (panelKeys === undefined) return active;
  const panelKeysOf = (shortcut: ActiveShortcut) =>
    shortcut.layer.startsWith(panelKeys.family);
  const others = active.filter(shortcut => !panelKeysOf(shortcut));
  const own = panelKeys.on ? panelKeys.shortcuts : [];
  // In this editor's own layer's place in the manager's order, so a binding
  // below it never takes its rows and one above it still does; last where it
  // registered none.
  const at = active.findIndex(shortcut => shortcut.layer === panelKeys.layer);
  if (at === -1) return [...others, ...own];
  const before = active.slice(0, at).filter(shortcut => !panelKeysOf(shortcut));
  return [...before, ...own, ...others.slice(before.length)];
}

/** Where the panel keys are turned off: here, or one line saying where. */
function PanelKeysPlace({
  switchHere,
}: {
  switchHere: React.ReactNode;
}): React.ReactNode {
  if (switchHere !== undefined) return switchHere;
  return (
    <p className="text-xs text-muted-foreground">
      Turn single-letter shortcuts on or off in Settings.
    </p>
  );
}

export interface HelpDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * Where focus goes when Help closes: the control that opened it.
   *
   * Radix returns focus to a dialog's own trigger, and Help has none — it
   * opens from the rail, outside the dialog — so without this, closing it
   * left focus on the page's body and a keyboard author back at the top.
   */
  returnFocus?: () => HTMLElement | null;
  /**
   * The panel keys, where the editor has them: Help lists them while they
   * are on. Their switch is in Settings, where the editor's preferences are,
   * and Help says so.
   */
  panelKeys?: PanelKeysSetting;
  /**
   * The panel keys' switch, drawn here only where the host draws no
   * Settings to hold it, so they can always be turned off (WCAG 2.1.4).
   */
  panelKeysSwitch?: React.ReactNode;
}

export function HelpDialog({
  open,
  onOpenChange,
  returnFocus,
  panelKeys,
  panelKeysSwitch,
}: HelpDialogProps): React.JSX.Element {
  useModalKeyboardHold("builder-help-modal", open);
  // Every binding in effect, the editor's and the page's around it: a
  // provider nested on the page's target shares the page's manager. The hold
  // above binds nothing, so it hides nothing from the list.
  const active = useActiveShortcuts();

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-h-[80vh] overflow-y-auto sm:max-w-lg"
        onCloseAutoFocus={event => {
          const target = returnFocus?.();
          if (!target) return;
          event.preventDefault();
          target.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{EDITOR_WORDS.help}</DialogTitle>
          <DialogDescription>
            Keyboard shortcuts for the Page Builder, and where to read more.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-5">
          {/* The platform is read here, where the content draws only once the
              dialog is open — always in a browser, after hydration. */}
          <ShortcutList
            rows={[
              ...helpShortcuts(
                listedShortcuts(active, panelKeys),
                detectApplePlatform()
              ),
              ...PLATFORM_KEYS,
            ]}
          />
          {panelKeys === undefined ? null : (
            <PanelKeysPlace switchHere={panelKeysSwitch} />
          )}
          <section aria-label="Documentation" className="space-y-2">
            <h2 className="text-sm font-semibold">Documentation</h2>
            <ul className="space-y-1 text-sm">
              {PAGE_BUILDER_DOCS.map(link => (
                <li key={link.href}>
                  <a
                    href={link.href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="underline underline-offset-2"
                  >
                    {link.label}
                  </a>
                </li>
              ))}
            </ul>
          </section>
        </div>
      </DialogContent>
    </Dialog>
  );
}
