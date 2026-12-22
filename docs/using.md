# Using the viewer

The main keys are in the [README](../README.md#keys). The `?` sheet on
the page lists every key, mouse, trackpad and touch control, generated from
`src/web/ui/shortcuts.ts`, the same list the key handler binds.

- Ctrl and Cmd combinations are left to the browser, so Cmd+Left and
  Cmd+Right stay Back and Forward. Every seek has a key a Mac laptop has.
- `0` also works with Shift, as French layouts type it. A held `Esc` or `?`
  acts once.
- While a Scene slider or the volume slider has focus, the arrows, Home, End
  and Page Up/Down move the slider instead of seeking.
- The `?` sheet is a modal dialog: Tab stays inside, and only `Esc`, `?` or a
  click outside act while it is open (all three close it).

## Demo show and tour

**Try the demo show** builds a 102-second show in web workers: a two-storey
house and its yard, about 56,000 lights in 157 props, played to Kevin
MacLeod's "Jingle Bells". It has one of everything the viewer draws: every
model type, every kind of DMX model and every view object. A skull in a Santa
hat sings the tune from a wreath on the garage roof, moving heads cross their
beams over the house, two bells swing on the lawn, a snowman waves, and the
snow, the living room and Santa's shadow upstairs are pictures. It ends on a
quiet frame, dim warm white with a star on the screen, which stays up.

The workers write a zlib-compressed `.fseq` of about 30 MB in 25 ms frames
while the page fetches the song, a 2 MB MP3 the site serves and asks for only
on that click. The open screen says how far both have got, and
the same button (now **Stop building the demo**) stops them. On a slow
connection the show starts on the first seconds of the song, 8 or as many as
it takes for the rest to stay ahead, and a line at the bottom left counts the
rest in ("Downloading the song 40%"), then the skull. Until he is here his hat
hangs in the wreath. Play or seek past what is here of the song and the
lights go on in silence until it is that far. Other speeds start when the song
is whole, and Record when the skull is here too. The lights follow a
timing map measured from the song (`src/web/demo/song.ts`): 120 bpm with its
first beat at 10 ms, and the sections Intro, Verse, Chorus, Verse 2,
Chorus 2, Verse 3, Final chorus and Ending, which the timeline shows. Its six
saved cameras (Yard, Singer, Bells, Garden, Rooftop, Controller) fit what
they look at to the window, and fit again when the window changes shape.
Per-prop settings last only while the demo is open.

**Take the tour** opens the demo and walks through 7 steps: Play and jump
around, Move around the house, Saved views, Two looks, Every prop by name,
Every key and gesture, Now your own show. Its text follows the device (touch
or keyboard) and the layout (2D or 3D), and Saved views names two of the
show's own cameras; a show with one or none skips that step. The tour is also
on the `?` sheet; it never opens by itself and stores nothing.

## Opening a show

The open screen offers four ways in:

- **Choose show folder**: the folder holding `xlights_rgbeffects.xml`. Chrome
  and Edge use the folder picker; other browsers get a folder input.
- **Drop** the show folder, or files, anywhere on the page.
- **Choose files**: a `.fseq` alone plays from the layout embedded in it, with
  no song and no house. Add the song, the layout XMLs, the `.obj` with its
  `.mtl` and textures, and `xlights-web-viewer.json` if you have them, at once
  or in several goes.
- **Open the show this server was started with**: on the dev server with
  `XLWV_SHOW` only.

A folder opens the **Sequences** list: every `.fseq` up to 4 folders deep
(skipping `Backup`, `RenderCache` and names starting with `.`), with its size
and whether its song was found. Type to search; Up, Down, Page Up and Page
Down move, Enter opens, Esc clears the search and then closes the list.

## How a sequence finds its files

- Layout and networks: the folder's `xlights_rgbeffects.xml` and
  `xlights_networks.xml`, else the copies embedded in the `.fseq`.
- Timing tracks (sections and beats): the `.xsq` beside the `.fseq`, else the
  embedded one.
- Song: the file name the sequence saves.
- House: the layout's Mesh object, matched by file name as xLights' FixFile
  matches it, with its `.mtl` and textures.

What cannot be found is named in a notice over the player, and the sequence
plays without it. The `.fseq` may be uncompressed, zstd or zlib; frames are
read on demand, so opening a large sequence does not read all of it.

### What a show downloads

Your own files are never sent or downloaded. The site sends the parts of
xLights that a show draws with, only when it has a model that needs them, and
the browser keeps them for the next visit:

| the show has | downloads |
| --- | --- |
| a Label, or a labelled Controller object | 1 to 24 KB for each font size it uses, and 20 KB of font measurements |
| a Moving Head Adv or Servo 3D with xLights' own meshes | 15 to 42 KB |
| a Controller object, in a 3D layout | 2 KB |
| a Skull | 0.5 MB, after the show is on screen |

The demo show downloads about 2.7 MB in all: its song (2 MB, the one download
that is not a part of xLights), about 0.1 MB of meshes and fonts while it is
being built, and its Skull, which waits for the song.

The show plays while a Skull comes in: a line at the bottom left says
"Loading the skull 40%", and the Skull shows, whole, when it is here. Record
waits for it, and its button says so. If the download fails, a note says why
with a **Try again** button; everything else plays on, and the Status drawer
keeps the button after the note is dismissed. With the browser's Data Saver on
(Chrome), the Skull is not downloaded until you press **Download it**.

## The control bar

The left group, from the left: back to the start, previous section, one
frame back, play/pause, one frame forward, next section, the time and
Record. The two section buttons show only when the sequence has sections.

The right group: volume, speed, the look toggle, the Camera menu, Models,
Scene, Lights (dev server only), Status, Sequences (folders only) and the
keyboard button for the shortcut sheet. A frame-rate chip shows above its
right end while one warns (see
[Send to lights](send-to-lights.md#while-sending)).

The timeline is its own row under both.

- **Time.** Paused, it shows milliseconds and "frame N of M".
- **Timeline.** Sections are labelled coloured bands, beats are ticks. Hover
  for the time and section; click or drag to seek.
- **Auto-hide.** While playing, the bar hides 3 s after playback starts or
  the last pointer, key, wheel, focus or touch input. Any pointer move brings
  it back.
- **Camera menu.** Your saved 3D cameras, then **Free (drag to move)**. A
  sequence opens on the layout's first saved 3D camera, or on a camera
  framing every drawn model when there is none.

## Playback

**Speed.** The chip opens 0.25x, 0.5x, 0.75x, 1x, 1.25x, 1.5x, 2x, 3x and 4x,
and is lit when not at 1x. `<` and `>` move one step. The song keeps its
pitch. The speed holds for every sequence opened in the tab and is not saved.
At speeds other than 1x the browser's time-stretching smears short sounds by
a few tens of milliseconds.

**Volume.** A speaker button and a slider from 0 to 100% (the gain is the
level squared, so 50% is -12 dB and 10% is -40 dB). `M` or the button mutes;
unmuting at 0 sets 50%, and moving the slider unmutes. The level is shared by
open tabs. A recording ignores it and keeps the song at full level. Up and
Down are not volume keys. After a mouse drag the slider gives up focus, so
the arrows seek again. On phones 360 to 384 px wide the slider is shorter;
under 360 px only the button shows.

**Frame step.** `,` and `.`, or the buttons beside play, pause playback and
move one `.fseq` frame. Each step plays that frame's slice of the song at 1x
with 3 ms fades. A held key keeps stepping. Steps stop at the first and last
frame and are disabled while recording. On AZERTY keyboards, where `.` needs
Shift, step forward with its button.

## Moving the camera

**Mouse.** Drag turns around the light or mesh point you press (on empty space,
around the last glide spot, else the camera's centre); tilt stops 1° short of
straight up and down. Right drag, middle drag, `Shift`+drag or `Ctrl`+drag
pans, keeping the pressed point under the cursor. The wheel zooms toward the
pointer, `Shift`+wheel pans.

**Trackpad.** Two-finger swipe turns, `Shift`+swipe pans, pinch zooms, a
two-finger twist turns in Safari. Click-drag works as a mouse drag,
Ctrl-click-drag pans.

**Touch.** One finger turns, two fingers pinch to zoom and move together to
pan, a double tap works as a double-click.

**Double-click.**

- On the house, another mesh or the ground: glide toward that spot, ending
  with it centred at half the distance. Each double-click halves it again,
  down to a minimum. After a glide, a drag on empty space turns around the
  spot.
- On the sky: fly back to the chosen camera. `Esc` does the same when no menu
  or drawer is open.
- On a model: select it and fly to it. `F` flies to it again.

Any press, wheel or touch stops a flight.

**Scene > Controls** sets how fast each gesture moves the camera, in both
looks: pinch zoom speed (0.2x to 4x), swipe turn speed (0.25x to 3x), drag
turn speed (0.25x to 3x) and wheel zoom per notch (2% to 30%, default 10%).
A touch-screen pinch always follows the fingers. Double-click a slider to
reset it; **Reset controls to defaults** resets all four. A saved value that
is missing, damaged or out of range loads as its default. The shortcut sheet
links here and says whether it last saw a mouse wheel or a trackpad.
`?debug=input` in the address shows a readout of wheel and gesture events, on
that page only, and sends nothing.

## Looks and the Scene drawer

**xLights** draws the lights as xLights' 3D preview does and has no settings.
**Cinematic** is this viewer's own rendering. `L` or the look toggle switches.
The Scene drawer tunes Cinematic; in the xLights look it offers a Switch to
Cinematic button.

- **Time of day**: Night, Dusk or Day, with marks under the slider. It starts
  at Night. Toward Day the sky turns blue, a sun 40° up lights the house from
  behind and to the left of the opening camera, the house meshes cast
  shadows, and the halos and light spill fade while the bulbs keep their
  colour.
- **Use controller brightness**, on by default: each prop gets the brightness
  and gamma its controller applies (see [internals](internals.md#controller-brightness-and-gamma)).
  The Status drawer counts which models use which values.
- Sliders: Glow, Bulb halo, Halo size, Bulb brightness, Smallest bulb (keeps
  small or distant bulbs readable), Exposure, House light, Light spill, Haze
  (shows flood beams in the air) and Vignette.
- **Reset look to defaults** resets the switch and sliders and leaves Time of
  day alone. Double-click a slider to reset just that one.
- **Reload when files change**, at the bottom: see below.

## Models drawer

Lists the drawn models grouped by type, under headers that fold. Sort by name
(natural order, Prop-2 before Prop-10) or node count; the filter matches every
word against name and type. `/` opens it at the filter; Up and Down pick the
next model, Home and End the first and last, Left and Right fold and open a
group, Enter picks.

Picking a model selects it and flies to it. A bracketed box outlines it (never
in recordings), and a bar names it with **Back to camera** and a clear button.
Back to camera, `Esc` with no drawer open and a double-click on the sky drop
the pick and fly back; a double-click on the house or ground drops it and
glides there; the clear button drops it where the camera is.

### Flood lamps

Each prop has a **Lamp** choice: Bulb or Flood. A flood draws each node as a
lamp head throwing a beam of its colour onto the house and yard, with shadows,
in the Cinematic look.

- **Aim** starts aiming: click the house or ground to point each light in
  turn. A bar names the next light and the overlay numbers the lamps, with a
  dashed line to where each points; `Esc` or Stop ends. Drags still move the
  camera, a click on the sky aims nothing and says so, and clicks while
  aiming never glide or fly. Only the lights clicked are stored; the others
  stay auto-aimed.
- **Auto-aim** drops hand aim. The viewer aims each light a little above half
  way up the wall it faces.
- At most 8 flood nodes light the house, in layout order. The rest stay bulbs
  and the Status drawer says so.
- Aim is unavailable in the xLights look (switching to it ends aiming), in 2D
  layouts, for a flood prop past the 8 that light the house, and for a prop
  from a layout without `xlId`s. The row says why.
- After opening another show folder, Lamp and Aim leave the drawer until one
  of its sequences loads, so the show still on screen is never written into
  the new folder's file.
- Beam angle and watts have no control yet; set them in the settings file.

## Status drawer

Sequence details, skipped models with the reason (an unsupported type, for
example), models whose channels the sequence does not store (drawn dark),
inactive models, notes (2D layout, flood limits, controller brightness counts),
a download on its way or failed ([What a show downloads](#what-a-show-downloads))
and, while sending to lights, the frame rate reached. While the demo show is
on screen, it shows the song's credit under Music, with both links opening a
new tab. The Status button shows
a count when models are skipped or dark.

## Recording

`R` or the Record button records the canvas and the song in real time and
downloads the file when it stops. Playback starts if it was paused. While a
part of the show is still being downloaded, Record waits for it.

- MP4 (H.264 and AAC) where the browser can write it, else WebM (VP9 or VP8
  with Opus). A browser with neither says so on the button.
- The picture is scaled to fit 3840x2160. Expect about 150 MB a minute at
  2400x2100.
- Camera moves, look and Scene changes, seeks and speed are recorded. `Space`
  pauses playback and the recording together.
- It stops on Stop or `R`, at the end of the sequence, when another sequence
  loads or when the tab is hidden, with a notice for anything but Stop.
- Page overlays (the selection box, the Lights frame) are never recorded. A
  sequence with no song records picture only.

## 2D layouts

A layout with LayoutMode3D off is shown straight on: every light on one
plane (depth dropped, as xLights' 2D view drops it), one camera fitted to
every model above the bar. There is no ground and no meshes (the Status
drawer lists each mesh left out), and floods cannot be aimed. Saved
viewpoints are not offered, since a 2D one depends on the size xLights'
window had when it was saved, which the file does not keep. Drags and swipes
pan instead of turning. xLights' 2D background image is not drawn. A note
says so until **Got it**, remembered per show in this browser; the Status
drawer's Notes keep a line about it either way.

A layout with no LayoutMode3D setting is 3D if it has a saved 3D viewpoint or
an active mesh, else 2D. xLights falls back to a machine preference there,
which the viewer cannot read.

## Reloading when files change

Saving or rendering the open sequence in xLights, or saving the layout,
reloads it by itself. The time (clamped to the end if the sequence got
shorter), play state, camera, look, speed, Scene settings and selection are
kept, and "Updated from disk" shows at the top right. A layout change builds
the props again.

- Watched: the `.fseq`, its `.xsq`, its song, `xlights_rgbeffects.xml` and
  `xlights_networks.xml`.
- Nothing happens until every changed file has kept its size and date for
  600 ms, then it reloads once. Meanwhile no frames are read from the
  half-written file; the last one drawn stays.
- A frame read that fails before any change is seen waits 2.5 s for one
  before showing its error.
- A reload waits for a recording or flood aiming to finish, and a note says
  so. If the `.fseq` changed, the lights hold still until then.
- A file that settles but cannot be read shows an error with Try again;
  saving it again in xLights retries by itself. A reload that fails while a
  file is still changing shows nothing and tries again once it settles.
- Opening another sequence leaves the one on screen watched until the new one
  takes its place, so a failed open loses nothing.

It works when the files can be watched:

| opened with | watched by |
| --- | --- |
| the dev server's show | the dev server's file watcher |
| Choose show folder, or a folder dropped in Chrome or Edge | the page checks each file every second, every 250 ms while one is changing |
| Choose files, a folder input, a drop with no folder handle | nothing: these are copies |

On the dev server, any file the server reports settled makes the page list
the folder again at the next open, so a sequence rendered while another was
open is read at its new size.

Turn it off with **Reload when files change** at the bottom of the Scene
drawer. It is shared by open tabs. The code: `src/web/hot-reload.ts` (when to
reload), `src/web/sources/watch.ts` (settling and the poll), `watchShow` in
`tools/show-route.ts` (the dev server's watch). On the dev server
`window.__xlwv.reload()` reports what is watched and how many reloads there
have been.

## Per-prop settings: `xlights-web-viewer.json`

Settings that belong to one prop live in the show folder, in
`xlights-web-viewer.json` at its root, so they travel with the show:

```json
{ "version": 1,
  "props": { "<xlId>": { "name": "…", "lamp": "flood", "beamDegrees": 120,
                         "watts": 10, "aim": [[0, 0, 0], null] } } }
```

| key | meaning |
| --- | --- |
| `xlId` | the id xLights gives each model, so a rename keeps the settings. Models from layouts saved before xLights wrote `xlId`s cannot have settings. |
| `name` | written for a person reading the file; never read back |
| `lamp` | `"flood"`; absent means a bulb. Setting a prop back to Bulb keeps its `aim`, so Flood brings it back. |
| `beamDegrees` | full beam angle, over 0 and up to 180; 120 when absent |
| `watts` | each lamp's output, over 0 and up to 1000; 10 when absent or out of range |
| `aim` | one entry per node from the first: the world point it aims at, or `null` for viewer-aimed (as is every node past the end) |

The file is read when a show opens. A missing, unreadable or other-version
file, or an entry or field that does not check out, is passed over and the
show opens with defaults; an empty file counts as none. An unreadable or
other-version file is never written over: changes last until the page
closes, and a note says so. Keys and values this viewer does not know are
written back as read.

A change is saved about a second after the last one, and "Saved" shows at the
top right. Where it goes:

- **Dev server's show**: through the server, which merges it into the file.
  A change still waiting when the page closes is sent as it closes.
- **Choose show folder** (Chrome, Edge): the page reads the file again,
  merges, and saves into the folder, after the browser asks once for
  permission (an Allow button when the save itself cannot ask).
- **Anything else** (a dropped folder, picked files, Firefox, Safari): offered
  as a download, one button until the next change. Put it in the show folder
  and it is read next time. A dropped folder's file is read again into the
  download; loose files cannot be. Files picked in a later go join the same
  show and keep its settings.

Changes waiting on a download or an Allow survive opening another show (the
note then says "the show you had open before") until saved, allowed or
discarded; reopening the same folder takes them back into use. Closing the
page with changes that would not land asks first.

Several tabs can share a show. Each save replaces only the props that tab
changed since its last save; every other prop is kept as the file has it.
When two tabs change one prop, the last to save wins. On the dev server the
server does the merge, so simultaneous saves keep each other's props. A file
that no longer reads at save time is left as it is, and the note says so.

## What the browser stores

All in `localStorage`, shared by open tabs of the same site:

| key | holds |
| --- | --- |
| `xlwv.scene.v1` | Scene sliders, Time of day, Use controller brightness |
| `xlwv.controls.v1` | gesture speeds |
| `xlwv.reload.v1` | Reload when files change |
| `xlwv.volume.v1` | volume and mute |
| `xlwv.models.v1` | Models drawer sort and folded groups |
| `xlwv.layout2d.v1` | 2D notes dismissed, as digests of model ids |
| `xlwv.lightsOffsetMs` | Send to lights offset |
