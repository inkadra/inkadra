# 0155 · The service worker precaches only the essentials

Accepted, 2026-12-26. Amends [0015](0015-installable-web-app.md) and the _Offline_ point of
[0073](0073-more-languages-english-fallback.md).

## Context

The worker of 0015 precached every script, style and woff2 font of the build. That had grown to
99 files, 2.7 MB compressed, downloaded on the first visit of anyone, a client opening one share
link on a phone included: five languages nobody there reads, the PDF engine, two copies of pdf.js,
the video and map players, the Greek and Cyrillic fonts.

## Decision

- **Precached**, when the worker installs: what the pages, the board and all its views load, the
  Latin font of the interface and the offline page. A page or a view that is missing would take the
  screen away, so none of them is left out.
- **Kept from the first use**: the interface languages other than English (which is in the main
  bundle), the PDF and image export, the PDF reader, the HLS video player, the map, the screenplay
  reader, and the other fonts. `ON_DEMAND` in `apps/web/pwa/plugin.ts` lists them. Each is loaded
  where a failure already has its own message or fallback. The build fails if a static import brings
  one back into a page.
- **How a use is seen.** The worker keeps each of these files as it passes, imports made inside a
  web worker included. A first visit starts before there is a worker: the page tells it which build
  files it loaded until then, from the browser's resource timing, and the worker takes that page
  over as soon as it is active. Only files in its own build's list are kept, so a try that failed
  leaves nothing and the next one is kept.
- **What is kept is the file.** Only a 200 of this origin, not redirected, whose `Content-Type` fits
  the name: a proxy or a sign-in portal that answers with a page is never stored under a
  fingerprinted name. An install that meets one fails whole, and the old version keeps working.
- **Updates.** These files live in one cache shared by the versions. A new worker, once its own
  files are in, also downloads its copy of each part found there, matched by the name without the
  fingerprint: the language and the parts in use are ready offline before the update is applied. One
  that cannot be downloaded does not stop the update. What the new build does not list is deleted
  when it takes over. The build fails if two parts share a name; the chunks of web workers are named
  `worker-…` for this.
- **A part that is gone.** A tab from before an upgrade that opens a part it never used does not
  find it on the server: the page reloads into the new version (#832), at most once a minute, and
  only if the server answers. It does not reload by itself while something is unsaved or a field
  holds typed text: the "new version" prompt offers the reload. Still missing after it, or without a
  network, the part says it did not load, in its place, with a button where there is room. A page
  asked for without a network opens when it is back, unless the person has gone elsewhere.

## Consequences

The first visit downloads less than half of what it did. Someone who never exported a PDF, opened a
map or a PDF, or chose another language on a device cannot do it there without a network; they
could before. The first update to this version starts with no record of what was used: the page
loads them again as it is used, and they are kept from there.

A new heavy, optional part of the app goes in `ON_DEMAND`, with a message for when it cannot load
(`PartError` and `partErrorKey` in `apps/web/src/lib`).
