/**
 * The server function a page's forms post to: it hands the post, without
 * React's own parts or the script mark, to the page builder's receiver with
 * the post's own headers, and answers a refusal with the form's next state;
 * anything else with a redirect, or, for a post a script sent, with where to
 * go.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import type { FormPostTaken } from "./resolver";

const taken = vi.hoisted(() => ({
  calls: [] as { entries: unknown[]; request: Request }[],
  answer: { kind: "go", location: "/" } as FormPostTaken,
  offered: true,
}));
const redirected = vi.hoisted(() => [] as unknown[][]);

vi.mock("next/headers", () => ({
  headers: async () =>
    new Headers({
      "sec-fetch-site": "same-origin",
      "x-forwarded-for": "203.0.113.9",
    }),
}));
vi.mock("next/navigation", () => ({
  RedirectType: { replace: "replace", push: "push" },
  redirect: (...args: unknown[]) => {
    redirected.push(args);
    throw new Error("NEXT_REDIRECT");
  },
}));
vi.mock("nextly/runtime", () => ({
  requireNextly: () => ({
    plugins: taken.offered
      ? {
          "@nextlyhq/plugin-page-builder": {
            "site-forms": {
              action: "/send",
              documentOf: () => "page:p1",
              componentDocument: () => "component:c",
              describe: async () => ({ unavailable: "missing" }),
              take: async (entries: unknown[], request: Request) => {
                taken.calls.push({ entries, request });
                return taken.answer;
              },
            },
          },
        }
      : {},
  }),
}));

const { sendPageForm } = await import("./form-send");

afterEach(() => {
  taken.calls.length = 0;
  redirected.length = 0;
  taken.offered = true;
});

/** A post as React hands it to the function. */
function posted(extra: Record<string, string> = {}): FormData {
  const data = new FormData();
  data.append("_form", "page:p1");
  data.append("_node", "f1");
  data.append("$ACTION_KEY", "p/contact#form-f1-invalid");
  data.append("$ACTION_ID_abc", "");
  data.append("email", "x");
  for (const [name, value] of Object.entries(extra)) data.append(name, value);
  return data;
}

describe("a form's post on its own page", () => {
  it("is taken by the receiver with its answers and headers, never React's parts or the script mark", async () => {
    taken.answer = { kind: "go", location: "/contact#form-f1-sent" };
    await sendPageForm(null, posted({ _script: "1" }));

    expect(taken.calls[0]?.entries).toEqual([
      ["_form", "page:p1"],
      ["_node", "f1"],
      ["email", "x"],
    ]);
    const request = taken.calls[0]?.request;
    expect(request?.headers.get("sec-fetch-site")).toBe("same-origin");
    expect(request?.headers.get("x-forwarded-for")).toBe("203.0.113.9");
  });

  it("answers a refusal with the form's next state, with or without a script", async () => {
    const refused: FormPostTaken = {
      kind: "refused",
      refused: [{ field: 0, name: "email", message: "No." }],
      answers: { email: ["x"] },
    };
    taken.answer = refused;
    expect(await sendPageForm(null, posted())).toEqual(refused);
    expect(await sendPageForm(null, posted({ _script: "1" }))).toEqual(refused);
    expect(redirected).toEqual([]);
  });

  it("redirects a post with no script where the receiver would send it, so a reload sends nothing again", async () => {
    taken.answer = { kind: "go", location: "/contact#form-f1-sent" };
    await expect(sendPageForm(null, posted())).rejects.toThrow("NEXT_REDIRECT");
    expect(redirected).toEqual([["/contact#form-f1-sent", "replace"]]);
  });

  it("tells a script where to go instead", async () => {
    taken.answer = { kind: "go", location: "/thanks" };
    expect(await sendPageForm(null, posted({ _script: "1" }))).toEqual({
      kind: "go",
      location: "/thanks",
    });
    expect(redirected).toEqual([]);
  });

  it("fails, sending nothing, where the page builder takes no posts on the page", async () => {
    taken.offered = false;
    await expect(sendPageForm(null, posted())).rejects.toThrow();
    expect(taken.calls).toEqual([]);
  });
});
