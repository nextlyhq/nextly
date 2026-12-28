/**
 * The two `/.well-known` route files: what each asks the plugin, and that
 * anything but the document reaches an app as 404.
 */
import { describe, expect, it, vi } from "vitest";

import {
  authorizationServerRoute,
  protectedResourceRoute,
  type NextlyHandlers,
} from "./index";

/** Handlers answering `answer`, and what they were asked. */
function handlersAnswering(answer: () => Response) {
  const asked: { url: string; params?: string[]; headers: Headers }[] = [];
  const handlers: NextlyHandlers = {
    GET: vi.fn(async (request, context) => {
      asked.push({
        url: request.url,
        params: (await context.params).params,
        headers: request.headers,
      });
      return answer();
    }),
  };
  return { handlers, asked };
}

const document = () => Response.json({ issuer: "https://cms.example.com" });

describe("the authorization server's route file", () => {
  it("asks the plugin for the server's document, as nobody signed in", async () => {
    const { handlers, asked } = handlersAnswering(document);
    const answer = await authorizationServerRoute(handlers).GET(
      new Request(
        "https://cms.example.com/.well-known/oauth-authorization-server",
        {
          headers: {
            cookie: "nextly_session=x",
            authorization: "Bearer y",
            "X-Nextly-Rewrite": "/admin/api/mcp/oauth/metadata/resource",
            "x-forwarded-for": "192.0.2.1",
          },
        }
      )
    );
    expect(await answer.json()).toEqual({ issuer: "https://cms.example.com" });
    expect(asked[0]).toMatchObject({
      url: "https://cms.example.com/admin/api/mcp/oauth/metadata/server",
      params: ["mcp", "oauth", "metadata", "server"],
    });
    expect(asked[0]?.headers.has("cookie")).toBe(false);
    expect(asked[0]?.headers.has("authorization")).toBe(false);
    // Nextly's own, which would have the handler answer for another address.
    expect(asked[0]?.headers.has("x-nextly-rewrite")).toBe(false);
    // Kept, so the site's request limits still tell callers apart.
    expect(asked[0]?.headers.get("x-forwarded-for")).toBe("192.0.2.1");
  });

  it("follows the site's own mount and the plugin's own path", async () => {
    const { handlers, asked } = handlersAnswering(document);
    await authorizationServerRoute(handlers, {
      apiRoute: "/admin/nextly/",
      path: "/agents/mcp",
    }).GET(new Request("https://cms.example.com/.well-known/x"));
    expect(asked[0]).toMatchObject({
      url: "https://cms.example.com/admin/nextly/agents/mcp/oauth/metadata/server",
      params: ["agents", "mcp", "oauth", "metadata", "server"],
    });
  });

  it.each([400, 401, 403, 404])(
    "answers 404 where the plugin serves no document (%d)",
    async status => {
      const { handlers } = handlersAnswering(
        () => new Response('{"error":"internal words"}', { status })
      );
      const answer = await authorizationServerRoute(handlers).GET(
        new Request("https://cms.example.com/.well-known/x")
      );
      expect(answer.status).toBe(404);
      expect(await answer.text()).toBe("Not found");
    }
  );

  it.each([429, 500, 503])("passes on a wait or a fault (%d)", async status => {
    const { handlers } = handlersAnswering(
      () => new Response(null, { status })
    );
    const answer = await authorizationServerRoute(handlers).GET(
      new Request("https://cms.example.com/.well-known/x")
    );
    expect(answer.status).toBe(status);
  });

  it("lets a page on any site read it, whatever headers it sends", () => {
    const { handlers } = handlersAnswering(document);
    const answer = authorizationServerRoute(handlers).OPTIONS();
    expect(answer.status).toBe(204);
    expect(answer.headers.get("access-control-allow-origin")).toBe("*");
    expect(answer.headers.get("access-control-allow-headers")).toBe("*");
  });
});

describe("the protected resource's route file", () => {
  it.each([
    ["/admin/api/mcp", "/admin/api/mcp"],
    ["/something/else", "/something/else"],
    ["", ""],
  ])("asks about the path after its own: %j", async (path, asksFor) => {
    const { handlers, asked } = handlersAnswering(document);
    await protectedResourceRoute(handlers).GET(
      new Request(
        `https://cms.example.com/.well-known/oauth-protected-resource${path}?for=/other`
      )
    );
    const url = new URL(asked[0]?.url ?? "");
    expect(url.pathname).toBe("/admin/api/mcp/oauth/metadata/resource");
    // Only from the path: a query of the caller's own is not passed on.
    expect(url.searchParams.getAll("for")).toEqual([asksFor]);
  });
});
