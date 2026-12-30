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
import type { SourceDescription } from "../../domains/schema/describe/describe-source";
import { NextlyError } from "../../errors/nextly-error";
import type { DirectAPIConfig } from "../types";

import type { NextlyContext } from "./context";
import { callAccess } from "./helpers";

/** What `fields.describe` is asked about: a collection or a Single, and one field of it by its path. */
export type DescribeFieldsArgs = DirectAPIConfig &
  (
    | { collection: string; single?: never }
    | { single: string; collection?: never }
  ) & {
    /** One field, by its path (`seo`, or `layout.hero`): what is inside it. */
    field?: string;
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
}

export function createFieldsNamespace(ctx: NextlyContext): FieldsNamespace {
  return {
    describe: async args => {
      const { collection, single, field } = args;
      const slug = collection ?? single;
      if (
        typeof slug !== "string" ||
        slug === "" ||
        (collection !== undefined && single !== undefined)
      ) {
        throw NextlyError.invalidInput({
          message: "Name one collection or one Single to describe.",
          logContext: { reason: "describe-names-no-source" },
        });
      }
      // Checked, whatever trust the call or its instance asks for: a trusted
      // call would be the person's it names, and not the key's of the request
      // it is made in.
      const { user, authenticatedScope } = callAccess(ctx.defaultConfig, {
        ...args,
        overrideAccess: false,
      });
      // A key that comes with no user acts for no one: it is no visitor either.
      if (user === undefined && authenticatedScope !== undefined) {
        return { kind: "no-such-source" };
      }
      // Loaded on first use: the module reaches the services that build this.
      const { describeSource } = await import(
        "../../domains/schema/describe/describe-source"
      );
      return describeSource(
        { kind: collection === undefined ? "single" : "collection", slug },
        user === undefined
          ? undefined
          : {
              user: { ...user },
              ...(authenticatedScope === undefined
                ? {}
                : { authenticatedScope }),
            },
        field
      );
    },
  };
}
