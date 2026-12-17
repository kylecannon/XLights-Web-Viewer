# Compatibility and limits

## Browsers

The build targets Chrome and Edge 111, Firefox 114, Safari and iOS 16.4. It
needs WebGL2.

| | Chrome, Edge | Firefox, Safari |
| --- | --- | --- |
| Play a show folder | folder picker or drop | folder input or drop (file copies) |
| Reload when files change | yes | the dev server's show only: other copies cannot change |
| Save per-prop settings | into a folder opened with Choose show folder; a dropped folder gets a download | offered as a download |
| Record | MP4 or WebM, whichever the browser can write | the same |

The page has touch controls and a layout that fits a phone. A phone has no
show folder to open, so on a phone the demo show and picked files are what
plays.

## Sequences

- `.fseq` version 2 as xLights writes it: uncompressed, zstd or zlib.
- Only sequences xLights has rendered. The viewer does not render effects.
- A lone `.fseq` plays from the layout and timing embedded in it.

## Model types

Drawn: Arches, Candy Canes, Channel Block, Circle, Cube (also the cylinder
shape), Custom, DMX Floodlight, DMX Flood Area, DMX General, DMX Servo,
Icicles, Matrix (also Horiz Matrix and Vert Matrix), MultiPoint, Poly Line,
Single Line, Sphere, Spinner, Star, Tree (Tree, 360, 270, 180, 90, Flat,
Ribbon), Window Frame and Wreath. A Sphere with
LowDefinition below 100 is drawn at full definition. xLights draws it with
fewer meridians and rings when its Low Definition Render preference is on, a
preference the viewer cannot read; the Status drawer flags each such Sphere.

Not supported yet: the DMX Moving Head, Moving Head Adv, Servo 3D and Skull,
the legacy `DMX` and `DmxMovingHead3D` types that xLights converts as it
loads them, Image, Label, and the Gridlines view object. They are skipped,
and the Status drawer lists each one with the reason. In 2D layouts xLights' background image is not drawn.

### DMX models

The four DMX models draw what xLights' house preview draws from their
channels, in place of lights: a Floodlight a disc (a cone in a 3D layout), a
Flood Area a rectangle (a pyramid in 3D), a General a white frame with a bar
per channel, and a Servo its pictures, moved by each servo's channel. A
channel setting that names a channel the model does not have draws xLights'
red cross. Each type is checked against xLights' own drawing code, vertex by
vertex and frame by frame, in 3D and 2D (`test/xlights-oracle.test.ts`).

- In 3D a Floodlight's or Flood Area's beam is `DmxBeamLength` times the
  smaller of the box's width and height, and the box's depth scale stretches
  it again, as in xLights.
- A Servo's pictures come from the show folder. A picture the viewer cannot
  find or read is left out as xLights leaves out a missing one: a servo with
  neither of its two pictures draws a red cross. The Status drawer names
  each picture not found.
- A Servo channel at 0 holds the position of the frame drawn before, as
  xLights' preview does. After a seek, that is the frame on screen before the
  seek.
- A DMX model whose `StringType` is a multi-channel type such as `RGB Nodes`
  (current xLights saves `Single Color White`) ends 3 channels past its
  `DmxChannelCount`, as in xLights, because each of its channels is read as a
  4-channel RGBW node. A model chained after it with `>Model:1` starts there.
- Clicking, the selection outline and flying to a DMX model use its whole
  box, as xLights selects it, so a model with one channel or none is found
  where it is drawn.
- The DMX shapes draw after the lights of the other models, in each of
  xLights' two passes (solid, then transparent). xLights draws every model in
  one order, farthest first, so where a DMX shape and another model's lights
  overlap the blending can differ. Among themselves the DMX models keep
  xLights' order.
- In the Cinematic look the shapes are drawn at their own brightness, the
  bloom spreading the bright ones, and they do not light the house. A DMX
  model cannot be made a flood lamp.

Individual start channels (`Advanced="1"`) are drawn only for a model with one
string whose `String1` is written the same as its `StartChannel`. Icicles,
which places every string from `String1`, draws any number of strings on that
condition. Poly Line also draws one string that starts elsewhere. Arches and
Single Line skip any model that has them. Every other model with them is
skipped and listed in the Status drawer.

## Checked on a real show

In Chromium on an Apple M1 Max:

- zstd sequences read over byte ranges and `File.slice`, with the embedded
  layout and `.xsq`.
- Song and house mesh found by themselves, with `.mtl` materials and textures.
- Picture and sound in sync: on every sample the frame on screen equalled
  `floor(time * 1000 / stepMs)`.
- The exact-colour gate (`/dev/gate.html`) in the xLights look.
- Time of day at Night drew the same pixels as before the slider existed;
  Dusk and Day, sun shadows and flood lamps were checked by eye.

Much of the interface was checked on `/dev/ui.html`, which runs the whole
interface on a stand-in player, and with test doubles.

## Known limits

- The Cinematic look is this viewer's own rendering, not xLights'.
- Light positions follow xLights' geometry code and are tested for channel
  tiling (every model's nodes cover its channels once, with no gap). They
  have not been compared pixel for pixel with an xLights screenshot.
- A single-colour Star with more strings than layers loses the extra strings;
  two strings and no `LayerSizes` is enough. xLights gives those strings no
  place on the star: it stacks their lights on one point, wires them to the
  show's first channel and then reports the whole model as starting at
  channel 0. The viewer leaves them out instead, keeps the model on its own
  start channel, and the Status drawer names the strings it dropped.
- Picking a light ignores the house mesh, so a light behind a wall can be
  picked through it.
- A fly-to frames the model in the whole window, so the bottom of a low prop
  can sit under the control bar.
- By day only the house meshes cast shadows; props, bulbs and the ground cast
  none, and translucent materials let the sun through. The sun follows the
  opening camera's heading, so a layout whose first saved camera faces the
  back of the house is lit from the back.
- The sun's shadow map covers the meshes, so a large yard mesh makes shadow
  edges softer.
- Without `EXT_color_buffer_float`, sunlit walls brighter than 1.0 clip to one
  flat colour by day. Not tried.
- A GPU that cannot render into a depth texture gets the Cinematic look with
  no shadows, and the look's notes say so.
- Flood strength rests on two assumptions, not measurements: a pixel bulb
  gives out 0.5 W evenly in every direction, and floods and pixels turn watts
  into light alike. The wash has not been compared with a photograph. Props,
  bulbs and lamp heads cast no flood shadows, and trim standing close to a
  wall may cast none either. Haze is a cone drawn over the scene, so where a
  beam meets a wall at a slant part of it can show past the wall's edge.
- Controller brightness and gamma were checked on made-up layouts only. Not
  modelled: what a controller keeps when xLights uploads nothing for it, the
  older Falcon uploader (before V4), the Minleon uploader, PWM port settings,
  the extra ports of a prop with several strings, and a controller's own gamma
  table. RGBW props in mixed white modes and multi-colour superstrings are
  close, not exact.
- At speeds other than 1x the browser's time-stretching smears short sounds:
  the picture runs about 10 to 25 ms of song ahead at 2x and 4x, and 20 to
  40 ms behind at 0.25x and 0.5x, on made-up data. The song-position jump at
  a speed change (12 to 49 ms of song) is not corrected.
- A glide or drag press tests mesh triangles in runs of 64. A mesh exported
  with its triangles in no spatial order costs about 23 ms a press at a
  million triangles.
- Playback falls behind somewhere between 250,000 and 500,000 nodes; see
  [big-shows.md](big-shows.md).

## Not checked yet

- Checked against test doubles only, not in a browser run: the folder picker,
  the folder-input fallback, a real folder or file drop, touch, the Status
  drawer, drag scrubbing on the timeline and the bar's auto-hide. The keys, the Models drawer and `F` were run on `/dev/ui.html`, not on
  the viewer with a show.
- Speed with a real show's song, in Safari, Firefox or iOS, or with a real
  media key; nobody has listened to a speed change or a frame step's fades.
- Real trackpad, mouse and touch input on the shipped viewer: the gesture
  rates were checked against test doubles, double-click glides on a made-up
  scene.
- Ctrl-click-drag on a Mac trackpad, Option+arrows in Safari and Firefox, and
  the shortcut sheet's wording on Windows and Linux.
- Aiming floods by touch or with a screen reader running; the roles and names
  were checked in Chromium's accessibility tree.
