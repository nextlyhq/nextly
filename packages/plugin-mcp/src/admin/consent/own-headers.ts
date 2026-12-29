/**
 * Whether the consent page may offer "Allow", judged by the headers the page
 * itself is sent with.
 *
 * A page another site can show in a frame can be laid under something harmless
 * to click, so that a person allows an app without knowing it. Nextly sends
 * headers against that where a site uses `withNextly()`; a site that writes
 * its own may send others, or none. So the page asks for its own address again
 * and offers "Allow" only when the answer shuts every other site out.
 *
 * The headers are read as a browser reads them:
 *
 * 1. Where any enforced Content-Security-Policy has `frame-ancestors`, those
 *    alone decide, and X-Frame-Options is not looked at. A browser enforces
 *    all of them, so one that allows no other site is enough. One header may
 *    hold several policies, separated by commas.
 * 2. Where none has it, X-Frame-Options decides, and only `DENY` or
 *    `SAMEORIGIN` says anything every browser follows.
 *
 * `Content-Security-Policy-Report-Only` stops nothing, so it never counts.
 * What isn't understood counts as letting others in. `'self'` is enough: a
 * page of the same origin could act for the person without any frame.
 *
 * That the document shown is the one these headers came with is core's part:
 * it draws a page that forbids framing only in a document loaded at the page's
 * own address.
 *
 * @module admin/consent/own-headers
 */

/**
 * The sources of a policy's `frame-ancestors`, in lower case, or null where it
 * has none. Of a directive given twice a browser takes the first.
 */
function frameAncestorsOf(policy: string): string[] | null {
  for (const directive of policy.split(";")) {
    const [name, ...sources] = directive.trim().toLowerCase().split(/\s+/);
    if (name === "frame-ancestors") return sources;
  }
  return null;
}

/** Whether these sources let in no site but this one. */
function allowNoOther(sources: readonly string[]): boolean {
  if (sources.length === 1 && sources[0] === "'none'") return true;
  return sources.length > 0 && sources.every(source => source === "'self'");
}

/** Whether a page sent with `headers` can be framed by this site alone. */
export function shutsOtherSitesOut(headers: Headers): boolean {
  const ancestors = (headers.get("content-security-policy") ?? "")
    .split(",")
    .map(frameAncestorsOf)
    .filter(sources => sources !== null);
  if (ancestors.length > 0) return ancestors.some(allowNoOther);
  const option = headers.get("x-frame-options")?.trim().toUpperCase();
  return option === "DENY" || option === "SAMEORIGIN";
}

/**
 * Whether "Allow" may be drawn: the page isn't in a frame, and `answer`, what
 * its own address was answered with now, shuts other sites out. Null when the
 * request failed. An answer that came from another address says nothing about
 * this one.
 */
export function mayOfferAllow(
  answer: Pick<Response, "ok" | "redirected" | "headers"> | null,
  isFramed: boolean
): boolean {
  if (isFramed || answer === null) return false;
  return answer.ok && !answer.redirected && shutsOtherSitesOut(answer.headers);
}
