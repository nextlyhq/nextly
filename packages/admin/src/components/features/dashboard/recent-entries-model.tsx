/**
 * What a Recent entries card draws from its rows: where each row links, and the fields beside its
 * title (when it was updated, and its status).
 *
 * Kept apart from the component so the reading is tested without rendering.
 */

import { UNTITLED } from "@admin/components/features/entries/entry-title";
import { formatRelativeTime } from "@admin/lib/dashboard";
import { fieldLabel } from "@admin/lib/field-label";
import type { DocumentAddressOf } from "@admin/lib/navigation/useDocumentAddress";
import type { WidgetResultField } from "@admin/types/dashboard/widgets";

import { asPresentedText } from "../widgets/archetypes/cell-text";
import { presentedCell } from "../widgets/archetypes/presented-cell";
import type { ListField, ListModel } from "../widgets/frame/list-card";
import { StatusChip } from "../widgets/frame/row-parts";

/**
 * Where a row links: its entry, where the admin's one rule for opening a document opens it in
 * the collection the card reads. `undefined` for a row with no id, or a card set to no
 * collection.
 */
function entryHref(
  slug: string | undefined,
  item: Record<string, unknown>,
  addressOf: DocumentAddressOf
): string | undefined {
  const id = item.id;
  if (slug === undefined) return undefined;
  if (typeof id !== "string" && typeof id !== "number") return undefined;
  return addressOf({ kind: "collection", slug, id: String(id) });
}

/**
 * A Recent entries card's rows as a list: each titled by its title field and leading to its
 * entry, then every other column the answer describes, in the order the card asked for them.
 * When it was updated reads as a relative time against `now`; a column of choices, such as the
 * status, sits at the row's end, labelled as the column labels its values; any other column joins
 * the meta line. By default that is when each row was updated and its status; a reader who
 * chose the card's Fields sees those instead, in the order they chose: the table's columns
 * follow it, and the stacked row places each by its role. On a collection with a lifecycle, the
 * status is drawn as a quiet chip with a dot: a published entry's in the tone of done, any
 * other's neutral. On one without, a field named `status` is the author's own and reads as any
 * other. A row leads with its title, never with a chip: the card reads one collection, which its
 * title already names.
 */
export function recentEntriesModel(
  /** The collection the card reads, by its slug. */
  slug: string | undefined,
  label: string,
  columns: readonly WidgetResultField[],
  now: number,
  /** Whether the collection has a draft and published lifecycle, as its source says. */
  lifecycle: boolean,
  /** Where a link to a document opens, by the admin's one rule. */
  addressOf: DocumentAddressOf
): ListModel<Record<string, unknown>> {
  const title = columns.find(column => column.name === label);
  return {
    titleLabel: fieldLabel({ name: label, label: title?.label }),
    // A row leads with its name: an entry saved before it was titled is "Untitled", as
    // every screen naming a document calls it.
    titleOf: item => asPresentedText(item[label], title) ?? UNTITLED,
    hrefOf: item => entryHref(slug, item, addressOf),
    fields: columns
      .filter(column => column.name !== label)
      .map(
        (column): ListField<Record<string, unknown>> => ({
          key: column.name,
          label: fieldLabel(column),
          role: column.choices === undefined ? "meta" : "trailing",
          // A time or a number lines up at its column's end in the table form.
          align:
            column.type === "date" || column.type === "number"
              ? "end"
              : "start",
          present: item => {
            if (column.name === "updatedAt") {
              return typeof item.updatedAt === "string"
                ? formatRelativeTime(item.updatedAt, now)
                : undefined;
            }
            if (!lifecycle || column.name !== "status") {
              return presentedCell(item[column.name], column, now);
            }
            const text = asPresentedText(item.status, column);
            if (text === undefined) return undefined;
            return (
              <StatusChip
                tone={item.status === "published" ? "good" : "neutral"}
              >
                {text}
              </StatusChip>
            );
          },
        })
      ),
  };
}
