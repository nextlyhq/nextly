/**
 * Direct API `nextly.fields.*`: what a collection or a Single is made of, as the caller a call
 * names may know it.
 *
 * It answers for one caller and is never trusted: `overrideAccess: true` changes nothing here, and
 * a call that names no one is answered as the anonymous visitor, who is told the least.
 *
 * @experimental
 *
 * @module direct-api/namespaces/fields
 */
import type { CheckedInput } from "../../domains/schema/describe/check-input";
import type { SourceDescription } from "../../domains/schema/describe/describe-source";
import type { RichTextToChange } from "../../domains/schema/describe/given-texts";
import { NextlyError } from "../../errors/nextly-error";
import type { SourceEntity } from "../../runtime/routing/declared-fields";
import type { FieldsCaller } from "../../runtime/routing/visitor-fields";
import type { DirectAPIConfig } from "../types";

import type { NextlyContext } from "./context";
import { callAccess, mergeConfig } from "./helpers";

/** What `fields.describe` is asked about: a collection or a Single, and one field of it by its path. */
export type DescribeFieldsArgs = DirectAPIConfig &
  (
    | { collection: string; single?: never }
    | { single: string; collection?: never }
  ) & {
    /** One field, by its path (`seo`, or `layout.hero`): what is inside it. */
    field?: string;
  };

/** What `fields.check` is asked: what is to be saved, and into what. */
export type CheckFieldsArgs = DirectAPIConfig &
  (
    | {
        collection: string;
        /** The entry that is changed. Without it, what is given is for a new one. */
        id?: string;
        single?: never;
      }
    | { single: string; collection?: never; id?: never }
  ) & {
    /**
     * The fields to save, by name, and no others. A group takes the parts that change. A list
     * takes its rows as they should be, a row it has as its `id` and the parts that change. A rich
     * text is given as it is stored, or as text, which is read as Markdown.
     */
    data: Record<string, unknown>;
    /** The rows to remove, by their `id`: one left out of its list without this is a problem. */
    removeRows?: readonly string[];
    /**
     * Changes of rich texts that aren't among `data`, by the path of each as a read gives the entry
     * (`body`, `rows[0].text`): the whole of one as `markdown`, or `edits` of its parts, and in
     * `removeBlocks` the numbers of the blocks (a video, a gallery) it loses. Where `data` gives a
     * list, a path counts its rows.
     */
    richText?: Readonly<Record<string, RichTextToChange>>;
    /**
     * Have the type a plugin brings to a field judge its value as the save has it do, told which
     * entry is changed and by whom. Unless `true` it is told of no write, and refuses what only
     * some may change, whoever asks and whether it changed or not; and a type that keeps a document
     * of its own (`storage: "json"`) takes no value at all. For a plugin that checks a value of its
     * own type before it saves it.
     */
    typesToldOfSave?: boolean;
  };

/** @experimental */
export interface FieldsNamespace {
  /**
   * The fields of a collection or a Single the caller may read, and what each takes. A source or a
   * field that isn't there and one the caller may not read are answered alike.
   *
   * @experimental
   */
  describe(args: DescribeFieldsArgs): Promise<SourceDescription>;
  /**
   * Whether `data` can be saved as the caller, asked before anything is: every problem at once, by
   * its path and with what is needed there, and the data with its groups and lists completed from
   * the entry as the caller reads it, its waiting draft where they may see it. Save that with the
   * `_rev` the change was made from. That `data` is for saving: it can hold fields marked hidden,
   * and values as they are stored, before a read hook changes them or leaves them out, so don't
   * show it or hand it to an app. The same holds for `entry`, the entry it was checked against.
   *
   * A field is judged against what `describe` tells the caller of, so one kept from them is
   * answered as one that isn't there. What a change of a rich text doesn't touch stays as it is
   * stored, and `texts` in the answer names the looks a text lost. Somebody who may read the entry and not save it is answered
   * `not-allowed`. The save has the last word: hooks, a field's own `validate`, a value that is
   * taken already, the revision, a workflow's steps, and whether a value every language shares can
   * wait while another language is published, are asked there alone.
   *
   * @experimental
   */
  check(args: CheckFieldsArgs): Promise<CheckedInput>;
}

/** The one source `args` name. */
function namedSource({
  collection,
  single,
}: {
  collection?: string;
  single?: string;
}): SourceEntity {
  const slug = collection ?? single;
  if (
    typeof slug !== "string" ||
    slug === "" ||
    (collection !== undefined && single !== undefined)
  ) {
    throw NextlyError.invalidInput({
      message: "Name one collection or one Single.",
      logContext: { reason: "fields-call-names-no-source" },
    });
  }
  return { kind: collection === undefined ? "single" : "collection", slug };
}

export function createFieldsNamespace(ctx: NextlyContext): FieldsNamespace {
  /**
   * Who a call is made as: a person or a key, undefined for the anonymous visitor, and null for a
   * key that comes with no user, which acts for no one and is no visitor either.
   */
  const callerOf = (args: DirectAPIConfig): FieldsCaller | undefined | null => {
    // Checked, whatever trust the call or its instance asks for: a trusted call would be the
    // person's it names, and not the key's of the request it is made in.
    const { user, authenticatedScope } = callAccess(ctx.defaultConfig, {
      ...args,
      overrideAccess: false,
    });
    if (user === undefined) {
      return authenticatedScope === undefined ? undefined : null;
    }
    return {
      user: { ...user },
      ...(authenticatedScope === undefined ? {} : { authenticatedScope }),
    };
  };
  return {
    describe: async args => {
      const source = namedSource(args);
      const caller = callerOf(args);
      if (caller === null) return { kind: "no-such-source" };
      // Loaded on first use: the module reaches the services that build this.
      const { describeSource } = await import(
        "../../domains/schema/describe/describe-source"
      );
      return describeSource(source, caller, args.field);
    },
    check: async args => {
      const source = namedSource(args);
      const caller = callerOf(args);
      if (caller === null) return { kind: "no-such-source" };
      const { id, data, removeRows, richText, typesToldOfSave } = args;
      const { locale } = mergeConfig(ctx.defaultConfig, args);
      const { checkInput } = await import(
        "../../domains/schema/describe/check-input"
      );
      return checkInput({
        source,
        caller,
        data,
        ...(id === undefined ? {} : { id }),
        ...(typeof locale === "string" ? { locale } : {}),
        ...(removeRows === undefined ? {} : { removeRows }),
        ...(richText === undefined ? {} : { richText }),
        ...(typesToldOfSave === true ? { typesToldOfSave } : {}),
      });
    },
  };
}
