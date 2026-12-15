"use client";

/**
 * "New ▾" beside the Components list's title, in the admin's New button's
 * place: New component, New header and New footer. Headers and footers live
 * in Components, so the one list offers each; a header or footer opens the
 * create form with its "Use as" already set, and a component with Anywhere.
 *
 * Each choice is a link to the create form, so it opens in a new tab like
 * any link; a plain click moves within the admin. Drawn only for a reader who
 * may create in the list's collection, as the admin's own New button is.
 *
 * @module admin/components-list/NewComponentMenu
 */
import { navigateTo } from "@nextlyhq/plugin-sdk/admin";
import { useCan } from "@nextlyhq/plugin-sdk/client";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@nextlyhq/ui";
import { ChevronDown, Plus } from "lucide-react";
import type { JSX } from "react";

import type { LayoutArea } from "../../collections/areas";
import { navigateWithin } from "../plain-click";

import { componentCreateHref } from "./use-as-preset";

/** The menu's choices, in order: what each is called, and its "Use as". */
const CHOICES: readonly { label: string; area?: LayoutArea }[] = [
  { label: "New component" },
  { label: "New header", area: "header" },
  { label: "New footer", area: "footer" },
];

/**
 * What {@link NewComponentMenu} receives, as a block beside a list's title:
 * the list's ids, its collection among them. Exported so an app's generated
 * component map, which holds the registered block, can name its props.
 *
 * @experimental New public surface: its shape may change before it is marked
 * stable.
 */
export interface NewComponentMenuProps {
  readonly context: { readonly collection: string };
}

export function NewComponentMenu({
  context,
}: NewComponentMenuProps): JSX.Element | null {
  const collection = context.collection;
  // Judged for this collection as the server judges a create, its code
  // access rules included, as the admin's own New button asks.
  const mayCreate = useCan(`create-${collection}`);
  if (!mayCreate) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button className="flex-1 sm:flex-initial hover-unified">
          <Plus aria-hidden="true" className="h-4 w-4" />
          New
          <ChevronDown aria-hidden="true" className="h-4 w-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {CHOICES.map(choice => {
          const href = componentCreateHref(collection, choice.area);
          return (
            <DropdownMenuItem key={choice.label} asChild>
              <a href={href} {...navigateWithin(href, navigateTo)}>
                {choice.label}
              </a>
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
