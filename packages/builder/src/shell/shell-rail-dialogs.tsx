"use client";

/**
 * The shell's rail and the dialogs it opens: which panels it offers, the
 * help and Settings dialogs, and the host's request to open Settings.
 *
 * @module shell-rail-dialogs
 */
import * as React from "react";

import { isLeftPanel, topologyKey, type LeftPanel } from "../shell-state";

import {
  EditorRail,
  PANEL_KEYS_LAYER,
  panelKeyShortcuts,
  type EditorRailProps,
} from "./editor-rail";
import { HelpDialog, type PanelKeysSetting } from "./help-dialog";
import { useLatestCallback } from "./latest-callback";
import { PanelKeysSwitch } from "./panel-keys-switch";
import type { BuilderShellProps, SettingsDialogState } from "./shell-props";

/**
 * The panel set about to be rendered, named the same way a persisted layout
 * is keyed. Derived from what is shown because that is what decides the set;
 * the persisted key is derived from the layout's own ids, and the two meet at
 * `topologyKey` rather than being two spellings of one arrangement.
 */
export function panelTopology(
  openPanel: LeftPanel | null,
  inspectorShown: boolean
): string {
  return topologyKey([
    ...(openPanel === null ? [] : ["panel"]),
    "canvas",
    ...(inspectorShown ? ["inspector"] : []),
  ]);
}

/**
 * Whether the host can fill a panel. One predicate, so the rail's items and
 * the panel the layout reserves cannot answer differently.
 *
 * A name this shell does not know is never available, whatever the host
 * offers: a request from untyped code can still name a panel that was
 * renamed or removed, Settings among them, and there is no chrome to draw it
 * with.
 */
export function panelAvailability(
  availablePanels: readonly LeftPanel[] | undefined,
  /** A document the person may only read, whose shell offers no panel. */
  readOnly = false
): (panel: LeftPanel) => boolean {
  return panel =>
    !readOnly &&
    isLeftPanel(panel) &&
    (availablePanels === undefined || availablePanels.includes(panel));
}

/**
 * Opens a rail dialog from the item pressed, which focus returns to. One
 * function for the dialog's life, so the memoised rail is handed the same.
 */
function useOpening(
  dialog: ReturnType<typeof useRailDialog>
): (button: HTMLElement) => void {
  const { opener, setOpen } = dialog;
  return React.useCallback(
    (button: HTMLElement) => {
      opener.current = button;
      setOpen(true);
    },
    [opener, setOpen]
  );
}

/** What the shell hands the rail and its dialogs. */
type RailAndDialogsProps = Pick<
  EditorRailProps,
  "openPanel" | "isAvailable" | "onSelect" | "railRef"
> & {
  /** Draws nothing: a read-only document's shell has no left bar. */
  hidden?: boolean;
  active: boolean;
  renderSettings: BuilderShellProps["renderSettings"];
  /** Whether a panel key pressed now is this rail's to answer. */
  claimsKeys: () => boolean;
  panelKeys: Pick<PanelKeysSetting, "on" | "onChange">;
};

/**
 * The rail, with the dialogs its bottom items open: Help, and Settings where
 * the host draws one. They own their open state here, beside the items that
 * open them.
 *
 * Drawn again only when something they show changes. The shell renders again
 * for every change of what it holds, a selection among them, and hands this a
 * new rail ref, a new panel-key check and a new setting each time; those
 * functions are read when called (the rail's keys are registered as it draws,
 * so a key pressed after a render it skipped still acts on the newest
 * preferences), and the setting is handed on as its value, so the memoised
 * rail is handed the same props while only the selection moves. Nothing here
 * shows the selected block. `isAvailable` is read while drawing, so the shell
 * keeps it as one function for as long as the host's panels are the same.
 */
export function RailAndDialogs(
  props: RailAndDialogsProps
): React.JSX.Element | null {
  const railRef = useLatestCallback(props.railRef);
  const onSelect = useLatestCallback(props.onSelect);
  const claimsKeys = useLatestCallback(props.claimsKeys);
  const onKeysChange = useLatestCallback(props.panelKeys.onChange);
  if (props.hidden === true) return null;
  return (
    <KeptRailAndDialogs
      active={props.active}
      renderSettings={props.renderSettings}
      openPanel={props.openPanel}
      isAvailable={props.isAvailable}
      onSelect={onSelect}
      railRef={railRef}
      claimsKeys={claimsKeys}
      keysOn={props.panelKeys.on}
      onKeysChange={onKeysChange}
    />
  );
}

/** Help, memoised: drawn again only as it opens or closes or its keys change. */
const KeptHelpDialog = React.memo(HelpDialog);

/**
 * The rail, memoised: drawn again only for what it shows (the panel open,
 * Settings pressed, the keys on or off), not when Settings or Help beside it
 * is drawn again.
 */
const KeptEditorRail = React.memo(EditorRail);

/**
 * The rail and its dialogs, memoised, so they draw again only for a prop that
 * changed: a panel opened, the panel keys turned off, a new Settings. The
 * panel keys' switch is handed to Settings, among the editor's preferences;
 * Help lists the keys while they are on.
 */
const KeptRailAndDialogs = React.memo(function RailAndDialogsKept({
  active,
  renderSettings,
  keysOn,
  onKeysChange,
  ...rail
}: Omit<RailAndDialogsProps, "panelKeys"> & {
  keysOn: boolean;
  onKeysChange: (on: boolean) => void;
}): React.JSX.Element {
  // This editor's own panel-key layer, so Help can find its keys among a
  // second editor's on the same page.
  const keysLayer = `${PANEL_KEYS_LAYER} ${React.useId()}`;
  const help = useRailDialog(active);
  const settings = useRailDialog(active);
  const { setOpen: setSettingsOpen } = settings;
  // The rail's element, where Settings' own button is found for a dialog a
  // request opened.
  const railElement = React.useRef<HTMLElement | null>(null);
  const { railRef: toRail } = rail;
  const railRef = React.useCallback(
    (element: HTMLElement | null) => {
      railElement.current = element;
      toRail(element);
    },
    [toRail]
  );
  const openHelp = useOpening(help);
  // What opened Settings last, which the host draws it for: the rail's item,
  // or the host's own request.
  const [settingsOpenedBy, setSettingsOpenedBy] = React.useState<
    "rail" | "request"
  >("rail");
  const openSettingsFromRail = useOpening(settings);
  const openSettings = React.useCallback(
    (button: HTMLElement) => {
      setSettingsOpenedBy("rail");
      openSettingsFromRail(button);
    },
    [openSettingsFromRail]
  );
  const openSettingsOnRequest = React.useCallback(
    (open: boolean) => {
      if (open) setSettingsOpenedBy("request");
      setSettingsOpen(open);
    },
    [setSettingsOpen]
  );
  useSettingsRequest(
    React.useContext(SettingsRequestContext),
    openSettingsOnRequest,
    active
  );
  const { opener: helpOpener } = help;
  const returnHelpFocus = React.useCallback(
    () => helpOpener.current,
    [helpOpener]
  );
  // A new setting only when what Help shows of the keys changes, so the rail
  // drawing again (a panel opened, Settings pressed) leaves Help alone.
  const { isAvailable } = rail;
  const panelKeys = React.useMemo(
    () => ({
      on: keysOn,
      onChange: onKeysChange,
      shortcuts: panelKeyShortcuts(isAvailable, keysLayer),
      layer: keysLayer,
      family: PANEL_KEYS_LAYER,
    }),
    [keysOn, onKeysChange, isAvailable, keysLayer]
  );
  // A new switch only when the keys it shows change, so Settings is not
  // drawn again for the rail alone.
  const preferences = React.useMemo(
    () => <PanelKeysSwitch setting={panelKeys} />,
    [panelKeys]
  );
  return (
    <>
      <KeptEditorRail
        {...rail}
        railRef={railRef}
        keysOn={keysOn}
        keysLayer={keysLayer}
        // Help always, and Settings where the host draws a Settings dialog.
        onHelp={openHelp}
        {...(renderSettings === undefined
          ? {}
          : {
              // Pressed only for what the item itself opened: a request may
              // open another part of the host's settings.
              settingsOpen: settings.open && settingsOpenedBy === "rail",
              onSettings: openSettings,
            })}
      />
      <KeptHelpDialog
        open={help.open}
        onOpenChange={help.setOpen}
        returnFocus={returnHelpFocus}
        panelKeys={panelKeys}
        // Help holds the switch only where there is no Settings to hold it.
        {...(renderSettings === undefined
          ? { panelKeysSwitch: preferences }
          : {})}
      />
      <HostSettings
        render={renderSettings}
        open={settings.open}
        openedBy={settingsOpenedBy}
        onOpenChange={settings.setOpen}
        opener={settings.opener}
        rail={railElement}
        preferences={preferences}
      />
    </>
  );
});

/**
 * The host's Settings dialog, handed whether it is open, when it draws one.
 * Memoised, so the host's `renderSettings` is called again only when it is a
 * new function, the dialog opens or closes, or the editor's preferences it
 * is handed change (the panel keys turned on or off): a host that keeps it as
 * one function while what Settings shows is unchanged has none of it drawn
 * again.
 *
 * Focus goes back to the button that opened it; or, where a request opened
 * it (the command search, a page's row, a page check's fix) and no button
 * did, or that button is gone, to the rail's Settings button, where Settings
 * lives, never to the page's body.
 */
const HostSettings = React.memo(function HostSettings({
  render,
  open,
  openedBy,
  onOpenChange,
  opener,
  rail,
  preferences,
}: {
  render: BuilderShellProps["renderSettings"];
  open: boolean;
  openedBy: SettingsDialogState["openedBy"];
  onOpenChange: (open: boolean) => void;
  opener: React.RefObject<HTMLElement | null>;
  rail: React.RefObject<HTMLElement | null>;
  /** The editor's own preferences, which the host draws in its Settings. */
  preferences: React.ReactNode;
}): React.ReactNode {
  if (render === undefined) return null;
  return render({
    open,
    openedBy,
    onOpenChange,
    editorPreferences: preferences,
    returnFocus: () =>
      opener.current?.isConnected === true
        ? opener.current
        : (rail.current?.querySelector<HTMLElement>(
            '[data-rail-action="settings"]'
          ) ?? null),
  });
});

/**
 * A rail dialog's open state (Help's, Settings'), and the control focus
 * returns to when it closes.
 *
 * It closes when the editor gives way to the narrow-window notice. The
 * regions stay mounted there, hidden and inert, and a modal left open would
 * keep its focus trap and its hold on the keyboard over a notice whose Exit
 * button it would then keep out of reach. Closed rather than hidden, so
 * widening the window again does not bring back a dialog nobody reopened.
 */
/**
 * The host's open-Settings request, handed from the shell's props to the rail
 * that owns the dialog. A context rather than a prop through the regions in
 * between, which only pass it along.
 */
export const SettingsRequestContext: React.Context<
  BuilderShellProps["openSettingsRequest"]
> = React.createContext<BuilderShellProps["openSettingsRequest"]>(undefined);

/**
 * Opens Settings once for each new `count` a host sends. A ref, not state,
 * holds the count last applied, so the request is applied at most once and a
 * re-render does not reopen a dialog the author closed.
 */
function useSettingsRequest(
  request: BuilderShellProps["openSettingsRequest"],
  setOpen: (open: boolean) => void,
  active: boolean
): void {
  const handled = React.useRef<number | undefined>(undefined);
  React.useEffect(() => {
    // Not while the shell has given way to its narrow-window notice: a dialog
    // there would trap focus over the notice's way out. The request waits,
    // unconsumed, and opens Settings once the shell is in use again.
    if (!active) return;
    if (request === undefined || handled.current === request.count) return;
    handled.current = request.count;
    setOpen(true);
  }, [request, setOpen, active]);
}

function useRailDialog(active: boolean): {
  open: boolean;
  setOpen: (open: boolean) => void;
  opener: React.RefObject<HTMLElement | null>;
} {
  const [open, setOpen] = React.useState(false);
  const opener = React.useRef<HTMLElement | null>(null);
  React.useEffect(() => {
    if (!active) setOpen(false);
  }, [active]);
  return { open, setOpen, opener };
}
