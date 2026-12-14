/**
 * What a preview link minted to show the drafts of what its page embeds may
 * reveal, judged against a real database and real roles.
 *
 * The page's read draws an embedded document's draft only where the gate's
 * grant allows it (`@nextlyhq/blocks-react`'s page read, whose own suite
 * proves a refused answer is drawn published). What is pinned here is the
 * answer itself, which is the sharer's: the same access check the page's own
 * draft passes, asked of each embedded document on every render. Each case
 * pairs a refusal with a control, so a refusal for an unrelated reason cannot
 * pass for the rule working:
 *
 * - a sharer who may edit the embedded document is allowed its draft, and one
 *   who may only read it is not;
 * - a sharer whose right to edit it is withdrawn after the link was made is
 *   refused on the next render;
 * - a link made without the grant, as a shared link is, carries none at all.
 */
import { afterEach, describe, expect, it } from "vitest";

import { grantTo } from "../../../__tests__/fixtures/permission-holders";
import { signPreviewToken } from "../../../auth/preview/preview-token";
import { defineCollection, text } from "../../../config";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { previewDraftGate } from "../preview-draft-gate";
import { PREVIEW_SCOPE_COOKIE } from "../preview-route";

const SECRET = "preview-embedded-drafts-secret-32-chars!!";
const GENERATION = 1;

/** Whom the embedded collection's update rule refuses, set by a case. */
const refused = { update: "" };

const pages = () =>
  defineCollection({
    slug: "pages",
    status: true,
    versions: { drafts: true },
    access: {
      read: ({ user }: { user?: { id?: string } | null }) => !!user,
      update: ({ user }: { user?: { id?: string } | null }) => !!user,
    },
    fields: [text({ name: "slug" }), text({ name: "title" })],
  });

/** What a page embeds: a header, say, kept with drafts as components are. */
const parts = () =>
  defineCollection({
    slug: "parts",
    status: true,
    versions: { drafts: true },
    access: {
      read: ({ user }: { user?: { id?: string } | null }) => !!user,
      update: ({ user }: { user?: { id?: string } | null }) =>
        !!user && user.id !== refused.update,
    },
    fields: [text({ name: "title" })],
  });

let current: TestNextly | undefined;
afterEach(async () => {
  await current?.destroy();
  current = undefined;
  refused.update = "";
});

interface Install {
  t: TestNextly;
  /** May read and edit the page and the part. */
  editor: string;
  /** May read and edit the page, and only read the part. */
  reader: string;
  page: string;
  part: string;
}

async function boot(dialect: TestDialect): Promise<Install> {
  current = await createTestNextly({
    ...(dialect === "sqlite" ? {} : { dialect }),
    collections: [pages(), parts()],
  });
  // The install's first account is its administrator, whom no rule binds.
  await account(current, "founder@example.com");
  const editor = await account(current, "editor@example.com");
  const reader = await account(current, "reader@example.com");
  await grantTo(current, editor, "read", ["pages", "parts"]);
  await grantTo(current, editor, "update", ["pages", "parts"]);
  await grantTo(current, reader, "read", ["pages", "parts"]);
  await grantTo(current, reader, "update", ["pages"]);

  const page = await current.nextly.create({
    collection: "pages",
    data: { slug: "about", title: "About", status: "published" },
  });
  const part = await current.nextly.create({
    collection: "parts",
    data: { title: "Published header", status: "published" },
  });
  // A saved draft beside the published part, as "Save header" leaves one.
  await current.nextly.update({
    collection: "parts",
    id: String(part.item.id),
    data: { title: "Draft header", _overwrite: true },
    draft: true,
  } as never);
  return {
    t: current,
    editor,
    reader,
    page: String(page.item.id),
    part: String(part.item.id),
  };
}

async function account(t: TestNextly, email: string): Promise<string> {
  const created = await t.nextly.users.create({
    email,
    password: "PreviewTest123!",
    data: { name: email, isActive: true },
  });
  return String(created.item.id);
}

/** The gate's answer for the page, to a request carrying `token`. */
async function grantFor(token: string) {
  const gate = previewDraftGate({
    secret: SECRET,
    generation: GENERATION,
    cookies: async () => ({
      get: (name: string) =>
        name === PREVIEW_SCOPE_COOKIE
          ? { value: encodeURIComponent(token) }
          : undefined,
    }),
  });
  return await gate({ collection: "pages", slug: "about" });
}

async function link(
  minter: string,
  page: string,
  embeddedDrafts: boolean
): Promise<string> {
  const { token } = await signPreviewToken(
    { collection: "pages", entryId: page },
    SECRET,
    {
      generation: GENERATION,
      minter,
      ttlSeconds: 600,
      ...(embeddedDrafts ? { embeddedDrafts: true } : {}),
    }
  );
  return token;
}

describe.each(getConfiguredTestDialects())(
  "the drafts a preview may show of what its page embeds (%s)",
  dialect => {
    it("allows the draft to a sharer who may edit it, and not to one who may only read it", async () => {
      const { editor, reader, page, part } = await boot(dialect);

      const edits = await grantFor(await link(editor, page, true));
      const reads = await grantFor(await link(reader, page, true));
      if (edits === false || reads === false) {
        throw new Error("both sharers may preview the page itself");
      }

      // The control: the same check, the same part, a sharer who may edit it.
      expect(await edits.embeddedDrafts?.allows("parts", part)).toBe(true);
      // Reading a part is not previewing its draft: drawn published.
      expect(await reads.embeddedDrafts?.allows("parts", part)).toBe(false);
    });

    it("refuses on the next render once the sharer may no longer edit it", async () => {
      const { editor, page, part } = await boot(dialect);
      const token = await link(editor, page, true);
      const before = await grantFor(token);
      if (before === false) throw new Error("the editor may preview the page");
      expect(await before.embeddedDrafts?.allows("parts", part)).toBe(true);

      refused.update = editor;

      // The link still opens the page, whose rule still admits the editor;
      // only the part's draft is withdrawn.
      const after = await grantFor(token);
      if (after === false) throw new Error("the page is still previewable");
      expect(await after.embeddedDrafts?.allows("parts", part)).toBe(false);
    });

    it("carries no grant on a link made without it, as a shared link is", async () => {
      const { editor, page } = await boot(dialect);

      const grant = await grantFor(await link(editor, page, false));

      expect(grant).toEqual(expect.objectContaining({ entryId: page }));
      expect(grant).not.toHaveProperty("embeddedDrafts");
    });

    it("refuses a part that does not exist rather than failing the render", async () => {
      const { editor, page } = await boot(dialect);
      const grant = await grantFor(await link(editor, page, true));
      if (grant === false) throw new Error("the editor may preview the page");

      expect(await grant.embeddedDrafts?.allows("parts", "no-such-part")).toBe(
        false
      );
    });
  }
);
