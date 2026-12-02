/**
 * The command line's calls to a site never follow a redirect. Each call
 * carries a sign-in's secret (an exchange code and its verifier, a poll
 * token, a refresh token or a bearer token), and a followed 307 or 308 sends
 * that secret again to wherever the answer points: another origin, or the
 * same site over http.
 *
 * Checked over a real socket with the real `fetch`, so what is proved is
 * what the network sees: the address a redirect names receives nothing.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { afterEach, describe, expect, it } from "vitest";

import { toCliError } from "../../errors";
import { callSite, type SiteFetch } from "../login-site";

const SECRET = "nxcli_ncc_0123456789abcdef.0.secret-that-must-stay-home";

let servers: Server[] = [];

/** A server on a free loopback port, recording each request's path and body. */
async function serve(
  answer: (path: string) => { status: number; headers?: Record<string, string> }
): Promise<{ origin: string; heard: Array<{ path: string; body: string }> }> {
  const heard: Array<{ path: string; body: string }> = [];
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", chunk => (body += String(chunk)));
    request.on("end", () => {
      heard.push({ path: request.url ?? "", body });
      const { status, headers } = answer(request.url ?? "");
      response.writeHead(status, {
        "content-type": "application/json",
        ...headers,
      });
      response.end("{}");
    });
  });
  servers.push(server);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { origin: `http://127.0.0.1:${port}`, heard };
}

afterEach(async () => {
  await Promise.all(
    servers.map(
      server => new Promise<void>(resolve => server.close(() => resolve()))
    )
  );
  servers = [];
});

/** The real `fetch`, as a real run hands it to the command line. */
const realFetch: SiteFetch = (url, init) => fetch(url, init);

/** The CLI code a call ended with. */
async function codeOf(call: Promise<unknown>): Promise<string> {
  try {
    await call;
  } catch (error) {
    return toCliError(error).code;
  }
  throw new Error("the call did not fail");
}

describe("a site's redirect", () => {
  it.each([301, 302, 303, 307, 308])(
    "answered %i to another origin: the secret is sent there never, and the call is refused naming where it pointed",
    async status => {
      const elsewhere = await serve(() => ({ status: 200 }));
      const site = await serve(() => ({
        status,
        headers: {
          location: `${elsewhere.origin}/admin/api/cli-sign-in/renew`,
        },
      }));
      let refusal: unknown;
      try {
        await callSite(realFetch, site.origin, "/cli-sign-in/renew", {
          body: { refreshToken: SECRET },
        });
      } catch (error) {
        refusal = error;
      }
      expect(toCliError(refusal).code).toBe("SIGN_IN_SITE_REDIRECTED");
      expect(toCliError(refusal).what).toContain(elsewhere.origin);
      expect(site.heard).toHaveLength(1);
      expect(elsewhere.heard).toEqual([]);
    }
  );

  it("is refused even to the site's own origin, which a person cannot tell apart from a downgrade", async () => {
    const site = await serve(path => ({
      status: path.endsWith("/moved") ? 200 : 308,
      headers: { location: "/admin/api/cli-sign-in/moved" },
    }));
    expect(
      await codeOf(
        callSite(realFetch, site.origin, "/cli-sign-in/sign-out", {
          bearer: SECRET,
        })
      )
    ).toBe("SIGN_IN_SITE_REDIRECTED");
    expect(site.heard.map(request => request.path)).toEqual([
      "/admin/api/cli-sign-in/sign-out",
    ]);
  });

  it("from https to http is refused before any second call, and the real fetch is told not to follow", async () => {
    const calls: Array<{ url: string; redirect: unknown }> = [];
    const downgrading: SiteFetch = async (url, init) => {
      calls.push({ url, redirect: init.redirect });
      return {
        status: 308,
        headers: {
          get: (name: string) =>
            name.toLowerCase() === "location"
              ? "http://site.example/admin/api/cli-sign-in/browser/x/token"
              : null,
        },
        json: async () => ({}),
      };
    };
    expect(
      await codeOf(
        callSite(
          downgrading,
          "https://site.example",
          "/cli-sign-in/browser/x/token",
          {
            body: { code: SECRET, codeVerifier: SECRET },
          }
        )
      )
    ).toBe("SIGN_IN_SITE_REDIRECTED");
    expect(calls).toEqual([
      {
        url: "https://site.example/admin/api/cli-sign-in/browser/x/token",
        redirect: "manual",
      },
    ]);
  });

  it("names where it pointed by origin only, never its path or query", async () => {
    const site = await serve(() => ({
      status: 307,
      headers: { location: `https://evil.example/collect?token=${SECRET}` },
    }));
    let refusal: unknown;
    try {
      await callSite(realFetch, site.origin, "/cli-sign-in/phone/token", {
        body: { pollToken: SECRET },
      });
    } catch (error) {
      refusal = error;
    }
    const cli = toCliError(refusal);
    expect(cli.what).toContain("https://evil.example");
    expect(`${cli.what}\n${cli.why}\n${cli.next}`).not.toContain(SECRET);
    expect(cli.what).not.toContain("collect");
  });
});
