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
- **How a use is seen.** The page tells the worker which build files it has loaded, from the
  browser's resource timing. The first visit loads its language before any worker runs, and that
  counts too. The worker accepts only names in its own build's list.
- **Updates.** These files live in one cache shared by the versions. A new worker, while it installs,
  also downloads its own copy of each part found there, matched by the name without the
  fingerprint: the language and the parts in use are ready offline before the update is applied. One
  that cannot be downloaded does not stop the update. What the new build does not list is deleted
  when it takes over.
- **A part that is gone.** A tab from before an upgrade that opens a part it never used does not
  find it on the server: the page reloads once into the new version (#832), as it did for a tab
  whose cache another tab had replaced. The browser asks first while something is unsaved. Without
  a network nothing reloads: the part says it failed, and a page opens when the network is back.

## Consequences

The first visit downloads less than half of what it did. Someone who never exported a PDF, opened a
map or a PDF, or chose another language on a device cannot do it there without a network; they
could before. The first update to this version starts with no record of what was used: the page
reports it as soon as it reloads.

A new heavy, optional part of the app goes in `ON_DEMAND`, with a message for when it cannot load.
