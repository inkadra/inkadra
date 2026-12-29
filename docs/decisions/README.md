# Decisions

Short records of choices that are not obvious from the code. One file per decision, numbered
in order. An accepted decision is never rewritten: a later one supersedes it.
Seven numbers were given twice (0025, 0054, 0069, 0071, 0077, 0104, 0124) and are kept, since
code and other records cite them: cite a decision by number and slug (`0069-in-app-feedback`)
wherever the number alone is ambiguous. A new decision takes the next free number;
`scripts/decisions.test.mjs` fails on a further duplicate.

| #                                                    | Decision                                                                               |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------- |
| [0001](0001-monorepo.md)                             | One repository, pnpm workspaces and Turborepo                                          |
| [0002](0002-one-image-several-roles.md)              | One Docker image with several roles                                                    |
| [0003](0003-api-contract.md)                         | API contract: Zod first, OpenAPI generated, `/api/v1`                                  |
| [0004](0004-data-split.md)                           | Board content in Yjs, everything else in Postgres                                      |
| [0005](0005-authentication.md)                       | Better Auth, first account is administrator                                            |
| [0006](0006-design-tokens.md)                        | Design tokens, Inter, dark first                                                       |
| [0007](0007-licence.md)                              | AGPL-3.0 and allowed dependency licences                                               |
| [0008](0008-licences-per-component.md)               | Licence per component (AGPL, MPL-2.0) and DCO                                          |
| [0009](0009-files-and-media.md)                      | Files: tus uploads, immutable storage, worker thumbnails                               |
| [0010](0010-images-and-releases.md)                  | How images are built, checked and released                                             |
| [0011](0011-collaboration-and-access.md)             | Roles per board, invitations, app tokens, presence (file access superseded by 0148)    |
| [0012](0012-storyboards-and-search.md)               | Shot lists in the board document, a search index                                       |
| [0013](0013-review-and-sharing.md)                   | Comments, approvals, guest links and versions                                          |
| [0014](0014-server-side-board-edits.md)              | Clips: cards the server adds where the board is live                                   |
| [0015](0015-installable-web-app.md)                  | Installable web app with a hand-written service worker                                 |
| [0016](0016-error-reasons-in-details.md)             | Error reasons go in `details`, not in new codes                                        |
| [0017](0017-conservative-error-outcomes.md)          | Missing error reasons leave mutation outcomes unknown; supersedes 0016 retry semantics |
| [0018](0018-cookie-only-auth-responses.md)           | Keep session tokens out of browser-readable auth responses                             |
| [0019](0019-invitation-links-up-to-editor.md)        | Invitation links give at most the editor role; amends 0011                             |
| [0020](0020-file-captions.md)                        | Keep captions on file cards                                                            |
| [0021](0021-templates-on-existing-boards.md)         | Templates on existing boards (removed by 0067); Storyboard creates a real board        |
| [0022](0022-shooting-schedule.md)                    | Shooting schedules in Postgres, storyboard references by id                            |
| [0023](0023-home-overview.md)                        | Home overview from two read-only lists                                                 |
| [0024](0024-project-setup-and-personal-pins.md)      | Project setup and personal pins                                                        |
| [0025](0025-classification-catalogs.md)              | Instance classification catalogs                                                       |
| [0025](0025-instance-administration.md)              | Instance settings and member administration                                            |
| [0026](0026-snapshot-trash.md)                       | Restore individual elements from saved versions                                        |
| [0027](0027-project-identity-palette.md)             | Extend project identity without changing existing defaults                             |
| [0028](0028-authentication-hardening.md)             | Authentication hardening: limits in Valkey, second factor everywhere, browser policies |
| [0029](0029-settings-window.md)                      | Settings open as a window over the current page                                        |
| [0030](0030-authentication-follow-ups.md)            | Authentication follow-ups without contract changes                                     |
| [0031](0031-host-cookies-and-admin-enrollment.md)    | Host cookies and administrator enrollment                                              |
| [0032](0032-public-instance-metadata.md)             | Public instance metadata and administrator policy storage                              |
| [0033](0033-canvas-and-tool-colours.md)              | Canvas types keep the content colours, tools get their own, one Canvas menu            |
| [0034](0034-share-link-password-contract.md)         | Align share-link password contracts with the ten-character server minimum              |
| [0035](0035-request-origins-and-canonical-links.md)  | Request origins for browser traffic, canonical URLs for external links                 |
| [0036](0036-personal-clip-history.md)                | Personal clip destination history shared across browsers                               |
| [0037](0037-export-import-and-backups.md)            | Project archives in an open format, logical instance backups without pg_dump           |
| [0038](0038-pdf-and-image-export.md)                 | PDF and image export built in the browser                                              |
| [0039](0039-project-export-settings.md)              | PDF and image export settings stored per project                                       |
| [0040](0040-screenplay-import.md)                    | Screenplay import from Fountain and Final Draft, read in the browser                   |
| [0041](0041-expiring-access-and-project-creation.md) | Expiring access for people with an account; who can create projects                    |
| [0042](0042-video-frame-grab.md)                     | Video stills and their source                                                          |
| [0043](0043-arrow-labels-and-styles.md)              | Arrow labels and styles: straight or curved, line, ends                                |
| [0044](0044-character-and-location-cards.md)         | Character and location cards for the story bible                                       |
| [0045](0045-image-crop-and-rotation.md)              | Non-destructive image crop and rotation                                                |
| [0046](0046-animatic-sound-track.md)                 | Animatic timeline and sound track, played by guests                                    |
| [0047](0047-remove-animatic-and-sequence-modes.md)   | Animatic and Sequence modes removed; their data is kept                                |
| [0048](0048-media-worker-previews.md)                | Media worker previews: playable video copies, camera RAW and PDF pages                 |
| [0049](0049-floating-desktop-shell.md)               | Desktop shell: floating panels over a full-bleed board                                 |
| [0050](0050-link-card-video-playback.md)             | Link cards: inline video playback, Vimeo and Instagram                                 |
| [0051](0051-audio-cards.md)                          | Audio cards: waveform, AAC copies and voice notes                                      |
| [0052](0052-table-cards.md)                          | Table cards: plain-text cells in Yjs, pasted from spreadsheets                         |
| [0053](0053-maps.md)                                 | Map cards and GPX routes: static pictures made once by the server, explored on request |
| [0054](0054-design-previews.md)                      | Design source files: bounded embedded previews and shared cards                        |
| [0054](0054-todo-assignments.md)                     | To-do assignments and due dates                                                        |
| [0055](0055-personal-preferences.md)                 | Personal preferences that follow the person: one JSON record per account               |
| [0056](0056-personal-project-groups.md)              | Personal project groups: organisation only, per person, never access                   |
| [0057](0057-project-theme.md)                        | Project theme: accent, bundled heading fonts and logo (partly superseded by 0088)      |
| [0058](0058-needed-items-by-shooting-day.md)         | Needed items: typed to-do lists linked to scenes, rolled up by shooting day            |
| [0059](0059-model-font-previews.md)                  | Bounded model and font metadata, scoped browser font specimens                         |
| [0060](0060-release-news.md)                         | Opt-in release news and SMTP delivery claims                                           |
| [0061](0061-calendar-feed.md)                        | Private calendar subscriptions: revocable bearer URL, bounded read-only ICS            |
| [0062](0062-set-plans.md)                            | Set plans: frame strokes and shapes plus set icons on a card of their own              |
| [0064](0064-pdf-screenplay-import.md)                | PDF screenplays read in a disposable browser worker, with bounded size, pages and time |
| [0065](0065-office-previews.md)                      | Optional Office previews: sandboxed LibreOffice worker, bounded spreadsheet grids      |
| [0066](0066-password-change-keeps-the-session.md)    | A password change closes the other sessions and keeps the one that made it             |
| [0067](0067-remove-project-and-board-templates.md)   | Remove project and board templates; keep empty creation and film views                 |
| [0068](0068-contextual-appearance.md)                | Contextual card appearance stored in the document, with a read-only guard              |
| [0069](0069-in-app-feedback.md)                      | In-app reports: to the developers by default, through a private GitHub relay           |
| [0069](0069-richer-character-sheet.md)               | Richer character sheet, with scenes worked out from the frames                         |
| [0070](0070-frame-editing-and-capture.md)            | Frames: pictures moved in, full-screen Draw, stills from the original video            |
| [0071](0071-simpler-set-plan.md)                     | A simpler set plan: two bars, proportional icons, routes                               |
| [0071](0071-storyboard-catalogs.md)                  | Shot size, angle and movement as instance catalogs                                     |
| [0072](0072-social-image-formats.md)                 | Pictures in social formats, with bars in the board background colour                   |
| [0073](0073-more-languages-english-fallback.md)      | Four more languages, English as the fallback, catalogues loaded on demand              |
| [0074](0074-phone-notes-and-guest-review.md)         | Phone notes and the guest review                                                       |
| [0075](0075-cast-links-and-presence.md)              | Optional cast links and presence per day, answered only for oneself                    |
| [0076](0076-section-background.md)                   | A background on section headings                                                       |
| [0077](0077-moodboard-groups.md)                     | Named groups on the moodboard                                                          |
| [0077](0077-removed-assignees-are-corrected.md)      | A stale assignee is corrected, not refused                                             |
| [0078](0078-tutorials.md)                            | Animated tutorials, offered once and kept in step with the interface                   |
| [0079](0079-server-page.md)                          | A Server page for administrators, without a monitoring stack                           |
| [0080](0080-update-check.md)                         | The server checks GitHub for new releases                                              |
| [0081](0081-storage-limits.md)                       | Storage limits per instance and per person                                             |
| [0082](0082-script-revisions.md)                     | Update a storyboard from a revised screenplay; omitted scenes stay in place            |
| [0083](0083-scene-sheets.md)                         | Scene sheets by department, made of what the board already holds                       |
| [0084](0084-public-demo.md)                          | A public demo, closed by default                                                       |
| [0085](0085-two-demo-projects.md)                    | Two sample projects in the demo, the film and a photo shoot                            |
| [0086](0086-guest-decisions-in-archives.md)          | Guest decisions and proofing travel with the archive, on revoked links                 |
| [0087](0087-no-export-presets.md)                    | No audience presets and no kickoff summary in the PDF export                           |
| [0088](0088-theme-in-export-dialog.md)               | Heading style in the export dialog; the accent is always the project's colour          |
| [0089](0089-schedule-calendar.md)                    | Schedule as a calendar: blocks queue up, saved on its own, sun worked out on device    |
| [0090](0090-call-sheet-at-a-glance.md)               | Call sheet at a glance: step 1 of Troupe, using existing board data                    |

| [0091](0091-troupe.md) | Private project crew, grouped departments and sheet paste |
| [0092](0092-day-calls.md) | Per-person calls of a shooting day, block notes and the crew on the call sheet |
| [0093](0093-reference-board.md) | A reference board grown through a real Yjs history, for performance work |
| [0094](0094-lighter-core-reads.md) | Strokes and table rows validated once per item; helpers read the BoardStore snapshot |
| [0095](0095-cast-roles-day-address-and-search.md) | A Cast row's role is its character, the day's address on the call sheet, search finds crew and day locations |
| [0096](0096-authenticated-client-compatibility.md) | The authenticated version endpoint lists API, document schema and stable capability names |
| [0097](0097-client-asset-identifiers.md) | `clientAssetId` in tus creation: the asset id is a UUIDv5 of it in the uploader's namespace; a deleted id is never made again |
| [0098](0098-idempotent-creations.md) | `Idempotency-Key` on board and comment creation; a retry reads the created resource as it is now |
| [0099](0099-invalid-token-reasons.md) | A REST 401 says why a recognised token stopped working; revoked hashes kept apart for 30 days |
| [0100](0100-incremental-board-index.md) | Only affected containers are indexed and sorted after a board edit |
| [0101](0101-strict-card-check.md) | A strict per-card check finds what a build does not understand; copies carry cards as stored |
| [0102](0102-min-writer-schema.md) | `minWriterSchema`: older clients write only when a test proves they lose nothing; the schema does not freeze at 1.0 |
| [0103](0103-idempotent-project-creations.md) | `Idempotency-Key` also on project, crew member and shooting day creation, with its own capability; links are checked only when something is created |
| [0104](0104-set-plan-v2.md) | Set plan v2: 163 glyphs, opaque fills and stacking by type, attachments, walls and openings, light fields, power per circuit, links to cards; schema 23 |
| [0104](0104-hand-checked-strokes.md) | Pen strokes are checked by a hand-written equivalent of their schema; Zod decides everything else |
| [0105](0105-hydration-scheduler-and-priority.md) | Hydration takes a scheduler, cards to read first and an opt-in progressive view of only those; `applyUpdate` stays one block |
| [0106](0106-validated-snapshots.md) | A snapshot of the validated view, bound to the build, the board and each card's Yjs items, lets an open skip unchanged cards |
| [0107](0107-weight-700-for-user-bold.md) | Inter 700 only for bold the user writes; the interface stops at 600 (amends 0006) |
| [0108](0108-shell-sizes-from-tokens.md) | The shell reads its sizes (236 / 42 / 42 / 12) from `tokens.layout` (amends 0006) |
| [0109](0109-board-restore-marker.md) | A restore that changes the board increments `meta.restores` in the same transaction, so offline clients can tell before they send |
| [0110](0110-set-plan-walls-and-starting.md) | Set plan: walls and openings tools, start dialog with ready rooms and set reuse, background picture placed by hand |
| [0111](0111-set-plan-links-and-outputs.md) | Set plan links resolved where the plan is drawn, never written; a deleted card leaves its text; sun for exteriors; setups in the shot list and schedule; export dialog, PDF sheet, read-only view, card counts, power on the call sheet |
| [0112](0112-board-restore-history.md) | The last 50 restores of a board are kept with who, the count and the version's name as it was; editors read them, others only counts and times |
| [0113](0113-token-proof.md) | `token-proof`: a key bound to an app token lets the server prove it issued the token, over a fresh nonce, before a client on an unconfirmed network sends it |
| [0114](0114-set-plan-item-lock-and-project-kit.md) | Set plan: `locked` on each plan item (schema 24), the project kit read across the boards the caller can read, Grip and crew as a group of Elements |
| [0115](0115-set-plan-setup-grouping-and-natural-sources.md) | One grouping of shots for the shot list and the schedule (by setup too) in the account's preferences; the sun and other natural sources are in the legend, never in the kit or the power; the sheet prints the background, grey when grey |
| [0116](0116-shared-client-logic-in-mpl-packages.md) | Product logic shared by clients (call sheet, moodboard groups, comment parts, card estimates and measures) lives once in an MPL package; a client never copies it from an AGPL app |
| [0117](0117-set-plan-setups-share-circuits.md) | Set plan: setups share the base's circuits, voltage and title; the first setup is renamed like the others; "All setups" counts distinct items |
| [0118](0118-set-plan-drawing-surface.md) | Set plan: coordinates reach beyond the 3:2 extent (schema 25), outputs frame what is drawn, the editor and view pan and zoom a surface without edges; a click picks a light before its modifiers, a click again what lies under |
| [0119](0119-set-plan-final-parity.md) | Set plan, schema 26: 100 % is the plan fitted; a room with a scale shows its size everywhere; a phone fits the room; the sun's date offers the shooting days; the editor's personal choices live in the account |
| [0120](0120-board-writers.md) | The server maps each Yjs client id of a board to the account that first wrote under it, for 30 days; viewers look up who also changed a field (`board-writers`); a shared id names nobody |
| [0121](0121-board-types.md) | A board shows the views of its type (Board, Moodboard, Storyboard, Production); several storyboards and one Production board per project; personal modules a person can turn off; a shorter toolbar and a Canvas menu of board types |
| [0122](0122-set-plan-sheet-from-the-server.md) | The server renders the set plan sheet as a PDF with the same MPL packages as the web: one route for members (team or client copy, "Day N" only for the team) and one for guests; ETag, 2 renders at once, 10 a minute (`plan-sheet-pdf`) |
| [0123](0123-production-board.md) | One Production board per project holds the schedule and the Troupe; days move to it and point at frames of any storyboard by board and frame id, with a label for when it cannot be read; archives format 2; six pull requests |
| [0124](0124-home-inbox-projects.md) | Home, Inbox and Projects share one top bar (New project, feedback, bell), one row for tasks and notifications and one card for boards and projects; New board leaves the Home |
| [0124](0124-settings-redesign.md) | Settings redesign: three groups, sixteen pages, one visual grammar |
| [0125](0125-cancel-a-transfer.md) | `POST /transfers/{id}/cancel` cancels a queued or running export or import and never removes a finished one: 409 `conflict` with the transfer as it is; the web keeps `DELETE` (`transfer-cancel`) |
| [0126](0126-delete-unused-classification-values.md) | A classification value added on the instance and used nowhere can be deleted (`classification-delete`); uses come from the project table and the search index, a removal locks out new uses, and a late use brings the value back archived |
| [0127](0127-idempotent-import.md) | `Idempotency-Key` on `POST /projects/import`: a retry answers 202 with the first import's transfer as it is now (404 once removed, 409 on another Content-Length), `GET /transfers/import-requests/{key}` finds it without resending the archive; seven days (`idempotent-import`) |
| [0128](0128-video-renditions.md) | Playable video copies: quality presets (Bilanciata by default), an H.264 ladder of fragmented MP4 files played over byte-range HLS, HDR tone mapping, output checks; `Asset.playback` (`video-renditions`), rungs encoded live while watched (`video-live`), a Video settings page, guests stream the copies |

A few numbers are shared by two decisions (0025, 0054, 0069, 0071, 0104): they were accepted in parallel,
and accepted records are not renumbered.

| [0129](0129-container-gpu-use.md) | GPU use from container DRM fdinfo inside the CPU chart; absent without driver counters |
| [0130](0130-board-limits-and-shared-budgets.md) | Configurable board caps with deletion recovery; shared Valkey product budgets with in-memory fallback |
| [0131](0131-compose-env-file.md) | `compose.yaml` reads `.env` with `env_file`; the server reads empty variables as unset |
| [0132](0132-demo-troupe-fixture.md) | The demo's Troupe and day calls come from a file next to each sample archive; crew routes open in a sandbox, capped |
| [0133](0133-video-player.md) | Inkadra's own video player replaces the browser's controls on cards, in the viewer and for guests; the card gets the Quality menu |
| [0134](0134-scoped-locks-and-per-member-project-order.md) | One advisory lock per invariant in a fixed order instead of the instance lock 10892; project order per member |
| [0135](0135-tours-start-on-their-screen.md) | A tour started from Settings opens its screen (page, board view, Inbox) first; what is missing is said in one line, with Create |
| [0136](0136-todo-list-kinds-catalog.md) | Kinds of to-do lists are a classification catalog: defaults translated until renamed, added kinds by UUID (schema 28) |
| [0137](0137-clipper-token-scope.md) | Tokens issued to the Clipper (and those issued before) get the `clip` scope: only the routes the Clipper calls, every other route 403 `forbidden` by default; its lists leave out the Production board and archived projects, which `POST /clip` refuses; Android and personal tokens unchanged |
| [0138](0138-collab-fencing-epoch.md) | Every collab process takes a new epoch in PostgreSQL at start, under its lease; board writes lock it and are refused unless it is theirs, which stops the old process; the serving one merges what it kept on disk |
| [0139](0139-collaborative-update-checks.md) | Collaborative updates of a shape no Yjs client writes, or under the server's own client id, are refused before they reach the board; editors are otherwise trusted with the board's content |
| [0140](0140-scenes-live-in-storyboards.md) | Scenes live in storyboards: no loose scene on an ordinary board; "New scene in the storyboard…"; loose scenes move (never copy) from a one-time notice, with their frames, plans and lists; what the server keeps by card (comments, reviews, days) keeps the scene where it is; extends 0121 |
| [0141](0141-scene-data-follows-moved-scenes.md) | What the server keeps by card (comments, reactions, reviews, picks, notifications, shooting-day blocks) moves with scenes into a storyboard through `POST /boards/{id}/element-data/move` (capability `element-data-move`), and back on Undo; extends 0140 |
| [0142](0142-conditional-card-restore.md) | A client asks the collaboration server, on the board's connection, to put cards back under their own ids only if none is on the board (`restoreCards`, capability `conditional-restore`): checked and written with no await between, after the connection's earlier updates, answered to that connection alone |
| [0143](0143-authorization-response-issuer.md) | The `/authorize` answers (code and refusal) carry `iss` (RFC 9207), the origin of the address the browser authorized on, under capability `authorization-response-iss`; clients refuse an `iss` other than the origin they opened |
| [0144](0144-crew-replace-character-in-one-step.md) | `POST /projects/{id}/crew/{memberId}/replace-character` saves an edit that links the character card another crew row plays and unlinks it there, in one transaction, both revisions checked, idempotent once done (capability `crew-replace-character`); extends 0091 |
| [0145](0145-crew-link-follows-moved-character.md) | The data move of a card (0141) also turns the crew row that plays a moved character card to the other board, its revision raised; a row already playing it there refuses the move (409); a new link to a card whose data left is refused (capability `element-data-move-crew`); extends 0141 and 0091 |
| [0146](0146-gifs-in-view-play-on-large-boards.md) | On a board of more than 60 cards, the moving pictures in view and at least 120 px wide on screen play, the largest and most central first, 8 at most; hovered and selected ones play anyway; reduced motion keeps posters |
| [0147](0147-frame-marks-as-ymaps.md) | Each mark of a frame drawing is a Y.Map in the frame's `strokes` and `shapes` arrays (schema 29, minimum writer 29): a move sets its fields in place and composes with an erase; the server converts older plain marks once, in place |
| [0148](0148-file-access-by-board.md) | The role on a file is the best one on the live boards of its project that show it (`board_asset`, rebuilt with the search index), else on the board it was uploaded to until a board shows it, else the lower of project and trash-board roles, else the project role; covers and the logo need the download right; a project export needs it on every board; supersedes the file line of 0011, amends 0037 |
| [0149](0149-age-encrypted-bucket-backups.md) | Backup copies in a bucket are encrypted with age to `BACKUP_AGE_RECIPIENT` as `….zip.age`, streamed with typage; the archive on disk stays plain; without a key copies stay plain with a warning at start; `backup restore` decrypts with `BACKUP_AGE_IDENTITY_FILE` |
| [0150](0150-files-approved-by-who-placed-them.md) | A file newly shown by a board document is recorded for that board (`board_asset`) only once someone who may download it placed it there (approved by the collaboration server for whoever wrote the write, or by the server for whoever asked a clip or restore), was uploaded to it, or was already shown; nothing is refused; amends 0148 |
| [0151](0151-backup-copies-left-in-a-bucket.md) | The last copy of a backup in a bucket stays past its retention until a newer one is uploaded to the same destination (host, bucket, prefix); older ones are removed only from the bucket they went to (recorded in `instance_setting` `backup-copy:<id>`) or where they are found; one that should have gone and did not is shown (`failure` `copy_not_removed` on a `ready` backup) and tried again; amends 0037 |
| [0152](0152-what-ci-skips.md) | What CI skips, and how the skip is checked |
| [0153](0153-recover-lost-scenes.md) | Scenes that an update from a script without numbers took off the board (before #1132) are listed and recovered on request, each with its number from the newest saved version that has it, else a new one; only `number` is written |
| [0154](0154-restore-deleted-boards.md) | Deleted boards are listed in the project's ⋯ menu and restored by its editors, with the sub-boards deleted together; under the root board when their container is gone |
| [0155](0155-precache-only-the-essentials.md) | The service worker precaches what the app and a board need, and keeps the rest from its first use |
| [0156](0156-project-expiry-ends-all-access.md) | When a project membership ends at its end date, all project board grants (trash included) and pending email invitations addressed to that person are removed with one project notification; amends 0041 |
| [0157](0157-collab-websocket-compression.md) | The collaboration WebSocket (`/collab`) negotiates stateless `permessage-deflate` (level 1, 1 KiB threshold, concurrency limit 10) with `maxPayload` enforced after decompression; clients that do not offer it stay uncompressed |
