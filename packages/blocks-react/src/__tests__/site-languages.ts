/**
 * The languages of the site a suite draws pages of, answered where Nextly
 * keeps them once it has started, so the helpers that ask for them run as
 * they are rather than through a stand-in.
 */
type Services = typeof import("nextly").container;

/**
 * Runs `draw` on a site with `codes`, the first its default, or with no languages. The suite hands
 * in where Nextly keeps its services: no file of this package beside its tests loads Nextly.
 */
export async function onSiteWith<T>(
  container: Services,
  codes: readonly string[],
  draw: () => Promise<T>
): Promise<T> {
  const kept = container.detach();
  const current = () =>
    codes.length === 0
      ? undefined
      : {
          locales: codes.map(code => ({ code, label: code })),
          defaultLocale: codes[0],
        };
  container.registerSingleton("languageRegistry", () => ({ current }));
  try {
    return await draw();
  } finally {
    container.clear();
    container.restore(kept);
  }
}

/**
 * Each way a route and the preview's grant may name the language drawn while
 * meaning the same one: the draft is shown, read in `read`.
 */
export const SAME_LANGUAGE = [
  {
    site: "a site with languages, by a route that names none",
    codes: ["en", "pt-BR"],
    routed: undefined,
    granted: "en",
    read: "en",
  },
  {
    site: "a site without languages",
    codes: [],
    routed: undefined,
    granted: undefined,
    read: undefined,
  },
  {
    site: "a site whose route is set to an older spelling",
    codes: ["en", "pt-BR"],
    routed: "pt_BR",
    granted: "pt-BR",
    read: "pt-BR",
  },
  {
    site: "a site whose default has changed, by a route that names none",
    codes: ["pt-BR", "en"],
    routed: undefined,
    granted: "pt-BR",
    read: "pt-BR",
  },
] as const;
