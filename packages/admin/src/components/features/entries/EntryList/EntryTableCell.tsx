/**
 * Entry Table Cell Renderer
 *
 * Renders cell content based on field type for the entry list table.
 * Each field type has a specialized renderer for optimal display.
 *
 * @module components/entries/EntryList/EntryTableCell
 * @since 1.0.0
 */

import { Avatar, AvatarFallback, AvatarImage, Badge } from "@nextlyhq/ui";
import type { FieldConfig } from "nextly/config";
import type { ReactNode } from "react";

import { Check, File, Image, X } from "@admin/components/icons";
import { formatDateOnly, formatDateTime } from "@admin/lib/dates/format";
import { adminMediaSrc } from "@admin/lib/media-utils";
import { cn } from "@admin/lib/utils";

import { relatedEntryLabel } from "../entry-title";

// ============================================================================
// Types
// ============================================================================

/**
 * Props for the EntryTableCell component.
 */
export interface EntryTableCellProps {
  /** Field configuration defining the cell type */
  field: FieldConfig;
  /** Cell value to display */
  value: unknown;
  /** Full entry data for context */
  entry: Record<string, unknown>;
  /** Collection slug for relationship lookups */
  collectionSlug: string;
  /** Whether this field is the designated title field */
  isTitle?: boolean;
  /** Callback to trigger edit navigation */
  onEdit?: (id: string) => void;
}

// ============================================================================
// Helper Functions
// ============================================================================

/**
 * Determines the badge variant based on common status values.
 * Maps status strings to appropriate visual styles.
 */
function getStatusVariant(
  value: string
): "default" | "primary" | "success" | "warning" | "destructive" | "outline" {
  const lowerValue = value.toLowerCase();

  // Success states
  if (
    [
      "published",
      "active",
      "approved",
      "completed",
      "enabled",
      "verified",
    ].includes(lowerValue)
  ) {
    return "success";
  }

  // Warning/pending states
  if (
    ["draft", "pending", "inactive", "paused", "review"].includes(lowerValue)
  ) {
    return "warning";
  }

  // Destructive states
  if (
    [
      "archived",
      "deleted",
      "rejected",
      "failed",
      "expired",
      "cancelled",
      "disabled",
    ].includes(lowerValue)
  ) {
    return "destructive";
  }

  // Primary states (featured, important)
  if (["featured", "important", "priority", "urgent"].includes(lowerValue)) {
    return "primary";
  }

  return "default";
}

/**
 * Extracts a display label from a relationship value.
 * Handles both populated objects and raw IDs.
 */
function getRelationshipLabel(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }

  if (typeof value === "object" && value !== null) {
    const obj = value as Record<string, unknown>;
    // A relationship naming several collections arrives as
    // `{ relationTo, value }`, and `value` holds the populated row once the
    // list was read at a populating depth. The label fields live on that row,
    // so reading the wrapper alone discards a label that was already fetched.
    //
    // The row is identified first, because a target collection may itself
    // define fields called `relationTo` and `value` — neither is reserved —
    // and such a row is shaped exactly like a wrapper. A row carries an id and
    // a wrapper does not, so unwrapping only what has no id reads the row's
    // own `value` field as a label for nobody.
    if (
      !("id" in obj) &&
      typeof obj.relationTo === "string" &&
      "value" in obj
    ) {
      return getRelationshipLabel(obj.value);
    }
    // Its name by the one rule every relationship surface reads: "Untitled"
    // for an entry saved before it was titled, its id where it has no title.
    const label = relatedEntryLabel(obj);
    if (label !== undefined) return label;
  }

  return "Related";
}

// ============================================================================
// Cell Renderer Components
// ============================================================================

/**
 * The field types a list draws as one line of text (`TextCell`). The one
 * answer to "is this cell text": the cell below draws by it, and the list
 * caps a title or address column only where it holds.
 */
const TEXT_CELL_FIELD_TYPES: ReadonlySet<string> = new Set([
  "text",
  "textarea",
  "email",
  "password",
]);

/** Whether a list draws a field of `fieldType` as one line of text. */
export function drawsAsText(fieldType: string): boolean {
  return TEXT_CELL_FIELD_TYPES.has(fieldType);
}

/**
 * A text value, drawn whole and cut by the browser with "…" at about 80
 * characters, or sooner where its column is capped. The whole of it is
 * always in the tooltip: how many characters fit depends on how wide they
 * are, so a count can't tell where the browser will cut. Drawn whole, so a
 * capped column around it (the title) reads the whole text for its own
 * tooltip.
 */
function TextCell({ value }: { value: string }) {
  const text = String(value);
  return (
    <span title={text} className="block max-w-[80ch] truncate">
      {text}
    </span>
  );
}

/**
 * A moment as a list draws it: `text`, the date and time as the admin
 * formats them, kept whole on one line where the column has room, and
 * broken between `date`, its date part, and the time where it hasn't. Each
 * part is kept whole, and the words are the same either way. A `text` that
 * does not start with `date` (a format that puts the time first) is kept
 * whole on one line, as before.
 */
export function DateTimeText({
  text,
  date,
  className,
}: {
  text: string;
  date: string;
  className?: string;
}) {
  if (!text.startsWith(`${date} `)) {
    return <span className={cn(className, "whitespace-nowrap")}>{text}</span>;
  }
  return (
    <span className={className}>
      <span className="whitespace-nowrap">{date}</span>{" "}
      <span className="whitespace-nowrap">{text.slice(date.length + 1)}</span>
    </span>
  );
}

/**
 * Renders a formatted date.
 */
function DateCell({ value }: { value: string }) {
  try {
    const date = new Date(value);
    if (isNaN(date.getTime())) {
      return <span className="text-muted-foreground">{String(value)}</span>;
    }

    return (
      <DateTimeText
        className="text-sm"
        text={formatDateTime(value)}
        date={formatDateOnly(value)}
      />
    );
  } catch {
    return <span className="text-muted-foreground">{String(value)}</span>;
  }
}

/**
 * Renders a select field value as a badge.
 */
function SelectCell({
  field,
  value,
}: {
  field: FieldConfig;
  value: string | string[];
}) {
  if (field.type !== "select" && field.type !== "radio") {
    return <span>{String(value)}</span>;
  }

  const selectField = field as FieldConfig & {
    options?: Array<{ label: string; value: string }>;
  };
  const options = selectField.options || [];

  // Handle multi-select (hasMany)
  if (Array.isArray(value)) {
    return (
      <div className="flex flex-wrap gap-1">
        {value.slice(0, 3).map((v, idx) => {
          const option = options.find(opt => opt.value === v);
          const label = option?.label || v;
          const variant = getStatusVariant(v);
          return (
            <Badge key={idx} variant={variant}>
              {label}
            </Badge>
          );
        })}
        {value.length > 3 && (
          <Badge variant="default">+{value.length - 3}</Badge>
        )}
      </div>
    );
  }

  // Single select
  const option = options.find(opt => opt.value === value);
  const label = option?.label || value;
  const variant = getStatusVariant(value);

  return <Badge variant={variant}>{label}</Badge>;
}

/**
 * Renders a relationship field value.
 */
function RelationshipCell({ value }: { value: unknown }) {
  // Handle array of relationships (hasMany)
  if (Array.isArray(value)) {
    if (value.length === 0) {
      return <span className="text-muted-foreground">-</span>;
    }

    return (
      <div className="flex flex-wrap gap-1">
        {value.slice(0, 3).map((item, idx) => (
          <Badge key={idx} variant="default">
            {getRelationshipLabel(item)}
          </Badge>
        ))}
        {value.length > 3 && (
          <Badge variant="default">+{value.length - 3}</Badge>
        )}
      </div>
    );
  }

  // Single relationship
  return <Badge variant="default">{getRelationshipLabel(value)}</Badge>;
}

/**
 * Renders an upload field value with image preview or file icon.
 */
function UploadCell({ value }: { value: unknown }) {
  const files = Array.isArray(value) ? value : [value];
  const validFiles = files.filter(f => f != null);

  if (validFiles.length === 0) {
    return <span className="text-muted-foreground">-</span>;
  }

  const firstFile = validFiles[0] as Record<string, unknown>;
  const mimeType = (firstFile.mimeType || firstFile.mime_type || "") as string;
  const isImage = mimeType.startsWith("image/");
  const thumbnailUrl = (firstFile.thumbnailUrl ||
    firstFile.thumbnail_url ||
    firstFile.url) as string | undefined;
  const filename = (firstFile.filename || firstFile.name || "File") as string;

  return (
    <div className="flex items-center gap-2">
      {isImage && thumbnailUrl ? (
        // Avatar is reused here as a media thumbnail, not an identity: the
        // circular default would crop the image, so it takes a --radius step.
        <Avatar size="md" className="rounded-md">
          <AvatarImage src={adminMediaSrc(thumbnailUrl)} alt={filename} />
          <AvatarFallback className="rounded-md">
            <Image className="h-4 w-4" />
          </AvatarFallback>
        </Avatar>
      ) : (
        <File className="h-4 w-4 text-muted-foreground" />
      )}
      {validFiles.length > 1 && (
        <Badge variant="default">+{validFiles.length - 1}</Badge>
      )}
    </div>
  );
}

/**
 * Renders an array field as an item count.
 */
function ArrayCell({ value }: { value: unknown[] }) {
  const count = value.length;
  return (
    <Badge variant="default">
      {count} {count === 1 ? "item" : "items"}
    </Badge>
  );
}

/**
 * Renders rich text by stripping HTML and truncating.
 */
function RichTextCell({ value }: { value: unknown }) {
  // Handle both string HTML and structured content (like Slate/ProseMirror JSON)
  let text: string;

  if (typeof value === "string") {
    // Strip HTML tags
    text = value.replace(/<[^>]*>/g, "");
  } else if (typeof value === "object" && value !== null) {
    // Try to extract text from structured content
    text = JSON.stringify(value);
  } else {
    text = String(value);
  }

  const maxLength = 80;
  const truncated =
    text.length > maxLength ? `${text.slice(0, maxLength)}...` : text;

  return (
    <span
      className="text-muted-foreground"
      title={text.length > maxLength ? text : undefined}
    >
      {truncated}
    </span>
  );
}

/**
 * Renders a JSON field as a truncated code preview.
 */
/**
 * A page document in one line: how many blocks it holds. The document itself
 * is a nested tree, so stringifying it would fill the column with structure
 * nobody can read at a glance.
 */
function BlocksCell({ value }: { value: unknown }) {
  const nodes = (value as { nodes?: unknown })?.nodes;
  const count = countBlocks(Array.isArray(nodes) ? nodes : []);
  if (count === 0) {
    return <span className="text-muted-foreground text-sm">Empty</span>;
  }
  return (
    <span className="text-sm">
      {count} {count === 1 ? "block" : "blocks"}
    </span>
  );
}

/** Every block in the tree, including those nested inside slots. */
function countBlocks(nodes: readonly unknown[]): number {
  let total = 0;
  for (const entry of nodes) {
    const node = entry as { slots?: Record<string, unknown> };
    if (!node || typeof node !== "object") continue;
    total += 1;
    for (const slot of Object.values(node.slots ?? {})) {
      if (Array.isArray(slot)) total += countBlocks(slot);
    }
  }
  return total;
}

function JsonCell({ value }: { value: unknown }) {
  const jsonStr = JSON.stringify(value);
  const maxLength = 40;
  const truncated =
    jsonStr.length > maxLength ? `${jsonStr.slice(0, maxLength)}...` : jsonStr;

  return (
    <code className="text-xs bg-muted px-1.5 py-0.5 rounded-sm font-mono">
      {truncated}
    </code>
  );
}

// ============================================================================
// Main Component
// ============================================================================

/**
 * Renders a table cell based on field type.
 *
 * Handles all field types with appropriate formatting:
 * - Text fields: Truncated text with tooltip
 * - Number fields: Formatted numbers (monospace)
 * - Checkbox: Check/X icons
 * - Date: Formatted date strings
 * - Select/Radio: Badge with status-aware coloring
 * - Relationship: Badge with document label
 * - Upload: Image thumbnail or file icon
 * - Array: Item count badge
 * - Rich Text: Plain text excerpt
 * - JSON: Code preview
 * - Code: Monospace text
 * - Group: Group indicator
 *
 * @param props - Cell props with field config and value
 * @returns Rendered cell content
 *
 * @example
 * ```tsx
 * <EntryTableCell
 *   field={{ type: 'text', name: 'title' }}
 *   value="My Blog Post Title"
 *   entry={row.original}
 *   collectionSlug="posts"
 * />
 * ```
 */
export function EntryTableCell({
  field,
  value,
  isTitle,
  entry,
  onEdit,
}: EntryTableCellProps): ReactNode {
  // Wrap content if it's a title
  const renderContent = (content: React.ReactNode) => {
    if (isTitle && onEdit) {
      return (
        <button
          type="button"
          onClick={e => {
            e.stopPropagation();
            onEdit(String(entry.id));
          }}
          className="font-semibold text-foreground transition-colors text-left w-fit cursor-pointer"
        >
          {content}
        </button>
      );
    }
    return content;
  };

  // Null/undefined/empty handling
  if (value === null || value === undefined || value === "") {
    return renderContent(<span className="text-muted-foreground">-</span>);
  }

  // Cast to string to allow legacy "string" type which isn't in the FieldConfig union
  const fieldType = field.type as string;
  // Text-based fields, by the one list of them.
  if (drawsAsText(fieldType)) {
    // eslint-disable-next-line @typescript-eslint/no-base-to-string
    return renderContent(<TextCell value={String(value)} />);
  }
  switch (fieldType) {
    case "code": {
      // Monospace for technical fields
      // eslint-disable-next-line @typescript-eslint/no-base-to-string
      const text = String(value);
      const maxLength = 50;
      const truncated =
        text.length > maxLength ? `${text.slice(0, maxLength)}...` : text;
      return renderContent(
        <code
          className="text-sm font-mono"
          title={text.length > maxLength ? text : undefined}
        >
          {truncated}
        </code>
      );
    }

    case "icon": {
      // The stored id as text, not the drawn icon: drawing one would fetch the
      // whole icon set for a list page, a cost a column of ids does not need.
      const id = typeof value === "string" ? value : JSON.stringify(value);
      // Cut short with an ellipsis inside a narrow cell or card, and whole in
      // the tooltip.
      return renderContent(
        <code
          className="block min-w-0 max-w-full truncate text-sm font-mono"
          title={id}
        >
          {id}
        </code>
      );
    }

    // Numeric field
    case "number": {
      // eslint-disable-next-line @typescript-eslint/no-base-to-string
      const num = typeof value === "number" ? value : parseFloat(String(value));
      // eslint-disable-next-line @typescript-eslint/no-base-to-string
      const formatted = isNaN(num) ? String(value) : num.toLocaleString();
      return renderContent(
        <span className="font-mono tabular-nums">{formatted}</span>
      );
    }

    // Boolean field
    case "checkbox": {
      return (
        <span className="flex items-center justify-center">
          {value ? (
            <Check className="h-4 w-4 text-foreground" />
          ) : (
            <X className="h-4 w-4 text-muted-foreground" />
          )}
        </span>
      );
    }

    // Date field
    case "date": {
      // eslint-disable-next-line @typescript-eslint/no-base-to-string
      return renderContent(<DateCell value={String(value)} />);
    }

    // Selection fields
    case "select":
    case "radio": {
      return renderContent(
        <SelectCell field={field} value={value as string | string[]} />
      );
    }

    // Relational field
    case "relationship": {
      return renderContent(<RelationshipCell value={value} />);
    }

    // Media field
    case "upload": {
      return <UploadCell value={value} />;
    }

    // Structured fields
    case "repeater": {
      if (Array.isArray(value)) {
        return <ArrayCell value={value} />;
      }
      return <span className="text-muted-foreground">-</span>;
    }

    case "group": {
      return <Badge variant="default">Group</Badge>;
    }

    // Chips field — render as a list of badges
    case "chips": {
      const items = Array.isArray(value)
        ? value
        : typeof value === "string"
          ? (() => {
              try {
                const parsed: unknown = JSON.parse(value);
                return Array.isArray(parsed) ? parsed : [value];
              } catch {
                return [value];
              }
            })()
          : [value];
      return (
        <div className="flex flex-wrap gap-1">
          {(items as unknown[]).slice(0, 5).map((chip, idx) => (
            <Badge key={idx} variant="outline">
              {String(chip)}
            </Badge>
          ))}
          {items.length > 5 && (
            <Badge variant="default">+{items.length - 5}</Badge>
          )}
        </div>
      );
    }

    // Field-group field — indicate a nested field group. The case values are the
    // STORED field type under either spelling; only the badge text is display copy.
    case "component":
    case "fieldGroup": {
      return <Badge variant="default">Field Group</Badge>;
    }

    // Rich content
    case "richText": {
      return renderContent(<RichTextCell value={value} />);
    }

    // JSON data
    case "json": {
      return renderContent(<JsonCell value={value} />);
    }

    // A page built from blocks
    case "blocks": {
      return renderContent(<BlocksCell value={value} />);
    }

    // Fallback for unknown types
    default: {
      // eslint-disable-next-line @typescript-eslint/no-base-to-string
      return renderContent(<span>{String(value)}</span>);
    }
  }
}
