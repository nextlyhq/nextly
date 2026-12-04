"use client";

/**
 * A header & footer set's settings, in the builder's right panel on the set's
 * own screen while nothing is selected: its name, the header and the footer
 * it shows (each a picker with pictures), how many pages use it, whether it
 * is the site default or a way to make it so, and a ⋯ menu with Rename,
 * Duplicate and Delete.
 *
 * The name and the areas are the set form's own fields, so the top bar's
 * Save and Publish store them as the set's draft and publish it, and the
 * canvas draws a choice at once. Making it the default, copying it and
 * deleting it are the same flows as the Pages panel's rows.
 *
 * @module admin/editor/header-footer/set-settings-panel
 */
import type { RegionArea } from "@nextlyhq/blocks-engine";
import { headerAndFooterNamed } from "@nextlyhq/builder";
import {
  navigateTo,
  useDocumentActions,
  useLeaveWithoutWarning,
  usePluginRoute,
} from "@nextlyhq/plugin-sdk/admin";
import {
  Badge,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Input,
  Label,
  toast,
} from "@nextlyhq/ui";
import { MoreHorizontal } from "lucide-react";
import { useCallback, useId, useRef, type JSX } from "react";
import { useController, type Control, type FieldValues } from "react-hook-form";

import { withArea, withoutArea } from "../../../layout-area-rows";
import { defaultLayoutRefusal } from "../../../layout-removal/words";
import {
  PAGE_BUILDER_PLUGIN_NAME,
  SITE_SETTINGS_ROUTE_PATH,
  type SiteSettingsRead,
} from "../../../library-contract";
import { createAreaComponent } from "../../layout-area-client";
import { duplicateLayout } from "../../layout-writes-client";
import { useMakeDefaultFlow } from "../../make-default-action";
import { useAskChoicesAgain } from "../../page-layout";
import { useRemoveLayout } from "../../RemoveLayoutAction";
import {
  checkedAdminPath,
  returnFromSearch,
} from "../components/edit-component";

import { setBuilderAddress } from "./set-address";
import { SetAreaPicker } from "./set-area-picker";
import { useSetStanding, type SetStanding } from "./set-reads";
import { useSetFormAreas, type SetMode } from "./set-regions";
import { otherSetsUsing, SeparateCopy } from "./set-separate-copy";
import { usedOnWords } from "./set-words";

/** The set form's fields this edits. */
const TITLE_FIELD = "title";
const AREAS_FIELD = "areas";

/** What a refused write says: core's own words, or a plain fallback. */
function refusalOf(error: unknown): string {
  return error instanceof Error && error.message !== ""
    ? error.message
    : "The header & footer could not be changed. Try again.";
}

export function SetSettingsPanel({
  set,
  control,
  onEditArea,
}: {
  set: SetMode;
  control: Control<FieldValues>;
  /** Edits the set's header or footer in place; absent where one may not. */
  onEditArea?: ((area: RegionArea) => void) | undefined;
}): JSX.Element {
  const headingId = useId();
  const nameId = useId();
  const nameInput = useRef<HTMLInputElement | null>(null);
  const standing = useSetStanding(set.id);
  const form = useSetFormAreas(control);
  const title = useController({ control, name: TITLE_FIELD });
  const areas = useController({ control, name: AREAS_FIELD });
  const { onChange: setAreas } = areas.field;
  // The areas as they stand now, read when a choice is applied rather than
  // when it began: a header still being created must land on whatever was
  // chosen meanwhile, and two creates in flight must each keep the other's.
  const latestRows = useRef(form.rows);
  latestRows.current = form.rows;
  const chooseFor = useCallback(
    (area: RegionArea) => (component: string | null) => {
      const next =
        component === null
          ? withoutArea(latestRows.current, area)
          : withArea(latestRows.current, area, component);
      latestRows.current = next;
      setAreas(next);
    },
    [setAreas]
  );
  const shownTitle =
    typeof title.field.value === "string" ? title.field.value : "";
  const sets = standing.choices?.items;
  // The list of sets is bounded: past it, another set may still use a header.
  const listCut = standing.choices?.meta.more === true;
  const usedByOf = useCallback(
    (component: string | undefined) =>
      otherSetsUsing(
        sets ?? [],
        set.id,
        component,
        standing.choices?.meta.defaultLayout ?? null
      ),
    [sets, set.id, standing.choices?.meta.defaultLayout]
  );
  return (
    <section
      aria-labelledby={headingId}
      className="flex min-w-0 flex-col gap-4"
      data-set-settings=""
    >
      <div className="flex min-w-0 items-center justify-between gap-2">
        <h2
          id={headingId}
          className="text-[color:var(--nx-builder-text)] m-0 text-sm font-semibold"
        >
          Header & footer
        </h2>
        <SetMenu
          set={set}
          title={shownTitle}
          standing={standing}
          onRename={() => {
            nameInput.current?.focus();
            nameInput.current?.select();
          }}
        />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor={nameId}>Name</Label>
        <Input
          id={nameId}
          ref={element => {
            title.field.ref(element);
            nameInput.current = element;
          }}
          name={title.field.name}
          value={shownTitle}
          onChange={event => title.field.onChange(event.target.value)}
          onBlur={title.field.onBlur}
          disabled={set.readOnly === true}
          aria-invalid={title.fieldState.invalid ? true : undefined}
        />
        {title.fieldState.error?.message === undefined ? null : (
          <p className="m-0 text-xs text-destructive">
            {title.fieldState.error.message}
          </p>
        )}
      </div>
      <AreaField
        area="header"
        value={form.header}
        onChoose={chooseFor("header")}
        disabled={set.readOnly === true}
        usedByOf={usedByOf}
        listCut={listCut}
        onEdit={onEditArea}
      />
      <AreaField
        area="footer"
        value={form.footer}
        onChoose={chooseFor("footer")}
        disabled={set.readOnly === true}
        usedByOf={usedByOf}
        listCut={listCut}
        onEdit={onEditArea}
      />
      <p className="text-[color:var(--nx-builder-text-muted)] m-0 text-xs">
        {usedOnWords(standing.pages)}
      </p>
      <DefaultLine set={set} title={shownTitle} standing={standing} />
    </section>
  );
}

/** One area's label and picker. */
function AreaField({
  area,
  value,
  onChoose,
  disabled,
  usedByOf,
  listCut,
  onEdit,
}: {
  area: RegionArea;
  value: string | undefined;
  onChoose: (component: string | null) => void;
  disabled: boolean;
  /** The other sets a component is also used by, by title. */
  usedByOf: (component: string | undefined) => readonly string[];
  /** Whether the list of sets read was cut short. */
  listCut: boolean;
  /** Edits the area in place, once the canvas draws what was made. */
  onEdit: ((area: RegionArea) => void) | undefined;
}): JSX.Element {
  const id = useId();
  const create = useCreateInPicker(area, onChoose, onEdit);
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{area === "header" ? "Header" : "Footer"}</Label>
      <SetAreaPicker
        area={area}
        id={id}
        value={value}
        onChoose={onChoose}
        disabled={disabled}
        usedByOf={usedByOf}
        {...(disabled ? {} : { onCreate: create })}
      />
      {value === undefined ? null : (
        <SeparateCopy
          area={area}
          componentId={value}
          usedBy={usedByOf(value)}
          listCut={listCut}
          disabled={disabled}
          onCopied={copy => onChoose(copy.id)}
        />
      )}
    </div>
  );
}

/**
 * "+ Create a header" (or footer): a new one made as the band's create
 * makes one (the starter's design, published, marked for the area), then
 * chosen in the set's form, with "Edit header" offered to edit it in place.
 * The set changes only with its own Save and Publish.
 */
function useCreateInPicker(
  area: RegionArea,
  onChoose: (component: string | null) => void,
  onEdit: ((area: RegionArea) => void) | undefined
): () => void {
  // The edit in place as it is when the toast's action is pressed: by then
  // the canvas draws the new header, and only the latest edit opens it.
  const latestEdit = useRef(onEdit);
  latestEdit.current = onEdit;
  return useCallback(() => {
    const word = area === "header" ? "header" : "footer";
    void createAreaComponent(area).then(
      made => {
        onChoose(made.id);
        toast.success(
          `${made.title} was created as this header & footer's ${word}. Save or publish the header & footer to keep it.`,
          onEdit === undefined
            ? {}
            : {
                action: {
                  label: word === "header" ? "Edit header" : "Edit footer",
                  onClick: () => latestEdit.current?.(area),
                },
              }
        );
      },
      (error: unknown) => {
        toast.error(
          error instanceof Error && error.message !== ""
            ? error.message
            : `The ${word} could not be created. Try again.`
        );
      }
    );
  }, [area, onChoose, onEdit]);
}

/** Who may choose the site default, as the Header & footer list asks it. */
function useMayChooseDefault(): boolean {
  const settings = usePluginRoute<SiteSettingsRead>({
    plugin: PAGE_BUILDER_PLUGIN_NAME,
    path: SITE_SETTINGS_ROUTE_PATH,
    staleTime: 0,
  });
  return settings.data?.mayChooseDefaultLayout === true;
}

/**
 * The site default's badge, or the way to make this set the default for
 * someone who may: "Make site default", or for a set never published,
 * "Publish it, then make default", which publishes it through the set's own
 * form first.
 */
function DefaultLine({
  set,
  title,
  standing,
}: {
  set: SetMode;
  title: string;
  standing: SetStanding;
}): JSX.Element | null {
  const may = useMayChooseDefault();
  const askChoicesAgain = useAskChoicesAgain();
  const after = useCallback(() => {
    standing.reread();
    askChoicesAgain();
  }, [standing, askChoicesAgain]);
  const makeDefault = useMakeDefaultFlow({ published: after, made: after });
  const actions = useDocumentActions();
  if (standing.isDefault) {
    return (
      <div>
        <Badge variant="info">Site default</Badge>
      </div>
    );
  }
  if (!may || standing.set === undefined) return null;
  const published = standing.set.published;
  // A set never published is published first through its own form, so what
  // becomes the default is what this screen shows, its unsaved choices
  // included, and the form's own questions are asked; then it is made the
  // default as a published set is.
  const choose = async () => {
    if (!published) {
      const outcome = await actions?.run("publish");
      if (outcome?.ok !== true) return;
    }
    makeDefault.start({ id: set.id, title, published: true });
  };
  return (
    <div>
      {makeDefault.dialog}
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={!published && actions === null}
        onClick={() => void choose()}
      >
        {published ? "Make site default" : "Publish it, then make default"}
      </Button>
    </div>
  );
}

/** Where the set's screen goes back to: the page it came from, or its list. */
function leaveAddress(collection: string | undefined): string | undefined {
  const back = returnFromSearch(window.location.search);
  if (back !== undefined) return back;
  return collection === undefined
    ? undefined
    : checkedAdminPath(`/admin/collections/${encodeURIComponent(collection)}`);
}

/**
 * The set's ⋯ menu: Rename (its Name field, focused), Duplicate and Delete,
 * each only for someone with the right it needs.
 */
function SetMenu({
  set,
  title,
  standing,
  onRename,
}: {
  set: SetMode;
  title: string;
  standing: SetStanding;
  onRename: () => void;
}): JSX.Element {
  const meta = standing.choices?.meta;
  const leaveWithoutWarning = useLeaveWithoutWarning();
  // Rename starts once the menu has CLOSED: started while it closes, the
  // menu's focus return would take the focus back from the field.
  const renameAfterClose = useRef(false);
  const removal = useRemoveLayout({
    entryId: set.id,
    published: standing.set?.published === true,
    // Deleted: back where the author came from, the set no longer being
    // there to stay on. Unpublished: the set read again, as its form does.
    leave: action => {
      if (action === "unpublish") {
        window.location.reload();
        return;
      }
      const to = leaveAddress(meta?.layoutsCollection);
      leaveWithoutWarning();
      if (to === undefined) window.location.reload();
      else navigateTo(to);
    },
  });
  const duplicate = async () => {
    try {
      const copy = await duplicateLayout(set.id);
      toast.success(`${headerAndFooterNamed(copy.title)} was made.`, {
        action: {
          label: "Open",
          onClick: () => {
            if (meta === undefined) return;
            window.location.assign(
              setBuilderAddress(
                meta.layoutsCollection,
                copy.id,
                window.location,
                title
              )
            );
          },
        },
      });
      standing.reread();
    } catch (error) {
      toast.error(refusalOf(error));
    }
  };
  const mayRename = set.readOnly !== true;
  const mayDuplicate = meta?.canCreateLayouts === true;
  const mayDelete = meta?.canDeleteAnyLayout === true && set.readOnly !== true;
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={`More for ${title === "" ? "this header & footer" : title}`}
            className="shrink-0 rounded p-0.5 text-muted-foreground hover:text-[color:var(--nx-builder-text)]"
          >
            <MoreHorizontal aria-hidden="true" className="size-4" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          onCloseAutoFocus={event => {
            if (!renameAfterClose.current) return;
            renameAfterClose.current = false;
            event.preventDefault();
            onRename();
          }}
        >
          {mayRename ? (
            <DropdownMenuItem
              onSelect={() => {
                renameAfterClose.current = true;
              }}
            >
              Rename
            </DropdownMenuItem>
          ) : null}
          {mayDuplicate ? (
            <DropdownMenuItem onSelect={() => void duplicate()}>
              Duplicate
            </DropdownMenuItem>
          ) : null}
          {mayDelete ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                variant="destructive"
                onSelect={() => {
                  // The default is taken down only once another set is the
                  // default: said here, before any check is asked.
                  if (standing.isDefault) {
                    toast.error(defaultLayoutRefusal("delete"));
                    return;
                  }
                  removal.open();
                }}
              >
                Delete
              </DropdownMenuItem>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
      {removal.dialog}
    </>
  );
}
