"use client";

/**
 * Group Input Component
 *
 * A field component for rendering nested field groups. Supports both named groups
 * (rendered as Card with header) and unnamed groups (inline rendering for visual grouping).
 *
 * Groups are used to organize related fields together in a form, providing visual
 * hierarchy and logical structure. They can be nested to create complex form layouts.
 *
 * @module components/entries/fields/structured/GroupInput
 * @since 1.0.0
 */

import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@nextlyhq/ui";
import type { GroupFieldConfig, FieldConfig } from "nextly/config";
import type { JSX } from "react";
import { useState } from "react";

import { FieldRow } from "@admin/components/features/entries/EntryForm/FieldRow";
import { ChevronDown, ChevronRight } from "@admin/components/icons";
import { packFieldsIntoRows } from "@admin/lib/forms/pack-fields-into-rows";
import { cn } from "@admin/lib/utils";

// ============================================================================
// Types
// ============================================================================

export interface GroupInputProps {
  /**
   * Field name for React Hook Form registration.
   * For nested groups, this is the full path (e.g., "metadata" or "settings.advanced").
   */
  name: string;

  /**
   * Group field configuration from collection schema.
   */
  field: GroupFieldConfig;

  /**
   * Base path for nested fields.
   * Used to construct full field paths for sub-fields.
   * @example "metadata" or "items.0"
   */
  basePath?: string;

  /**
   * Whether the entire group is disabled.
   * @default false
   */
  disabled?: boolean;

  /**
   * Whether the group is read-only.
   * @default false
   */
  readOnly?: boolean;
}

// ============================================================================
// Component
// ============================================================================

/**
 * GroupInput - Renders a nested field group
 *
 * Groups organize related fields together with two rendering modes:
 *
 * ## Named Groups (field.name exists)
 * Rendered as a Card with optional header showing label and description.
 * Sub-fields are nested under this group's path.
 *
 * @example
 * ```tsx
 * // Field config:
 * {
 *   name: 'metadata',
 *   type: 'group',
 *   label: 'Metadata',
 *   fields: [
 *     { name: 'title', type: 'text' },
 *     { name: 'description', type: 'textarea' }
 *   ]
 * }
 * // Renders as Card with fields "metadata.title" and "metadata.description"
 * ```
 *
 * ## Unnamed Groups (no field.name)
 * Rendered inline without a card wrapper, used for visual grouping only.
 * Sub-fields remain at the same nesting level.
 *
 * @example
 * ```tsx
 * // Field config:
 * {
 *   type: 'group',
 *   fields: [
 *     { name: 'firstName', type: 'text' },
 *     { name: 'lastName', type: 'text' }
 *   ]
 * }
 * // Renders inline with fields "firstName" and "lastName" (not nested)
 * ```
 *
 * ## Nested Groups
 * Groups can be nested to create hierarchical form structures:
 *
 * @example
 * ```tsx
 * {
 *   name: 'settings',
 *   type: 'group',
 *   fields: [
 *     {
 *       name: 'advanced',
 *       type: 'group',
 *       fields: [
 *         { name: 'apiKey', type: 'text' }
 *       ]
 *     }
 *   ]
 * }
 * // Results in field path: "settings.advanced.apiKey"
 * ```
 *
 * @param props - GroupInput props
 * @returns Rendered group with nested fields
 */
export function GroupInput({
  name: _name,
  field,
  basePath = "",
  disabled,
  readOnly,
}: GroupInputProps): JSX.Element {
  const [isOpen, setIsOpen] = useState(
    !(field as GroupFieldConfig & { admin?: { initCollapsed?: boolean } }).admin
      ?.initCollapsed
  );

  // Compute the path for nested fields
  // For named groups: basePath + field.name
  // For unnamed groups: just basePath (no nesting)
  const groupPath = field.name
    ? basePath
      ? `${basePath}.${field.name}`
      : field.name
    : basePath;

  // =========================================
  // Unnamed Group - Inline Rendering
  // =========================================
  // Used for visual grouping without nesting field paths
  if (!field.name) {
    const rows = packFieldsIntoRows(field.fields as unknown as FieldConfig[]);
    return (
      <div className={cn("space-y-4", field.admin?.className)}>
        {rows.map((row, i) => (
          <FieldRow
            key={i}
            fields={row}
            basePath={basePath}
            disabled={disabled}
            readOnly={readOnly}
          />
        ))}
      </div>
    );
  }

  // =========================================
  // Named Group - Collapsible Card Rendering
  // =========================================
  // Why: when `admin.hideGutter: true`, drop the Card chrome (border,
  // padded background, indented content) and render the group as a flat
  // collapsible — label + chevron above, fields directly below — so a
  // group declared purely for nesting field paths doesn't add visual
  // weight. The previous renderer ignored the knob entirely and always
  // wrapped in a Card.
  const hideGutter = field.admin?.hideGutter === true;

  if (hideGutter) {
    return (
      <Collapsible
        open={isOpen}
        onOpenChange={setIsOpen}
        className={cn(field.admin?.className)}
      >
        {field.label && (
          <CollapsibleTrigger asChild>
            <button
              type="button"
              className={cn(
                "flex items-center gap-2 w-full text-left",
                "rounded-md px-1 py-0.5",
                "hover-unified focus:outline-none"
              )}
              aria-expanded={isOpen}
            >
              {isOpen ? (
                <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" />
              ) : (
                <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
              )}
              <span className="text-sm font-semibold text-foreground dark:text-muted-foreground">
                {field.label}
              </span>
            </button>
          </CollapsibleTrigger>
        )}
        {field.label && field.admin?.description && isOpen && (
          <p className="text-xs text-muted-foreground leading-relaxed mt-1 pl-7">
            {field.admin.description}
          </p>
        )}
        <CollapsibleContent>
          <div className="space-y-6 mt-3">
            {(() => {
              const rows = packFieldsIntoRows(
                field.fields as unknown as FieldConfig[]
              );
              return rows.map((row, i) => (
                <FieldRow
                  key={i}
                  fields={row}
                  basePath={groupPath}
                  disabled={disabled}
                  readOnly={readOnly}
                />
              ));
            })()}
          </div>
        </CollapsibleContent>
      </Collapsible>
    );
  }

  return (
    <Card
      /* Names the card a structured field draws, for whatever needs to find it. */
      data-field-card=""
      className={cn(
        // `overflow-clip` rounds the corners as `overflow-hidden` did but makes no scroll container,
        // so a sticky part inside (the rich-text toolbar) follows the page's scrolling. `flow-root`
        // keeps the formatting context `overflow-hidden` gave, so margins and floats sit as before.
        "shadow-none  border border-border dark:border-border overflow-clip flow-root",
        field.admin?.className
      )}
    >
      <Collapsible open={isOpen} onOpenChange={setIsOpen}>
        {/* Card Header - Collapsible trigger */}
        {field.label && (
          <CardHeader
            className="bg-primary/5 border-b border-border dark:border-border p-0"
            noBorder
          >
            <CollapsibleTrigger asChild>
              <button
                type="button"
                className={cn(
                  "flex items-center gap-2 w-full text-left cursor-pointer",
                  "rounded-md p-4",
                  "hover-unified focus:outline-none"
                )}
                aria-expanded={isOpen}
              >
                {isOpen ? (
                  <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" />
                ) : (
                  <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
                )}
                <CardTitle className="text-sm font-semibold text-foreground dark:text-muted-foreground">
                  {field.label}
                </CardTitle>
              </button>
            </CollapsibleTrigger>
            {field.admin?.description && isOpen && (
              <p className="text-xs text-muted-foreground leading-relaxed pb-4 px-4 pl-10">
                {field.admin.description}
              </p>
            )}
          </CardHeader>
        )}

        {/* Card Content - Nested fields */}
        <CollapsibleContent>
          <CardContent className={cn("space-y-6 p-5", !field.label && "pt-5")}>
            {(() => {
              const rows = packFieldsIntoRows(
                field.fields as unknown as FieldConfig[]
              );
              return rows.map((row, i) => (
                <FieldRow
                  key={i}
                  fields={row}
                  basePath={groupPath}
                  disabled={disabled}
                  readOnly={readOnly}
                />
              ));
            })()}
          </CardContent>
        </CollapsibleContent>
      </Collapsible>
    </Card>
  );
}
