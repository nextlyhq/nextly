/**
 * Direct API Field Groups Namespace
 *
 * Factory for the `nextly.fieldGroups.*` sub-namespace. Reads field group
 * *definitions* (metadata + field schemas). A definition is schema, so it is
 * changed in `nextly.config.ts` or the Schema Builder, as a collection's and a
 * Single's are, and never through the Direct API. Field group *instance* data
 * is automatically populated when reading collection/single entries.
 *
 * @packageDocumentation
 */

import { NextlyError } from "../../errors/nextly-error";
import type {
  FieldGroupDefinition,
  FindFieldGroupBySlugArgs,
  FindFieldGroupsArgs,
  ListResult,
} from "../types/index";

import type { NextlyContext } from "./context";
import {
  checkedCaller,
  isNotFoundError,
  mapFieldGroupRecord,
  mergeConfig,
} from "./helpers";

/**
 * Field groups namespace API, bound to a Nextly context.
 */
export interface FieldGroupsNamespace {
  find(args?: FindFieldGroupsArgs): Promise<ListResult<FieldGroupDefinition>>;
  findBySlug(
    args: FindFieldGroupBySlugArgs
  ): Promise<FieldGroupDefinition | null>;
}

/**
 * Build the `fieldGroups` namespace for a `Nextly` instance.
 */
export function createFieldGroupsNamespace(
  ctx: NextlyContext
): FieldGroupsNamespace {
  return {
    async find(
      args: FindFieldGroupsArgs = {}
    ): Promise<ListResult<FieldGroupDefinition>> {
      // A checked read asks only that the call names someone, as REST serves
      // field groups to any signed-in caller: the builder's palette reads them.
      checkedCaller(ctx.defaultConfig, args);
      const result = await ctx.fieldGroupRegistryService.listComponents({
        source: args.source,
        migrationStatus: args.migrationStatus,
        locked: args.locked,
        search: args.search,
        limit: args.limit,
        offset: args.offset,
      });

      // service pagination; map it onto canonical page-based meta. We
      // synthesize `page` from `(offset / limit) + 1` so callers see the
      // same `{ items, meta }` envelope as page-paginated namespaces.
      const limit = args.limit ?? result.data.length;
      const offset = args.offset ?? 0;
      const total = result.total;
      const effectiveLimit = limit > 0 ? limit : Math.max(total, 1);
      const totalPages = Math.max(1, Math.ceil(total / effectiveLimit));
      const page = Math.floor(offset / effectiveLimit) + 1;
      return {
        items: result.data.map(mapFieldGroupRecord),
        meta: {
          total,
          page,
          limit,
          totalPages,
          hasNext: page < totalPages,
          hasPrev: page > 1,
        },
      };
    },

    async findBySlug(
      args: FindFieldGroupBySlugArgs
    ): Promise<FieldGroupDefinition | null> {
      // As `find` above, before the lookup.
      checkedCaller(ctx.defaultConfig, args);
      const config = mergeConfig(ctx.defaultConfig, args);

      if (!args.slug) {
        throw new NextlyError({
          code: "INVALID_INPUT",
          publicMessage: "'slug' is required for fieldGroups.findBySlug()",
          statusCode: 400,
        });
      }

      try {
        const component =
          await ctx.fieldGroupRegistryService.getComponentBySlug(args.slug);

        if (!component) {
          if (config.disableErrors) {
            return null;
          }
          throw NextlyError.notFound({
            logContext: { slug: args.slug, entity: "component" },
          });
        }

        return mapFieldGroupRecord(component);
      } catch (error) {
        if (error instanceof NextlyError) {
          throw error;
        }
        if (config.disableErrors && isNotFoundError(error)) {
          return null;
        }
        throw error;
      }
    },
  };
}
