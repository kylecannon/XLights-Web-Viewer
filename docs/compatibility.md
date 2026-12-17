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
shape), Custom, Icicles, Matrix (also Horiz Matrix and Vert Matrix),
MultiPoint, Poly Line, Single Line, Sphere, Spinner, Star, Tree (Tree, 360,
270, 180, 90, Flat, Ribbon), Window Frame and Wreath. A Sphere with
LowDefinition below 100 is drawn at full definition. xLights draws it with
fewer meridians and rings when its Low Definition Render preference is on, a
preference the viewer cannot read; the Status drawer flags each such Sphere.

Not supported yet: the DMX models, Image, Label, and the Gridlines view
object. They are skipped, and the Status drawer lists each one with the
reason. In 2D layouts the layout's own background image, which xLights' 2D
preview draws behind everything, is not drawn.

Individual start channels (`Advanced="1"`) are drawn only for a model with one
string whose `String1` is written the same as its `StartChannel`. Icicles,
which places every string from `String1`, draws any number of strings on that
condition. Poly Line also draws one string that starts elsewhere. Arches and
Single Line skip any model that has them. Every other model with them is
skipped and listed in the Status drawer.

A start channel chained to another model (`>Model:1`, `@Model:1`) resolves
as xLights resolves it, also when it names a submodel (`>Model/Sub:1`). A
range submodel of the Default or Stacked Strands buffer style counts as the
channels its nodes have in its parent. xLights never computes the start
channel of a Keep XY submodel, so a model chained to one is drawn on xLights'
fallback channel, with a warning, as in xLights. A model chained to a
subbuffer submodel is skipped and listed: that submodel's nodes come from the
parent's buffer coordinates, which the viewer does not keep. Start channels
are resolved in the three passes xLights runs when it opens a show folder, so
a chain through a submodel whose parent is itself chained lands where the
xLights app shows it. xLights' rewrite of the start channels on controller
ports it lays out itself (`ReworkStartChannel`) is not ported.

The xLights look draws models in the house preview's order: back to front by
their centres through the camera, or in 2D by their z alone, with ties in name
order. A model with the blended circle pixel style, or any Transparency or
Black Transparency, is drawn after the others and after the meshes' solid
parts, as xLights' transparent program draws it. Lights of the two circle
styles are discs of triangles lying in their model's plane, so a turned
model's discs are ellipses. The oracle test checks each model's program and
every disc triangle against xLights. The order is checked against a port of
the preview's sort, not against xLights itself. In a 2D layout xLights' house
preview scales each PixelSize by its window's size over the layout's virtual
canvas; the viewer draws points and discs at PixelSize, as the 3D preview
does.

A Custom model's background image (`CustomBkgImage`) is drawn in the xLights
look as xLights draws it: behind the model's back layer, at its scale,
brightness and transparency, before the model's lights. The oracle test checks
the quad and its settings against xLights. An image the show folder does not
hold draws nothing, as in xLights, and the Status drawer names it. An
inactive (`Active="0"`) Custom model's lights are not drawn, but its
background image is, as in xLights. The Cinematic look does not draw these
images.

`ShadowModelFor` changes nothing that is drawn. xLights reads it only in its
layout panel and controller tree, and the viewer ignores it.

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
