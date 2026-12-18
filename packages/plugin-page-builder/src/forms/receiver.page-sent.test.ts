/**
 * A post the page takes itself (`takePagePost`) says when its send was
 * accepted, so the form sends its event (`nextly:form-sent`) before going on;
 * a failing send, or one turned away, says nothing of the kind.
 */
import type { BlockNode } from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import type { Delivery } from "./deliver";
import { takePagePost, type ReceiverDeps } from "./receiver";

/** A simple form node, as a published page stores it. */
const SIMPLE: BlockNode = {
  id: "f1",
  type: "core/form",
  version: 3,
  props: {
    action: "https://hooks.example.com/contact",
    fields: [{ label: "Email", name: "email", type: "email", required: true }],
  },
};

/** The receiver's parts: the form found, sends admitted, delivery as given. */
function deps(delivery: Delivery = { ok: true }): ReceiverDeps {
  return {
    readNode: async () => SIMPLE,
    provider: () => undefined,
    limits: {
      reserve: async () => ({
        status: "admitted",
        reservation: { id: "r", at: 0, entries: [], epochs: [] },
      }),
      clientKey: () => "203.0.113.9",
    },
    deliver: async () => delivery,
    logger: { warn: () => undefined },
  };
}

/** The post a form on its own page sends, with its hidden fields. */
function entries(fields: Record<string, string>): [string, string][] {
  return Object.entries({
    _form: "page:p1",
    _node: "f1",
    _return: "/contact",
    _hp: "",
    ...fields,
  });
}

const REQUEST = new Request("https://site.example/contact", {
  method: "POST",
  headers: { "sec-fetch-site": "same-origin" },
});

describe("a post the page takes itself", () => {
  it("says an accepted send was sent", async () => {
    expect(
      await takePagePost(entries({ email: "ada@example.com" }), REQUEST, deps())
    ).toEqual({ kind: "go", location: "/contact#form-f1-sent", sent: true });
  });

  it("says a post caught by the spam trap was sent, as it answers every trap", async () => {
    expect(
      await takePagePost(
        entries({ email: "ada@example.com", _hp: "filled by a bot" }),
        REQUEST,
        deps()
      )
    ).toEqual({ kind: "go", location: "/contact#form-f1-sent", sent: true });
  });

  it("says nothing of a send that failed, or a post turned away", async () => {
    const failed = await takePagePost(
      entries({ email: "ada@example.com" }),
      REQUEST,
      deps({ ok: false, reason: "unreachable" })
    );
    expect(failed).toEqual({ kind: "go", location: "/contact#form-f1-error" });

    const crossSite = await takePagePost(
      entries({ email: "ada@example.com" }),
      new Request("https://site.example/contact", {
        method: "POST",
        headers: { "sec-fetch-site": "cross-site" },
      }),
      deps()
    );
    expect(crossSite).toEqual({
      kind: "go",
      location: "/contact#form-f1-error",
    });
  });
});
