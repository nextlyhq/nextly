/**
 * What the editor changes about an element it is attached to, recorded
 * before the attach and put back on release, so an element comes back the
 * way it arrived.
 */

/**
 * What the editor changes about an element it is given, and how to put it back.
 *
 * `setRootElement` mutates the root: it writes `data-lexical-editor` and three
 * inline styles, and it does NOT set `contentEditable` — the editor expects an
 * element that is already editable, so an element handed over without it takes
 * no caret and no typing. It also does not undo any of this on release.
 *
 * The caller cannot be asked to know that. Whatever this module turns on, it
 * turns off again, so an element comes back the way it arrived rather than
 * keeping `white-space: pre-wrap` on a published canvas for the rest of the
 * session.
 */
interface RootMarks {
  readonly contentEditable: string | null;
  readonly style: string | null;
  readonly lexical: string | null;
  /**
   * Written by the editor on FOCUS rather than on attach, which is why
   * restoring the three above is not enough.
   *
   * Measured: focusing sets `off`, and releasing the root removes the attribute
   * outright. So an element that arrived WITHOUT one is already returned as it
   * came; what is lost is an element that arrived WITH a value, which comes
   * back with none — changing how a mobile keyboard behaves in a host that
   * reuses the element for anything else.
   */
  readonly autocapitalize: string | null;
  /**
   * The child NODES the element arrived with — the nodes themselves, not their
   * markup.
   *
   * `setRootElement` replaces the root's children with the editor's own
   * reconciled output, and passing `null` clears them rather than putting the
   * originals back. Restoring only attributes would leave a caller that edited
   * nothing holding an empty element.
   *
   * Reparsing the markup would look identical and be wrong. The caller here is
   * React: it rendered those children and its fibers still point at the exact
   * node objects. Reinserting freshly-parsed copies leaves those fibers
   * addressing nodes that are no longer in the document, so the next render
   * updates detached nodes while the canvas keeps showing the stale copies —
   * and nothing reports it, because the markup compares equal.
   */
  readonly children: readonly ChildNode[];
}

export function markRoot(element: HTMLElement): RootMarks {
  const marks: RootMarks = {
    contentEditable: element.getAttribute("contenteditable"),
    style: element.getAttribute("style"),
    lexical: element.getAttribute("data-lexical-editor"),
    autocapitalize: element.getAttribute("autocapitalize"),
    children: [...element.childNodes],
  };
  element.setAttribute("contenteditable", "true");
  return marks;
}

/** Restores an attribute, removing it when it was absent to begin with. */
function restore(element: HTMLElement, name: string, was: string | null): void {
  if (was === null) element.removeAttribute(name);
  else element.setAttribute(name, was);
}

export function unmarkRoot(element: HTMLElement, marks: RootMarks): void {
  /*
   * The original node objects, not copies of them — see {@link RootMarks}.
   *
   * Collected into a fragment and inserted as ONE argument rather than spread:
   * a spread passes every child as an argument, and a passage long enough
   * exceeds the call's own argument limit — turning a restore into a throw on
   * the way out of an edit, which is the worst possible moment for one.
   */
  const restored = element.ownerDocument.createDocumentFragment();
  for (const child of marks.children) restored.append(child);
  element.replaceChildren(restored);
  restore(element, "contenteditable", marks.contentEditable);
  restore(element, "style", marks.style);
  restore(element, "data-lexical-editor", marks.lexical);
  restore(element, "autocapitalize", marks.autocapitalize);
}
