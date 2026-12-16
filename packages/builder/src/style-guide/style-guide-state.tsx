"use client";

/**
 * The style guide's place in the editor: whether it is open, and the item
 * an author clicked in it, whose editor Design opens.
 *
 * The shell keeps it, as it keeps which panel is open: it is the editor's
 * chrome, never a document, a page or an address, and it lasts only while
 * the editor is open. A click in the guide opens Design on the item's tab
 * through the shell's one way of opening a panel, and the Design part
 * listing the item opens its editor, as the row's own click does.
 *
 * @module style-guide/style-guide-state
 */

import * as React from "react";

import type { LookKey } from "../panels/design/block-look-rows";
import type { DesignTab } from "../panels/design/tokens-studio";

/** One thing the guide lists, by what Design knows it by. */
export type StyleGuideItem = (
  | /** A variable: a color, type size, spacing step, spacing, radius or shadow. */
  {
      readonly kind: "variable";
      /** Its identity, which its Design row is keyed by. */
      readonly identity: string;
      readonly tab: DesignTab;
    }
  /** A Default text row, by its role ("h1", "body"). */
  | { readonly kind: "site-text"; readonly role: string }
  /** A text style, by its id. */
  | { readonly kind: "text-style"; readonly id: string }
  /** A block style or a shared style, as the style editor opens it. */
  | { readonly kind: "look"; readonly look: LookKey }
) & {
  /**
   * The fold its Design group is kept under, opened to show its row; none
   * for a group that doesn't fold.
   */
  readonly fold?: string;
};

/** The Design tab an item's editor is in. */
export function tabOfItem(item: StyleGuideItem): DesignTab {
  switch (item.kind) {
    case "variable":
      return item.tab;
    case "site-text":
    case "text-style":
      return "type";
    case "look":
      return "styles";
  }
}

/**
 * An item asked for, counted, so the same item clicked twice is two
 * requests. Kept until the part listing it opens its editor.
 */
export interface StyleGuideRequest {
  readonly item: StyleGuideItem;
  readonly count: number;
}

export interface StyleGuideState {
  readonly open: boolean;
  /** Opens or closes the guide. */
  readonly setOpen: (open: boolean) => void;
  /** The item asked for whose editor is not open yet. */
  readonly request: StyleGuideRequest | undefined;
  /** Asks Design to open an item's editor, on the tab it is in. */
  readonly openItem: (item: StyleGuideItem) => void;
  /** Told by the part that opened a request's editor. */
  readonly answered: (count: number) => void;
}

/** Outside a shell: no guide, and nothing to ask for. */
const NO_GUIDE: StyleGuideState = {
  open: false,
  setOpen: () => undefined,
  request: undefined,
  openItem: () => undefined,
  answered: () => undefined,
};

const StyleGuideContext = React.createContext<StyleGuideState>(NO_GUIDE);

/** The guide's state, for the parts that open it, draw it or answer it. */
export function useStyleGuide(): StyleGuideState {
  return React.useContext(StyleGuideContext);
}

/**
 * The guide's state, kept around the editor's regions. `showTab` opens
 * Design on a tab through the shell's one way of opening a panel.
 */
export function StyleGuideHost({
  showTab,
  children,
}: {
  readonly showTab: (tab: DesignTab) => void;
  readonly children: React.ReactNode;
}): React.JSX.Element {
  const [open, setShown] = React.useState(false);
  const [request, setRequest] = React.useState<StyleGuideRequest>();
  // An item asked for and never opened (its row hidden by a search, say)
  // is let go with the guide, so no editor opens later on its own.
  const setOpen = React.useCallback((next: boolean) => {
    setShown(next);
    if (!next) setRequest(undefined);
  }, []);
  const count = React.useRef(0);
  const show = React.useRef(showTab);
  show.current = showTab;
  const openItem = React.useCallback((item: StyleGuideItem) => {
    count.current += 1;
    setRequest({ item, count: count.current });
    show.current(tabOfItem(item));
  }, []);
  const answered = React.useCallback((answer: number) => {
    setRequest(current => (current?.count === answer ? undefined : current));
  }, []);
  const state = React.useMemo(
    () => ({ open, setOpen, request, openItem, answered }),
    [open, setOpen, request, openItem, answered]
  );
  return (
    <StyleGuideContext.Provider value={state}>
      {children}
    </StyleGuideContext.Provider>
  );
}

/**
 * Opens the editor of one of a part's own rows once the guide asks for it:
 * `owns` says whether the item asked for is this row, and `open` opens its
 * editor. Answered once and told back, so a part drawn again later replays
 * nothing.
 */
export function useStyleGuideAnswer(
  owns: (item: StyleGuideItem) => boolean,
  open: (item: StyleGuideItem) => void
): void {
  const { request, answered } = useStyleGuide();
  const latest = React.useRef({ owns, open });
  latest.current = { owns, open };
  React.useEffect(() => {
    if (request === undefined || !latest.current.owns(request.item)) return;
    latest.current.open(request.item);
    answered(request.count);
  }, [request, answered]);
}

/**
 * Opens a Default text row's or a text style's editor when the guide asks
 * for that row: by the row's role, or the style's id.
 */
export function useStyleGuideRow(
  kind: "site-text" | "text-style",
  key: string,
  setOpen: (open: true) => void
): void {
  useStyleGuideAnswer(
    item =>
      (item.kind === "site-text" && kind === item.kind && item.role === key) ||
      (item.kind === "text-style" && kind === item.kind && item.id === key),
    () => setOpen(true)
  );
}

/** Opens a block style or a shared style in the style editor when asked. */
function useStyleGuideLooks(
  looks: { readonly onEdit: (look: LookKey) => void } | undefined
): void {
  useStyleGuideAnswer(
    item => item.kind === "look" && looks !== undefined,
    item => {
      if (item.kind === "look") looks?.onEdit(item.look);
    }
  );
}

/**
 * {@link useStyleGuideLooks} as an element, for a panel to draw where its
 * looks are listed.
 */
export function StyleGuideLooks({
  looks,
}: {
  readonly looks: { readonly onEdit: (look: LookKey) => void } | undefined;
}): null {
  useStyleGuideLooks(looks);
  return null;
}

/**
 * Opens a variable's editor when asked, for a variable the asking part
 * lists (`has`).
 */
export function useStyleGuideVariables(
  has: (identity: string) => boolean,
  open: (identity: string) => void
): void {
  useStyleGuideAnswer(
    item => item.kind === "variable" && has(item.identity),
    item => {
      if (item.kind === "variable") open(item.identity);
    }
  );
}
