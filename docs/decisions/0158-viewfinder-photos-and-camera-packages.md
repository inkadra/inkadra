# 0158 · Viewfinder photos, camera packages and lens checks

Accepted, 2027-01-02. Amends [0009](0009-files-and-media.md) (location) and
[0121](0121-board-types.md) (modules); extends
[0037](0037-export-import-and-backups.md) (project archives),
[0103](0103-idempotent-project-creations.md) (idempotent creations) and
[0141](0141-scene-data-follows-moved-scenes.md) (moved scenes).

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
`imported_author`, `revision`, timestamps. Project editors write, project members read. At most 50
a project.

**Photos.** Table `viewfinder_photo`: `id`, `project_id`, `asset_id` (unique), `scene`
(`{ boardId, elementId }` or null, as `crew_member.character`), `settings` (validated JSON: camera,
mode, focal length, frame line, angle of view, heading, tilt, phone model, lens checked or not,
swept or not), `note`, `taken_at`, `lat`, `lon`, `accuracy`, `created_by`, `imported_author`,
`revision`, timestamps. Several photos may point to one scene.

- The file holds the frame only, without guides, as an ordinary upload (0009), sent without a
  `boardId`: with one, it would follow that board's roles instead of the project's (0148). Clips
  are at most 10 seconds; the app stops them, the server does not check. Both count toward storage
  limits.
- A photo is made from an image or video the same person uploaded to the project, once the upload
  has ended. So nobody can turn a colleague's file into a photo and delete it with the photo. A
  file that is a photo already gets a 409 with the id of that photo.
- The rows are project data, like the crew (0091): project members read them, editors write them,
  and everyone else gets 404, board grants included. A member who may not open the file itself
  (0148) does not see its photo. When a board shows the file, its people see the picture and none
  of the photo's data.
- A scene that moves to another storyboard takes its photos with it (0141), and a photo sent
  later for the scene's old place is stored with the new one. Photos never stop a move. A photo
  whose scene is gone keeps its file and its last scene, which reads as missing.
- Deleting a photo deletes its file only when nothing else uses it: no board or saved version, the
  trash included, no cover, approval, guest pick or export logo. In doubt the file stays.
  The same rule serves a replaced export logo, and now keeps a file that is a photo.

**Location.** The app writes no position into the file. A position reaches the server only in the
photo's own fields, when location is on for the project; otherwise the server drops it, in a new
photo and in a change, and saves the rest, so a phone's late offline queue neither stops on it nor
brings a position back. It is returned to project members only. The position stored with a photo is
never sent to guests, board-only grants or share links, nor written in PDFs, project exports, logs
or the activity of the project. While location is off nobody is sent a position. Instance backups
hold every table, positions included.

**The location setting.** Table `viewfinder_settings`: `project_id` (key), `location`, `revision`,
timestamps; off when there is no row. A table of its own because the other place, a column on
`project`, would change an existing table. Project owners switch it and may erase the stored
positions in the same action; members read it. An export leaves it out, so an imported project
starts with location off.

**Storyboard from photos.** A helper in `canvas-core` makes frames from photos in the order given
(`assetId`, `aspect`, `lens`, `notes`) in a new scene or an existing one, in one transaction. A
frame has one of eight aspect ratios. A frame line that is none of them is left out of the frame,
never replaced by the closest one as if it were the same. No change to the board document: schema
29 stays.

**Lens checks.** Table `lens_check`: `phone_model`, `camera` (a camera of the phone), `user_id`,
`field_of_view`, `error`, `checked_at`, one row a person for each camera of a model, at most 50 a
person. The field of view is the horizontal angle of that camera's whole still picture, the phone
held sideways, at zoom 1, without stabilisation, focused at 3 m or farther.

- The phone's own check always wins. Without one the server offers the median of the other active
  people of the instance, when at least three checked that camera and their values are within 2% of
  each other. It returns the value only: never how many people, who or when.
- The app uses the median only within 5% of what the phone states. The server does not know that
  value, so the rule is a function in `packages/shared` that every client applies.
- People read and delete their own checks. No serial number or device id is stored.

**API**, additive, behind the capability `viewfinder`:

| Route                                      |                                                                              |
| ------------------------------------------ | ---------------------------------------------------------------------------- |
| `GET, POST /projects/{id}/camera-packages` | list, create (idempotent)                                                    |
| `PATCH, DELETE /camera-packages/{id}`      | with `revision`                                                              |
| `GET, POST /projects/{id}/photos`          | list by scene, keyset; create after the upload, idempotent                   |
| `PATCH, DELETE /photos/{id}`               | note, scene and position, with `revision`; delete keeps a file in use        |
| `GET, PUT /projects/{id}/viewfinder`       | the location setting, with `revision`; `eraseLocations` with it off erases   |
| `GET, PUT, DELETE /lens-checks?model=`     | the values for a model; send or delete one's own. At most 10 checks a minute |

An old `revision` is a 409 with the current row. Positions are never part of an address.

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

One migration with four new tables and no change to existing ones. Rows go with their project,
photos with their file, lens checks with their account; packages and photos outlive the account that
made them. Project export and import gain photos and packages in an optional `viewfinder.json`,
without the stored positions; the archive version stays 2, since an older server drops what it does
not know. An imported photo whose file was skipped is left out, and one whose scene's board is not
in the archive arrives without a scene. Each account's offline queue on the phone gains packages
and photos. An older server, or one with the switch off, has no capability: the app then keeps the
viewfinder local and says so.
Left out: exact recording modes on the set plan, which would need a new board schema.
