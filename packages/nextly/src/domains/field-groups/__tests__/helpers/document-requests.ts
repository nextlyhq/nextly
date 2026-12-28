/**
 * A document read, saved and published by request, as the editor and a script do: by a person who
 * may do everything, or by `person`. Every read names its language and lets no other one's text
 * fill in.
 */
import { expect } from "vitest";

import { superAdminUser } from "../../../../__tests__/fixtures/permission-holders";
import type { TestNextly } from "../../../../plugins/test-nextly";
import { createDynamicHandlers } from "../../../../routeHandler";

export type Doc = Record<string, unknown>;
type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/** The one instance, whether it is given in a list or by itself. */
export const one = (value: unknown): Doc | undefined =>
  ((Array.isArray(value) ? value[0] : value) as Doc | null) ?? undefined;

export async function documentRequests(
  t: TestNextly,
  person?: string,
  /** The key's scope: every permission the person holds, or reads alone. */
  tokenType: "full-access" | "read-only" = "full-access"
) {
  const { key } = await t
    .getService("apiKeyService")
    .createApiKey(person ?? (await superAdminUser(t, "editor")), {
      name: person ?? "editor",
      tokenType,
      expiresIn: "unlimited",
    });
  const handlers = createDynamicHandlers();

  const send = async (method: Method, path: string, body?: Doc) => {
    const response = await handlers[method](
      new Request(`http://localhost/api/${path}`, {
        method,
        headers: {
          origin: "http://localhost",
          "content-type": "application/json",
          authorization: `Bearer ${key}`,
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      }),
      { params: Promise.resolve({ params: path.split("?")[0].split("/") }) }
    );
    const json = (await response.json()) as Doc;
    return {
      status: response.status,
      json,
      doc: (json.item ?? json.data ?? json) as Doc,
    };
  };
  /** The document a request answers with, once it is known to have succeeded. */
  const ok = async (answer: ReturnType<typeof send>): Promise<Doc> => {
    const { status, json, doc } = await answer;
    expect(status, JSON.stringify(json)).toBeLessThan(300);
    return doc;
  };
  const within = (path: string, locale: string, more = "") =>
    `${path}?locale=${locale}&fallback-locale=none${more}`;
  const read = (path: string, locale: string, more = "") =>
    ok(send("GET", within(path, locale, more)));
  const save = (path: string, locale: string, body: Doc) =>
    send("PATCH", within(path, locale), { ...body, _overwrite: true });
  const publish = (path: string, parts: Doc) =>
    send("POST", `${path}/publish`, { ...parts, _overwrite: true });
  const discard = (path: string, locale: string) =>
    send(
      "DELETE",
      within(`${path}/versions/working-draft`, locale, "&_overwrite=true")
    );
  /**
   * The newest version of a language, of any where none is named, that `holds` accepts, put back
   * as a waiting change.
   */
  const restore = async (
    path: string,
    locale: string | undefined,
    holds: (snapshot: Doc) => boolean = () => true
  ) => {
    const { json } = await send("GET", `${path}/versions?limit=50`);
    const listed = (json.items ?? json.data) as Doc[];
    const numbers = listed
      .filter(
        v =>
          (locale === undefined || v.locale === locale) && v.versionNo != null
      )
      .map(v => Number(v.versionNo))
      .sort((a, b) => b - a);
    for (const versionNo of numbers) {
      const version = await ok(send("GET", `${path}/versions/${versionNo}`));
      if (!holds(version.snapshot as Doc)) continue;
      return send("POST", `${path}/versions/${versionNo}/restore`, {
        _overwrite: true,
      });
    }
    throw new Error(`no such version in ${locale ?? "any language"}`);
  };
  return { send, ok, read, save, publish, discard, restore };
}
