"use client";

/**
 * A page that wants its width can ask for the panel to start folded away.
 *
 * A builder (the Forms builder, the Schema Builder) shows a field list, a
 * preview and a settings panel side by side; beside the content panel there is
 * too little room for all three. Such a page declares that its panel starts
 * folded. The rail stays, the bar shows a panel toggle at its left end, and the
 * reader's choice is remembered for that page, so the next visit draws it the
 * same way from its first paint.
 *
 * An entry or Single editor works the other way round: its panel starts open,
 * the same toggle folds it away so the fields get the panel's width, and the
 * choice is the person's, kept on the server (`useMyPreferences`) for every
 * editor on every device. The startup request reads it with the person, so an
 * editor is drawn as they left it from its first paint.
 *
 * Folding goes through chrome suppression's `subSidebar` layer, the same way an
 * immersive editor releases the panel, so the panel's width rule needs nothing
 * new: a released panel takes no width.
 */
import React from "react";

import {
  useBranding,
  useBrandingStatus,
} from "@admin/context/providers/BrandingProvider";
import {
  preferencesAnsweredOnDevice,
  useChangeMyPreferences,
  useDrawnPreferences,
  useMyPreferences,
} from "@admin/hooks/queries/useMyPreferences";
import {
  recallPreference,
  rememberPreference,
} from "@admin/lib/device-memory/device-memory";
import {
  collectionFoldKey,
  collectionFoldsPanel,
} from "@admin/lib/plugins/folded-panels";

import { useSuppressAdminChrome } from "./ChromeSuppression";

const STORAGE_PREFIX = "nextly:panel-open:";

/**
 * The name an editor declares its panel under. Editors keep one choice
 * between them, the person's, on the server rather than on the device.
 */
const EDITOR_PANEL = "editor";

/** Whether the reader last left `key`'s panel open; folded when never chosen. */
function readOpen(key: string): boolean {
  try {
    // Through the device memory, which reads storage that throws as nothing.
    return recallPreference(STORAGE_PREFIX + key) === "1";
  } catch {
    // Storage can be blocked (a private window, a locked-down browser). The
    // page then starts folded every time, as declared, which is still right.
    return false;
  }
}

function writeOpen(key: string, open: boolean): void {
  try {
    // Kept through the device memory, which keeps nothing where the site
    // turned remembering off.
    rememberPreference(STORAGE_PREFIX + key, open ? "1" : "0");
  } catch {
    // As above: the choice is not remembered, and nothing else changes.
  }
}

interface PanelFoldValue {
  /** The page that declared a foldable panel, or null when none has. */
  declared: string | null;
  /** Whether that page's panel is open now. */
  open: boolean;
  /** Open or fold the declared page's panel, and remember the choice. */
  toggle: () => void;
  /** Used by `useFoldedPanel`; a page declares itself on mount. */
  declare: (key: string) => () => void;
}

const PanelFoldContext = React.createContext<PanelFoldValue>({
  declared: null,
  open: false,
  toggle: () => {},
  declare: () => () => {},
});

/** Holds which page declared a foldable panel, and whether it is open. */
export function PanelFoldProvider({
  children,
}: {
  children: React.ReactNode;
}): React.JSX.Element {
  const [declared, setDeclared] = React.useState<string | null>(null);
  const [deviceOpen, setDeviceOpen] = React.useState(false);
  const editorOpen = useEditorPanelOpen(false);
  const changePreferences = useChangeMyPreferences();
  const drawnPreferences = useDrawnPreferences();
  // An editor's panel is the person's choice; any other page's, this device's.
  const open = declared === EDITOR_PANEL ? editorOpen : deviceOpen;

  const declare = React.useCallback((key: string) => {
    setDeclared(key);
    if (key !== EDITOR_PANEL) setDeviceOpen(readOpen(key));
    return () => {
      setDeclared(current => (current === key ? null : current));
    };
  }, []);

  const toggle = React.useCallback(() => {
    if (declared === EDITOR_PANEL) {
      // From what the page draws now, not this render's value, so a second
      // press before the next render opens what the first folded.
      const nowOpen =
        (drawnPreferences() ?? preferencesAnsweredOnDevice())?.editorPanel !==
        "folded";
      changePreferences({ editorPanel: nowOpen ? "folded" : "open" });
      return;
    }
    setDeviceOpen(current => {
      const next = !current;
      if (declared) writeOpen(declared, next);
      return next;
    });
  }, [declared, changePreferences, drawnPreferences]);

  const value = React.useMemo(
    () => ({ declared, open, toggle, declare }),
    [declared, open, toggle, declare]
  );
  return (
    <PanelFoldContext.Provider value={value}>
      {children}
    </PanelFoldContext.Provider>
  );
}

/** The fold state, for the bar's toggle. */
export function usePanelFold(): Pick<
  PanelFoldValue,
  "declared" | "open" | "toggle"
> {
  const { declared, open, toggle } = React.useContext(PanelFoldContext);
  return { declared, open, toggle };
}

// A layout effect, so the declaration and the stored choice are applied before
// the page's first paint; on the server there is no paint to beat.
const useDeclarationEffect =
  typeof window === "undefined" ? React.useEffect : React.useLayoutEffect;

/**
 * Whether the person's editors show the panel: open unless they folded it.
 * Until their preferences answer, as the server last answered on this device,
 * so an editor's frame drawn before the answer is drawn as the editor will
 * be; open where nothing is known. `read` sends the read where the session is
 * known (the editor itself); the frame and the provider above it send none.
 */
function useEditorPanelOpen(read: boolean): boolean {
  const answered = useMyPreferences({ read }).data;
  return (answered ?? preferencesAnsweredOnDevice())?.editorPanel !== "folded";
}

/**
 * Let an entry or Single editor fold its panel away. It starts as the person
 * last left an editor, open until they fold it, and the toggle at the bar's
 * left end keeps their choice for every editor.
 *
 * `collection` names an entry editor's collection: where that collection's
 * plugin declares its document screens start folded, the plugin's fold
 * (`useCollectionFoldedPanel`) is the one that holds, and this declares
 * nothing. A Single editor names none.
 */
export function useEditorFoldablePanel(collection?: string): void {
  const pluginFolds = usePluginFoldsCollection(collection);
  useEditorFoldWhere(!pluginFolds, true);
}

/**
 * `useEditorFoldablePanel` where `editor` holds, and nothing otherwise: for
 * the frame's outline of a screen, which is an editor only for some
 * addresses, and must be drawn folded exactly where the editor will be. A
 * hook cannot be called conditionally, so the condition is passed in.
 */
export function useEditorFoldablePanelWhere(
  editor: boolean,
  collection?: string
): void {
  const pluginFolds = usePluginFoldsCollection(collection);
  useEditorFoldWhere(editor && !pluginFolds, false);
}

/**
 * The editor's fold where `active`; nothing otherwise. `read` sends the
 * preferences read, where the session is known.
 */
function useEditorFoldWhere(active: boolean, read: boolean): void {
  const { declare } = React.useContext(PanelFoldContext);
  const open = useEditorPanelOpen(read);
  useDeclarationEffect(() => {
    if (!active) return undefined;
    return declare(EDITOR_PANEL);
  }, [declare, active]);
  // From the person's choice itself, not the declaration: an editor draws
  // folded from its first render when that is how they left it, and open
  // otherwise, so nothing moves once the declaration lands.
  useSuppressAdminChrome({
    layers: active && !open ? ["subSidebar"] : [],
    canExit: true,
  });
}

/**
 * Declare that this page's panel starts folded away. `key` names the page for
 * remembering the reader's choice (`"forms.builder"`), not the entry it shows,
 * so every form opens the way the reader last left the builder.
 */
export function useFoldedPanel(key: string): void {
  useFoldedPanelWhere(key);
}

/**
 * `useFoldedPanel` for a page that folds only sometimes: `null` declares
 * nothing and folds nothing. A hook cannot be called conditionally, so a
 * screen whose fold depends on what it shows names it here.
 */
function useFoldedPanelWhere(key: string | null): void {
  const { declare, declared, open } = React.useContext(PanelFoldContext);
  useDeclarationEffect(() => {
    if (key === null) return undefined;
    return declare(key);
  }, [declare, key]);
  // Until the declaration lands (`declared` is still another page's or
  // null), fold: a page that asks to start folded must not first paint its
  // panel open.
  const folded = key !== null && (declared !== key || !open);
  useSuppressAdminChrome({
    layers: folded ? ["subSidebar"] : [],
    canExit: true,
  });
}

/**
 * Fold the panel on the document screens of the collection `slug`, where its
 * plugin declares they start folded (`views[slug].foldedPanel`); nothing for
 * any other collection, or none (`undefined`). Called by the frame's outline
 * of such a screen and by the screen itself, with one name for the reader's
 * choice, so the outline is drawn folded exactly where the screen will be.
 */
export function useCollectionFoldedPanel(slug: string | undefined): void {
  const folds = usePluginFoldsCollection(slug);
  useFoldedPanelWhere(
    folds && slug !== undefined ? collectionFoldKey(slug) : null
  );
}

/**
 * Whether the plugin of the collection `slug` declares its document screens
 * start with the panel folded; false for any other collection, or none.
 */
function usePluginFoldsCollection(slug: string | undefined): boolean {
  const { plugins } = useBranding();
  // The plugins' list is the admin metadata's signed-in half: until that half
  // has answered, or when it could not be had, a list from elsewhere proves
  // nothing, and the prebuilt page answers instead. Once it has answered, its
  // list is the answer, even an absent one: a site with no plugins left sends
  // none, which folds nothing, whatever a page built before said.
  const { isPending, isUnavailable } = useBrandingStatus();
  const settled = isPending || isUnavailable ? undefined : (plugins ?? []);
  return slug !== undefined && collectionFoldsPanel(settled, slug);
}
