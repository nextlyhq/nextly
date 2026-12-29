/**
 * Word's pasted lists: Word puts a list on the clipboard as paragraphs
 * carrying `mso-list`, and these read those paragraphs as the nested lists
 * they are before Lexical's clipboard import runs.
 */

/**
 * Word's list paragraph: `mso-list:l<list> level<depth> lfo<n>` in its
 * `style` attribute, read from the attribute itself because a browser's CSS
 * parser drops the property, which it does not know.
 */
const WORD_LIST_ITEM = /mso-list:\s*l(\d+)\s+level(\d+)/i;

/** The span holding a Word list item's marker ("·", "1.", "a)"). */
const WORD_LIST_MARKER = /mso-list:\s*ignore/i;

/** A marker that numbers its item, as Lexical's own Word import reads one. */
const WORD_NUMBERED_MARKER = /^[A-Za-z0-9]+[.)]/;

/** A marker's number, where it is one ("4." or "4)"). */
const WORD_NUMBER = /^(\d+)[.)]/;

/** A Word list paragraph's place: its list, its depth, and its marker. */
interface WordListItem {
  readonly element: Element;
  readonly list: string;
  readonly depth: number;
  readonly numbered: boolean;
  /** The marker's number, where it is one: where a copied list starts. */
  readonly number: number | undefined;
  /** The span holding the marker, taken out as the item becomes a `<li>`. */
  readonly marker: Element | null;
}

/** The number a Word list marker shows, or `undefined` for none. */
function wordNumber(marker: string): number | undefined {
  const found = WORD_NUMBER.exec(marker);
  return found === null ? undefined : Number(found[1]);
}

/** `element` as a Word list item, or `null` when it is not one. */
function wordListItem(element: Element): WordListItem | null {
  const found = WORD_LIST_ITEM.exec(element.getAttribute("style") ?? "");
  if (found === null) return null;
  const marker =
    Array.from(element.querySelectorAll("span")).find(span =>
      WORD_LIST_MARKER.test(span.getAttribute("style") ?? "")
    ) ?? null;
  const markerText = (marker?.textContent ?? "").replace(/\s+/g, "");
  return {
    element,
    list: found[1] ?? "",
    depth: Math.max(1, Number(found[2])),
    numbered: WORD_NUMBERED_MARKER.test(markerText),
    number: wordNumber(markerText),
    marker,
  };
}

/**
 * Word's clipboard HTML with each run of list paragraphs written as the list
 * it stands for (`<ul>` or `<ol>`, nested by depth), so Lexical's own HTML
 * import reads lists; `null` when it holds no list, which leaves the paste
 * as it came. A run ends where the next element is not a list paragraph of
 * the same list.
 */
export function wordListsAsLists(html: string): string | null {
  if (!WORD_LIST_ITEM.test(html)) return null;
  const parsed = new DOMParser().parseFromString(html, "text/html");
  let changed = false;
  // A static list, read in order: a paragraph already moved into a list is
  // no longer in the page and is passed over.
  const paragraphs: Element[] = [];
  parsed.body.querySelectorAll("p").forEach(p => paragraphs.push(p));
  for (const first of paragraphs) {
    const run = first.isConnected ? wordListRun(first) : [];
    if (run.length === 0) continue;
    first.replaceWith(wordList(parsed, run));
    for (const item of run) item.element.remove();
    changed = true;
  }
  return changed ? parsed.documentElement.outerHTML : null;
}

/**
 * The run of Word list paragraphs starting at `first`: it and each following
 * paragraph of the same list. Empty when `first` is not a list paragraph.
 */
function wordListRun(first: Element): WordListItem[] {
  const head = wordListItem(first);
  if (head === null) return [];
  const run = [head];
  for (
    let next = first.nextElementSibling;
    next?.tagName === "P";
    next = next.nextElementSibling
  ) {
    const item = wordListItem(next);
    if (item?.list !== head.list) break;
    run.push(item);
  }
  return run;
}

/** One run of Word list paragraphs as a list, nested by each item's depth. */
function wordList(document: Document, run: readonly WordListItem[]): Element {
  const open: { depth: number; list: Element; item: Element | null }[] = [];
  let root: Element | null = null;
  // Depths read from the shallowest item copied, so sub-points copied alone
  // are siblings at the top; and at most one level deeper than the item
  // before, so a copy that starts deeper than what follows, or skips a level,
  // loses none of its items.
  const shallowest = Math.min(...run.map(entry => entry.depth));
  for (const entry of run) {
    const depth = Math.min(
      entry.depth - shallowest + 1,
      (open.at(-1)?.depth ?? 0) + 1
    );
    while ((open.at(-1)?.depth ?? 0) > depth) open.pop();
    let level = open.at(-1);
    if (level === undefined || level.depth < depth) {
      const list = wordListElement(document, entry);
      (level?.item ?? level?.list)?.append(list);
      root ??= list;
      level = { depth, list, item: null };
      open.push(level);
    }
    const item = wordListEntry(document, entry);
    level.list.append(item);
    level.item = item;
  }
  return root ?? document.createElement("ul");
}

/**
 * The list a Word list item opens: numbered from the number its marker
 * shows, so steps 4 and 5 copied alone stay 4 and 5.
 */
function wordListElement(document: Document, entry: WordListItem): Element {
  const list = document.createElement(entry.numbered ? "ol" : "ul");
  if (entry.number !== undefined && entry.number > 1)
    list.setAttribute("start", String(entry.number));
  return list;
}

/** A Word list paragraph's words as a list item, its marker left out. */
function wordListEntry(document: Document, entry: WordListItem): Element {
  const item = document.createElement("li");
  entry.marker?.remove();
  // One node at a time rather than spread into one call: a paragraph may
  // hold more nodes than a call takes arguments.
  while (entry.element.firstChild !== null)
    item.append(entry.element.firstChild);
  return item;
}
