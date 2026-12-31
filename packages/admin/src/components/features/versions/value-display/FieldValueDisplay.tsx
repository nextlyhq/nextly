/**
 * Read-only display of a stored field value.
 *
 * The entry form renders values through inputs, which needs a form runtime and
 * mutable state. Showing a historical value needs neither, so this renders the
 * value directly: one small renderer per field type, resolved through a
 * registry so a plugin can supply one for a field type core does not know.
 *
 * Values arrive in storage shape and are read through `normalizeStoredValue`
 * first, so renderers can assume one shape per type.
 *
 * @module components/features/versions/value-display/FieldValueDisplay
 */

import type { FieldConfig } from "nextly/config";
import { readFieldGroupType } from "nextly/field-group-type";
import type { JSX, ReactNode } from "react";

import { Badge } from "@admin/components/ui";
import { formatDateTime } from "@admin/lib/dates/format";
import { adminMediaSrc } from "@admin/lib/media-utils";
import { cn } from "@admin/lib/utils";

import { normalizeStoredValue } from "./normalize-stored-value";
import { richTextToText } from "./rich-text-to-text";

/** What a renderer receives. */
export interface ValueDisplayContext {
  /** The value, already read into its canonical shape. */
  value: unknown;
  field: FieldConfig;
}

export type ValueDisplayRenderer = (ctx: ValueDisplayContext) => ReactNode;

const registry = new Map<string, ValueDisplayRenderer>();

/**
 * Register a renderer for one or more field types. A later registration for the
 * same type wins, so a renderer can be replaced rather than patched.
 *
 * Internal for now: reaching this from a plugin needs a re-export through the
 * plugin author surface, which belongs with the change that makes this display
 * reachable at all. Until then an unregistered field type falls back to text,
 * so a plugin field still shows its value.
 */
export function defineValueDisplay(
  types: string[],
  render: ValueDisplayRenderer
): void {
  for (const type of types) registry.set(type, render);
}

/** Test and introspection helper. */
export function getRegisteredValueDisplayTypes(): string[] {
  return [...registry.keys()];
}

// ============================================================
// Shared pieces
// ============================================================

/**
 * Shown wherever a field holds nothing. A visible marker rather than blank
 * space, so an empty field is distinguishable from one that failed to render.
 */
function EmptyValue() {
  return <span className="text-muted-foreground italic">Not set</span>;
}

function PlainText({ children }: { children: ReactNode }) {
  return <span className="text-foreground break-words">{children}</span>;
}

/**
 * Stringify a value for the fallback renderer without ever producing
 * "[object Object]", which reads as a rendering bug rather than as data.
 */
function toText(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return "";
  }
}

/** Label for a value against a field's configured options. */
function optionLabel(field: FieldConfig, value: unknown): string {
  const options = (field as { options?: { label?: string; value?: unknown }[] })
    .options;
  if (!Array.isArray(options)) return String(value);
  const match = options.find(o => o?.value === value);
  return match?.label ?? String(value);
}

// ============================================================
// Core renderers
// ============================================================

defineValueDisplay(
  // `icon` holds an id such as `lucide:star`, shown as the text it is.
  ["text", "textarea", "email", "slug", "id", "url", "phone", "icon"],
  ({ value }) => {
    // A `hasMany` text field stores a list; the generic path would collapse it
    // into comma-joined text and lose the item boundaries.
    if (Array.isArray(value)) {
      if (value.length === 0) return <EmptyValue />;
      return (
        <div className="flex flex-wrap gap-1">
          {value.map((entry, i) => (
            <Badge key={`${String(entry)}-${i}`} variant="default">
              {String(entry)}
            </Badge>
          ))}
        </div>
      );
    }
    return <PlainText>{String(value)}</PlainText>;
  }
);

defineValueDisplay(["code"], ({ value }) => (
  <pre className="text-xs font-mono bg-muted text-foreground p-2 overflow-x-auto whitespace-pre-wrap break-words">
    {String(value)}
  </pre>
));

// Never render a stored password, even one already hashed: a history view has
// no reason to show it, and the entry list renderer showing it in plain text is
// a defect not to copy.
defineValueDisplay(["password"], () => (
  <span className="text-muted-foreground">••••••••</span>
));

/** Locale-formatted, or the raw text when the value is not a number. */
function formatNumber(value: unknown): string {
  return typeof value === "number" ? value.toLocaleString() : String(value);
}

defineValueDisplay(["number"], ({ value }) => {
  // A `hasMany` number field stores a list; without this it would fall through
  // to String(array) and render as unformatted comma-joined text.
  if (Array.isArray(value)) {
    if (value.length === 0) return <EmptyValue />;
    return (
      <div className="flex flex-wrap gap-1">
        {value.map((entry, i) => (
          <Badge key={`${String(entry)}-${i}`} variant="default">
            {formatNumber(entry)}
          </Badge>
        ))}
      </div>
    );
  }
  return (
    <span className="text-foreground font-mono tabular-nums">
      {formatNumber(value)}
    </span>
  );
});

// On and Off, the words for a setting a reader turned, so a change reads
// "Off → On" rather than as an answer to a question nobody asked.
defineValueDisplay(["checkbox", "boolean"], ({ value }) => (
  <span className="text-foreground">{value === true ? "On" : "Off"}</span>
));

/**
 * Format a stored date the way its picker stores it.
 *
 * `dayOnly`, `monthOnly`, and `timeOnly` values are written as UTC (midnight,
 * or 1970-01-01 for a time), so reading them in the viewer's local zone shifts
 * the day backwards in any negative-offset timezone — a date saved as the 31st
 * displays as the 30th. Only `dayAndTime` denotes a real instant and is the
 * only appearance formatted in the admin's configured timezone.
 */
function formatByPickerAppearance(field: FieldConfig, value: unknown): string {
  const appearance =
    (field as { admin?: { date?: { pickerAppearance?: string } } }).admin?.date
      ?.pickerAppearance ?? "dayOnly";

  if (appearance === "dayAndTime") return formatDateTime(value as string);

  const date = new Date(String(value));
  if (Number.isNaN(date.getTime())) return "";

  switch (appearance) {
    case "timeOnly":
      return date.toLocaleTimeString(undefined, {
        hour: "2-digit",
        minute: "2-digit",
        timeZone: "UTC",
      });
    case "monthOnly":
      return date.toLocaleDateString(undefined, {
        year: "numeric",
        month: "long",
        timeZone: "UTC",
      });
    default:
      return date.toLocaleDateString(undefined, {
        year: "numeric",
        month: "short",
        day: "numeric",
        timeZone: "UTC",
      });
  }
}

defineValueDisplay(["date", "datetime"], ({ value, field }) => {
  const formatted = formatByPickerAppearance(field, value);
  return formatted ? <PlainText>{formatted}</PlainText> : <EmptyValue />;
});

defineValueDisplay(["select", "radio"], ({ value, field }) => {
  if (Array.isArray(value)) {
    // An empty multi-select is a field holding nothing, not a rendering
    // failure, so it reads the same as any other empty value.
    if (value.length === 0) return <EmptyValue />;
    return (
      <div className="flex flex-wrap gap-1">
        {value.map((entry, i) => (
          <Badge key={`${String(entry)}-${i}`} variant="default">
            {optionLabel(field, entry)}
          </Badge>
        ))}
      </div>
    );
  }
  return <PlainText>{optionLabel(field, value)}</PlainText>;
});

defineValueDisplay(["chips"], ({ value }) => {
  const items = Array.isArray(value) ? value : [];
  if (items.length === 0) return <EmptyValue />;
  return (
    <div className="flex flex-wrap gap-1">
      {items.map((entry, i) => (
        <Badge key={`${String(entry)}-${i}`} variant="default">
          {String(entry)}
        </Badge>
      ))}
    </div>
  );
});

/**
 * A relationship arrives resolved to `{ id, label }` by the read path. A null
 * label means the caller may not read that document: the reference is shown as
 * present but unnamed rather than hidden, so the value is not misread as empty.
 */
function RelationshipValue({ entry }: { entry: unknown }) {
  if (typeof entry === "string") {
    return <Badge variant="outline">{entry}</Badge>;
  }
  if (typeof entry === "object" && entry !== null) {
    // A polymorphic reference stores `{ relationTo, value }`. Unresolved, the
    // id lives under `value`; showing the object itself would print JSON.
    const poly = entry as {
      relationTo?: string;
      value?: unknown;
      label?: unknown;
      title?: unknown;
      name?: unknown;
    };
    if (typeof poly.value === "string" && poly.relationTo !== undefined) {
      // The form stores the selected item alongside the reference, so prefer a
      // display field when one came with it rather than showing a bare id.
      const inline = [poly.label, poly.title, poly.name].find(
        (candidate): candidate is string =>
          typeof candidate === "string" && candidate.length > 0
      );
      return inline ? (
        <Badge variant="default">{inline}</Badge>
      ) : (
        <Badge variant="outline">{poly.value}</Badge>
      );
    }
    const { id, label } = entry as { id?: string; label?: string | null };
    return label ? (
      <Badge variant="default">{label}</Badge>
    ) : (
      <Badge variant="outline" className="text-muted-foreground">
        {id ?? "Unknown"}
      </Badge>
    );
  }
  return <EmptyValue />;
}

defineValueDisplay(["relationship"], ({ value }) => {
  const entries = Array.isArray(value) ? value : [value];
  if (entries.length === 0) return <EmptyValue />;
  return (
    <div className="flex flex-wrap gap-1">
      {entries.map((entry, i) => (
        <RelationshipValue key={i} entry={entry} />
      ))}
    </div>
  );
});

function UploadValue({ entry }: { entry: unknown }) {
  if (typeof entry === "string") {
    return <Badge variant="outline">{entry}</Badge>;
  }
  if (typeof entry !== "object" || entry === null) return <EmptyValue />;

  // A polymorphic upload stores `{ relationTo, value }`. Unresolved, the id
  // lives under `value`; reading only the file keys would show "Unknown file".
  const poly = entry as { relationTo?: string; value?: unknown };
  if (typeof poly.value === "string" && poly.relationTo !== undefined) {
    return <Badge variant="outline">{poly.value}</Badge>;
  }

  const file = entry as {
    id?: string;
    filename?: string | null;
    originalFilename?: string | null;
    original_filename?: string | null;
    thumbnailUrl?: string | null;
    url?: string | null;
    mimeType?: string | null;
    alt?: string | null;
  };
  // The image's description, as the library keeps it: read aloud with the
  // thumbnail and shown beside the name, so a change of alt text is visible.
  const alt = typeof file.alt === "string" && file.alt !== "" ? file.alt : null;

  // `filename` holds the internal storage path; the name the user chose lives
  // in `originalFilename`, which is what every other admin surface shows.
  const name =
    file.originalFilename ??
    file.original_filename ??
    file.filename ??
    file.id ??
    "Unknown file";

  // A thumbnail is always safe to render. Falling back to the file's own URL is
  // only safe for an image: pointing an <img> at a PDF or an archive requests
  // the whole file and then fails to draw it, so those show the placeholder and
  // rely on the filename beside it.
  const isImage = file.mimeType?.startsWith("image/") ?? false;
  const src = file.thumbnailUrl ?? (isImage ? file.url : null);

  return (
    <span className="inline-flex items-center gap-2 border border-border p-1 pr-2">
      {src ? (
        // Decorative: the name beside it, and the alt text shown under the
        // name, describe it, so a screen reader hears the description once.
        <img
          src={adminMediaSrc(src)}
          alt=""
          className="h-8 w-8 object-cover"
          loading="lazy"
        />
      ) : (
        <span className="h-8 w-8 bg-muted" aria-hidden="true" />
      )}
      <span className="flex min-w-0 flex-col">
        <span className="text-sm text-foreground break-all">{name}</span>
        {alt ? (
          <span className="text-xs text-muted-foreground break-words">
            Alt text: {alt}
          </span>
        ) : null}
      </span>
    </span>
  );
}

defineValueDisplay(["upload", "media"], ({ value }) => {
  const entries = Array.isArray(value) ? value : [value];
  if (entries.length === 0) return <EmptyValue />;
  return (
    <div className="flex flex-wrap gap-2">
      {entries.map((entry, i) => (
        <UploadValue key={i} entry={entry} />
      ))}
    </div>
  );
});

defineValueDisplay(["richText"], ({ value }) => {
  const text = richTextToText(value);
  if (!text) return <EmptyValue />;
  return (
    <div className="text-foreground whitespace-pre-wrap break-words">
      {text}
    </div>
  );
});

defineValueDisplay(["json"], ({ value }) => (
  <pre className="text-xs font-mono bg-muted text-foreground p-2 overflow-x-auto whitespace-pre-wrap break-words">
    {JSON.stringify(value, null, 2)}
  </pre>
));

// ============================================================
// Containers
// ============================================================

function childFields(field: FieldConfig): FieldConfig[] {
  const nested = (field as { fields?: unknown }).fields;
  return Array.isArray(nested) ? (nested as FieldConfig[]) : [];
}

/**
 * Child fields for a container, given the component type its instance declares.
 *
 * A component field does not carry its children inline. The API enriches it
 * with `componentFields` when the field holds a single component type, and with
 * `componentSchemas` keyed by type when it is a dynamic zone — so the declared
 * type decides which schema applies. An inline group carries `fields` directly
 * and falls back to those. Reading `field.fields` alone finds neither component
 * shape and renders an empty shell.
 */
function componentFieldsFor(
  field: FieldConfig,
  componentType: string | undefined
): FieldConfig[] {
  const enriched = field as {
    componentFields?: FieldConfig[];
    componentSchemas?: Record<string, { fields?: FieldConfig[] }>;
  };

  if (componentType && enriched.componentSchemas?.[componentType]?.fields) {
    return enriched.componentSchemas[componentType].fields;
  }
  if (Array.isArray(enriched.componentFields)) return enriched.componentFields;

  return childFields(field);
}

/** Child fields for one component instance, keyed by the field group type it announces. */
function componentChildFields(
  field: FieldConfig,
  instance: unknown
): FieldConfig[] {
  const typeName = readFieldGroupType(instance);

  return componentFieldsFor(field, typeName);
}

/** A labelled stack of child values, used by every container type. */
function NestedFields({
  fields,
  source,
}: {
  fields: FieldConfig[];
  source: unknown;
}) {
  if (typeof source !== "object" || source === null) return <EmptyValue />;
  const row = source as Record<string, unknown>;

  return (
    <div className="flex flex-col gap-2">
      {fields.map((child, i) => {
        if (child.name) {
          return (
            <FieldValueDisplay
              key={child.name}
              field={child}
              value={row[child.name]}
              dense
            />
          );
        }

        // A group may be presentational, grouping fields for layout without
        // owning a key. Its children live directly on this row, so they are
        // rendered against it rather than dropped with the nameless parent.
        const inline = childFields(child);
        if (child.type === "group" && inline.length > 0) {
          return (
            <NestedFields key={`group-${i}`} fields={inline} source={row} />
          );
        }

        return null;
      })}
    </div>
  );
}

defineValueDisplay(["group"], ({ value, field }) => {
  const children = childFields(field);
  if (children.length === 0) return <EmptyValue />;
  return (
    <div className="border-l-2 border-border pl-3">
      <NestedFields fields={children} source={value} />
    </div>
  );
});

defineValueDisplay(["repeater"], ({ value, field }) => {
  const rows = Array.isArray(value) ? value : [];
  const children = childFields(field);
  if (rows.length === 0) return <EmptyValue />;

  return (
    <div className="flex flex-col gap-3">
      {rows.map((row, i) => (
        <div key={i} className="border border-border p-3">
          <div className="text-xs text-muted-foreground mb-2">Item {i + 1}</div>
          <NestedFields fields={children} source={row} />
        </div>
      ))}
    </div>
  );
});

// Both storage spellings: a migrated definition’s preview renders its
// child fields instead of falling back to plain text.
defineValueDisplay(["component", "fieldGroup"], ({ value, field }) => {
  const instances = Array.isArray(value) ? value : [value];
  if (instances.length === 0 || instances[0] === null) return <EmptyValue />;

  return (
    <div className="flex flex-col gap-3">
      {instances.map((instance, i) => {
        const typeName = readFieldGroupType(instance) ?? null;
        return (
          <div key={i} className="border border-border p-3">
            {typeName ? (
              <div className="text-xs text-muted-foreground mb-2">
                {typeName}
              </div>
            ) : null}
            <NestedFields
              fields={componentChildFields(field, instance)}
              source={instance}
            />
          </div>
        );
      })}
    </div>
  );
});

// ============================================================
// Entry point
// ============================================================

export interface FieldValueDisplayProps {
  field: FieldConfig;
  /** The value in storage shape; normalization happens here. */
  value: unknown;
  /** Tighter spacing and a smaller label, for values nested in a container. */
  dense?: boolean;
  className?: string;
}

/**
 * Render one field's stored value read-only, with its label.
 *
 * A field type with no registered renderer falls back to text rather than
 * rendering nothing, so an unknown or plugin-contributed type still shows its
 * value.
 */
export function FieldValueDisplay({
  field,
  value,
  dense = false,
  className,
}: FieldValueDisplayProps): JSX.Element {
  const label =
    (field as { label?: string }).label ?? field.name ?? "Untitled field";

  return (
    <div
      className={cn("flex flex-col", dense ? "gap-0.5" : "gap-1", className)}
    >
      <span
        className={cn(
          "text-muted-foreground",
          dense ? "text-xs" : "text-sm font-medium"
        )}
      >
        {label}
      </span>
      <div className={dense ? "text-sm" : "text-base"}>
        <FieldValue field={field} value={value} />
      </div>
    </div>
  );
}

/**
 * A field's stored value rendered read-only by its type, WITHOUT a label. The
 * diff renderer reuses this so it can supply its own label and status badge
 * without a second label from the value itself.
 */
export function FieldValue({
  field,
  value,
  preNormalized = false,
}: {
  field: FieldConfig;
  value: unknown;
  /**
   * Whether `value` has already passed through `normalizeStoredValue`. The
   * version diff normalizes on the server, so re-normalizing here would run a
   * JSON-backed value through the parser a second time and could flip a stored
   * string to its JSON primitive. When set, the value is rendered as-is.
   */
  preNormalized?: boolean;
}): ReactNode {
  const normalized = preNormalized ? value : normalizeStoredValue(field, value);

  // A `json` field may legitimately store the JSON primitive `null`, which
  // normalizes to the same value as an absent field. An absent key arrives as
  // `undefined`, while a stored null arrives as `null` (or as the characters
  // "null" from a serialized column); only the first is treated as unset. This
  // holds for a pre-normalized value too: the engine hands a stored JSON null
  // through as `null`, which must still render rather than read as empty.
  const isStoredJsonNull =
    field.type === "json" &&
    (value === null || (typeof value === "string" && value.trim() === "null"));

  if (normalized === null && !isStoredJsonNull) return <EmptyValue />;

  const render = registry.get(field.type);
  return (
    render?.({ value: normalized, field }) ?? (
      <PlainText>{toText(normalized)}</PlainText>
    )
  );
}
