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
 * not here too; and the page's fields are its Details, so there is no way
 * out to the form.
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
  useDocumentDetails,
  useDocumentMenuActions,
  type DocumentAction,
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
   * back to the page first). Not offered on a page, whose fields are its
   * Details.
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
 * A page's ⋯: the entry form's own rows, run through the document's actions;
 * first, where the editor gives the page no Details, the way to its form.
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
  // The page's fields are its Details where the editor offers them; only
  // where it doesn't is the form a place of its own to go to.
  const formWay = useDocumentDetails() === null ? onOpenAsForm : undefined;
  const [asking, setAsking] = React.useState(false);
  if (actions === null || menu === null) return null;
  const { document, danger } = menu;
  if (document.length + danger.length === 0 && formWay === undefined) {
    return null;
  }
  const run = (id: string) => {
    void actions.run(id);
  };
  return (
    <>
      <DropdownMenu>
        <MoreTrigger />
        <DropdownMenuContent align="end" className="nx-pb-more-menu">
          {formWay === undefined ? null : (
            <>
              <DropdownMenuItem onSelect={formWay}>
                {OPEN_AS_FORM}
              </DropdownMenuItem>
              {document.length + danger.length > 0 ? (
                <DropdownMenuSeparator />
              ) : null}
            </>
          )}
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
                onSelect={() => setAsking(true)}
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
