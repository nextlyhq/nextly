import {
  Badge,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Switch,
} from "@nextlyhq/ui";
import * as RadioGroupPrimitive from "@radix-ui/react-radio-group";
import { useId, useState, type JSX } from "react";

import {
  actionLabel,
  customSummary,
  inActionOrder,
  LEVEL_LABELS,
  listed,
  narrowedInCode,
} from "@admin/lib/permissions/level-labels";
import {
  offeredLevels,
  ownWithAction,
  ownWithLevel,
  rowLevel,
  rowNotes,
  type LevelRow,
} from "@admin/lib/permissions/level-rows";
import { levelsFor, type AccessLevel } from "@admin/lib/permissions/levels";
import {
  givesVisitorsAWrite,
  offeredSwitches,
  VISITOR_LEVELS,
  VISITOR_WRITE_WARNING,
} from "@admin/lib/roles/role-screen-mode";
import { cn } from "@admin/lib/utils";
import type { Permission } from "@admin/types/ui/form";

import { useHeldPermissions } from "./useHeldPermissions";

export interface PermissionLevelRowProps {
  row: LevelRow;
  /**
   * The role's own permissions, every row's and not only this one's. A base
   * role's are given apart, as `lockedIds`, and never saved into it.
   */
  value: readonly string[];
  onChange: (next: string[]) => void;
  /** Ids a base role gives, which this role cannot take away. */
  lockedIds?: readonly string[];
  /**
   * The base roles the role is built on, each with the permissions it gives:
   * a row names the ones that give it something.
   */
  bases?: readonly { name: string; ids: readonly string[] }[];
  disabled?: boolean;
  /**
   * The row is the Public role's: it offers No access and Can view alone,
   * no publish or unpublish switch, and warns where a switch gives visitors
   * a write. Its level is still read over every level, so a write held reads
   * Custom.
   */
  visitors?: boolean;
}

/**
 * One collection or Single on the roles screen: its level, and behind the
 * "Each action" switch, a switch for each of its permissions.
 *
 * The row reads its level over the role's own permissions and its base
 * role's together. Setting a level changes only the row's standard actions
 * among the role's own (`ownWithLevel`), so an action under the switch,
 * another row's grant and a base role's grant all stay as they are. A row
 * whose actions match no level reads Custom, with no level selected, and
 * keeps them exactly until a level or a switch is changed. A row whose code
 * declares an access rule is marked, since the level is then only the most a
 * role can be given.
 *
 * Desktop shows every level of the row's kind side by side, with those a base
 * role puts out of reach disabled; a phone shows a select of the levels on
 * offer. Both are the same control, so either one sets the row.
 */
export function PermissionLevelRow({
  row,
  value,
  onChange,
  lockedIds = [],
  bases = [],
  disabled = false,
  visitors = false,
}: PermissionLevelRowProps): JSX.Element {
  const [eachAction, setEachAction] = useState(false);
  const { owned, locked, held } = useHeldPermissions(value, lockedIds);

  const level = rowLevel(row, held);
  const forRole = (candidates: readonly AccessLevel[]) =>
    visitors
      ? candidates.filter(candidate => VISITOR_LEVELS.includes(candidate))
      : [...candidates];
  const levels = forRole(levelsFor(row.kind));
  const offered = forRole(offeredLevels(row, lockedIds));
  const switches = offeredSwitches(row.permissions, visitors);
  // The bases that give this row something, each named for its own grants.
  const rowIds = new Set(row.permissions.map(permission => permission.id));
  const givers = bases
    .filter(base => base.ids.some(id => rowIds.has(id)))
    .map(base => base.name);
  const fromBase = givers.length > 0;
  // Every control is named by the label and the slug: two collections may
  // share a label, and only the slug tells a screen reader which is which.
  const name = `${row.label} (${row.slug})`;
  const summary =
    level === "custom"
      ? customSummary(row.permissions.filter(p => held.has(p.id)))
      : "";
  // A built-in resource's lines: a retired `manage-` permission still held,
  // and what Settings must hold to change the schema.
  const notes = rowNotes(row, held, owned, { visitors });

  const setLevel = (chosen: string) => {
    const next = levels.find(candidate => candidate === chosen);
    if (next !== undefined) onChange(ownWithLevel(value, row, next, lockedIds));
  };
  // An action that needs read brings the row's read with it, and read turned
  // off takes them away: see `ownWithAction`.
  const setAction = (id: string, on: boolean) => {
    onChange(ownWithAction(value, row, id, on, lockedIds));
  };

  return (
    <div
      className={cn(
        "flex flex-col gap-3 border-b border-border px-6 py-4 last:border-b-0",
        eachAction && "bg-muted/40"
      )}
      data-slot="permission-level-row"
    >
      {/* Side by side only from `xl`: below it, beside the settings menu, the
          levels and the switch leave the name too little room, so the name
          sits above them instead. */}
      <div className="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between xl:gap-6">
        <RowHeading
          row={row}
          custom={level === "custom"}
          summary={summary}
          givers={givers}
          notes={notes}
        />

        <div className="flex flex-col gap-3 md:flex-row md:items-center md:gap-6 xl:shrink-0">
          <RadioGroupPrimitive.Root
            aria-label={`${name} level`}
            orientation="horizontal"
            // Custom selects none: no level is what the row holds.
            value={level === "custom" ? "" : level}
            onValueChange={setLevel}
            disabled={disabled}
            className="hidden rounded-md bg-muted p-1 md:inline-flex"
          >
            {levels.map(candidate => (
              <RadioGroupPrimitive.Item
                key={candidate}
                value={candidate}
                disabled={!offered.includes(candidate)}
                className={cn(
                  "rounded-sm px-3 py-1.5 text-sm whitespace-nowrap text-muted-foreground transition-colors",
                  "hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  "data-[state=checked]:bg-background data-[state=checked]:font-medium data-[state=checked]:text-foreground data-[state=checked]:shadow-sm",
                  "disabled:cursor-not-allowed disabled:opacity-50"
                )}
              >
                {LEVEL_LABELS[candidate]}
              </RadioGroupPrimitive.Item>
            ))}
          </RadioGroupPrimitive.Root>

          <LevelSelect
            label={name}
            level={level}
            summary={summary}
            offered={offered}
            atLeast={fromBase ? offered[0] : undefined}
            disabled={disabled}
            onChange={setLevel}
          />

          <label className="flex items-center justify-between gap-3 text-sm whitespace-nowrap text-foreground md:justify-start">
            <span aria-hidden="true">Each action</span>
            <Switch
              aria-label={`${name}: each action`}
              checked={eachAction}
              onCheckedChange={setEachAction}
            />
          </label>
        </div>
      </div>

      {visitors && <VisitorWriteWarning permissions={switches} held={held} />}

      {eachAction && (
        <PermissionSwitches
          permissions={switches}
          name={name}
          held={held}
          locked={locked}
          owned={owned}
          disabled={disabled}
          onChange={setAction}
        />
      )}
    </div>
  );
}

/**
 * A row's name and what is known about it: Custom, the bases that give it
 * something, a rule its code declares, and its slug. The name takes what the
 * controls leave, and a long slug breaks across lines rather than squeezing
 * the levels or hiding part of itself.
 */
function RowHeading({
  row,
  custom,
  summary,
  givers,
  notes,
}: {
  row: LevelRow;
  custom: boolean;
  /** A Custom row's actions in words, or an empty string. */
  summary: string;
  /** The names of the bases that give the row something. */
  givers: readonly string[];
  /** Lines shown under the row's name; see `rowNotes`. */
  notes: readonly string[];
}): JSX.Element {
  const narrowed = row.declaredRules.length > 0;
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium text-foreground">{row.label}</span>
        {/* A badge keeps its words on one line; a narrow row wraps the
            badges, not the words inside one. */}
        {custom && (
          <Badge variant="warning" className="whitespace-nowrap">
            Custom
          </Badge>
        )}
        {givers.length > 0 && (
          <Badge variant="outline" className="whitespace-nowrap">
            from {listed(givers)}
          </Badge>
        )}
        {narrowed && (
          <Badge variant="outline" className="whitespace-nowrap">
            Narrowed in code
          </Badge>
        )}
      </div>
      <span className="font-mono text-xs break-all text-muted-foreground">
        {row.slug}
        {summary && (
          <>
            {" · "}
            <span>{summary}</span>
          </>
        )}
      </span>
      {narrowed && (
        <span className="text-xs text-muted-foreground">
          {narrowedInCode(row.kind, row.declaredRules)}
        </span>
      )}
      {notes.map(note => (
        <span key={note} className="text-xs text-muted-foreground">
          {note}
        </span>
      ))}
    </div>
  );
}

/**
 * The Public role's warning where `held` gives visitors a write among
 * `permissions`: a level row's switches, a plugin's own permissions or the
 * table of other permissions, so each warns of the same write alike.
 */
export function VisitorWriteWarning({
  permissions,
  held,
  className,
}: {
  permissions: readonly Permission[];
  held: ReadonlySet<string>;
  className?: string;
}): JSX.Element | null {
  if (!givesVisitorsAWrite(permissions, held)) return null;
  return (
    <p role="note" className={cn("text-sm text-destructive", className)}>
      {VISITOR_WRITE_WARNING}
    </p>
  );
}

/**
 * A switch for each of `permissions`: a row's, under "Each action", or those
 * a plugin declares of its own. A base role's grant shows held; where the
 * role also holds it, turning it off takes away the role's own copy, and
 * where the base gives it alone it is locked, since the way to drop it is to
 * change the base.
 */
export function PermissionSwitches({
  permissions,
  name,
  labelOf = actionLabel,
  held,
  locked,
  owned,
  disabled,
  onChange,
  described = false,
}: {
  permissions: readonly Permission[];
  /** What the switches belong to, which each switch's name begins with. */
  name: string;
  /**
   * Show each permission's one-line description under its name, tied to
   * its switch: for a plugin's own permissions, whose names say less on
   * their own than a level's actions do.
   */
  described?: boolean;
  /** What each switch is called: its action's name unless told otherwise. */
  labelOf?: (permission: Permission) => string;
  held: ReadonlySet<string>;
  locked: ReadonlySet<string>;
  owned: ReadonlySet<string>;
  disabled: boolean;
  onChange: (id: string, on: boolean) => void;
}): JSX.Element {
  // Each description's id begins with this, so two lists on one screen
  // never share one.
  const switchesId = useId();
  return (
    <div className="grid grid-cols-1 gap-2 md:grid-cols-3">
      {inActionOrder(permissions).map(permission => {
        const action = labelOf(permission);
        const baseOnly = locked.has(permission.id) && !owned.has(permission.id);
        const description =
          described && permission.description ? permission.description : "";
        const descriptionId = `${switchesId}-${permission.id}-description`;
        return (
          <label
            key={permission.id}
            className="flex items-center justify-between gap-3 rounded-md border border-border bg-background px-4 py-3 text-sm text-foreground"
          >
            {description === "" ? (
              <span aria-hidden="true">{action}</span>
            ) : (
              <span className="flex min-w-0 flex-col gap-1">
                <span aria-hidden="true">{action}</span>
                <span
                  id={descriptionId}
                  className="text-xs text-muted-foreground"
                >
                  {description}
                </span>
              </span>
            )}
            <Switch
              aria-describedby={description === "" ? undefined : descriptionId}
              // A permission that takes data off the site is marked in the
              // host's own words, as the grid's cell marks it, on the
              // accessible name so it is not colour alone.
              aria-label={
                permission.danger
                  ? `${name}: ${action} — grant with care, this gives access to data beyond this site`
                  : `${name}: ${action}`
              }
              data-danger={permission.danger ? "true" : undefined}
              checked={held.has(permission.id)}
              disabled={disabled || baseOnly}
              onCheckedChange={on => onChange(permission.id, on)}
            />
          </label>
        );
      })}
    </div>
  );
}

/**
 * The level as a select, for a phone's width: the levels on offer, and the
 * row's Custom actions as the current value where it reads Custom.
 */
function LevelSelect({
  label,
  level,
  summary,
  offered,
  atLeast,
  disabled,
  onChange,
}: {
  label: string;
  level: AccessLevel | "custom";
  summary: string;
  offered: readonly AccessLevel[];
  /** The lowest level a base role leaves, named above the select. */
  atLeast?: AccessLevel;
  disabled: boolean;
  onChange: (level: string) => void;
}): JSX.Element {
  return (
    <div className="flex flex-col gap-1 md:hidden">
      <span className="text-xs text-muted-foreground">
        Level{atLeast !== undefined && ` · at least ${LEVEL_LABELS[atLeast]}`}
      </span>
      <Select value={level} onValueChange={onChange} disabled={disabled}>
        <SelectTrigger aria-label={`${label} level`}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {level === "custom" && (
            <SelectItem value="custom" disabled>
              {summary ? `Custom: ${summary.toLowerCase()}` : "Custom"}
            </SelectItem>
          )}
          {offered.map(candidate => (
            <SelectItem key={candidate} value={candidate}>
              {LEVEL_LABELS[candidate]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
