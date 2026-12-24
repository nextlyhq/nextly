/**
 * A browser's cookie jar, reduced to what decides which cookies a request
 * carries: each cookie's name, value and `Path`, and `Max-Age=0` removing
 * one. Shared by the tests that drive the real handlers and read the cookies
 * back as a browser would send them.
 */

interface StoredCookie {
  name: string;
  value: string;
  path: string;
}

/** A browser's cookie jar, reduced to name, value, `Path` and `Max-Age=0`. */
export class CookieJar {
  private cookies: StoredCookie[] = [];

  set(name: string, value: string, path: string): void {
    this.cookies = this.cookies.filter(
      c => !(c.name === name && c.path === path)
    );
    this.cookies.push({ name, value, path });
  }

  /** Apply a response's Set-Cookie headers; `Max-Age=0` removes the cookie. */
  apply(response: Response): void {
    for (const header of response.headers.getSetCookie()) {
      const [pair, ...attributes] = header.split(";").map(s => s.trim());
      const at = pair.indexOf("=");
      const name = pair.slice(0, at);
      const value = decodeURIComponent(pair.slice(at + 1));
      const attr = (key: string) =>
        attributes
          .find(a => a.toLowerCase().startsWith(`${key.toLowerCase()}=`))
          ?.split("=")[1];
      const path = attr("Path") ?? "/";
      if (attr("Max-Age") === "0") {
        this.cookies = this.cookies.filter(
          c => !(c.name === name && c.path === path)
        );
      } else {
        this.set(name, value, path);
      }
    }
  }

  /** The cookies a request to `url` carries: path-matched, longest first. */
  header(url: string): string {
    const requestPath = new URL(url).pathname;
    return this.cookies
      .filter(
        c =>
          requestPath === c.path ||
          requestPath.startsWith(c.path.endsWith("/") ? c.path : `${c.path}/`)
      )
      .sort((a, b) => b.path.length - a.path.length)
      .map(c => `${c.name}=${encodeURIComponent(c.value)}`)
      .join("; ");
  }

  named(name: string): StoredCookie[] {
    return this.cookies.filter(c => c.name === name);
  }
}
