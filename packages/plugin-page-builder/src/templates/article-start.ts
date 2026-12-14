/**
 * The Article start: the layout a collection template is filled with once,
 * when it is created from "Article", generated from the collection's own
 * fields on the server, so the API's create makes the same template the
 * dialog does and the save judges every connection it makes.
 *
 * One narrow column, centred in a contained Section, in the site's own
 * variables (the starter pages' parts), holding in order:
 *
 * - the date, connected to the collection's first date field that is a day
 *   (or a month), as a long date, over the heading, as its eyebrow words;
 * - a Heading, the page's main one, connected to the title field, where the
 *   collection names one that holds text;
 * - an Image, connected to the first upload field that holds one picture;
 * - the body: an Entry content block drawing the first top-level Page
 *   Builder field, and a Rich text block connected to the first rich-text
 *   field. With both, each is shown only for the entries that use it: by the
 *   condition the field itself is shown on in the admin (the playground's
 *   "Editor" choice), else where it has content, whichever the save would
 *   accept against what visitors may read of the collection.
 *
 * A part whose field the collection lacks is left out, and a collection with
 * nothing to connect starts empty, as Blank does. Top-level means stored on
 * the entry itself: a field directly in the collection, or in an unnamed
 * group, as `entry-content-fields` reads a collection.
 *
 * It is a starter, copied once: every block gets a new id each time, nothing
 * in the template names where it came from, and nothing follows it later.
 *
 * @experimental Settles when collection templates ship.
 * @module templates/article-start
 */
import {
  conditionFieldKind,
  conditionIssues,
  ENTRY_CONTENT_FIELD_PROP,
  ENTRY_CONTENT_TYPE,
  newId,
  type Binding,
  type BindingFormat,
  type BlockDocument,
  type BlockNode,
  type Condition,
  type ConditionOp,
  type ListFields,
} from "@nextlyhq/blocks-engine";
import { addressableFields } from "@nextlyhq/plugin-sdk";

import { titleFieldIn } from "../entries-route";
import { emptyBlockDocument } from "../fields/blocks-document";
import { isBlocksField } from "../fields/blocksHelper";
import {
  emptyImage,
  heading,
  section,
  text,
} from "../starter-pages/first-party/parts";
import { token } from "../starter-style";

import type { ArticlePart } from "./template-actions-contract";

/** The Article start of one collection: what it connects, and its document. */
export interface ArticleStart {
  /** The parts it connects, in the order the dialog names them. */
  readonly connects: readonly ArticlePart[];
  readonly document: BlockDocument;
}

/** One field as the start reads it from a collection's registry record. */
interface StoredField {
  readonly name: string;
  readonly type?: unknown;
  readonly hasMany?: unknown;
  readonly mimeTypes?: unknown;
  readonly relationTo?: unknown;
  readonly admin?: unknown;
}

/**
 * The collection a site's pages draw an image's record from unless the site
 * names its own (`mediaCollection` in its page code): the media library.
 */
const MEDIA_LIBRARY = "media";

/** The order the dialog names the parts in, whatever order they sit in. */
const PART_ORDER: readonly ArticlePart[] = ["title", "image", "date", "body"];

/** One block of the layout, and the part of the article it connects. */
interface Piece {
  readonly part: ArticlePart;
  readonly node: BlockNode;
}

function piece(part: ArticlePart, node: BlockNode): Piece {
  return { part, node };
}

/** The column's measure: an article's comfortable reading width. */
const ARTICLE_MEASURE = "35rem";

/**
 * Whether the start of `record` reads what visitors may read of the
 * collection: only where it has both kinds of body, whose conditions are
 * judged against it.
 */
export function startReadsVisitorFields(record: unknown): boolean {
  const { blocksBody, richBody } = bodiesOf(storedFields(record));
  return blocksBody !== undefined && richBody !== undefined;
}

/**
 * The Article start of the collection `record` declares. An empty template
 * for a record that is not one. `visitorFields` is what visitors may read
 * of the collection, as the save judges a condition against it; without
 * it, both bodies are shown for every entry.
 */
export function articleStartOf(
  record: unknown,
  visitorFields?: ListFields
): ArticleStart {
  const fields = storedFields(record);
  const title = titleOf(record, fields);
  const image = imageFieldOf(fields);
  const date = datedField(fields);
  const { blocksBody, richBody } = bodiesOf(fields);
  const slug = recordOf(record)?.slug;
  const bodies =
    blocksBody !== undefined &&
    richBody !== undefined &&
    visitorFields !== undefined &&
    typeof slug === "string"
      ? { collection: slug, fields: visitorFields }
      : undefined;
  // Each block the layout holds, in its order, with the part it connects:
  // the nodes and the parts said are both read from this one list.
  const pieces: readonly Piece[] = [
    ...(date === undefined ? [] : [piece("date", dateText(date))]),
    ...(title === undefined ? [] : [piece("title", titleHeading(title))]),
    ...(image === undefined ? [] : [piece("image", imageOf(image))]),
    ...(blocksBody === undefined
      ? []
      : [
          piece(
            "body",
            shownFor(entryContentOf(blocksBody), blocksBody, bodies)
          ),
        ]),
    ...(richBody === undefined
      ? []
      : [piece("body", shownFor(richTextOf(richBody), richBody, bodies))]),
  ];
  const column = pieces.map(each => each.node);
  const connects = PART_ORDER.filter(part =>
    pieces.some(each => each.part === part)
  );
  const document = emptyBlockDocument(["template"]);
  if (column.length === 0) return { connects, document };
  // A copy of everything the parts are built from, so no template shares an
  // object with the starter pages or with another template.
  return {
    connects,
    document: structuredClone({ ...document, nodes: [articleSection(column)] }),
  };
}

/** The first Page Builder field and the first rich-text field. */
function bodiesOf(fields: readonly StoredField[]): {
  readonly blocksBody: StoredField | undefined;
  readonly richBody: StoredField | undefined;
} {
  return {
    blocksBody: fields.find(field => isBlocksField(field)),
    richBody: fields.find(field => field.type === "richText"),
  };
}

/**
 * The fields stored on the entry itself, in declared order: those directly
 * in the collection, and those inside an unnamed group, which only lays
 * fields out. Never inside any other unnamed container: a repeater stores
 * its children per row.
 */
function storedFields(record: unknown): StoredField[] {
  if (typeof record !== "object" || record === null) return [];
  return addressableFields((record as { fields?: unknown }).fields, {
    descendInto: container => container.type === "group",
  }).flatMap((field): StoredField[] => {
    const read = field as Record<string, unknown>;
    return typeof read.name === "string" && read.name !== ""
      ? [{ ...read, name: read.name }]
      : [];
  });
}

/** The title field's name, where the collection names one holding text. */
function titleOf(
  record: unknown,
  fields: readonly StoredField[]
): string | undefined {
  if (typeof record !== "object" || record === null) return undefined;
  const title = titleFieldIn(record);
  if (title?.kind !== "text") return undefined;
  // A title field holding several values can't fill one heading's text.
  const declared = fields.find(field => field.name === title.name);
  return declared?.hasMany === true ? undefined : title.name;
}

/**
 * The upload field the Image connects to: the first one holding one picture
 * from the media library, which pages draw images from by default; else the
 * first holding one picture from any collection, which a site may draw its
 * pages' images from instead.
 */
function imageFieldOf(fields: readonly StoredField[]): StoredField | undefined {
  const images = fields.filter(isOneImage);
  return images.find(fromMediaLibrary) ?? images[0];
}

/** Whether `field` holds records of the media library, or names no collection. */
function fromMediaLibrary(field: StoredField): boolean {
  const targets = field.relationTo;
  if (targets === undefined) return true;
  return typeof targets === "string"
    ? targets === MEDIA_LIBRARY
    : Array.isArray(targets) && targets.includes(MEDIA_LIBRARY);
}

/**
 * Whether `field` holds one picture: an upload of one file that takes
 * images, any file where it names no types.
 */
function isOneImage(field: StoredField): boolean {
  if (field.type !== "upload" || field.hasMany === true) return false;
  const types = field.mimeTypes;
  return (
    typeof types !== "string" ||
    types.trim() === "" ||
    types.split(",").some(type => type.trim().startsWith("image/"))
  );
}

/**
 * The first date field that dates the entry, and the format it is shown in:
 * a month as its month and year, anything else as a long date. A time of
 * day is no date of the entry, so it is passed over.
 */
function datedField(
  fields: readonly StoredField[]
): { readonly name: string; readonly format: BindingFormat } | undefined {
  for (const field of fields) {
    // A field holding several dates can't fill one line of text.
    if (field.type !== "date" || field.hasMany === true) continue;
    const appearance = pickerAppearanceOf(field);
    if (appearance === "timeOnly") continue;
    return {
      name: field.name,
      format:
        appearance === "monthOnly"
          ? { type: "date", options: { year: "numeric", month: "long" } }
          : { type: "date", options: { dateStyle: "long" } },
    };
  }
  return undefined;
}

/** How a date field is picked: as a day, a month, a time, or a moment. */
function pickerAppearanceOf(field: StoredField): unknown {
  const admin = recordOf(field.admin);
  return recordOf(admin?.date)?.pickerAppearance;
}

/** The narrow, centred column inside its Section, named for Layers. */
function articleSection(column: BlockNode[]): BlockNode {
  const box: BlockNode = {
    id: newId(),
    type: "core/box",
    version: 1,
    props: { as: "div", contained: false },
    // Written as the starter pages' parts write a column (`starter-style`),
    // spelled out here because a node's styles are typed and those helpers
    // build loosely typed parts for `defineStarterPage` to check.
    styles: {
      base: {
        base: {
          display: "flex",
          flexDirection: "column",
          gap: token("space.stack"),
          width: "100%",
          maxWidth: ARTICLE_MEASURE,
          margin: {
            blockStart: "0",
            blockEnd: "0",
            inlineStart: "auto",
            inlineEnd: "auto",
          },
        },
      },
    },
    slots: { children: column },
  };
  return { ...section(newId(), [box]), name: "Article" };
}

/** The date, as the eyebrow words over the heading. */
function dateText(date: {
  readonly name: string;
  readonly format: BindingFormat;
}): BlockNode {
  return bound(text(newId(), "", "eyebrow"), "text", {
    $bind: date.name,
    format: date.format,
  });
}

/** The page's main heading, connected to the title. */
function titleHeading(field: string): BlockNode {
  return bound(heading(newId(), "", "h1"), "text", { $bind: field });
}

/** The image, connected to the field's picture. */
function imageOf(field: StoredField): BlockNode {
  return bound(emptyImage(newId()), "mediaId", { $bind: field.name });
}

/** Entry content, drawing the entry's own Page Builder field. */
function entryContentOf(field: StoredField): BlockNode {
  return {
    id: newId(),
    type: ENTRY_CONTENT_TYPE,
    version: 1,
    props: { [ENTRY_CONTENT_FIELD_PROP]: field.name },
  };
}

/** A Rich text block, connected to the entry's rich-text field. */
function richTextOf(field: StoredField): BlockNode {
  return bound(
    { id: newId(), type: "core/rich-text", version: 1, props: {} },
    "content",
    { $bind: field.name }
  );
}

/** `node` with `prop` connected by `binding`. */
function bound(node: BlockNode, prop: string, binding: Binding): BlockNode {
  return { ...node, bindings: { [prop]: binding } };
}

/**
 * A body block shown only for the entries that use its field, where the
 * collection has both kinds of body; shown for every entry otherwise, and
 * where no condition the save would accept says when.
 */
function shownFor(
  node: BlockNode,
  field: StoredField,
  bodies: BodyConditions | undefined
): BlockNode {
  const when = bodies === undefined ? undefined : usedWhen(field, bodies);
  return when === undefined
    ? node
    : { ...node, visibility: { conditions: [[when]] } };
}

/** What the body conditions are judged with: the collection, and what visitors read of it. */
interface BodyConditions {
  readonly collection: string;
  readonly fields: ListFields;
}

/**
 * When an entry uses `field`: the condition the admin shows the field on,
 * else where the field has content; the first the save would accept, as
 * the engine judges a condition against what visitors may read, so the
 * start never brings a condition its own create would be refused for.
 */
function usedWhen(
  field: StoredField,
  bodies: BodyConditions
): Condition | undefined {
  const shown = adminCondition(field, bodies);
  const candidates: Condition[] = [
    ...(shown === undefined ? [] : [shown]),
    { field: field.name, op: "exists" },
  ];
  return candidates.find(condition => accepted(condition, bodies));
}

/** Whether the save would accept `condition` on a block of the template. */
function accepted(condition: Condition, bodies: BodyConditions): boolean {
  const probe = {
    id: "probe",
    type: "core/box",
    version: 1,
    props: {},
    visibility: { conditions: [[condition]] },
  };
  return (
    conditionIssues([probe], {
      fields: {
        fieldsOf: collection =>
          collection === bodies.collection ? bodies.fields : undefined,
      },
      entryCollection: bodies.collection,
    }).length === 0
  );
}

/**
 * The condition the admin shows `field` on, as a block's condition spells
 * it, read as the admin reads it: `{ field, operator, value }`, or the older
 * `{ field, equals }`. An operator a block's condition has no match for is
 * none.
 */
function adminCondition(
  field: StoredField,
  bodies: BodyConditions
): Condition | undefined {
  const shown = recordOf(recordOf(field.admin)?.condition);
  const on = shown?.field;
  if (shown === undefined || typeof on !== "string" || on === "") {
    return undefined;
  }
  if (!onOneValue(on, bodies)) return undefined;
  const { op, value } = adminTestOf(shown);
  if (op === undefined) return undefined;
  if (!op.takesValue) return { field: on, op: op.op };
  // The admin reads a missing value as "", equal to an empty one, and a
  // block reads every empty value as equal to nothing: only a value that is
  // set compares the same way on both.
  return isSetValue(value) ? { field: on, op: op.op, value } : undefined;
}

/**
 * An admin field condition's test, read as the admin reads it: its
 * `operator` and `value`, or the older `{ equals }` as `equals`. The test is
 * undefined where a block's condition has no operator deciding it the same.
 */
function adminTestOf(shown: Record<string, unknown>): {
  readonly op: (typeof ADMIN_OPERATORS)[string] | undefined;
  readonly value: unknown;
} {
  const legacy = shown.operator === undefined && shown.equals !== undefined;
  const operator = legacy ? "equals" : (shown.operator ?? "equals");
  return {
    // An own key only, so `toString` is no operator.
    op:
      typeof operator === "string" && Object.hasOwn(ADMIN_OPERATORS, operator)
        ? ADMIN_OPERATORS[operator]
        : undefined,
    value: legacy ? shown.equals : shown.value,
  };
}

/**
 * Whether `name` holds one value of a kind a block's condition compares, as
 * visitors read it. The admin reads a list or a rich value as text, and a
 * block reads an empty list or passage as empty, so a test on either could
 * show one body in the form and the other on the page.
 */
function onOneValue(name: string, bodies: BodyConditions): boolean {
  const shape = bodies.fields.readable.find(each => each.name === name);
  return (
    shape !== undefined &&
    shape.hasMany !== true &&
    conditionFieldKind(shape) !== "other"
  );
}

/** A comparison value that is set: words, a number or a yes or no. */
function isSetValue(value: unknown): boolean {
  return (
    (typeof value === "string" && value !== "") ||
    typeof value === "number" ||
    typeof value === "boolean"
  );
}

/**
 * The admin's field-condition operators a block's condition decides the
 * same way. Left out: matching words, which the admin does with their case
 * and a block without, and ordering, which the admin does only on numbers
 * and a block on dates too, so either would show one body in the form and
 * the other on the page.
 */
const ADMIN_OPERATORS: Readonly<
  Record<string, { readonly op: ConditionOp; readonly takesValue: boolean }>
> = {
  equals: { op: "equals", takesValue: true },
  notEquals: { op: "not_equals", takesValue: true },
  isEmpty: { op: "not_exists", takesValue: false },
  isNotEmpty: { op: "exists", takesValue: false },
  isTrue: { op: "is_true", takesValue: false },
};

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}
