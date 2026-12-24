/**
 * Moves focus to a field's row in the outline, by the field's id, for a
 * control outside the outline that knows only the field: the settings drawer
 * as it closes, the picker as it closes from a place that takes no focus of
 * its own. Returns whether the row was there to focus; a field just deleted
 * has none, and the caller leaves focus where its own default puts it.
 *
 * Read from the document rather than through the outline's own focus, which
 * the drawer and the picker cannot reach: each row carries its field's id
 * (`data-field-id`) for this, and so does each built-in field's chip above the
 * outline (`SystemFieldsRow`), which stands for its row.
 */
export function focusFieldRow(fieldId: string): boolean {
  const id = CSS.escape(fieldId);
  const row = document.querySelector<HTMLElement>(
    `[role="treeitem"][data-field-id="${id}"], button[data-field-id="${id}"]`
  );
  if (!row) return false;
  row.focus();
  return true;
}

/**
 * Moves focus to the outline's current row, the one its tab stop is on (the
 * row last focused), for when the field's own row is not drawn (filtered out
 * by Find, or inside a folded container) or the control that opened something
 * has gone (a row menu's item). Returns whether there was one.
 */
export function focusTreeTabStop(): boolean {
  const row = document.querySelector<HTMLElement>(
    '[role="tree"] [role="treeitem"][tabindex="0"]'
  );
  if (!row) return false;
  row.focus();
  return true;
}
