# 0158 · Viewfinder photos, camera packages and lens checks

Accepted, 2027-01-02. Amends [0009](0009-files-and-media.md) (location) and
[0121](0121-board-types.md) (modules).

## Context

The mobile viewfinder shows what a cinema lens would see and takes photos on a location. It comes
before the storyboard: its photos are what a storyboard is made from. The server has files
(0009, 0148), a set plan with four sensor widths (`PLAN_SENSORS`), and frames with `assetId`,
`aspect`, `lens` and `notes`. It has no cameras with recording modes, no lens kits, and no data
about a photo beyond the EXIF of its file.

## Decision

**Catalogue.** Cameras with their recording modes (name, width and height in mm) and lens series
are a static list in `packages/shared` (MPL), each entry with the address of the manufacturer's
document it comes from, so the app and the web read the same values offline. A camera without such
a document is left out. A camera or focal that is missing is typed by hand and kept in the package.
No table, no admin page. `PLAN_SENSORS` stays as it is.

**Camera packages.** Table `camera_package`: `id`, `project_id`, `name`, `settings` (validated
JSON: camera, mode, sizes, lenses, zooms, squeeze, reducer, frame line and guides), `created_by`,
`revision`, timestamps. Project editors write, project members read. At most 50 a project.

**Photos.** Table `viewfinder_photo`: `id`, `project_id`, `asset_id` (unique), `scene`
(`{ boardId, elementId }` or null, as `crew_member.character`), `settings` (validated JSON: camera,
mode, focal length, frame line, angle of view, heading, tilt, phone model, lens checked or not,
swept or not), `note`, `taken_at`, `lat`, `lon`, `accuracy`, `created_by`, `revision`, timestamps.

- The file holds the frame only, without guides, as an ordinary upload (0009), sent without a
  `boardId`: with one, it would follow that board's roles instead of the project's (0148). Clips
  are at most 10 seconds; the app stops them, since the server learns a duration only later, in
  the worker. Both count toward storage limits.
- A photo is made from an image or video the same person uploaded to the project, once. So nobody
  can turn a colleague's file into a photo and delete it with the photo.
- The rows are project data, like the crew (0091): project members read them, editors write them,
  and someone with board grants only gets 404. The file follows 0148: the project role until a
  board shows it, then also the people of that board, who see the picture and none of its data.
- A scene that moves to another storyboard takes its photos with it (0141), and a photo sent
  later for the scene's old place is stored with the new one. A photo whose scene is gone keeps
  its file and its last scene, which reads as missing.
- Deleting a photo deletes its file only when nothing may show it: no board document or saved
  version, the trash included, no cover, guest pick or export logo. This is the rule a replaced
  export logo already follows, and that rule now keeps a file that is a photo.

**Location.** 0009 stays for files: the app writes no position into the file and the server never
reads one from it. A position reaches the server only in the photo's own fields, when it was turned
on for the project; otherwise the server drops it and stores the photo, so a phone's offline queue
never stops on it. It is returned to project members only: never to guests, board-only grants,
share links, PDFs or project exports. While it is off nobody is sent a position, and turning it off
offers to erase the stored ones. Instance backups hold every table, positions included.

**The location setting.** Table `viewfinder_setting`: `project_id` (key) and `location`, off when
there is no row. A table of its own because the other place, a column on `project`, would change an
existing table. Project editors change it, members read it. An export leaves it out, so an imported
project starts with location off.

**Storyboard from photos.** A helper in `canvas-core` makes frames from photos in the order given
(`assetId`, `aspect`, `lens`, `notes`) in a new scene or an existing one, in one transaction. A
frame has one of eight aspect ratios: it takes the one nearest to the photo's frame line. No change
to the board document: schema 29 stays.

**Lens checks.** Table `lens_check`: `phone_model`, `camera` (a camera of the phone), `user_id`,
`field_of_view`, `error`, `checked_at`, one row a person for each camera of a model. The phone's own
check always wins. Without one, it gets the median of the instance's checks for that model, from
three people up, and only within 5% of what the phone states. The server answers the person's own
values and the medians; it does not know what the phone states, so the 5% rule is one function in
`packages/shared` that every client applies. No serial number or device id is stored.

**API**, additive, behind the capability `viewfinder`:

| Route                                      |                                                                                 |
| ------------------------------------------ | ------------------------------------------------------------------------------- |
| `GET, POST /projects/{id}/camera-packages` | list, create (idempotent)                                                       |
| `PATCH, DELETE /camera-packages/{id}`      | with `revision`                                                                 |
| `GET, POST /projects/{id}/photos`          | list by scene, keyset; create after the upload, idempotent                      |
| `PATCH, DELETE /photos/{id}`               | note and scene, with `revision`; delete keeps a file something may show         |
| `GET, PUT /projects/{id}/viewfinder`       | the location setting; `eraseLocations` with it off removes the stored positions |
| `GET, PUT /lens-checks/{model}`            | read the values, send one's own                                                 |

**Off until the release.** One server switch, the environment variable `VIEWFINDER`, `false` by
default, decides both: without it the routes do not exist (404) and the capability is not
advertised. The tables are there either way, and an export or a moved scene handles the rows they
hold. At the release the default becomes `true` in one line of `config.ts`, in the pull request that
brings the module to the web and documents the variable for self-hosters; `false` stays as the way
back.

**Module.** A sixth module, `viewfinder`, will own the Photos page, Camera packages and their tour.
It joins the registry with those pages: the Modules page lists every module of the registry, so an
entry now would show a switch for something nobody can open.

## Consequences

One migration with four new tables and no change to existing ones. Project export and import gain
photos and packages in `viewfinder.json`, without positions; the archive version stays 2, since an
older server drops what it does not know. An imported photo whose file was skipped is left out. Each
account's offline queue on the phone gains packages and photos. An older server, or one with the
switch off, has no capability: the app then keeps the viewfinder local and says so.
Left out: exact recording modes on the set plan, which would need a new board schema.
