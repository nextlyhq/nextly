/**
 * Where a person decided an approval request, read from the request that
 * carried the decision: on a phone or in a browser, and the device as its
 * browser names itself. Recorded on the request and named on its Activity
 * rows; the admin describes the device from the user agent it keeps.
 *
 * @module api/approvals/decided-on
 * @experimental
 */
import { withoutControls } from "../../cli/commands/login-site";

/**
 * The most characters of a user agent kept as the device, by code point, so
 * a cut never splits a character in two.
 *
 * @experimental
 */
export const DEVICE_MOST_CHARACTERS = 200;

/**
 * `phone` when the browser says it runs on a phone, else `browser`.
 *
 * `Sec-CH-UA-Mobile: ?1` is the client hint for a phone, but only Chromium
 * browsers send it, and only over HTTPS (client hints go to secure origins
 * alone). Every other browser, and Chromium over plain HTTP, is read from
 * the `Mobi` token its user agent carries on a phone, the test browser
 * makers recommend for telling a phone apart.
 *
 * @experimental
 */
export function decidedVia(headers: Headers): "phone" | "browser" {
  if (headers.get("sec-ch-ua-mobile")?.trim() === "?1") return "phone";
  return (headers.get("user-agent") ?? "").includes("Mobi")
    ? "phone"
    : "browser";
}

/**
 * The device a decision was made on, from the request's user agent `agent`:
 * every control character a space (a line break or an escape kept out of
 * whatever shows it), cut to {@link DEVICE_MOST_CHARACTERS} characters. Null
 * when the request named none. Taken as text rather than headers so the cut
 * is held for any text, though a header's value today is single bytes.
 *
 * @experimental
 */
export function decidedDevice(agent: string | null): string | null {
  if (agent === null) return null;
  const device = Array.from(withoutControls(agent).trim())
    .slice(0, DEVICE_MOST_CHARACTERS)
    .join("")
    .trim();
  return device === "" ? null : device;
}
