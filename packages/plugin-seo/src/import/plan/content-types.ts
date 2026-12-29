/**
 * The content an import reads and writes: its types, their SEO fields and
 * groups, every page, and the versions the caller may change.
 */

import { NextlyError, type PluginContext } from "@nextlyhq/plugin-sdk";

import { readEveryPage, typeNamesOf, type ReadPage } from "../../bulk/pages";
import { singleDeclaration } from "../../bulk/singles";
import { isRecord } from "../../plain-values";
import { pageTypeOf } from "../../problems/page-types";
import type { SiteRules } from "../../resolver/page-levels";
import { SEO_GROUP } from "../../tab/typed";
import type {
  TypeWithOwnSeo,
  ImportGroup,
  ImportSource,
  ImportTarget,
} from "../contract";
import { declaresOtherGroups, groupsOf } from "../group";
import { textValue } from "../records";

import type { ImportEngine, PlanImportArgs, PlannedPage } from "./model";

/**
 * The types the import reads: those named, each one SEO is added to, or
 * every one; of those, the ones the actor may read.
 */
export async function readableTypes(
  engine: ImportEngine,
  named: readonly string[] | undefined
): Promise<string[]> {
  const { targets } = engine.setup;
  const unknown = (named ?? []).filter(key => !targets.includes(key));
  if (unknown.length > 0) {
    throw NextlyError.invalidInput({
      message: `SEO is not added to ${unknown.join(", ")}.`,
      logContext: { reason: "seo-import-not-a-target", types: unknown },
    });
  }
  const readable: string[] = [];
  for (const key of named ?? targets) {
    if (await engine.actor.mayRead(key)) readable.push(key);
  }
  return readable;
}

/** How many collections one listing reads while finding types with their own `seo`. */
const LISTED_AT_ONCE = 100;

/**
 * The site's own types, other than those SEO is added to, that hold a field
 * of their own named `seo`: the plugin's group can't join one until that
 * field has another name, after which its values are imported from it. A
 * type SEO is added to can't hold one, since the two would clash. Only
 * types the actor may read are named, so none is revealed to someone who
 * can't see it.
 */
export async function typesWithOwnSeo(
  engine: ImportEngine
): Promise<TypeWithOwnSeo[]> {
  const { ctx, actor, setup } = engine;
  const found: TypeWithOwnSeo[] = [];
  for (let page = 1; ; page += 1) {
    const listed = await ctx.services.collections.listCollections(
      { page, limit: LISTED_AT_ONCE, sortBy: "slug", sortOrder: "asc" },
      {}
    );
    for (const row of listed.data) {
      const type = ownSeoOf(row);
      if (type === undefined || setup.targets.includes(type.slug)) continue;
      if (await actor.mayRead(type.slug)) found.push(type);
    }
    if (!listed.pagination.hasMore) return found;
  }
}

/** A listed collection of the site's own holding a field named `seo`, or none. */
function ownSeoOf(row: unknown): TypeWithOwnSeo | undefined {
  if (!isRecord(row) || (row.source !== "code" && row.source !== "ui")) {
    return undefined;
  }
  const slug = textValue(row.slug);
  const fields = Array.isArray(row.fields) ? row.fields : [];
  const holds = fields.some(
    field => isRecord(field) && field.name === SEO_GROUP
  );
  if (slug === undefined || !holds) return undefined;
  const labels = isRecord(row.labels) ? row.labels : {};
  return {
    slug,
    label: textValue(labels.plural) ?? slug,
    definedIn: row.source === "code" ? "code" : "admin",
  };
}

/** Every page of `types`, read as the actor in `locale`. */
async function everyPage(
  engine: ImportEngine,
  types: readonly string[],
  locale: string | undefined,
  rules: SiteRules
): Promise<ReadPage[]> {
  const pages: ReadPage[] = [];
  for (const key of types) {
    pages.push(
      ...(await readEveryPage(engine.ctx, key, {
        as: engine.actor.as,
        singleAs: engine.actor.single,
        ...(locale === undefined ? {} : { locale }),
        rules,
      }))
    );
  }
  return pages;
}

/**
 * A Single's fields: as code declares them, which name the component each
 * component field holds; else as the Singles registry lists them, which
 * keeps each field's name and type only.
 */
async function singleFields(
  ctx: PluginContext,
  slug: string
): Promise<unknown> {
  const declared = singleDeclaration(ctx, slug)?.fields;
  if (Array.isArray(declared)) return declared;
  const { data } = await ctx.services.singles.list({ limit: 500 });
  return data.find(single => single.slug === slug)?.fields;
}

/**
 * Each type's declared fields: a collection's registered schema, and a
 * Single's (`singleFields`).
 */
async function typeFields(
  ctx: PluginContext,
  types: readonly string[]
): Promise<{ slug: string; label: string; fields: unknown }[]> {
  const answer: { slug: string; label: string; fields: unknown }[] = [];
  for (const key of types) {
    const type = pageTypeOf(key);
    const fields =
      type.kind === "single"
        ? await singleFields(ctx, type.slug)
        : (await ctx.services.collections.getCollection(type.slug, {}))
            .schemaDefinition.fields;
    answer.push({
      slug: key,
      label: typeNamesOf(ctx, key).label,
      fields: fields ?? [],
    });
  }
  return answer;
}

/**
 * Whether the types the actor may read declare a field group other than the
 * plugin's own, read from their declarations without reading any page: where
 * none does, there are no old values to import.
 */
export async function declaresOldGroups(
  engine: ImportEngine
): Promise<boolean> {
  const types = await readableTypes(engine, undefined);
  return declaresOtherGroups(engine.ctx, await typeFields(engine.ctx, types));
}

/**
 * The field groups the types the actor may read hold, each field with how
 * many pages fill it and where it is suggested to go.
 */
export async function importGroups(
  engine: ImportEngine,
  locale: string | undefined
): Promise<ImportGroup[]> {
  const { ctx } = engine;
  const types = await readableTypes(engine, undefined);
  const rules = await engine.setup.readRules(ctx, locale);
  const pages = await everyPage(engine, types, locale, rules);
  return groupsOf(ctx, await typeFields(ctx, types), pages);
}

/** The types an import reads: those holding the group, or every readable one. */
export async function sourceTypes(
  ctx: PluginContext,
  readable: readonly string[],
  source: ImportSource
): Promise<string[]> {
  if (source.kind !== "group") return [...readable];
  const types = (await typeFields(ctx, readable))
    .filter(type =>
      groupsOf(ctx, [type], []).some(group => group.field === source.field)
    )
    .map(type => type.slug);
  if (types.length === 0) {
    throw NextlyError.invalidInput({
      message: `No content type you can read holds a group named ${source.field}.`,
      logContext: { reason: "seo-import-no-such-group", field: source.field },
    });
  }
  return types;
}

/**
 * The versions of `changing` the caller may change the SEO of, and those
 * they may not, which the import leaves out: asked of each type in each
 * language, since a rule may answer one language and not another.
 */
export async function writableOf(
  engine: ImportEngine,
  changing: readonly PlannedPage[]
): Promise<{ writable: PlannedPage[]; refused: PlannedPage[] }> {
  const where = (page: PlannedPage) => `${page.type}|${page.locale ?? ""}`;
  const allowed = new Set<string>();
  const asked = new Map<string, PlannedPage[]>();
  for (const page of changing) {
    asked.set(where(page), [...(asked.get(where(page)) ?? []), page]);
  }
  for (const [at, pages] of asked) {
    const [first] = pages;
    if (first === undefined) continue;
    const ids = [...new Set(pages.map(page => page.id))];
    for (const id of await engine.actor.writable(
      first.type,
      ids,
      first.locale
    )) {
      allowed.add(`${at}|${id}`);
    }
  }
  const may = (page: PlannedPage) => allowed.has(`${where(page)}|${page.id}`);
  return {
    writable: changing.filter(may),
    refused: changing.filter(page => !may(page)),
  };
}

/**
 * Where each of a field group's fields goes: as asked, else as the source
 * says, else where each field's name says it goes, as the import panel
 * suggests. Nothing for an export file, which says where its values go.
 */
export async function mappingOf(
  ctx: PluginContext,
  args: PlanImportArgs,
  types: readonly string[],
  pages: readonly ReadPage[]
): Promise<Readonly<Record<string, ImportTarget>>> {
  const { source } = args;
  if (source.kind !== "group") return {};
  if (args.mapping !== undefined) return args.mapping;
  if (source.map !== undefined) return source.map;
  const group = groupsOf(ctx, await typeFields(ctx, types), pages).find(
    each => each.field === source.field
  );
  return Object.fromEntries(
    (group?.fields ?? []).map(field => [field.name, field.suggested])
  );
}
