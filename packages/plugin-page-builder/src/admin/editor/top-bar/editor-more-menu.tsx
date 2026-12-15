"use client";

/**
 * The top bar's ⋯ menu, at its far end after Save and Publish: the
 * document's rarer actions, the same in Page and in Details.
 *
 * On a page, the rows are the entry form's own ⋯ rows, read from the
 * document's actions (`useDocumentMenuActions`) and run through them
 * (`run(id)`), so each comes with the form's permission, holds, plugin
 * overrides and questions: Duplicate, Copy ID, View API response, Pin to
 * dashboard and any row a plugin adds, then, apart and last, Discard
 * changes, Discard draft (where a published version has a draft over it)
 * and "Delete page…", which asks first, naming the page. A row that can't
 * run says why under its name. Unpublish is on Publish's arrow, so it is
 * not here too. Where the view is handed no history, "Open in the content
 * editor" comes first, as the form is then the only way to the document's
 * saved versions; otherwise Details draws all the form does, and there is no
 * row for it.
 *
 * Elsewhere (a component's own view, a header & footer set's screen), it
 * keeps what it had: "Open in the content editor", which opens the
 * document's form, and the pin.
 *
 * Nothing is drawn where nothing is offered.
 *
 * @module admin/editor/top-bar/editor-more-menu
 */
import { MESSAGE_WORDS } from "@nextlyhq/builder";
import {
  PIN_TO_DASHBOARD_ACTION,
  useDocumentActions,
  useDocumentMenuActions,
  useDocumentViewHistory,
  type DocumentAction,
  type DocumentMenuActions,
} from "@nextlyhq/plugin-sdk/admin";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@nextlyhq/ui";
import { MoreHorizontal } from "lucide-react";
import * as React from "react";

import { DELETE_PAGE, DeletePageDialog } from "../delete-page-dialog";

/** The menu button's name, as the entry page's own ⋯ is named. */
const MORE_ACTIONS = "More actions";

/** The way to the document's form, the content editor, in the glossary's words. */
const OPEN_AS_FORM = MESSAGE_WORDS.openInContentEditor;

/** The document action that deletes the page. */
const DELETE_ACTION = "delete";

/** Delete's row on a page: it asks first, so it ends in an ellipsis. */
const DELETE_PAGE_ROW = `${DELETE_PAGE}…`;

export function EditorMoreMenu({
  onOpenAsForm,
  page,
}: {
  /**
   * Leaves for the document's form, keeping the work; absent where the
   * editor offers no way out (a component's own view, whose banner leads
   * back to the page first). On a page it is offered only where the view is
   * handed no history (`PageMenu`).
   */
  readonly onOpenAsForm: (() => void) | undefined;
  /** The page being edited, by its title, where the document is a page. */
  readonly page?: { readonly title: string } | undefined;
}): React.JSX.Element | null {
  return page === undefined ? (
    <OtherDocumentMenu onOpenAsForm={onOpenAsForm} />
  ) : (
    <PageMenu title={page.title} onOpenAsForm={onOpenAsForm} />
  );
}

/** The ⋯ button, as the bar's other icon buttons are drawn. */
function MoreTrigger(): React.JSX.Element {
  return (
    <DropdownMenuTrigger asChild>
      <Button
        type="button"
        size="sm"
        variant="outline"
        // A square at the editor's control height, as the bar's other icon
        // buttons are.
        className="nx-pb-top-bar__icon-button"
        aria-label={MORE_ACTIONS}
        title={MORE_ACTIONS}
        data-builder-more=""
      >
        <MoreHorizontal className="nx-pb-setting__icon" aria-hidden="true" />
      </Button>
    </DropdownMenuTrigger>
  );
}

/**
 * One of the document's rows: its name, and where it can't run, why, as a
 * line under it, since a disabled row can be neither hovered nor focused for
 * a tooltip; the reason is its description for a screen reader as well.
 */
function ActionRow({
  action,
  label = action.label,
  danger = false,
  onSelect,
}: {
  action: DocumentAction;
  label?: string;
  danger?: boolean;
  onSelect: () => void;
}): React.JSX.Element {
  const reason = action.disabledReason;
  return (
    <DropdownMenuItem
      disabled={reason !== undefined}
      variant={danger ? "destructive" : undefined}
      data-action={action.id}
      {...(reason === undefined
        ? {}
        : { title: reason, "aria-description": reason })}
      onSelect={onSelect}
    >
      {reason === undefined ? (
        label
      ) : (
        <span className="nx-pb-preview__words">
          <span>{label}</span>
          <span className="nx-pb-preview__said">{reason}</span>
        </span>
      )}
    </DropdownMenuItem>
  );
}

/**
 * A page's ⋯: the entry form's own rows, run through the document's actions,
 * after the way to the form where the view has no history to show.
 */
function PageMenu({
  title,
  onOpenAsForm,
}: {
  title: string;
  onOpenAsForm: (() => void) | undefined;
}): React.JSX.Element | null {
  const actions = useDocumentActions();
  const menu = useDocumentMenuActions();
  // Details holds the form's fields and panel, so the form is offered only
  // for the saved versions, where the view is handed no history of its own.
  // One handed a history that is turned off keeps no row: the form has no
  // versions to show either.
  const formWay = useDocumentViewHistory() === null ? onOpenAsForm : undefined;
  const [asking, setAsking] = React.useState(false);
  // Outside a document editor there are no rows, and only the way to the
  // form may be left.
  const rows = actions === null || menu === null ? NO_ROWS : menu;
  if (rows.document.length + rows.danger.length === 0 && !formWay) {
    return null;
  }
  const run = (id: string) => {
    void actions?.run(id);
  };
  return (
    <>
      <DropdownMenu>
        <MoreTrigger />
        <DropdownMenuContent align="end" className="nx-pb-more-menu">
          <FormWayRow
            formWay={formWay}
            ruled={rows.document.length + rows.danger.length > 0}
          />
          <PageRows rows={rows} run={run} onDelete={() => setAsking(true)} />
        </DropdownMenuContent>
      </DropdownMenu>
      <DeletePageDialog
        title={asking ? title : null}
        onCancel={() => setAsking(false)}
        onConfirm={() => {
          setAsking(false);
          run(DELETE_ACTION);
        }}
      />
    </>
  );
}

/** A menu with no document rows. */
const NO_ROWS: DocumentMenuActions = { document: [], danger: [] };

/** The way to the form, first, with a rule under it where rows follow. */
function FormWayRow({
  formWay,
  ruled,
}: {
  formWay: (() => void) | undefined;
  ruled: boolean;
}): React.JSX.Element | null {
  if (formWay === undefined) return null;
  return (
    <>
      <DropdownMenuItem onSelect={formWay}>{OPEN_AS_FORM}</DropdownMenuItem>
      {ruled ? <DropdownMenuSeparator /> : null}
    </>
  );
}

/**
 * The page's own rows: the document group, then, apart, the destructive
 * one, with Delete asking first.
 */
function PageRows({
  rows: { document, danger },
  run,
  onDelete,
}: {
  rows: DocumentMenuActions;
  run: (id: string) => void;
  onDelete: () => void;
}): React.JSX.Element {
  return (
    <>
      {document.map(action => (
        <ActionRow
          key={action.id}
          action={action}
          onSelect={() => run(action.id)}
        />
      ))}
      {/* A rule only between the two groups, never at an edge. */}
      {document.length > 0 && danger.length > 0 ? (
        <DropdownMenuSeparator />
      ) : null}
      {danger.map(action =>
        action.id === DELETE_ACTION ? (
          <ActionRow
            key={action.id}
            action={action}
            label={DELETE_PAGE_ROW}
            danger
            // Asked first, naming the page; the delete itself is the
            // document's, its holds and any plugin's own Delete with it.
            onSelect={onDelete}
          />
        ) : (
          <ActionRow
            key={action.id}
            action={action}
            danger
            onSelect={() => run(action.id)}
          />
        )
      )}
    </>
  );
}

/**
 * The ⋯ of a document that isn't a page (a component's own view, a set's
 * screen): the way to its form and the pin, as before.
 */
function OtherDocumentMenu({
  onOpenAsForm,
}: {
  onOpenAsForm: (() => void) | undefined;
}): React.JSX.Element | null {
  const actions = useDocumentActions();
  const pin = actions?.actions.find(
    action => action.id === PIN_TO_DASHBOARD_ACTION
  );
  if (onOpenAsForm === undefined && pin === undefined) return null;
  return (
    <DropdownMenu>
      <MoreTrigger />
      <DropdownMenuContent align="end" className="nx-pb-more-menu">
        {onOpenAsForm === undefined ? null : (
          <DropdownMenuItem onSelect={onOpenAsForm}>
            {OPEN_AS_FORM}
          </DropdownMenuItem>
        )}
        {/* A rule only between the two, never at an edge of the menu. */}
        {onOpenAsForm !== undefined && pin !== undefined ? (
          <DropdownMenuSeparator />
        ) : null}
        {pin === undefined || actions === null ? null : (
          <ActionRow
            action={pin}
            onSelect={() => {
              void actions.run(pin.id);
            }}
          />
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
