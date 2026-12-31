/**
 * Putting the author on the page's Header or Footer row in the right panel,
 * from a control elsewhere in the editor that says the choice is there (the
 * two-headers notice's "Change in Page settings").
 *
 * The panel says where it is, and the row is found in it by the label the
 * author reads, so neither depends on the markup between them.
 *
 * @module admin/editor/page-settings/page-part-focus
 */
import type { PagePart } from "@nextlyhq/blocks-engine";
import { PAGE_PART_WORDS } from "@nextlyhq/builder";
import { useEffect, type RefObject } from "react";

/** How long the row is waited for, in ms: the panel draws, its choices load. */
const WAIT_MS = 1_500;

/** The page's settings on the screen now, where the right panel draws them. */
let pagePanel: HTMLElement | null = null;

/** Says where the page's settings are, for as long as they are drawn. */
export function usePagePanel(
  panel: RefObject<HTMLElement | null>,
  isPage: boolean
): void {
  useEffect(() => {
    if (!isPage) return;
    const drawn = panel.current;
    pagePanel = drawn;
    return () => {
      if (pagePanel === drawn) pagePanel = null;
    };
  }, [panel, isPage]);
}

/** The control the row's label names, or null while the row is not drawn. */
function rowControl(part: PagePart): HTMLElement | null {
  const label = Array.from(pagePanel?.querySelectorAll("label") ?? []).find(
    each => each.textContent.trim() === PAGE_PART_WORDS[part]
  );
  return label?.control ?? null;
}

/**
 * Focus the page's Header (or Footer) row once the panel draws it. A row that
 * stays held, such as while someone else edits the page, can't take the
 * focus: the page's settings themselves do then, so the author is beside the
 * row and is told where they are. Stops where the author has moved on.
 */
export function focusPagePart(part: PagePart): void {
  const from = document.activeElement;
  const until = performance.now() + WAIT_MS;
  const attempt = (): void => {
    requestAnimationFrame(() => {
      const now = document.activeElement;
      if (now !== from && now !== null && now !== document.body) return;
      const control = rowControl(part);
      control?.focus();
      if (control !== null && document.activeElement === control) return;
      if (performance.now() < until) attempt();
      else pagePanel?.focus();
    });
  };
  attempt();
}
