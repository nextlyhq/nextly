/**
 * Moves focus to a field's row in the outline, by the field's id, for a
 * control outside the outline that knows only the field: the settings drawer
 * as it closes, the picker as it closes from a place that takes no focus of
 * its own. Returns whether the row was there to focus; a field just deleted
 * has none, and the caller leaves focus where its own default puts it.
 *
 * Read from the document rather than through the outline's own focus, which
 * the drawer and the picker cannot reach: each row carries its field's id
 * (`data-field-id`) for this.
 */
export function focusFieldRow(fieldId: string): boolean {
  const row = document.querySelector<HTMLElement>(
    `[role="treeitem"][data-field-id="${CSS.escape(fieldId)}"]`
  );
  if (!row) return false;
  row.focus();
  return true;
}
