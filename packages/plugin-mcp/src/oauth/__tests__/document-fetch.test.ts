/**
 * Fetching a client metadata document through the fetcher the plugin is
 * handed: what it is asked for, which answers count as a document, which
 * failures may pass, and that a redirect is never followed.
 */
import { describe, expect, it, vi } from "vitest";

import {
  DOCUMENT_REQUEST,
  fetchClientDocument,
  type ClientDocumentFetcher,
  type DocumentAnswer,
} from "../document-fetch";

const CLIENT_ID = "https://app.example/client.json";

const DOCUMENT = JSON.stringify({
  client_id: CLIENT_ID,
  client_name: "Example App",
  redirect_uris: ["https://app.example/cb"],
});

/** A fetcher answering `answer`, recording what it was asked. */
function answering(answer: DocumentAnswer) {
  return vi.fn<ClientDocumentFetcher>(async () => answer);
}

describe("fetching a client metadata document", () => {
  it("asks for JSON, at most 5 KB, within 5 seconds, from the client ID itself", async () => {
    const fetcher = answering({
      outcome: "answered",
      status: 200,
      contentType: "application/json",
      cacheControl: null,
      body: DOCUMENT,
    });
    await fetchClientDocument(fetcher, CLIENT_ID);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledWith(CLIENT_ID, {
      accept: "application/json",
      maxBytes: 5120,
      timeoutMs: 5000,
    });
    expect(Object.isFrozen(DOCUMENT_REQUEST)).toBe(true);
  });

  it("reads a 200's document, kept as long as its Cache-Control says", async () => {
    const outcome = await fetchClientDocument(
      answering({
        outcome: "answered",
        status: 200,
        contentType: "application/json",
        cacheControl: "max-age=600",
        body: DOCUMENT,
      }),
      CLIENT_ID
    );
    expect(outcome).toMatchObject({
      ok: true,
      document: { name: "Example App" },
      lifetimeMs: 600_000,
    });
  });

  it("refuses a redirect and never follows it", async () => {
    const fetcher = answering({
      outcome: "answered",
      status: 302,
      contentType: "application/json",
      cacheControl: null,
      body: "",
    });
    const outcome = await fetchClientDocument(fetcher, CLIENT_ID);
    expect(outcome).toEqual({
      ok: false,
      failure: { temporary: false, reason: "redirect" },
    });
    // One request, to the client ID: nothing asked for where it pointed.
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      { outcome: "refused", reason: "address" },
      { temporary: false, reason: "address" },
    ],
    [
      { outcome: "refused", reason: "port" },
      { temporary: false, reason: "address" },
    ],
    // A fetcher that reports a redirect as a refusal: still named a redirect.
    [
      { outcome: "refused", reason: "redirect" },
      { temporary: false, reason: "redirect" },
    ],
    [{ outcome: "too-large" }, { temporary: false, reason: "too-large" }],
    [{ outcome: "timed-out" }, { temporary: true, reason: "timed-out" }],
    [{ outcome: "unreachable" }, { temporary: true, reason: "unreachable" }],
    [
      {
        outcome: "answered",
        status: 503,
        contentType: "application/json",
        cacheControl: null,
        body: "",
      },
      { temporary: true, reason: "server-error" },
    ],
    [
      {
        outcome: "answered",
        status: 404,
        contentType: "application/json",
        cacheControl: null,
        body: DOCUMENT,
      },
      { temporary: false, reason: "status" },
    ],
    [
      {
        outcome: "answered",
        status: 204,
        contentType: "application/json",
        cacheControl: null,
        body: DOCUMENT,
      },
      { temporary: false, reason: "status" },
    ],
    [
      {
        outcome: "answered",
        status: 200,
        contentType: "application/json",
        cacheControl: null,
        body: "{",
      },
      { temporary: false, reason: "not-json" },
    ],
  ] as const)("answers %j as %j", async (answer, failure) => {
    expect(await fetchClientDocument(answering(answer), CLIENT_ID)).toEqual({
      ok: false,
      failure,
    });
  });

  it.each([
    "application/json",
    "application/json; charset=utf-8",
    "Application/JSON",
    "application/oauth-client-metadata+json",
  ])("reads a 200 served as %j", async contentType => {
    const outcome = await fetchClientDocument(
      answering({
        outcome: "answered",
        status: 200,
        contentType,
        cacheControl: null,
        body: DOCUMENT,
      }),
      CLIENT_ID
    );
    expect(outcome.ok).toBe(true);
  });

  it.each([null, "text/plain", "text/json", "application/jsonp", "text/html"])(
    "refuses a 200 served as %j, which does not say it is JSON",
    async contentType => {
      const outcome = await fetchClientDocument(
        answering({
          outcome: "answered",
          status: 200,
          contentType,
          cacheControl: null,
          body: DOCUMENT,
        }),
        CLIENT_ID
      );
      expect(outcome).toEqual({
        ok: false,
        failure: { temporary: false, reason: "content-type" },
      });
    }
  );

  it("refuses a body past 5 KB even from a fetcher that returned it", async () => {
    const outcome = await fetchClientDocument(
      answering({
        outcome: "answered",
        status: 200,
        contentType: "application/json",
        cacheControl: null,
        body: DOCUMENT.replace("Example App", "x".repeat(6_000)),
      }),
      CLIENT_ID
    );
    expect(outcome).toEqual({
      ok: false,
      failure: { temporary: false, reason: "too-large" },
    });
  });

  it("takes a fetcher that throws as unreachable, never as a document", async () => {
    const outcome = await fetchClientDocument(async () => {
      throw new Error("socket hang up");
    }, CLIENT_ID);
    expect(outcome).toEqual({
      ok: false,
      failure: { temporary: true, reason: "unreachable" },
    });
  });
});
