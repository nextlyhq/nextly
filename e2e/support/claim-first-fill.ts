/**
 * The site default's one "first header fills it" taken before any spec runs,
 * and the starter put back, so no spec's seed can change the default.
 *
 * The first header or footer someone publishes takes the starter's place in
 * the site default, once per site, for good. Dozens of specs seed a published
 * header or footer of their own, so whichever of them ran first in a run
 * replaced the starter every later spec reads, and which one that was changed
 * with the shard and the workers. Taken here, as the run starts, the fill is
 * spent on two throwaway components, Main gets its starter back, and the
 * throwaways go: every spec then meets the starter in Main, whatever ran
 * before it. The spec of the fill itself runs on a site of its own, where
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
const LAYOUTS = `${API}/collections/layouts/entries`;

/** The site default as the builder's choices read answers it. */
interface Choices {
  items: { id: string; regions: { area: string; componentId: string }[] }[];
  meta: { defaultLayout: string | null };
}

/** The default set's id and its areas, `{ area: componentId }`. */
async function defaultAreas(
  api: APIRequestContext
): Promise<{ id: string; areas: Record<string, string> } | undefined> {
  const answer = await api.get(`${PLUGIN}/layouts/choices`);
  if (!answer.ok()) {
    throw new Error(
      `[e2e] reading the site default: ${answer.status()} ${await answer.text()}`
    );
  }
  const { items, meta } = (await answer.json()) as Choices;
  const set = items.find(item => item.id === meta.defaultLayout);
  if (set === undefined) return undefined;
  return {
    id: set.id,
    areas: Object.fromEntries(set.regions.map(r => [r.area, r.componentId])),
  };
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

/** A published throwaway for `area`, which a first publish fills Main with. */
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
 * Spend the site's first fill and put the starter back in Main, as the
 * module docblock says. Asked once, as the run starts.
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
    if (seeded === undefined || Object.keys(seeded.areas).length === 0) {
      throw new Error(
        "[e2e] The site has no default header & footer to spend the first fill on."
      );
    }
    const thrown: Record<string, string> = {};
    for (const area of Object.keys(seeded.areas)) {
      thrown[area] = await publishThrowaway(api, area);
    }
    // Spent: each area of Main now holds its throwaway. A publish that filled
    // nothing leaves the fill to whichever spec publishes first.
    const filled = await defaultAreas(api);
    if (!sameAreas(filled?.areas, thrown)) {
      throw new Error(
        `[e2e] the first fill did not happen: Main holds ${JSON.stringify(filled?.areas)}`
      );
    }
    // The starter back in Main, as the boot seeded it.
    await ok(
      await api.patch(`${LAYOUTS}/${seeded.id}`, {
        data: {
          areas: Object.entries(seeded.areas).map(([area, component]) => ({
            area,
            component,
          })),
          status: "published",
          _overwrite: true,
        },
      }),
      "putting the starter back in Main"
    );
    const after = await defaultAreas(api);
    if (!sameAreas(after?.areas, seeded.areas)) {
      throw new Error(
        `[e2e] Main holds ${JSON.stringify(after?.areas)}, not the starter ${JSON.stringify(seeded.areas)}`
      );
    }
    // The notice the fills left for their publisher, taken, so no later
    // publish by this user is told about them.
    const csrf = await api.get(`${API}/auth/csrf`);
    await ok(csrf, "reading the CSRF token");
    const { token } = (await csrf.json()) as { token: string };
    // A plugin route checks a cookie-authenticated write's origin, which a
    // browser sends and an API request does not: named as the site's own.
    const headers = { "x-csrf-token": token, origin: new URL(baseURL).origin };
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
