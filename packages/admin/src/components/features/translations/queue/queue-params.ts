/**
 * The queue's address: which language, which work, which document, which field.
 *
 * Four query parameters, and the pure answers to "what does this URL ask for".
 * The state lives in the URL for the reasons the worklist's did — a colleague
 * can be sent "the Spanish backlog", it survives a reload, and Back works —
 * and the selection joins it because the queue is one screen of two halves: a
 * list on the left, the field being worked on on the right, and a link that
 * reproduces both halves is the difference between pointing at a problem and
 * describing it.
 *
 * Pure, so every form of address is decided here without a router.
 *
 * @module components/features/translations/queue/queue-params
 */

import {
  TRANSLATION_QUEUE_WORK,
  type TranslationQueueWork,
} from "nextly/translation-queue-states";

import { LOCALE_PARAM } from "@admin/constants/search-params";

/** The work the queue may be asked for, as the server names it. */
export type QueueWork = TranslationQueueWork;

/**
 * The language a URL asked for when it is one the queue translates into, else
 * the first such language, else none (a site with one language). A URL naming
 * the SOURCE language is refused: the server accepts it as a configured
 * language and answers nonsense, since nothing is missing in the language
 * everything is written in.
 */
export function queueTargetFrom(
  raw: string | undefined,
  targets: readonly string[]
): string | undefined {
  return raw !== undefined && targets.includes(raw) ? raw : targets[0];
}

/**
 * The work a URL asked for, or all of it: the queue opens on every missing and
 * out-of-date text, as it is designed. A state the queue does not know,
 * such as an old worklist address's, opens it the same way.
 */
export function queueWorkFrom(raw: string | string[] | undefined): QueueWork {
  const value = Array.isArray(raw) ? raw[0] : raw;
  return TRANSLATION_QUEUE_WORK.find(work => work === value) ?? "all";
}

/** The label each filter is offered under, in the design's order: All first. */
export const QUEUE_WORK_LABELS: readonly { value: QueueWork; label: string }[] =
  [
    { value: "all", label: "All" },
    { value: "missing", label: "Missing" },
    { value: "outOfDate", label: "Out of date" },
  ];

/** The document a queue item translates: an entry by its id, or a Single. */
export type QueueDocument =
  | { kind: "collection"; slug: string; id: string }
  | { kind: "single"; slug: string };

/** The `document` parameter's answer, or undefined where it names none. */
export function queueDocumentFrom(
  raw: string | string[] | undefined
): QueueDocument | undefined {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (value === undefined || value === "") return undefined;
  const [kind, slug, id] = value.split(":");
  if (kind === "single" && slug !== undefined && slug !== "") {
    return { kind: "single", slug };
  }
  if (
    kind === "collection" &&
    slug !== undefined &&
    slug !== "" &&
    id !== undefined &&
    id !== ""
  ) {
    return { kind: "collection", slug, id };
  }
  return undefined;
}

/** The document as the parameter spells it, round-trip with the reader above. */
export function queueDocumentParam(document: QueueDocument): string {
  return document.kind === "single"
    ? `single:${document.slug}`
    : `collection:${document.slug}:${document.id}`;
}

/** The `field` parameter's answer, or undefined where it names none. */
export function queueFieldFrom(
  raw: string | string[] | undefined
): string | undefined {
  const value = Array.isArray(raw) ? raw[0] : raw;
  return value === undefined || value === "" ? undefined : value;
}

/** The parameter names, in one place. */
export const QUEUE_PARAMS = {
  locale: LOCALE_PARAM,
  state: "state",
  document: "document",
  field: "field",
} as const;
