/**
 * A package registry's address as the settings give it: whether it can be
 * asked, whether it holds a name or password of its own
 * (`https://name:password@host/`), and how it is shown, which is never with
 * them. Used by every command that asks a registry.
 *
 * @module cli/commands/registry-address
 */

/** `address` as an http or https address, or undefined where it is neither. */
export function registryUrl(address: string): URL | undefined {
  if (!URL.canParse(address)) return undefined;
  const url = new URL(address);
  return /^https?:$/.test(url.protocol) ? url : undefined;
}

/** Whether `url` holds a name or password of its own. */
export function holdsCredentials(url: URL): boolean {
  return url.username !== "" || url.password !== "";
}

/**
 * `address` as a message shows it, without the name and password it may
 * hold. One that can't be read as an address loses all that stands before
 * its last `@`, since where a password in it ends can't be told.
 */
export function shownRegistry(address: string): string {
  const url = registryUrl(address);
  if (url === undefined) {
    return address.replace(/^(https?:\/\/)?.*@/is, "$1");
  }
  if (!holdsCredentials(url)) return address;
  url.username = "";
  url.password = "";
  return url.href;
}

/**
 * Why the registry at `address` can't be asked, or undefined where it can.
 * Said here, since `fetch` refuses such an address with a message that
 * repeats it whole.
 */
export function registryAddressFault(address: string): string | undefined {
  const url = registryUrl(address);
  if (url === undefined) return "its address is not an http or https one";
  return holdsCredentials(url)
    ? "its address holds a name or password, which belong in the registry's own settings instead (`//host/:_authToken`, or `//host/:username` with `//host/:_password`)"
    : undefined;
}
