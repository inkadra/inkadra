# A tour of Inkadra

What the main tools do and where to find them. The pictures show an invented sample project.

## Tutorials

The first time you sign in, Inkadra offers a one-minute tour of the interface. Each feature has a
short tour, offered by a small pill the first time you open it. **Settings → Help and tutorials**
replays any tour, shows which ones are new, turns the pills off or starts over. Guests of a review
link get a short tour too, and **?** in their header plays it again.

## The board

A board is an infinite canvas. The dock at the bottom always holds Select, Hand and Arrow, then
notes, pictures, links and to-do lists. **⋯** (More) lists the other tools (columns, section titles,
colours, tables, voice notes, maps, characters, places, frames and set plans), each with
**Put in the bar**; columns and section titles start there. **Settings → Board** chooses the same.
**Canvas** at the end of the dock creates boards: a board, a moodboard, a storyboard, one made
from a screenplay, or the project's Production board. On a phone the dock shows the first few
tools above the navigation bar, and the rest are under **More**. When the board is
zoomed out so far that a note's text could not be read, a new note opens full screen.

Select a card and a toolbar appears above it, with what that card can do: a note's text style,
lists, links and colours while you type, a section's size and colour, a link's info and preview, or
Draw on a picture. **Done**, `Esc` or a click elsewhere closes it.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="screenshots/guide/toolbar-dark.png">
  <img src="screenshots/guide/toolbar-light.png" alt="A moodboard with a note being edited: the toolbar above the note offers text style, bold, italic, underline, strikethrough, link and colour, and the dock runs along the bottom of the window">
</picture>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="screenshots/guide/phone-dark.png">
    <img src="screenshots/guide/phone-light.png" alt="A board on a phone: a selected video card with its preview, the dock with the first few tools, and the navigation bar below it" width="280">
  </picture>
</p>

## Kinds of board and their views

A project starts with one board. **Add storyboard**, **Add moodboard** and **Add Production** in the
project's ⋯ menu, and the cards of **Canvas** in the dock, add more. Each kind has its own views:

| Kind                       | Always            | Can be turned on     |
| -------------------------- | ----------------- | -------------------- |
| Board                      | the canvas        | Moodboard and Review |
| Moodboard                  | the moodboard     | nothing              |
| Storyboard                 | scenes and frames | Shot list and Review |
| Production (one a project) | Schedule and Crew | nothing              |

The header shows the views of the open board only, and **Views of this board** in its ⋯ menu turns
them on and off: a view that is off leaves the header and the sidebar, and its data stays. In the
sidebar every board is a row with the icon of its kind, with its views under it when it has more
than one. A storyboard has no canvas: one made before it had other cards keeps them, and
**Cards outside the storyboard** in its ⋯ menu opens them.

A board placed on another board is a card that previews it: its name in a pill of its kind, a
count, and the view you look at, such as the first frames of a storyboard, the first rows of its
shot list, how far the client's review has got, or the pictures and colours of a moodboard. When the
board has more than one view, small tabs on the card switch between them; the card remembers your
choice on this device, and opening it opens that view. The card shows only what you could see by
opening the board. **Compact** in the card's bar shrinks it to its name, and **Show preview**
brings the preview back. Guests of a share link and exports see the board's name only.

### Deleted boards

Deleting a board moves it, with its sub-boards, to the project's trash, where it stays until someone
restores it. Anyone who can edit the project opens **Boards in the trash…** in the project's ⋯ menu
and presses **Restore**: the board goes back where it was, with the sub-boards deleted with it. One
deleted earlier on its own has its own row. If the board that held it is in the trash too, it goes
back to the project's main board. Its share links work again as before. A card deleted from a
canvas with its board comes back from **Trash**, in the versions of the board that held it.

## The Production board

A project has one **Production** board, with **Schedule** and **Crew**: one calendar for every
storyboard. In **Canvas** its card says "Already in the project" once there is one, and opens it;
one in the trash comes back with its days. Its queue groups the frames of the storyboards you can
read by storyboard, then scene, with the filters **Storyboard**, **Scene** and **Cast**; each frame
and block has the coloured dot of its storyboard. **Plan the whole scene** puts a scene in one
block, even before its frames are drawn. A block whose storyboard is in the trash or that you
cannot open keeps its label, with a grey dot named "Storyboard not available". **Call sheets** in
its ⋯ menu prints the call sheet of every day, each frame read from its own storyboard. A
storyboard's ⋯ menu shows **Shooting days: N · Open Production** when the Production board plans
some of its frames; its scene sheets and set plans read their days there.

Its card shows the next shooting day (the first from today on, else the last) with its first
blocks, or, on **Crew**, the first people and their role, to members of the project only.

Storyboards have no Schedule or Crew of their own. If a project has shooting days or a crew but no
Production board (it is in the trash, or the server was told not to move them there on upgrade),
its storyboards' ⋯ menu shows **Schedule and Crew now live in Production · Add it** to editors: it
adds the board, or brings back the one in the trash, with every day.

## Modules

**Settings → Modules** turns off the parts of Inkadra you do not use, for you alone: Storyboard,
Production, Moodboard, Client review and Set plan. The board itself (notes, images, links, files,
to-dos, columns and comments) is always on. A module that is off leaves your menus, the dock, its
settings, notifications, tutorials and export options; nothing is deleted. What exists stays
visible and opens read-only, set plans included: you can look, comment and export, and a storyboard
shows one line under its title, "Storyboard module off: read-only", with **Turn on**, which brings the
editing back at once. Colleagues with the module on edit as before. In **Canvas**, a kind of board of a module
that is off stays, dimmed, with **Turn on**. A screenplay dropped on a board while Storyboard is off
brings its scenes as cards, and once a short notice says what Storyboard would do with them.

## Videos in their card

An uploaded video plays inside its card, with its controls. One plays at a time. Video links from YouTube and Vimeo play in their card as well.
With the [standard image](self-hosting/README.md#the-image), formats that browsers cannot play get a
playable copy, and a video gets a poster and its details.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="screenshots/guide/video-card-dark.png">
  <img src="screenshots/guide/video-card-light.png" alt="A video card on a board, paused halfway with its controls, with the name of the file, its size, codec and resolution below">
</picture>

## Storyboards, frames and Draw

A storyboard is made of scenes and frames, and its other views show the same data: the shot list
and the review, when they are on; the Production board schedules its frames. Click a frame in the
Storyboard view, or double-click one on a canvas, to open its panel: action, shot size, angle,
movement, lens, cast and status.

On a canvas, drag a picture onto a frame and it becomes the frame's picture and leaves the board,
with an Undo. A card that holds strokes, a crop, a rotation or a caption stays, because a frame has
no place for those. A still from a video comes from the original file on the server when the
standard image is there, at full quality.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="screenshots/guide/frame-panel-dark.png">
  <img src="screenshots/guide/frame-panel-light.png" alt="The Storyboard view filtered to its first scene, with the first frame selected and its panel open: picture, Draw, number, action, shot size, angle, movement and lens">
</picture>

**Draw** opens the frame full screen, with one floating bar: pens, eraser, shapes, text, colour and
size. The arrows `←` `→` go to the other frames. Ink starts red on a photo and dark on a blank
frame. Move around with space and drag, the wheel or two fingers.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="screenshots/guide/draw-dark.png">
  <img src="screenshots/guide/draw-light.png" alt="Draw, full screen: a frame with a red arrow on it and a floating bar of drawing tools at the bottom">
</picture>

<table>
  <tr>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="screenshots/readme/storyboard-dark.png">
        <img src="screenshots/readme/storyboard-light.png" alt="The Storyboard view: scenes with their frames, shot sizes and status">
      </picture>
      <p align="center"><sub>Storyboard</sub></p>
    </td>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="screenshots/readme/shotlist-dark.png">
        <img src="screenshots/readme/shotlist-light.png" alt="The Shot list view: the same frames as a table, with filters and CSV and PDF export">
      </picture>
      <p align="center"><sub>Shot list</sub></p>
    </td>
  </tr>
</table>

## Set plans

A set plan is a card with a drawing of the location. Double-click it to open the editor, which
takes the whole screen: the library on the left, the drawing in the middle with its tools at the
bottom, and a panel on the right with **Properties**, **Elements** and **Kit**. Nothing floats over
the drawing.

- **Starting**: an empty plan opens with a choice: reuse the walls, doors and furniture of
  another plan of the same location (lights, cameras and actors stay behind), draw the walls,
  trace an image, or a ready room (rectangle, L, U, a studio's three walls, an exterior) at the
  width and depth you type. **Start empty** closes it; the plan's menu offers it again while the
  plan is empty.
- **Walls** (`W`): click corner by corner; the side being drawn shows its length and angle, turns
  by 90°, 45° or freely, and takes a length typed on the keyboard with `Enter`. Click the first
  corner to close the room; `Esc` or **Done with walls** ends. Pick a wall to drag its corners,
  change its thickness (10, 15 or 20 cm) or delete it; its sides show their lengths.
- **Openings** (`D`): a door, double door, sliding door, window or plain opening goes where you
  click on a wall, with its width and its distance from the corners. Pick it to type its width,
  flip its side or swing, or drag it along its wall.
- **Background**: a floor plan or a photo of the survey under the drawing. Move and scale it, then
  it stays locked under everything; set its opacity, show it in greys, hide it or remove it from
  the **Background** button or the Set layer in **Elements**. It shows on the card too.
- **Library**: 163 types in six categories on the rail (lights; modifiers and grip; camera and
  movement; people; set and props; sound and video); arrows, texts and measures are in the
  toolbar and the search. Search finds names, the
  other names crews use and categories; `Enter` places the first result in the middle. Click a
  type and then the plan, or drag it there; hold `Shift` to keep placing. The star keeps a type
  among your favourites, next to the recent ones and the **project kit**: the lights and cameras
  already set up in the plans of every board of the project you can open, with their make,
  power, modifiers and stand. Offline it shows the kit of the open board only, and says so.
- **Snapping**: drop a person on a chair, sofa or bed, a modifier on the front of a light, a
  light or a camera on a stand or support, a dolly on a track: the target lights up and the icon
  attaches. Moving or turning the base takes what is on it along; pull an icon away to detach it.
  Hold `Alt` while dropping to place it free (on a phone, turn off **Snap icons together**, the
  magnet in the header).
- **Properties** shows what is selected: a light's role, fixture, watts, make, modifiers, gel,
  stand, colour temperature, intensity, beam, height, tilt and circuit; a camera's lens, sensor,
  support, height, angle, view length and positions; a person's pose, seat and movement; a prop's
  width and depth. With several items selected: align, layer, colour and group. **Bring forward**
  and **Send back** are in the selection's menu (right click, or `]` and `[`). **Lock** keeps
  the selected items where they are: a locked item can still be picked, to unlock it, but it is
  not moved, turned, resized, edited or deleted, and nothing new snaps onto it.
- **Elements** lists the plan by group (Lights, Camera, Actors, Grip and crew, Set, Notes),
  filtered by group or by the colours in use, with a lock on each locked item. Identical items
  share a row ("Table lamp ×3", a click selects them all), a stand or a dolly is listed with what
  it carries, and the Set is one line of counts that opens on a click. A layer's eye and lock hide and
  lock the layer; those of Grip and crew hide its flags, stands and crew for you and lock each
  of them. **Kit** counts the kit of the setup and its power per circuit at 120 or 230 V:
  a circuit turns orange above 80 % of its breaker and red above it. The sun, the moon, fire,
  candles, screens, neon, headlights and street lights are in the legend but not in the kit or the
  power. The circuits and the mains voltage belong to the first setup and serve every setup; the
  pencil on a circuit edits it. **Copy list** copies it; the call sheet prints the kit of the
  plans of its scenes.
- **Setups** are the tabs at the top; **+** copies the current one. Double-click a tab (or `F2`)
  to rename it, the first one too. The title of the plan is the same on every setup. Under the
  tabs a setup says what changed from the first one, which can be shown faintly behind it.
- **Scale** sets the metres from a line of known length; a number written on a measure is a
  label, and on a plan without a scale Inkadra offers to use that line as the scale.

On a phone the plan is on top, the selection in a sheet under it and the tools at the bottom; the
library, Elements and Kit open as sheets, and **Export** is in the setup menu. In the schedule,
**Group by: Setup** lists the shots of each scene and day under their setups. People who cannot edit a plan, guests first, can open it
to look and zoom. On a storyboard shared with a guest link the plans of its scenes are not shown, so
the client sees the frames alone; one with comments or a decision stays in the guest's **Card** list.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="screenshots/guide/set-plan-dark.png">
  <img src="screenshots/guide/set-plan-light.png" alt="The set plan editor: the library of icons on the left, a room with a counter, lamps, actors and a camera in the middle with the tools along the bottom, and on the right the properties of the selected camera: name, lens, sensor, support, height, angle and view length">
</picture>

## Character sheets

A character card opens a panel of collapsible sections: identity, appearance with reference pictures,
story (what they want, what they fear, how they change), relations to other characters, costume and
makeup, scenes, and team-only notes. Scenes are worked out from the frames whose cast names the
character, and you can add others by hand. Guests see all of it except Contact and Notes. A location
card has the same kind of panel, with fewer fields.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="screenshots/guide/character-dark.png">
  <img src="screenshots/guide/character-light.png" alt="A casting board with three character cards and three locations. Anna's panel is open on its identity and appearance sections">
</picture>

## Comments

**Comments** at the top right opens one column with the whole conversation of the board. **Show on
board** puts bubbles next to the cards with open threads, and **Mentions and replies** narrows the
list to what concerns you.

Every comment has a visible audience: **Team** (people with a role on the board) or **Also guests**
(guests of a share link that can read comments). It goes back to Team after you send and on every
draft, so a comment reaches a guest only when you choose so each time.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="screenshots/guide/comments-dark.png">
  <img src="screenshots/guide/comments-light.png" alt="The comments panel: Show on board, the filters Open, Mentions and replies and Resolved, and two threads, one with a reply">
</picture>

## Sharing and members

A project's **Share** dialog lists its members and their role (Owner, Editor, Commenter or Viewer).
Any board inside the project can also be shared on its own, either to give a project member a
different role on that board or to invite someone who is not a member of the project.

When a member is removed from a project, leaves it, or their project access ends at its end date,
their access on the project's single boards is removed with it (boards in the trash included), and
any pending email invitations of that project addressed to them — or pending invitations they can
no longer give — are withdrawn. If they should keep access to one board, share that board with
them again afterwards. People who were invited only to single boards and are not project members
are not affected.

## Classifications

Administrators set the instance's lists in **Settings → Classifications**: project types, tags, and
for storyboards shot size, angle and movement. They apply to every project. Rename a value and it
changes on every frame that uses it. Archive one and it leaves the menus but stays on the frames that
have it. A value you added that nothing uses yet can be deleted instead; a used one shows how many
times it is used and can only be archived. **Other…** in a frame's menu still takes free text, and **Reactivate default values** brings
back the archived defaults of the three storyboard lists. A default keeps its translation until it is
renamed.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="screenshots/guide/classifications-dark.png">
  <img src="screenshots/guide/classifications-light.png" alt="Settings, Classifications: one page of sections, with project types and tags under Projects, and shot size, angle and movement under Storyboard">
</picture>

## Reporting a problem

The icon next to the notifications, `Ctrl/⌘+Shift+B` or **Settings → Help and tutorials** opens
the report: a bug,
an idea or a question, with a screenshot of the page that you can draw on or blur, a recording up to
60 seconds, or files. **Preview** shows exactly what leaves, and you choose what to keep.

The automatic screenshot leaves out the sidebar, the account, the breadcrumbs, your tasks, and project
and people names in activity. The rest of the page leaves as it is: cover it by hand if needed. A
shared tab or an image you choose leaves whole.

Where it goes is up to whoever runs the instance. Unless they chose otherwise, it goes to the Inkadra
developers: [What leaves your server](self-hosting/README.md#what-leaves-your-server) says what that
means and how to turn it off. The dialog also says where the report is going.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="screenshots/guide/report-dialog-dark.png">
  <img src="screenshots/guide/report-dialog-light.png" alt="The report dialog: bug, idea or question, title, description, a screenshot with Draw and Blur, and a list of what is sent, each item with its checkbox">
</picture>

## Tell us what you think

Tell us what works and what doesn't, in [Discussions](https://github.com/inkadra/inkadra/discussions)
or with **Report a problem**.
