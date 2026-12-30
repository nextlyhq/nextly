/**
 * What a page can be built from, a page of the list at a time: the site's blocks, by name, then its
 * published patterns, which the person's own rights decide.
 *
 * @module page-tools/list-blocks
 */
import {
  blockLabelFrom,
  type AnyBlockDefinition,
} from "@nextlyhq/blocks-engine";
import { NextlyError } from "@nextlyhq/plugin-sdk";

import type { Definition } from "../plugin-definition/state";

import {
  PAGE_DEFAULT,
  type ListBlocksInput,
  type ListBlocksOutput,
  type ListedThing,
} from "./reading-shapes";
import {
  contentOf,
  isNotTheirs,
  slugsOf,
  textIn,
  type RunContext,
} from "./site";

/** Where the next page starts: which of the two kinds, how far in, and the size it was given for. */
interface Place {
  readonly kind: "block" | "pattern";
  /** Blocks passed, or the number of the page of patterns. */
  readonly at: number;
  readonly limit: number;
}

const CURSOR = /^(block|pattern)\.(\d{1,9})\.(\d{1,3})$/;

const cursorOf = ({ kind, at, limit }: Place): string =>
  `${kind}.${at}.${limit}`;

/** The place `after` names, or the refusal of one this list never gave. */
function placeOf({ after, kind, limit }: ListBlocksInput): Place {
  if (after === undefined) {
    return { kind: kind ?? "block", at: 0, limit: limit ?? PAGE_DEFAULT };
  }
  const [, of, at, size] = CURSOR.exec(after) ?? [];
  const place = {
    kind: of as Place["kind"],
    at: Number(at),
    limit: Number(size),
  };
  const isOurs =
    of !== undefined && place.limit > 0 && (kind === undefined || kind === of);
  // Patterns are read by whole pages, so another size would skip some or show some twice.
  if (!isOurs || (limit !== undefined && limit !== place.limit)) {
    throw NextlyError.validation({
      errors: [
        {
          path: "after",
          code: "INVALID_CURSOR",
          message:
            "This is not a cursor this list gave for the same kind and limit. Start again without it.",
        },
      ],
    });
  }
  return place;
}

function listedBlock(block: AnyBlockDefinition): ListedThing {
  const slots = Object.keys(block.slots ?? {});
  return {
    kind: "block",
    name: block.name,
    label: blockLabelFrom(block.name, block),
    description: block.description,
    ...(slots.length === 0 ? {} : { holds: slots }),
    ...(block.parent === undefined ? {} : { onlyIn: [...block.parent] }),
  };
}

/** The site's blocks that `search` finds, by name. */
function blocksFound(
  def: Definition,
  search: string | undefined
): ListedThing[] {
  const wanted = search?.toLowerCase();
  return def.blocks
    .all()
    .map(listedBlock)
    .filter(
      ({ name, label, description }) =>
        wanted === undefined ||
        `${name}\n${label}\n${description ?? ""}`.toLowerCase().includes(wanted)
    )
    .sort((a, b) => (a.name < b.name ? -1 : 1));
}

function listedPattern(row: unknown): ListedThing[] {
  const { id, title, description, category } = row as Record<string, unknown>;
  const name = typeof id === "number" ? String(id) : textIn(id);
  if (name === undefined) return [];
  const [about, group] = [textIn(description), textIn(category)];
  return [
    {
      kind: "pattern",
      name,
      label: textIn(title) ?? name,
      ...(about === undefined || about === "" ? {} : { description: about }),
      ...(group === undefined || group === "" ? {} : { category: group }),
    },
  ];
}

/** One page of the published patterns the person may read. */
async function patternsPage(
  context: RunContext,
  def: Definition,
  search: string | undefined,
  { at, limit }: Place
): Promise<ListBlocksOutput> {
  const page = at + 1;
  try {
    const found = await contentOf(context).find({
      collection: slugsOf(def).patterns,
      limit,
      page,
      status: "published",
      // By ID, which no later pattern moves, so no page skips one or shows one twice.
      sort: "id",
      depth: 0,
      select: { id: true, title: true, description: true, category: true },
      ...(search === undefined
        ? {}
        : { where: { title: { contains: search } } }),
    });
    return {
      items: found.items.flatMap(listedPattern),
      meta: {
        limit,
        next: found.meta.hasNext
          ? cursorOf({ kind: "pattern", at: page, limit })
          : null,
        total: null,
        truncated: false,
      },
    };
  } catch (error) {
    if (!isNotTheirs(error)) throw error;
    return {
      items: [],
      note: "You may not read this site's patterns, so none is listed.",
      meta: { limit, next: null, total: null, truncated: false },
    };
  }
}

/** One page of what a page can be built from. */
export async function listBlocks(
  context: RunContext,
  def: Definition,
  input: ListBlocksInput
): Promise<ListBlocksOutput> {
  const place = placeOf(input);
  if (place.kind === "pattern") {
    return patternsPage(context, def, input.search, place);
  }
  const { at, limit } = place;
  const blocks = blocksFound(def, input.search);
  const end = at + limit;
  const next: Place | null =
    end < blocks.length
      ? { kind: "block", at: end, limit }
      : input.kind === "block"
        ? null
        : { kind: "pattern", at: 0, limit };
  return {
    items: blocks.slice(at, end),
    meta: {
      limit,
      next: next === null ? null : cursorOf(next),
      total: null,
      truncated: false,
    },
  };
}
