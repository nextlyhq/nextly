/**
 * The site default's one "first header fills it" taken before any spec runs,
 * and the starter put back, so no spec's seed can change the default.
 *
 * The first header or footer someone publishes takes the starter's place in
 * the site default, once per site, for good. Dozens of specs seed a published
 * header or footer of their own, so whichever of them ran first in a run
 * replaced the starter every later spec reads, and which one that was changed
 * with the shard and the workers. Taken here, as the run starts, the fill is
 * spent on two throwaway components, the site's default header and footer go
 * back to the starter ones (through Settings' own save, `/site/parts`), and
 * the throwaways go: every spec then meets the starter as the site's default,
 * whatever ran before it. The spec of the fill itself runs on a site of its own, where
 * this is not done (`FIRST_FILL_SPECS` in the config).
 *
 * Made through the admin API as the signed-in dev user, as an author's
 * publish is: a write with no user fills nothing.
 *
 * @module support/claim-first-fill
 */
import { request, type APIRequestContext } from "@playwright/test";

const API = "/admin/api";
const PLUGIN = `${API}/plugins/@nextlyhq/plugin-page-builder`;
const COMPONENTS = `${API}/collections/components/entries`;
const SITE_PARTS = `${PLUGIN}/site/parts`;

/** One part of the site's default, as Settings reads it. */
type SitePart = { kind: "component"; id: string } | { kind: "none" } | null;

/** The site's default header and footer, as Settings reads them. */
interface SiteParts {
  item?: { header: SitePart; footer: SitePart };
  header?: SitePart;
  footer?: SitePart;
}

/** The site's default parts that name a component, `{ part: componentId }`. */
async function defaultAreas(
  api: APIRequestContext
): Promise<Record<string, string>> {
  const answer = await api.get(SITE_PARTS);
  if (!answer.ok()) {
    throw new Error(
      `[e2e] reading the site default: ${answer.status()} ${await answer.text()}`
    );
  }
  const body = (await answer.json()) as SiteParts;
  const read = body.item ?? body;
  const areas: Record<string, string> = {};
  for (const part of ["header", "footer"] as const) {
    const chosen = read[part];
    if (chosen?.kind === "component") areas[part] = chosen.id;
  }
  return areas;
}

/** Whether two sets of areas name the same component in each area. */
function sameAreas(
  a: Record<string, string> | undefined,
  b: Record<string, string>
): boolean {
  if (a === undefined) return false;
  const keys = Object.keys(b);
  return (
    Object.keys(a).length === keys.length &&
    keys.every(key => a[key] === b[key])
  );
}

/** Fails naming `what`, the status and the body, unless `response` is ok. */
async function ok(
  response: { ok(): boolean; status(): number; text(): Promise<string> },
  what: string
): Promise<void> {
  if (!response.ok()) {
    throw new Error(
      `[e2e] ${what}: ${response.status()} ${await response.text()}`
    );
  }
}

/** A published throwaway for `area`, which a first publish makes the default. */
async function publishThrowaway(
  api: APIRequestContext,
  area: string
): Promise<string> {
  const title = `E2E first fill ${area} ${Date.now().toString(36)}`;
  const created = await api.post(COMPONENTS, {
    data: {
      title,
      slug: title.toLowerCase().replace(/\s+/g, "-"),
      area,
      status: "published",
      content: { formatVersion: 1, kind: "component", nodes: [] },
    },
  });
  await ok(created, `publishing a throwaway ${area}`);
  return ((await created.json()) as { item: { id: string } }).item.id;
}

/**
 * Delete a component nothing places, through the component delete route, the
 * one way a component is deleted: started, then carried on a step at a time
 * until it says done, within a bound no real delete of an unplaced
 * component comes near.
 */
async function deleteComponent(
  api: APIRequestContext,
  id: string,
  headers: Record<string, string>
): Promise<void> {
  let status = "";
  for (let step = 0; step < 20 && status !== "done"; step += 1) {
    const answer = await api.post(`${PLUGIN}/components/${id}/delete`, {
      headers,
      data: {},
    });
    await ok(answer, `deleting the throwaway ${id}`);
    status = ((await answer.json()) as { item: { status: string } }).item
      .status;
    if (!["none", "preflight", "running", "done"].includes(status)) {
      throw new Error(`[e2e] deleting the throwaway ${id}: ${status}`);
    }
  }
  if (status !== "done") {
    throw new Error(`[e2e] the throwaway ${id} was not deleted: ${status}`);
  }
}

/**
 * Spend the site's first fill and put the starter back as the site's
 * default, as the module docblock says. Asked once, as the run starts.
 */
export async function claimFirstFill(
  baseURL: string,
  storageState: string
): Promise<void> {
  const api = await request.newContext({ baseURL, storageState });
  try {
    const seeded = await defaultAreas(api);
    // Every step is checked, and the first that fails stops the run: a run
    // left half-done would hand its specs a default nobody can predict.
    if (Object.keys(seeded).length === 0) {
      throw new Error(
        "[e2e] The site has no default header or footer to spend the first fill on."
      );
    }
    const thrown: Record<string, string> = {};
    for (const area of Object.keys(seeded)) {
      thrown[area] = await publishThrowaway(api, area);
    }
    // Spent: each default part now names its throwaway. A publish that
    // filled nothing leaves the fill to whichever spec publishes first.
    const filled = await defaultAreas(api);
    if (!sameAreas(filled, thrown)) {
      throw new Error(
        `[e2e] the first fill did not happen: the site's default is ${JSON.stringify(filled)}`
      );
    }
    const csrf = await api.get(`${API}/auth/csrf`);
    await ok(csrf, "reading the CSRF token");
    const { token } = (await csrf.json()) as { token: string };
    // A plugin route checks a cookie-authenticated write's origin, which a
    // browser sends and an API request does not: named as the site's own.
    const headers = { "x-csrf-token": token, origin: new URL(baseURL).origin };
    // The starter back as the site's default, through Settings' save.
    await ok(
      await api.put(SITE_PARTS, {
        headers,
        data: Object.fromEntries(
          Object.entries(seeded).map(([part, id]) => [
            part,
            { kind: "component", id },
          ])
        ),
      }),
      "putting the starter back as the site's default"
    );
    const after = await defaultAreas(api);
    if (!sameAreas(after, seeded)) {
      throw new Error(
        `[e2e] the site's default is ${JSON.stringify(after)}, not the starter ${JSON.stringify(seeded)}`
      );
    }
    // The notice the fills left for their publisher, taken, so no later
    // publish by this user is told about them.
    await ok(
      await api.post(`${PLUGIN}/default-layout/fill-notices`, {
        headers,
        data: {},
      }),
      "taking the fill's notice"
    );
    for (const id of Object.values(thrown)) {
      await deleteComponent(api, id, headers);
    }
  } finally {
    await api.dispose();
  }
}
