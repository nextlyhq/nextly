# Admin speed counts

How much a production start and the admin's main screens cost, counted on
SQLite, PostgreSQL and MySQL against the playground's production build, and
held to the numbers in `pins.json`. The `Admin speed` workflow runs it on a push
to `main` and nightly on `dev`, and on a pull request that touches the packages,
the playground or the templates when it carries the `ci:advisory-checks` label.

```sh
pnpm build                                        # the packages, first
pnpm --filter @nextlyhq/e2e test:admin-speed      # build the playground, count, compare
node e2e/admin-speed/measure.mjs --build --dialects sqlite --no-growth   # one dialect, quicker
node e2e/admin-speed/measure.mjs --dialects sqlite --no-growth   # again, on the same build
```

What it counts, for each dialect:

- **start** — the statements a production start sends, from the moment the
  admin page is first asked for until the database has been quiet for four
  seconds (the work a start leaves running included);
- for the sign-in screen, signing in, and the dashboard, a collection list and an
  entry's edit page, each in a fresh tab: the admin API **requests**, the
  **rounds** (the longest chain of requests each sent after an earlier one
  answered), and the **statements** sent while the screen loads;
- for Media, the same three counts, and its **pictures** (below). A picture
  is never an API request, even one the admin draws through its own media
  route (`/admin/api/media/file/...`): it is counted with the pictures.

Beside those counts it reports, for each screen and never against a pin, how
many milliseconds after the load began the startup request was sent
(`timings`, the middle of the five loads): the admin sends it as the browser
reads the page, so a later start is a slower screen even when no count moves.
`timings` also carries the most statements any of the five loads sent
(`mostStatements`). The pins hold the fewest, which a burst in one load does
not move, so the most is what shows one: requests arriving together each
reading what one read would have answered. `eachStatements` lists every
load's count, in order.

Each counted load starts once every read the server makes on a timer rather
than per request has its interval run out: the stored schema version and the
general settings row (each read at most once per two seconds), each cache
tag's expiry and the session's standing (at most once per five), and a
collection's registry row. The wait is read from those constants' own sources
(`TIMED_READS` in `measure.mjs`), so every load pays each of those reads once,
whatever the machine. Without it a load paid them only when the loads before
it had run slowly enough, and the same commit counted two statements more on a
slower machine. Reads kept for thirty seconds or more are not waited out: one
lands in one of the five loads at most, and the fewest leaves it out, as it
leaves out the first load's cold reads.

On PostgreSQL it also starts the server with every round trip held 100 ms, and
with 45 more collections, and pins how many statements each adds to the start
(`growth`). A start whose work is fixed adds none.

`preload.mjs` does the counting: loaded into the server with `node --import`,
it wraps the database drivers the adapters load, logs each statement, and holds
it for `NEXTLY_SPEED_DB_DELAY_MS` when asked.

`racy` in the pins names, screen by screen, the requests that screen is known
to send a varying number of times: two parts of it racing to ask for the same
thing, or a timer firing near the end of a load. On that screen their number
may move, and they may come and go between every load and only some; on every
other screen they are held like any request. Remove each one as its duplicate is
fixed.

## When it fails

- **Above its pin**: the change made the admin or the start more expensive.
  Find the new request or statements, or, when the cost is deliberate, raise the
  pin in the same pull request and say why.
- **Below its pin**: the change made it cheaper. Lower the pin with
  `--update-pins` (run on all three dialects) so the gain is kept.
- **Admin page first byte above its limit**: on the PostgreSQL start with every
  round trip delayed, the admin page answered more than a second after the
  server's first answer to a page that needs nothing (or more than ten seconds
  after it began listening; a start that holds the page takes about a hundred).
  The page is prebuilt and needs no database, so something made it wait: a
  `register()` that waits for Nextly to start, or the admin route doing work for
  each request again. With `--build`, the databases these start-only runs use
  are prepared before the build, as a deploy migrates and then builds: one
  seeded after the build has changed every page that reads it, and the
  playground's admin reads site code in its root layout, so its build copy
  would no longer stand and the page would be rendered while the start runs.
  Without `--build`, those databases are newer than the build that serves them.
- **Admin page sent different pages, or forbids keeping it**: two fetches of
  `/admin` with no session, once the start is quiet, must get the same bytes and
  headers a shared cache may keep. The admin route is no longer prebuilt.

Each screen is loaded five times, and its requests are pinned by kind (method
and path, with ids made generic), each kind counting the fewest times any of
the five loads sent it. Some requests are sent more often in some loads than
others, such as one sent twice when two parts of a screen race to ask for it;
the fewest drops those extra copies. A kind that some loads did not send at
all is listed as `occasional` and not counted; if every load starts sending
it, that is a new request, unless the screen lists it as `racy`. A request the admin always sends is in every load, so a new one
fails by its name and one more of a kind fails by its number. Statements and rounds
are likewise the fewest any load took, since an extra copy of a request sends
its own statements and one slow answer can add a round. A start's statements
and a screen's may move by 5% (`STATEMENT_SLACK`), and rounds by one.

It serves on port 3103, or `ADMIN_SPEED_PORT`, and refuses to start when that
port is already taken.

Each PostgreSQL and MySQL run creates and drops a database of its own on the
server `E2E_DB_SERVER_URL_POSTGRESQL` or `E2E_DB_SERVER_URL_MYSQL` names, or on
the local test containers by default.

## Media

Media is counted last, once the screens above are, since its images would
otherwise reach the dashboard's widgets. `media.mjs` uploads its fixture from
the signed-in browser through the admin's own endpoints, so the server makes
every copy it makes for any upload: 48 images, drawn in the browser from a
fixed seed, so every run uploads the same pixels. The 12 uploaded first go
in a folder; the library's root lists all 48, newest first, so it is more
than one page and its first screen is the 36 others'. The newest page's worth (24)
is uploaded more than a second after the rest, and the newest 12 more than a
second after that, so the first page and the first screen hold the same images
on every run, whatever order the uploads within a group finished in. The server is then
restarted, as a deploy restarts it. Uploads are kept in `.nextly/uploads`,
outside `public/`, so Nextly's own route serves every one of them, before a
restart and after. A playground whose files are still in `public/uploads`
(not yet moved by `nextly media move-uploads`) keeps writing there, and a
production server serves the files `public/` held when it started as static
files, with other cache headers: a library's pictures are mostly older than
its server, so they are counted as served after a restart. The fixture's
files, and only those, are removed from the playground's uploads folders
(`.nextly/uploads`, and `public/uploads` until moved) when the dialect's run
ends: each file's name carries the
run's port (`speed-root-3103-001`), so a timing run sharing the folder keeps
its own.

Three screens, each loaded in a fresh browser that holds only the session
and the stored choices, so nothing is cached:

- **mediaGrid** and **mediaList**: Media opened in the grid and in the list,
  each picked in the toolbar first, as a person picks it;
- **mediaFolder**: from the grid, a click on the folder, counted from the
  click.

Each load waits until the first screen (the first 12 items) is fully drawn:
every item's picture loaded, decoded and at full opacity, with nothing above
it in the page fading. It also confirms the toolbar shows the view it was meant to
open in, since the grid and the list download the same pictures and a lost
click would otherwise measure the other view unnoticed.

The pictures are read from the browser's own network log (`watchPictures`).
`pictures.firstScreenRequests` and `firstScreenBytes` are what the first
screen's own pictures cost: those its 12 items show, as the browser chose
them. `pictures.requests` and `bytes` are everything the load fetched before
any scrolling, the rest of the page included. A picture the browser answered
from its own cache is not counted; one the server answered `304` is, with no
bytes; each redirect on the way to a picture is one more request. The grid and the list then count, on the same tab, the pictures a
normal reload asks the server for (`reloadRequests`) and those a revisit
asks for: to the dashboard and back to Media through the rail
(`revisitRequests`). Picture requests are held exactly, as requests are;
bytes may move by 2% (`BYTES_SLACK`), as the server's resizing can round
differently on another processor.

## Media's times

`media-timing.mjs` measures the two times Media is held to, on a production
build of the playground with local SQLite, 1440×900 at a pixel density of 1,
300 images, the grid, the median of 5 runs:

- **revisit**: back to Media from the dashboard in the same tab, with its
  code, data and pictures in the browser (target 150 ms);
- **first click**: Media clicked from the dashboard in a new tab, with the
  network at 80 ms of latency and 10 Mbps down, and the pictures in the
  browser's cache from earlier visits (target 550 ms).

Each time runs from the click's own timestamp to the first frame in which
the first screen is fully drawn, read in the page as that frame starts, so
up to one frame (about 16 ms) before it is painted. A click that loads a new page instead of moving within the admin loses the
time, and fails the run rather than joining it. Its result names the commit the build was made from (marked `-dirty` when
the working tree differed), so a run on an earlier build never reports the
commit checked out now. The times are recorded on
the pull request that changes them, never judged: they move from machine to
machine, and what holds every pull request is the counts above.

```sh
pnpm build                                          # the packages, first
pnpm --filter @nextlyhq/e2e test:media-timing       # build into .next-media-timing, then time
node e2e/admin-speed/media-timing.mjs --runs 5 --json out.json   # again, on the same build
rm -rf apps/playground/.next-media-timing           # when done: the build is large
```

It serves on port 3105, or `MEDIA_TIMING_PORT`, and removes its database and
uploads when it ends.
