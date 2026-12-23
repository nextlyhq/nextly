// Simplified toolbar: no icon tile, no Hooks button. The number of unsaved
// changes is shown at all times, beside the Undo, Redo and Discard all that
// act on them.
//
// Code-first entities show a "Read-only" badge next to the name. Their Save
// stays disabled, but Settings stays enabled so the config can be inspected
// read-only.
//
// Inside the admin's shell the toolbar is drawn in the shell's one top bar,
// as every page draws its place and actions there: the crumb and name in its
// start, the changes and actions in its end. So no empty bar sits above it.
// A row of its own is drawn only where there is no shell (a page rendered
// alone).
import { Badge, Button, buttonVariants } from "@nextlyhq/ui";
import { ChevronLeft } from "lucide-react";
import type { JSX } from "react";

import { Lock, Plus, Settings } from "@admin/components/icons";
import {
  TopBarPlace,
  useInTopBar,
} from "@admin/components/layout/header/TopBarPlaces";
import { Link } from "@admin/components/ui/link";
import { ROUTES } from "@admin/constants/routes";
import type { BuilderPendingChanges } from "@admin/hooks/useBuilderEntityState";

// Prose names the kind through the shared table, so the toolbar spells each
// kind as every other builder message does.
import { BUILDER_KIND_NOUN, type BuilderConfig } from "./builder-config";
import { PendingChangesControls } from "./PendingChangesControls";

type Props = {
  config: BuilderConfig;
  name: string;
  /** Number of unsaved changes: shown, and what enables Save. */
  unsavedCount: number;
  /** The pending changes Undo, Redo and Discard all act on. */
  pending: BuilderPendingChanges;
  /** True when the entity is code-first / locked from UI edits. */
  locked?: boolean;
  /** A save is on its way, its preview included. */
  saving?: boolean;
  /**
   * The fields the save would refuse, by id, in the outline's order: counted beside the pending
   * changes, and keeping Save unavailable while any stands.
   */
  errorIds?: readonly string[];
  /** Brings a field into view and opens it, as a click on its row does. */
  onShowError?: (fieldId: string) => void;
  /** Opens the field picker for a field at the end of the list. */
  onAddField: () => void;
  onOpenSettings: () => void;
  onSave: () => void;
  /** Why Save waits, while it does: Save is held and the reason shown beside it. */
  saveHeld?: string;
  /**
   * Where the Page Builder opens for this entity, for one laid out from blocks
   * and saved; absent, nothing is offered.
   */
  pageBuilderHref?: string;
};

/**
 * The list a kind's entities are gathered in, as a sentence names it:
 * "collections", "Singles", "field groups". Derived from the kind's noun so
 * the crumb and its label spell the kind as every other message does.
 */
function kindListName(kind: BuilderConfig["kind"]): string {
  return `${BUILDER_KIND_NOUN[kind]}s`;
}

/** The crumb starts a line, so its first letter is capitalised. */
function kindBreadcrumb(kind: BuilderConfig["kind"]): string {
  const name = kindListName(kind);
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/** Where the breadcrumb leads — the builder list this entity was opened from. */
const KIND_LIST_ROUTE: Record<BuilderConfig["kind"], string> = {
  collection: ROUTES.BUILDER_COLLECTIONS,
  single: ROUTES.BUILDER_SINGLES,
  "field-group": ROUTES.BUILDER_FIELD_GROUPS,
};

/**
 * Why Save is unavailable, as its title: an entity managed in code takes no edits here, and a
 * field the save would refuse must be fixed first. Undefined when neither holds.
 */
function saveBlockedTitle(
  kind: BuilderConfig["kind"],
  locked: boolean,
  errorCount: number
): string | undefined {
  if (locked) {
    return `This ${BUILDER_KIND_NOUN[kind]} is managed in code. Update its definition in code to make changes.`;
  }
  if (errorCount === 0) return undefined;
  return `Fix the ${errorCount === 1 ? "error" : `${errorCount} errors`} before saving.`;
}

/**
 * Why Save waits, said where Save is, so a held Save is never a button that
 * does nothing without a reason. Mounted whether or not Save is held, and only
 * its text changes: a status region inserted with its message already in it is
 * not reliably announced. Visually hidden while empty, so it takes no room
 * beside Save, and on a phone, whose row is full: there Save carries the
 * reason as its title.
 */
function SaveHeldStatus({
  reason,
}: {
  reason: string | undefined;
}): JSX.Element {
  return (
    <span
      role="status"
      data-testid="save-held-status"
      className={
        reason === undefined
          ? "sr-only"
          : "sr-only sm:not-sr-only text-xs text-muted-foreground"
      }
    >
      {reason ?? ""}
    </span>
  );
}

export function BuilderToolbar({
  config,
  name,
  unsavedCount,
  pending,
  locked = false,
  saving = false,
  onAddField,
  onOpenSettings,
  onSave,
  saveHeld,
  pageBuilderHref,
  errorIds = [],
  onShowError,
}: Props): JSX.Element {
  // A field the save would refuse keeps Save from saving, as the save itself would; so does a
  // Save held while an address move is checked.
  const saveDisabled =
    unsavedCount === 0 ||
    locked ||
    saveHeld !== undefined ||
    errorIds.length > 0;
  const lockedSaveTitle = saveBlockedTitle(
    config.kind,
    locked,
    errorIds.length
  );
  const inTopBar = useInTopBar();

  const start = (
    <div className="flex items-center gap-3 min-w-0">
      {/* The crumb is a LINK, not a label: on a phone it is the quickest
            way back to the list, and plain text left the reader stranded
            after saving.
            The admin's own Link: it moves through the admin's history, which
            the page's unsaved-changes guard watches, so leaving with changes
            pending asks first here as it does everywhere else. */}
      <Link
        href={KIND_LIST_ROUTE[config.kind]}
        className="flex items-center gap-0.5 min-w-0 text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        aria-label={`Back to ${kindListName(config.kind)}`}
      >
        <ChevronLeft className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span className="text-xs truncate">
          {kindBreadcrumb(config.kind)} /
        </span>
      </Link>
      <div className="min-w-0">
        <div className="text-xl font-semibold tracking-tight truncate">
          {name}
        </div>
      </div>
      {locked && (
        <Badge variant="outline" className="gap-1 shrink-0">
          <Lock className="h-3 w-3" />
          Read-only
        </Badge>
      )}
    </div>
  );

  const actions = (
    <>
      <PendingChangesControls
        pending={pending}
        count={unsavedCount}
        locked={locked}
        saving={saving}
        errorIds={errorIds}
        onShowError={onShowError}
        held={saveHeld !== undefined}
      />
      {/* Adding is an edit, so a read-only entity has no add here. */}
      {!locked && (
        // Icon only on a phone, so the entity's name keeps its room; the
        // label stays its accessible name at every width.
        <Button
          variant="outline"
          size="sm"
          aria-label="Add field"
          onClick={onAddField}
        >
          <Plus className="h-4 w-4" />
          <span className="hidden sm:inline">Add field</span>
        </Button>
      )}
      {/* The way from the schema to the pages it lays out: a link through the
            admin's history, so leaving with changes pending asks first. */}
      {pageBuilderHref !== undefined && (
        <Link
          href={pageBuilderHref}
          className={buttonVariants({ variant: "outline", size: "sm" })}
        >
          Open the Page Builder
        </Link>
      )}
      {/* Settings stays enabled when locked so the config can be viewed
            read-only; only Save is gated. */}
      <Button
        variant="outline"
        size="icon-sm"
        onClick={onOpenSettings}
        aria-label={locked ? "View settings" : "Settings"}
      >
        <Settings className="h-4 w-4" />
      </Button>
      <SaveHeldStatus reason={saveHeld} />
      <Button
        size="sm"
        disabled={saveDisabled}
        title={lockedSaveTitle ?? saveHeld}
        onClick={onSave}
      >
        Save
      </Button>
    </>
  );

  if (inTopBar) {
    return (
      <>
        <TopBarPlace name="start">{start}</TopBarPlace>
        <TopBarPlace name="end">
          <div
            data-testid="builder-toolbar"
            className="flex min-w-0 flex-1 items-center justify-end gap-2"
          >
            {actions}
          </div>
        </TopBarPlace>
      </>
    );
  }

  return (
    <div
      data-testid="builder-toolbar"
      className="flex items-center gap-3 px-6 py-3 border-b border-border sticky top-0 z-30 bg-background"
    >
      {start}
      <div className="ml-auto flex items-center gap-2">{actions}</div>
    </div>
  );
}
