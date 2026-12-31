/**
 * Media for the admin speed scripts: a library of real images uploaded the
 * way the admin uploads them, the pictures a screen downloads, and when the
 * library's first screen is fully drawn. Shared by the speed check
 * (`measure.mjs`) and Media's timing run (`media-timing.mjs`).
 *
 * @module admin-speed/media
 */
import fs from "node:fs";
import path from "node:path";

import { PLAYGROUND, sleep } from "./playground.mjs";

/**
 * "The first screen": the items the library shows before any scrolling at
 * 1440×900, in the grid or the list.
 */
export const FIRST_SCREEN = 12;
/** The folder the fixture puts some of its images in. */
export const FOLDER_NAME = "Speed check folder";
/**
 * What each image's file name starts with: in the root, or in the folder. A
 * run's own tag follows (`uploadMediaFixture`), so its cleanup can tell its
 * files from another run's in the same uploads folder.
 */
export const ROOT_PREFIX = "speed-root-";
export const FOLDER_PREFIX = "speed-folder-";
/** How many items the library lists on a page. */
const LIBRARY_PAGE = 24;

/**
 * Where the playground's local storage keeps uploads: `.nextly/uploads`, and
 * `public/uploads` on a playground whose files have not been moved there yet
 * (new uploads go on landing in it until they are).
 */
const UPLOAD_FOLDERS = [
  path.join(PLAYGROUND, ".nextly", "uploads"),
  path.join(PLAYGROUND, "public", "uploads"),
];

/**
 * Uploads `inFolder` images to a new folder, then `root` to the library's root,
 * through the admin's own endpoints from the signed-in `page`, so the server
 * makes every copy it makes for an upload (the thumbnails included). Each
 * file is named for its place, then `tag` (the run's own, as its port), then
 * its number: `speed-root-3103-001`.
 *
 * The images are drawn in the browser from a fixed seed, so every run uploads
 * the same pixels: photographs' worth of detail (a JPEG of each four, a PNG of
 * each fifth), wide, tall and square, 800 to 2400 px on the long edge.
 *
 * The newest page's worth (`LIBRARY_PAGE`) is uploaded more than a second
 * after the rest, and the newest first screen's worth (`FIRST_SCREEN`) more
 * than a second after that, so the library's first page and its first screen
 * are always the same images, whatever order the uploads within a group
 * finished in: stored times may keep whole seconds only, and items saved
 * within one second are listed in no fixed order.
 */
export function uploadMediaFixture(page, { root, inFolder, tag }) {
  return page.evaluate(
    async ({
      root,
      inFolder,
      folderName,
      rootPrefix,
      folderPrefix,
      groups,
    }) => {
      // A small seeded generator: the same numbers for the same seed.
      const random = seed => () => {
        seed = (seed + 0x6d2b79f5) | 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
      const draw = index => {
        const next = random(index + 1);
        const long = 800 + Math.floor(next() * 1600);
        const short = Math.round(long * 0.75);
        const [width, height] = [
          [long, short],
          [short, long],
          [long, long],
        ][index % 3];
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext("2d");
        const pixels = context.createImageData(width, height);
        // Patches of colour around the image's own, with a fine grain inside
        // each: detail an encoder cannot squeeze to nothing, as a photo's.
        const block = 24;
        const across = Math.ceil(width / block);
        const patches = Array.from(
          { length: across * Math.ceil(height / block) },
          () => [next() * 255, next() * 255, next() * 255]
        );
        const base = [next() * 255, next() * 255, next() * 255];
        for (let y = 0; y < height; y++) {
          for (let x = 0; x < width; x++) {
            const patch =
              patches[Math.floor(y / block) * across + Math.floor(x / block)];
            const grain = (((x * 7 + y * 13) ^ (x * y)) & 15) - 8;
            const at = (y * width + x) * 4;
            for (let c = 0; c < 3; c++)
              pixels.data[at + c] = (base[c] + patch[c]) / 2 + grain;
            pixels.data[at + 3] = 255;
          }
        }
        context.putImageData(pixels, 0, 0);
        const png = index % 5 === 4;
        return new Promise(resolve =>
          canvas.toBlob(
            blob => resolve({ blob, ext: png ? "png" : "jpg" }),
            png ? "image/png" : "image/jpeg",
            0.85
          )
        );
      };

      // A folder only when something goes in it: an empty one would add a
      // folder card above the root's images that the run never asked for.
      let folderId;
      if (inFolder > 0) {
        const folderAnswer = await fetch("/admin/api/media/folders", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: folderName }),
        });
        if (!folderAnswer.ok)
          throw new Error(
            `creating the folder answered ${folderAnswer.status}`
          );
        folderId = (await folderAnswer.json()).item.id;
      }

      // The folder's images first: the library's root lists every item,
      // newest first, so its first screen is then the root's own images, and
      // opening the folder visibly replaces them.
      const jobs = [
        ...Array.from({ length: inFolder }, (_, i) => ({
          index: root + i,
          name: `${folderPrefix}${String(i + 1).padStart(3, "0")}`,
          folderId,
        })),
        ...Array.from({ length: root }, (_, i) => ({
          index: i,
          name: `${rootPrefix}${String(i + 1).padStart(3, "0")}`,
        })),
      ];
      // Three at a time, as the library's upload tray sends them.
      let queue = [];
      const upload = async () => {
        for (let job = queue.shift(); job; job = queue.shift()) {
          const { blob, ext } = await draw(job.index);
          const form = new FormData();
          form.append("file", new File([blob], `${job.name}.${ext}`));
          if (job.folderId) form.append("folderId", job.folderId);
          const answer = await fetch("/admin/api/media", {
            method: "POST",
            body: form,
          });
          if (!answer.ok)
            throw new Error(`uploading ${job.name} answered ${answer.status}`);
        }
      };
      const send = async batch => {
        queue = [...batch];
        await Promise.all([upload(), upload(), upload()]);
      };
      // Oldest first; each newer group starts more than a second after the
      // one before it has finished.
      const cuts = groups.map(newest => Math.max(0, jobs.length - newest));
      let from = 0;
      for (const to of [...cuts, jobs.length]) {
        if (from > 0) await new Promise(resolve => setTimeout(resolve, 1100));
        await send(jobs.slice(from, to));
        from = to;
      }
      return { folderId, uploaded: jobs.length };
    },
    {
      root,
      inFolder,
      folderName: FOLDER_NAME,
      rootPrefix: `${ROOT_PREFIX}${tag}-`,
      folderPrefix: `${FOLDER_PREFIX}${tag}-`,
      groups: [LIBRARY_PAGE, FIRST_SCREEN],
    }
  );
}

/**
 * Whether Media shows `view` ("Grid view" or "List view") and its first
 * `count` items, each showing `contains` in its text, show their pictures at
 * full opacity: loaded, decoded, and nothing from the picture up to the
 * page's root still fading in. Grid tiles and list rows both carry
 * `data-row-id`. Run in the page on every frame, so it reads nothing from
 * this module's scope.
 *
 * The view is read from the toolbar, which draws the same choice as the
 * items in the same frame. The grid and the list download the same
 * pictures, and Media can draw the list for a frame before a stored grid
 * choice applies, so without it the other view could satisfy the wait.
 *
 * A picture counts once it has decoded: a loaded file is not yet pixels.
 * `decode()` is asked once per address, and the answer lands in a set the
 * next frame's check reads, so the screen is drawn at the first frame after
 * every picture decoded. The set lives as long as the document, as the
 * browser's decoded pictures do.
 */
export function firstScreenDrawn({ count, contains, view }) {
  if (!location.pathname.startsWith("/admin/media")) return false;
  const chosen = document.querySelector(
    `button[aria-pressed="true"][aria-label="${view}"]`
  );
  if (!chosen) return false;
  // Only items drawn: a layout for another width may hold the same items
  // hidden, with pictures that never load.
  const items = [...document.querySelectorAll("main [data-row-id]")]
    .filter(item => item.checkVisibility())
    .slice(0, count);
  if (items.length < count) return false;
  const decoded = (globalThis.__mediaDecodedPictures ??= {
    done: new Set(),
    asked: new Set(),
  });
  // Every item is looked at, none skipped after the first that is not
  // ready, so each picture's decode starts in the same frame.
  const ready = items.map(item => {
    if (!item.textContent?.includes(contains)) return false;
    const img = item.querySelector("img");
    if (!img || !img.complete || img.naturalWidth === 0) return false;
    const address = img.currentSrc || img.src;
    if (!decoded.done.has(address)) {
      if (!decoded.asked.has(address)) {
        decoded.asked.add(address);
        img.decode().then(
          () => decoded.done.add(address),
          // A picture that cannot decode is never drawn: the wait times
          // out on it. It may be asked again by a later element.
          () => decoded.asked.delete(address)
        );
      }
      return false;
    }
    let opacity = 1;
    for (let el = img; el; el = el.parentElement)
      opacity *= Number(getComputedStyle(el).opacity);
    return opacity === 1;
  });
  return ready.every(Boolean);
}

/**
 * Waits until Media shows `view` with its first screen of `contains` items
 * drawn (`firstScreenDrawn`).
 */
export async function mediaDrawn(page, contains, view) {
  await page.waitForFunction(
    firstScreenDrawn,
    { count: FIRST_SCREEN, contains, view },
    { timeout: 120_000, polling: "raf" }
  );
}

/** The rail's links, by the names the admin gives its places. */
export const railLink = (page, name) =>
  page.getByRole("navigation").first().getByRole("link", { name });
export const MEDIA_LINK = /^Media( Library)?$/;
export const DASHBOARD_LINK = /^Dashboard$/;

/**
 * Watches the pictures `page` asks the network for, through the browser's own
 * network log: what a picture cost is only seen there. A picture the browser
 * answered from its own cache (memory or disk, never asking the server) is
 * not counted; a revalidation the server answers 304 is, with no bytes, and
 * each redirect on the way to a picture is one more request. `bytes` is each
 * picture's body, decoded as the browser read it (pictures are sent as they
 * are stored, so no smaller on the wire).
 */
export async function watchPictures(page) {
  const cdp = await page.context().newCDPSession(page);
  let seen = new Map();
  let lastEvent = Date.now();
  const of = id => {
    const picture = seen.get(id);
    if (picture) lastEvent = Date.now();
    return picture;
  };
  cdp.on("Network.requestWillBeSent", event => {
    const { url } = event.request;
    // A redirect keeps its request's id: the same picture, one more request.
    // Its first address stays known too, since a picture's `currentSrc` may
    // name either end of the redirect.
    const redirected = event.redirectResponse && seen.get(event.requestId);
    if (redirected) {
      Object.assign(redirected, { url, hops: redirected.hops + 1 });
      lastEvent = Date.now();
      return;
    }
    if (event.type !== "Image" || !/^https?:/.test(url)) return;
    seen.set(event.requestId, {
      url,
      firstUrl: url,
      hops: 0,
      cached: false,
      bytes: 0,
      done: false,
    });
    lastEvent = Date.now();
  });
  cdp.on("Network.requestServedFromCache", event => {
    const picture = of(event.requestId);
    if (picture) picture.cached = true;
  });
  cdp.on("Network.responseReceived", event => {
    const picture = of(event.requestId);
    if (!picture) return;
    const { fromDiskCache, fromPrefetchCache, fromServiceWorker, status } =
      event.response;
    if (fromDiskCache || fromPrefetchCache || fromServiceWorker)
      picture.cached = true;
    // A 304 sends no body: what the browser then reads is its cached copy,
    // which the network log still reports as data received.
    if (status === 304) picture.notModified = true;
  });
  cdp.on("Network.dataReceived", event => {
    const picture = of(event.requestId);
    if (picture && !picture.notModified) picture.bytes += event.dataLength;
  });
  const finish = event => {
    const picture = of(event.requestId);
    if (picture) picture.done = true;
  };
  cdp.on("Network.loadingFinished", finish);
  cdp.on("Network.loadingFailed", finish);
  await cdp.send("Network.enable");
  /** The requests and bytes of the pictures fetched, of those at `urls` if given. */
  const cost = urls => {
    const fetched = [...seen.values()].filter(
      p =>
        !p.cached &&
        (!urls || urls.includes(p.url) || urls.includes(p.firstUrl))
    );
    return {
      requests: fetched.reduce((sum, p) => sum + 1 + p.hops, 0),
      bytes: fetched.reduce((sum, p) => sum + p.bytes, 0),
    };
  };
  return {
    /** Forgets everything seen so far: counting starts again here. */
    reset() {
      seen = new Map();
      lastEvent = Date.now();
    },
    /**
     * The pictures fetched since the last reset, once every one has arrived
     * and none has started or moved for half a second.
     */
    async settled() {
      const until = Date.now() + 60_000;
      while (
        [...seen.values()].some(p => !p.done) ||
        Date.now() - lastEvent < 500
      ) {
        if (Date.now() > until)
          throw new Error(
            `pictures of ${page.url()} kept loading for a minute`
          );
        await sleep(100);
      }
      return cost();
    },
    /** What the pictures at `urls` cost, of those fetched since the last reset. */
    costOf: urls => cost(urls),
  };
}

/**
 * The pictures the library's first `count` drawn items show, as the browser
 * chose them (`currentSrc`), so a picture picked from several sizes is the one
 * it fetched.
 */
export function firstScreenPictures(page, count = FIRST_SCREEN) {
  return page.evaluate(
    count =>
      [...document.querySelectorAll("main [data-row-id]")]
        .filter(item => item.checkVisibility())
        .slice(0, count)
        .map(item => item.querySelector("img")?.currentSrc)
        .filter(Boolean),
    count
  );
}

/** Every file and folder under the playground's uploads folders (or `dirs`). */
export function uploadedFiles(dirs = UPLOAD_FOLDERS) {
  return [dirs].flat().flatMap(dir => {
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
      const full = path.join(dir, entry.name);
      return entry.isDirectory() ? [full, ...uploadedFiles(full)] : [full];
    });
  });
}

/**
 * Removes the uploads of the fixture tagged `tag` made since `before` (a list
 * of `uploadedFiles()`): each new file named for one of its images, every copy
 * the server made of it included, then each new folder left empty. Nothing
 * that was there before, and nothing another run uploaded (its tag differs),
 * is touched. A file the run added that is not the fixture's (a seed's
 * upload) stays, so only new folders are read for being empty.
 */
export function removeUploadsSince(before, tag, dirs = UPLOAD_FOLDERS) {
  const kept = new Set(before);
  const added = uploadedFiles(dirs).filter(file => !kept.has(file));
  const fixtures = [ROOT_PREFIX, FOLDER_PREFIX].map(
    prefix => `${prefix}${tag}-`
  );
  for (const file of added)
    if (
      fs.statSync(file).isFile() &&
      fixtures.some(prefix => path.basename(file).includes(prefix))
    )
      fs.rmSync(file);
  // Deepest first, so a folder's own new folders go before it.
  for (const folder of added.sort((a, b) => b.length - a.length))
    if (
      fs.existsSync(folder) &&
      fs.statSync(folder).isDirectory() &&
      fs.readdirSync(folder).length === 0
    )
      fs.rmdirSync(folder);
}
