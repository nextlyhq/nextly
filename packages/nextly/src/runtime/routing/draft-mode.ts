/**
 * Whether the request in hand is in Next's draft mode.
 *
 * A public content route answers an ordinary visit from the cache, so it asks
 * its draft gate only on a draft-mode request, which a preview link turns on
 * and Next renders on demand without storing it. Reading this flag keeps a
 * render static; reading the gate's cookie would not. Core's content route and
 * the page builder's (`@nextlyhq/blocks-react/next`) both ask it here.
 *
 * @module runtime/routing/draft-mode
 */
import { getUnstableRethrow } from "../../actions/next-runtime";
import { loadNextModule, requireNextApi } from "../next-api";

type DraftMode = () => Promise<{ isEnabled: boolean }>;

/**
 * True on a draft-mode request; false on any other, and outside a request,
 * where there is no draft mode to read. Next's own signals (a postponed
 * prerender, a dynamic bail-out) are handed back to it rather than read as no.
 *
 * `next/headers` is loaded inside the call, through `loadNextModule`: it
 * resolves only within a request, so a static import would make loading this
 * module fail in every other context, the CLI among them; and an ESM import of
 * it fails under Node's loader where nextly is a server-external package
 * (`runtime/next-api.ts`). Where Next.js is not installed there is no request.
 */
export async function isDraftModeRequest(): Promise<boolean> {
  try {
    const headers = loadNextModule("next/headers");
    if (!headers) return false;
    const draftMode = requireNextApi<DraftMode>(
      headers,
      "next/headers",
      "draftMode"
    );
    return (await draftMode()).isEnabled;
  } catch (error) {
    getUnstableRethrow()(error);
    return false;
  }
}
