/**
 * The file an import reads: parsed, refused where it cannot be an input,
 * its title templates and image addresses, and the media they name.
 */

import { NextlyError, type PluginContext } from "@nextlyhq/plugin-sdk";

import type { ReadPage } from "../../bulk/pages";
import { isRecord } from "../../plain-values";
import type { SiteRules } from "../../resolver/page-levels";
import { SEPARATORS } from "../../settings/patterns";
import { SEO_GROUP } from "../../tab/typed";
import type { ImportSource, ImportTarget } from "../contract";
import { OWN_FIELDS, readGroup } from "../group";
import { readFile } from "../read-file";
import {
  idText,
  ImportFileRefused,
  type ImageRef,
  type ImportedRecord,
  type ParsedSource,
  type TemplateValues,
} from "../records";

/** The separator the site's titles use, from its default title pattern. */
function separatorOf(rules: SiteRules): string {
  const pattern = rules.defaultPatterns?.title ?? "";
  return SEPARATORS.find(each => pattern.includes(` ${each} `)) ?? "|";
}

/** The source's records, read with `mapping` for a field group. */
export function parsedSource(
  source: ImportSource,
  mapping: Readonly<Record<string, ImportTarget>>,
  pages: readonly ReadPage[],
  language: string
): ParsedSource {
  switch (source.kind) {
    case "group":
      return readGroup(
        pages,
        source.field,
        source.field === SEO_GROUP ? OWN_FIELDS : mapping
      );
    case "records":
      return source.parsed;
    default:
      return refusedAsInput(() => readFile(source.kind, source.text, language));
  }
}

/** `read`'s answer, a file it refuses answered as invalid input. */
function refusedAsInput(read: () => ParsedSource): ParsedSource {
  try {
    return read();
  } catch (error) {
    if (!(error instanceof ImportFileRefused)) throw error;
    throw NextlyError.invalidInput({
      message: error.message,
      logContext: { reason: error.reason },
    });
  }
}

/** The file name an address ends in, decoded, or none. */
function fileNameOf(url: string): string | undefined {
  try {
    const path = new URL(url, "https://example.invalid").pathname;
    const name = decodeURIComponent(path.slice(path.lastIndexOf("/") + 1));
    return name === "" ? undefined : name;
  } catch {
    return undefined;
  }
}

/**
 * The media library's id for each image address: the file of the same
 * name, looked up once an address.
 */
/** How many media items one page of a search reads. */
const MEDIA_PAGE = 100;

/** Whether a media item is the file named `name`. */
function isFile(file: unknown, name: string): boolean {
  return (
    isRecord(file) &&
    (file.filename === name ||
      file.originalFilename === name ||
      (typeof file.url === "string" && file.url.endsWith(`/${name}`)))
  );
}

/**
 * The media library's id for the file named `name`: its search for the
 * name's stem, read page by page until the file is found or every match has
 * been read, since the search also matches other text and newer files first.
 */
export async function mediaIdOf(
  ctx: PluginContext,
  name: string
): Promise<string | undefined> {
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  for (let page = 1; ; page++) {
    // Read as the plugin itself: a media read naming nobody is a visitor's.
    const { data } = await ctx.services.media.listMedia(
      { search: stem, limit: MEDIA_PAGE, page },
      { as: "system" }
    );
    const items = data as unknown[];
    const same = items.find(file => isFile(file, name));
    if (same !== undefined) return isRecord(same) ? idText(same.id) : undefined;
    if (items.length < MEDIA_PAGE) return undefined;
  }
}

/** The media library's id for each image address: the file of the same name. */
export async function mediaIds(
  ctx: PluginContext,
  urls: readonly string[]
): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  for (const url of new Set(urls)) {
    const name = fileNameOf(url);
    const id = name === undefined ? undefined : await mediaIdOf(ctx, name);
    if (id !== undefined) found.set(url, id);
  }
  return found;
}

/** What a template is filled in with, from the site's settings. */
export function templatesOf(rules: SiteRules): TemplateValues {
  return {
    separator: separatorOf(rules),
    ...(rules.siteName === undefined ? {} : { siteName: rules.siteName }),
    ...(rules.description === undefined
      ? {}
      : { siteDescription: rules.description }),
  };
}

/** The image addresses the records name, to look up in the media library. */
export function imageUrls(records: readonly ImportedRecord[]): string[] {
  return records.flatMap(record => {
    const image: ImageRef | undefined = record.values.image;
    return image !== undefined && "url" in image ? [image.url] : [];
  });
}
