/**
 * What the suites of the operations a coding tool builds pages with share: a booted site whose
 * command door is open, people with API keys that hold exactly what the person does, and a call of
 * one operation through that door, as `nextly mcp --site` makes it.
 *
 * @module __tests__/page-tools-harness
 */
import type { BlockNode } from "@nextlyhq/blocks-engine";
import type { PluginDefinition } from "@nextlyhq/plugin-sdk";
import {
  createTestNextly,
  type CreateTestNextlyOptions,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import type { CollectionConfig } from "nextly/config";
import { createDynamicHandlers } from "nextly/runtime";
import { expect } from "vitest";

import { PAGES_CONTENT_FIELD, PAGES_SLUG } from "../collections/pages";
import type { PageOutput } from "../page-tools/reading-shapes";
import { pageBuilder } from "../plugin";

import { PAGE_EDITOR_PERMISSIONS } from "./page-editor-permissions";
import { created, holding, unique } from "./transfer-harness";

const ORIGIN = "http://localhost";
const CSRF = "c".repeat(64);

/** What somebody who edits pages holds. */
export const EDITS_PAGES: readonly string[] = [
  "read-pages",
  "update-pages",
  "read-patterns",
  "read-layouts",
  ...PAGE_EDITOR_PERMISSIONS,
];

/** One answer of the site's, over HTTP. */
export interface Answer {
  readonly status: number;
  readonly body: Record<string, unknown>;
}

/** A person with a session and an API key of their own, which holds what they do. */
export interface Someone {
  readonly id: string;
  readonly cookie: string;
  readonly key: string;
}

/** Sends one request to Nextly's own handler, by session cookie or by bearer token. */
export async function asked(
  method: "POST" | "PATCH",
  path: readonly string[],
  as: { readonly cookie: string } | { readonly key: string },
  body: unknown
): Promise<Answer> {
  const handlers = createDynamicHandlers();
  const auth: Record<string, string> =
    "key" in as
      ? { authorization: `Bearer ${as.key}` }
      : {
          cookie: `${as.cookie}; nextly_csrf=${CSRF}`,
          "x-csrf-token": CSRF,
          origin: ORIGIN,
        };
  const response = await handlers[method](
    new Request(`${ORIGIN}/api/${path.join("/")}`, {
      method,
      headers: {
        ...auth,
        "content-type": "application/json",
        "nextly-protocol-version": "1",
      },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ params: [...path] }) }
  );
  const text = await response.text();
  return {
    status: response.status,
    body: (text === "" ? {} : JSON.parse(text)) as Record<string, unknown>,
  };
}

/** Somebody holding exactly `slugs`, whose key does too. */
export async function someone(
  t: TestNextly,
  slugs: readonly string[]
): Promise<Someone> {
  const { id, cookie } = await holding(t, slugs);
  const made = await t.nextly.apiKeys.create({
    userId: id,
    name: unique("key"),
    tokenType: "full-access",
    expiresIn: "unlimited",
  });
  return { id, cookie, key: made.key };
}

/**
 * A site whose command door takes calls, with the permissions a start seeds, core's own among them.
 *
 * Whoever opens it is the site's first person, whom a seeded site makes its owner, granted everything:
 * so everybody made after them holds only what a test gives them.
 */
export async function openSite(
  options: CreateTestNextlyOptions
): Promise<TestNextly> {
  const t = await createTestNextly({ ...options, seedPublic: true });
  const owner = await holding(t, ["manage-ai-access"]);
  const opened = await asked("PATCH", ["ai-access"], owner, {
    from: "off",
    to: "full",
  });
  expect(opened.status, JSON.stringify(opened.body)).toBe(200);
  return t;
}

/** Runs one operation through the site's command door as `who`. */
export const run = (
  who: Someone,
  operation: string,
  input: unknown,
  dryRun = false
): Promise<Answer> =>
  asked("POST", ["command"], who, { operation, input, dryRun });

/** What a run that is done answered. */
export async function done<T>(answer: Promise<Answer>): Promise<T> {
  const { status, body } = await answer;
  expect(status, JSON.stringify(body)).toBe(200);
  return body.result as T;
}

/** The error a run was refused with. */
export async function refusal(answer: Promise<Answer>): Promise<{
  readonly status: number;
  readonly code: string;
  readonly message: string;
  readonly data?: {
    readonly errors?: readonly {
      readonly path: string;
      readonly code: string;
      readonly message: string;
    }[];
    readonly draftRefusal?: string;
  };
}> {
  const { status, body } = await answer;
  expect(status, JSON.stringify(body)).toBeGreaterThanOrEqual(400);
  return { status, ...(body.error as { code: string; message: string }) };
}

export const heading = (
  id: string,
  text: string,
  more: Partial<BlockNode> = {}
): BlockNode => ({
  id,
  type: "core/heading",
  version: 1,
  props: { text, level: "h2" },
  ...more,
});

/**
 * The page builder with pages whose blocks have a value for each language, and nothing else of them.
 *
 * Its own pages are the same in every language, and no other plugin may change that: core refuses a
 * transform that changes the tables another plugin keeps its data in. So this is the page builder's own
 * declaration, changed before the site starts.
 */
export function pageBuilderInLanguages(): PluginDefinition {
  const own = pageBuilder();
  const translated = (pages: CollectionConfig): CollectionConfig => ({
    ...pages,
    localized: true,
    fields: pages.fields.map(
      field =>
        ({
          ...field,
          localized: "name" in field && field.name === PAGES_CONTENT_FIELD,
        }) as typeof field
    ),
  });
  return {
    ...own,
    contributes: {
      ...own.contributes,
      collections: (own.contributes?.collections ?? []).map(collection =>
        collection.slug === PAGES_SLUG ? translated(collection) : collection
      ),
    },
  };
}

/** A page with these blocks, live unless told. */
export const pageWith = (
  t: TestNextly,
  nodes: readonly BlockNode[],
  more: Record<string, unknown> = {}
): Promise<string> =>
  created(t, PAGES_SLUG, {
    title: "Menu",
    slug: unique("menu"),
    status: "published",
    content: { formatVersion: 1, kind: "page", nodes },
    ...more,
  });

/** The blocks of a page as stored: what visitors read, or the draft that waits. */
export async function storedNodes(
  t: TestNextly,
  id: string,
  form: "live" | "draft",
  more: { readonly locale?: string } = {}
): Promise<BlockNode[]> {
  const row = (await t.nextly.findByID({
    collection: PAGES_SLUG,
    id,
    overrideAccess: true,
    status: "all",
    draft: form === "draft",
    depth: 0,
    ...more,
  })) as unknown as { content?: { nodes?: BlockNode[] } } | null;
  return row?.content?.nodes ?? [];
}

/** The page as `who` reads it with the tool. */
export const readPage = (
  who: Someone,
  id: string,
  more: Record<string, unknown> = {}
): Promise<PageOutput> =>
  done<PageOutput>(run(who, "page-builder.get-page", { id, ...more }));
