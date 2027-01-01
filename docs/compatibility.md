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

Every model type xLights draws is drawn, all but a model with one of the
settings under [Models that are skipped](#models-that-are-skipped)
(`src-core/models/DisplayAsType.cpp`; a Model Group is drawn as its models):
Arches, Candy Canes, Channel Block,
Circle, Cube (also the cylinder shape), Custom, DMX Floodlight, DMX Flood
Area, DMX General, DMX Moving Head, DMX Moving Head Adv, DMX Servo, DMX
Servo 3D (also the legacy `DmxServo3Axis`), DMX Skull,
Icicles, Image, Label, Matrix (also Horiz Matrix and Vert Matrix),
MultiPoint, Poly Line, Single Line, Sphere, Spinner, Star, Tree (Tree, 360,
270, 180, 90, Flat, Ribbon), Window Frame and Wreath. A Sphere with
LowDefinition below 100 is drawn at full definition. xLights draws it
with fewer meridians and rings when its Low Definition Render preference is
on, a preference the viewer cannot read; the Status drawer flags each such
Sphere.

Image and Label are drawn as xLights' house preview draws them, with no
lights:

- An Image shows its picture, read from the show folder, on the model's
  square. Its node's channel sets the brightness, from OffBrightness at 0 to
  full at 255. A string type other than Single Color or Node Single Color
  draws the picture in grey, tinted with the node's colour. White As Alpha
  and Transparency apply. The picture is drawn as stored: like xLights, the
  viewer does not turn it by its EXIF orientation. A picture that is not in
  the show is drawn as xLights draws a missing one, a red box with a cross,
  and so is a WebP, AVIF, HEIF, ICO, JPEG XL or SVG picture, which xLights
  does not read and some or all browsers do. Every other picture the viewer
  draws is read the same way, since xLights reads them all through one
  loader: a view object's, a Custom model's background, a DMX Servo's and a
  mesh texture. Each is drawn as stored, and none is read from those six
  kinds of file. A picture the browser cannot decode is drawn as
  the red box too; that includes TGA, PSD, HDR, PIC and PNM pictures, which
  xLights reads and draws. The Status drawer names each file and says which
  of these it is.
- A Label shows its text in its text colour, in xLights' own bitmap fonts:
  the size is clamped to 8 to 40 and drawn with the nearest font at or below
  it (13 draws as 12). A character outside plain ASCII is a question mark
  per UTF-8 byte, as in xLights. The fonts are files of their own that the
  page fetches only for a show with a Label.
- In the Cinematic look both are drawn unlit: the sun and flood lamps do not
  shade them, and their bright parts bloom as the lights do.

In 2D layouts the layout's own background image, which xLights' 2D preview
draws behind everything, is not drawn.

### Models that are skipped

The viewer does not draw a model with one of these settings, though xLights
draws the first kind and tries to draw the last. The Status drawer lists each
one with the reason, and with it any model whose start channel, or a string's,
is chained to it.

- A start channel chained to a subbuffer submodel, to a model that is not in
  the layout, or in a circle. For the last two a model is still drawn when it
  is a string's own start channel, or when every string has its own and
  `StartChannel` places none.
- Counts only a damaged file has: a MultiPoint with no strings, a DMX Servo
  or Servo 3D with a servo, static or motion mesh count below 0, a Servo with
  more than 24 servos, or a Servo 3D with more than 1,024 static meshes. Any
  model with individual start channels (`Advanced="1"`) and a string count
  below 0, which xLights does not load either.
- More than 1,048,576 lights or strings in one model, a Custom model with a
  grid of more than 67,108,864 cells, and the models that take the layout past
  2,097,152 lights, those of every preview counted and three for each light of
  a Tree Ribbon (`src/core/geometry/limits.ts`). xLights has no limit and runs
  out of memory. The largest show tried has 750,000.

### DMX models

The eight DMX models draw what xLights' house preview draws from their
channels, in place of lights: a Floodlight a disc (a cone in a 3D layout), a
Flood Area a rectangle (a pyramid in 3D), a General a white frame with a bar
per channel, a Servo its pictures, moved by each servo's channel, a
Moving Head its `DmxStyle`: a head seen from above (Top) or the side (Side)
with a flat beam, a frame of channel bars (Bars), a head beside its bars
(TopBars, SideBars), or a small head on a yoke with a four-sided beam (3D),
a Moving Head Adv its base, yoke and head meshes with a four-sided beam, a
Servo 3D its static meshes and the meshes its servos move, and a Skull
xLights' skull, its jaw and its eyes, moved by its servos, the eyes in the
colour of its RGB channels. A
channel setting that names a channel the model does not have draws xLights'
red cross. A pre-2020 model saved as `DisplayAs="DMX"` is drawn as the type
its `DmxStyle` names, as xLights converts it: `Flood Light` a Floodlight,
any moving-head style (or none) a Moving Head, and `Skulltronix Skull` a
Skull. Each type is checked against xLights' own drawing code, vertex by
vertex and frame by frame, in 3D and 2D (`test/xlights-oracle.test.ts`).

In a 2D layout the lights and pictures lie on the plane z = 0, and xLights'
depth test decides which DMX shapes stand in front of them. The viewer gives
each shape the same z, so in the xLights look:

- A Moving Head, a Moving Head Adv, a General, their red crosses and a
  Floodlight's are about half a unit in front of the plane. They cover any
  light or picture they overlap, whatever the draw order.
- A Skull lies between 0.04 behind the plane and 0.11 in front of it, and its
  red cross just in front. A Servo 3D's meshes lie within about 0.05 on
  either side. The parts in front cover a light drawn after them, and a light
  covers the parts behind.
- A Servo's pictures, a Floodlight's disc, a Flood Area's rectangle and the
  red cross of a Servo or a Servo 3D are on the plane itself, where the later
  draw covers the earlier.

The Cinematic look draws the lights of a 2D layout over the DMX shapes they
cross, a Moving Head or a General included. It draws each bulb nearer the eye
by the radius the bulb has on screen, which is more than that half unit for
all but the smallest bulbs seen close up.

In a 3D layout the Cinematic look draws a beam, or a flood's cone, as light
in the air: the lights and beams behind it show through it, it shines over a
picture or a Label behind it, and what stands in front of it hides it.

A 3D layout is drawn with the depth values xLights has on a Mac, which cuts
off what is nearer the eye than 2 units and keeps that near plane at every
distance. On Windows xLights has it at 1 unit, with depth steps twice as
coarse. From far away xLights speckles: at 10,900 units, where an upright
phone sees the demo's yard from, its steps are 3.5 units, so a panel 3 units
in front of a wall flickers through it. Once something drawn is 4,096 units
away the viewer moves the plane out, and its panel stays in front. Lights
that lie almost on top of one another can then come out in another order than
in xLights ([internals.md](internals.md) says where the plane goes).

How each type draws:

- In 3D a Floodlight's or Flood Area's beam is `DmxBeamLength` times the
  smaller of the box's width and height, and the box's depth scale stretches
  it again, as in xLights.
- A Servo's pictures come from the show folder. A picture the viewer cannot
  find or read (a WebP among them), or one larger than the GPU's biggest
  texture, is left out as xLights leaves out a missing one: a servo with
  neither of its two pictures draws a red cross. The Status drawer names
  each picture left out.
- A Servo channel at 0 holds the position of the frame drawn before, as
  xLights' preview does. After a seek, that is the frame on screen before the
  seek.
- A Moving Head turns from where the frame drawn before left it, by at most
  each motor's `SlewLimit` degrees a second (scaled by its speed channel,
  when it has one), as xLights' preview does while a sequence plays. A frame
  more than half a second from the one before, or before it, jumps straight
  to its channels' angles. So the first frame drawn after a show opens shows
  the head at rest, and the next one turns it; with no slew limit a head
  points where its channels say from the second frame on.
- A Moving Head's beam colour comes from its RGB, CMY or colour wheel
  channels (white with none), scaled by `MhDimmerChannel`, and the beam is
  drawn only while the shutter channel is open. Pan and tilt read their coarse
  and fine channels over their range of motion, turned by their zero
  orientation and reversed when set. The motors' limits, home orientation and
  upside-down settings, and the beam's orientation and Y offset, are read but
  move nothing: the plain Moving Head's preview does not use them.
- A Moving Head Adv draws the `.obj` files its base, yoke and head name,
  found as xLights finds them: a path that holds `/meshobjects/` names one of
  xLights' own meshes, and any other file is looked for in the show folder
  and then among xLights' own by its name. The viewer ships the two sets of
  moving head meshes xLights has (SimpleMovingHead and MovingHead3D) and
  fetches them only for a show that draws them. A head with no mesh settings
  gets the SimpleMovingHead meshes, as a new one does in xLights. A file the
  viewer cannot find draws nothing, as in xLights, and the Status drawer
  names it. Each mesh's scale, offsets, rotations, brightness and MeshOnly
  (a wireframe) apply; its Width, Height and Depth do nothing, as xLights
  overwrites them when it loads the file.
- The Adv's beam is `DmxBeamLength` times the largest side of the mesh that
  sets the model's size, `DmxBeamWidth` degrees wide, turned by
  `DmxBeamOrient` and raised by `DmxBeamYOffset`. Until that mesh has
  loaded the beam has no length, as in xLights. Its colour, dimmer, shutter
  and motors read as a Moving Head's, and its position zones set a channel
  to a value while the head points inside a pan and tilt range, as the house
  preview does. The orange ring xLights draws at the yoke while a zone
  applies is not drawn: xLights draws it only with its Show Zone Indicator
  view setting on, which is off until a user turns it on.
- A Servo 3D draws the `.obj` files its static and motion meshes name,
  found as an Adv's are. Each servo moves its own motion mesh, turning it
  about the servo's pivot or sliding it along an axis, unless Servo Linkage
  sends it to another mesh; Mesh Linkage makes a mesh ride on the motion of
  the mesh it names, up a chain of links (a loop stops after as many links
  as there are motion meshes). Where a static mesh and the motion mesh of
  the same number are both missing, each draws xLights' red cross in its
  place; one missing beside one that has loaded draws nothing. A Servo 3D
  whose servos need more channels than the model has draws only the red
  cross. The channel count rises to two per servo (one at 8 bits), as
  xLights raises it, and at 8 bits every servo's limits are held to 255.
  More than 24 servos are held to 24. A negative servo, static or motion
  count is skipped, and so is a Servo 3D with more than 1,024 static
  meshes, which xLights would draw (its settings stop at 24; a hand-edited
  file can hold more).
- Each mesh that sets a Servo 3D's size sets it again every time it draws,
  so when two such meshes of different sizes have loaded, xLights resets
  the model's scale to 1 on every frame and the viewer draws it at scale 1
  too. A Servo 3D is clicked by the box of the last mesh that sets its
  size, as an Adv is.
- A Skull with no mesh settings draws xLights' own Skull meshes (head, jaw
  and two eyeballs, 0.5 MB with the head's texture as the viewer packs
  them), fetched only for a show with a Skull and after its first frame, so
  the Skull appears a moment into the show. Mesh settings it does
  have are found as an Adv's are, and keep their brightness, scale and
  rotation as written, as xLights keeps them. Once the head has loaded,
  every mesh is scaled so the head is one unit wide and the eyes sit at
  xLights' fixed places on it. The jaw, pan, tilt, nod and eye servos each
  apply only while their Has setting is on, each turned by its
  orientation; the eyes take the RGB channels' colour with the model's
  transparency, or black with its black transparency when the Skull has no
  colour. The eye brightness channel is only checked against the channel
  count, as in xLights. The Skull keeps the model's box for clicking.
- A model with a `MotionParent` moves with the part of the DMX model it
  names, on every frame, as xLights' house preview moves it: a DMX Servo's
  Servo N, a Servo 3D's Mesh N (one per servo with a motion mesh), a
  Skull's Head or Jaw. Any model can follow: its lights and circle discs, an
  Image's picture, a Label's text, a Custom model's background (an inactive
  model's too) and a DMX model's shapes all move, and a DMX model that
  follows can be followed in turn, up to eight models up, as in xLights. The
  parent moves its followers whether or not it is active. The parent is
  found by its name as written, then trimmed of spaces and tabs, among every
  model of the layout, as xLights finds it: one in another layout group
  moves its followers too. The house preview never sets that model's
  channels, so its parts move as every channel at 0 moves them (a Skull's
  head still turns by its orient angles), and the frame's values on its
  channels do nothing. A part the parent does not have moves nothing, a
  parent the layout does not have leaves the model where it is, and a model
  that names itself, as written or once trimmed, is ignored, as in xLights;
  the Status drawer names each, and a chain cut at eight.
- A Skull servo the file does not have, on an 8-bit Skull, has both its
  limits held to 255, so xLights divides by zero and draws nothing of what
  that servo moves: the whole skull for the pan, tilt or nod servo, the jaw
  for the jaw servo, both eyes for an eye servo. The viewer draws the same
  parts, and frames the Skull round them.
- An Adv, Servo 3D or Skull `.obj` that is empty, whose faces name missing
  vertices, or with a vertex past the range of a float draws what xLights
  draws of it, and the Status drawer says what is wrong. The view, the ground
  and the click box go by the model's other meshes. Its size is still read as
  xLights reads it, so an Adv whose size mesh is empty has a beam tens of
  millions of units long in both.
- The lines of a mesh's `.obj` (`l` records), the Adv's and a house Mesh's
  alike, are drawn as thin black lines in the xLights look, as xLights draws
  them with the mesh's faces; SimpleMovingHead's meshes have them. The
  Cinematic look leaves them out.
- In the Cinematic look the meshes of an Adv, a Servo 3D and a Skull are
  lit as a house mesh is but cast no shadow. In a 2D layout their Cinematic
  shading only approximates the xLights look's, which lights them by the
  model's turn alone.
- A legacy `DmxMovingHead3D` is drawn as a Moving Head Adv, as xLights
  converts it when it loads it: its base mesh becomes the yoke, its head
  takes xLights' MovingHead3D head mesh, and its beam is 1.275 times as long
  and starts from the head's middle.
- A Moving Head with `DmxColorType` 3 (no colour) in a bars style crashes
  xLights; the viewer draws its bars in the pan, tilt and white colours.
- A DMX model whose `StringType` is a multi-channel type such as `RGB Nodes`
  (current xLights saves `Single Color White`) ends 3 channels past its
  `DmxChannelCount`, as in xLights, because each of its channels is read as a
  4-channel RGBW node. A model chained after it with `>Model:1` starts there.
- Clicking, the selection outline and flying to a DMX model use its whole
  box, as xLights selects it, so a model with one channel or none is found
  where it is drawn. A Moving Head Adv is clicked, as in xLights, by the
  box of the mesh that sets its size, that mesh's own size times the
  model's scale at the model's centre, once the mesh has loaded (before
  that, and while it draws its red cross, by the fixed box). In a 3D layout
  the box turns with the model; in 2D it does not. The selection outline,
  flying to it, the opening camera and the Cinematic ground take in the
  whole space its meshes can turn through. For a Servo 3D and a Skull they
  take in its meshes with every channel at 0 and at 255; a servo whose
  travel swings a mesh further between those ends can leave that box.
- In the xLights look the shapes draw in the preview's model order with
  everything else (see below). In the Cinematic look they are drawn at their
  own brightness, the bloom spreading the bright ones, and they do not light
  the house. A DMX model cannot be made a flood lamp.

## View objects

Every view object xLights draws is drawn, as its house preview draws it and
in the same order: Mesh, Gridlines, Image (the view object, not the Image
model), Terrain and Ruler in 3D layouts, and Controller objects in 2D and 3D
layouts. xLights draws none but Controller objects in a 2D layout, and
neither does the viewer. An inactive object is not drawn.

- Gridlines: the lines, their colour, the centre axis lines and the arrow
  pointing to the front. xLights adds a 2,000 by 1,000 green grid to every new
  3D layout, so most 3D shows now show it.
- Image: the picture, with its brightness and transparency, read as an
  Image model's is. The viewer finds
  it among the show's files by its path, or by its file name as it finds a
  mesh's. A picture that is not there leaves the object out, with a note in
  the Status drawer; one that cannot be read, a WebP among them, draws
  xLights' red box.
- Terrain: its grid in the grid colour and its picture, each unless hidden.
- Ruler: the magenta line between its two ends.
- Controller: drawn when its Visibility is Always, it is active and its
  controller is in `xlights_networks.xml`. The house preview shows no other
  Visibility; xLights' layout tab does. The object is named for its
  controller, as xLights names it, so two objects on one controller are one,
  the later in the file. In 3D it is xLights' own enclosure mesh, shipped
  with the viewer and fetched only for a show that draws one, placed, turned
  and scaled as the object is. If the mesh cannot be loaded, xLights' plain
  shaded box is drawn instead, with a note. In 2D it is the box's flat
  footprint with a lighter outline, drawn over the lights it covers, as in
  xLights, except a model with the blended circle pixel style, Transparency
  or Black Transparency, which xLights draws after it. In both, a small lamp sits at the top right of the front. With
  Show Label on, the controller's name is written across the front in white
  in xLights' size 20 bitmap font (a character outside ASCII is question
  marks, as on a Label), fitted to the face and then sized by Label Size (25
  to 400 percent). The font is fetched only for a show that draws a label.
  xLights tints the body and the lamp by whether the controller answers a
  ping. The viewer pings nothing, so both are always the grey xLights uses
  before it knows.

The viewer draws at most 10,000,000 vertices of grids and terrains, which one
terrain of 1,000 by 1,000 points with a picture nearly fills. One that does
not fit after those before it is left out, with a note in the Status drawer.

In the Cinematic look the pictures are lit surfaces, as a house mesh is: lit
by the show's lights at night and by the sun by day, casting no shadow. Their
own alpha blends as in the xLights look, so a soft or cut-out edge stays soft
at transparency 0 too. The
grid and ruler lines are lit and dimmed as a MeshOnly mesh's wireframe is, so
at night they all but disappear. A controller's enclosure is lit and casts a
shadow as a house mesh does, and its label is lit as a picture is. In a 2D
layout its flat body, lamp and label are lit the same way, and the lights
draw over the body, since the Cinematic look draws every light after the
house. A view object drawn in the plane of one drawn before it covers it, as
in the xLights look: a Terrain's grid shows on its picture. The ground
sits under the lights, meshes and pictures, so a grid, a ruler or a
controller's enclosure below all of them is hidden under it. A show with
nothing but enclosures has its ground under those. A flood lamp aims itself
at the house meshes, whatever enclosure or picture stands in between.

## Start channels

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
xLights app shows it. The exception is a run of several models that each name
a submodel of another: xLights loads its models on several threads and can put
such a run on other channels each time it opens the show. The viewer always
places the model that is named first.

The stored start channel of a model on a controller port or on No Controller
is not where xLights draws it. Between the second and third of those passes
xLights runs `ModelManager::ReworkStartChannel`, and the viewer runs it too.
A model with a Port and a Protocol on a controller of the networks file is
given `!Controller:channel`: the models of each port follow one another in the
order their `ModelChain` gives (a model chained to a model that is not on its
port starts the port; two models with no chain share its first channel), DMX
models start at their own `channel`, and the ports go in the order of
protocol and port number (a controller whose capabilities say
`DMXAfterPixels` puts its serial ports last). A controller with
`AutoSize="1"` is then resized to hold them, which moves every controller
after it, and every model whose start channel names a controller or a
universe; the models on No Controller are placed after the last channel
anything else uses, in name order. A second model on an LED Panel Matrix port
is moved to No Controller. A model with a Port but no Protocol, or the
reverse, keeps its stored channel.

Two settings give each string of a model a place of its own:

- On a LOR Enhanced port a unit ID has 170 pixels, and every string after a
  model's first starts on the port after the one the last string ended on
  (one unit, or two with `LORPortPixels="340"`). The model after it on the
  controller starts past those gaps (`Model::GetLOREnhancedRuns`).
- An `AutoSize` controller with `UPS="TRUE"` gives each string universes of its
  own, 510 channels at most, each only as large as what the string puts in it.
  A model whose start channel names a universe, and every controller after,
  follows those sizes (`ControllerEthernet::SetChannelSize`).

So a model's channels follow the rules and the controller list of the
xLights version the viewer follows (see `src/core/controller-caps.ts`), not
only the start channel the file stores. Each model this pass moves off the
channel the file's own start channels give it is counted in one note in the
Status drawer, which names the first five with both channels
(`Flood 1 -> 451`). Another note counts the `AutoSize` controllers whose
channel count it changed, with both counts (`Roof 300 -> 1`): one with no
model on any port gets a single channel, as in xLights, and Send to lights
then sends it that one. A show with nothing changed gets neither note.

A layout saved with the Save button of xLights' Layout tab has nothing to
move, as a rule: with any controller on Auto Layout, xLights runs this pass
before it writes the file. Its other ways of saving do not (Ctrl+S, the
prompt on closing, the `saveLayout` command). A file they write soon after
xLights resized a controller can hold a channel it had not worked out again,
for a model on No Controller, and that model moves when the show is next
opened. A folder saved by an older xLights, or edited by hand, can move too.

A sequence rendered before a move has its data on the old channels, and the
viewer reads it on the new ones. A moved model, or every model after a
resized controller, can then show another model's colours or stay dark until
the sequence is rendered again in xLights. By its source, xLights does the
same when the show's channel count still matches the `.fseq`; when it does
not, xLights drops the rendered frames and shows nothing until you render.

A controller with no `Name` attribute is named as xLights names it,
`Controller_`, then `Controller_1` and on, so it never takes a model that
names no controller.

A controller's capabilities come from xLights' own `resources/controllers`
(`src/core/controller-caps.ts`), looked up the way xLights looks them up
when it loads a controller (`Controller::SearchForNewVendor`): a controller
saved under a name xLights has since changed (HinksPix `PRO` for the
`PRO V1/V2`, the vendor `Holiday Coro` for `HolidayCoro`, a variant's old
name) gets the capabilities, and the vendor name, of the one it is now. A
controller whose names find nothing there has no capabilities, as in xLights,
and is laid out without them. When it has a vendor and a model, and the pass
moved a model on it or changed its size, one note in the Status drawer names
it, since a newer xLights may know it.
The same resolved vendor picks the per-port brightness rules of the cinematic
look.

Where the viewer cannot count channels the way xLights does, it keeps the
start channels or the size the file gives rather than guess, and the Status
drawer says so:

- A controller with a model on a port that the viewer cannot draw (one of
  [those that are skipped](#models-that-are-skipped)) keeps the start channels,
  chains and size the file gives it, where xLights counts that model's
  channels and lays the ports out again. A model xLights cannot load either (an
  unknown or empty `DisplayAs`) is absent from the pass in both.
- The models on No Controller keep their stored start channels when a
  controller was kept as above, when any model the viewer cannot draw is in
  the layout (the last channel in use is then not known), or when there is no
  `xlights_networks.xml` or it is in the legacy form of bare `<network>`
  elements, which xLights converts to controllers and the viewer does not
  (the controllers, and the channels they take, are not known).
- An `AutoSize` controller with `UPS="TRUE"` keeps its size when a serial port
  comes after more universes than xLights counts for the models before it.
  xLights then writes to a universe past the last one, so what it does is not
  defined. It takes a model of one string, such as Arches with gaps between
  its arches, whose channels fill more universes than its nodes.
- An `AutoSize` controller keeps its size when its ports take more than
  4,194,304 channels, the most a sequence can have here, or when the show's
  controllers would gain more than 63,999 universes between them. Only a
  damaged or hand-made file asks for that, for example with a DMX channel
  number in the millions, or a MultiPoint whose start nodes go down.

Live output to DDP controllers sends each controller the channels it holds
after this pass, so a resized `AutoSize="1"` controller and the ones after it
get the sequence's channels xLights sends them.

### Strings with start channels of their own

With `Advanced="1"` each string of a model starts at its own start channel
(`String1`, `String2` and on), written in any form `StartChannel` takes. Most
model types draw each string from its own. As in xLights, a MultiPoint,
Icicles, a Cube, a Window Frame, an Image, a Label and a DMX model draw
everything from `String1`, and a Custom model from the lowest of them all.

- A Tree whose `exportFirstStrand` is above 1 counts every strand from that
  one, which sits at channel 1 wherever the tree's strings start. A strand
  before it goes on after the tree's own channels.
- `>Model:1` on such a model follows the last channel any of its strings
  reaches, and `@Model:1` starts at its lowest.
- A string with no start channel, or one xLights cannot work out, starts at
  the number after the colon, or at channel 1. The model is drawn, with a
  warning that names the string, and a model chained to it falls back too.
  That is so for a string that names a chained model, or one later in the
  alphabet, when its own model has a plain `StartChannel`: xLights works those
  out in name order, once, before any chained model.
- On a controller port or on No Controller xLights drops them, and the strings
  run end to end from the channel it gives the model, which the Status
  drawer's note adds (`Arches 40 -> 1 (strings end to end)`). It still counts
  the model with the gaps its strings had, so the next model on the port
  starts past them.

A string that counts from its own model (`String2="@Arches:10"` on Arches)
moves again with every recalculation in xLights, and can start on another
channel each time xLights opens the same show, as it loads the models on
several threads. The viewer gives it one channel. Two such cases can miss
xLights' every time: a Cube, and a model that also chains its `StartChannel`
to one model and a string to another.

A file made with tens of thousands of strings that each follow another model
of one long chain can take a minute to work out as xLights does. The viewer
stops going over such models after about a second, and a note in the Status
drawer says that some models may be on the wrong channels. A yard of 200,000
pixels with 8,400 strings in one chain takes 2% of that.

## Drawing order

The xLights look draws models in the house preview's order: back to front by
their centres through the camera, or in 2D by their z alone, with ties in the
order the preview lists the models (by name, inactive models included). One
order covers everything a model draws: its lights, a Custom model's
background, an Image's picture, a Label's text and a DMX model's shapes. A
model with the blended circle pixel style, or any Transparency or
Black Transparency, is drawn after the others and after the meshes' solid
parts, as xLights' transparent program draws it. Lights of the two circle
styles are discs of triangles lying in their model's plane, so a turned
model's discs are ellipses. A disc has one triangle per unit of PixelSize, at
least 16 and, unlike xLights, at most 512: a larger PixelSize draws a disc of
the same size with fewer rim steps. On an arch, line, icicle or cane whose
two ends are at one spot, xLights' float rounding changes the size of the
discs with where the model stands (a quarter too small on an arch 1,200 units
out); the viewer draws them at the size without it. The oracle test checks
each model's program and every disc triangle against xLights. The order is
checked against a port of the preview's sort, not against xLights itself.

Inside one model the lights of every style but Square are drawn back to front
in a 3D layout, as in xLights, and all others in node order. xLights draws a
Tree, a Sphere and a Cube of those others from both ends inwards, a run of
nodes in one column of the model's buffer at a time (`Model.cpp`,
`NodeRenderOrder`). Where the blended lights of one overlap in a 2D layout,
another light than in xLights can be on top.

A 2D layout's models lie in one plane, drawn at one depth as in xLights, so
where two of them meet the one drawn later is on top at every zoom. The DMX
shapes that stand off that plane are listed under [DMX models](#dmx-models).
In a 2D layout xLights' house preview scales each PixelSize by its window's
size over the layout's virtual canvas; the viewer draws points and discs at
PixelSize, as the 3D preview does.

Where xLights differs between a Mac and Windows, the viewer follows the Mac:
every square and smooth light is drawn one pixel larger than its PixelSize,
where Windows does that for smooth ones only. Edges are smoothed with the
samples the browser gives, 4 in Chrome, where xLights on a Mac asks for 2.

xLights leaves a mesh's see-through textured part unlit when a faded picture
was drawn just before it, because the picture's transparency is still set.
The viewer lights it.

A Custom model's background image (`CustomBkgImage`) is drawn in the xLights
look as xLights draws it: behind the model's back layer, at its scale,
brightness and transparency, before the model's lights. The oracle test checks
the quad and its settings against xLights. An image the show folder does not
hold, or that cannot be read (a WebP among them), draws nothing, as in
xLights, and the Status drawer names it. An
inactive (`Active="0"`) Custom model's lights are not drawn, but its
background image is, as in xLights. An inactive Image or Label model is drawn
as an active one is, since xLights draws it too; the Status drawer's list of
inactive models leaves it out. The Cinematic look does not draw these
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
- The exact-colour gate (`/dev/gate.html`) in the xLights look. It is a
  renderer-versus-`src/core/color.ts` check: it reads back the pixels the
  renderer draws and compares them with the bytes `color.ts` computes, so it
  says nothing about xLights. The colours xLights itself draws are compared
  in `test/xlights-oracle.test.ts` (docs/development.md, "The xLights oracle").
- Time of day at Night drew the same pixels as before the slider existed;
  Dusk and Day, sun shadows and flood lamps were checked by eye.

Much of the interface was checked on `/dev/ui.html`, which runs the whole
interface on a stand-in player, and with test doubles.

## Known limits

- The Cinematic look is this viewer's own rendering, not xLights'.
- Light positions follow xLights' geometry code and are tested for channel
  tiling (every model's nodes cover its channels once, with no gap). They
  have not been compared pixel for pixel with an xLights screenshot.
- In a 2D layout xLights draws the red box and cross of an Image with a
  missing picture without flattening it, so a model turned about x or y keeps
  depth in its lines; the viewer flattens them, as it does the picture. Where
  such an Image crosses lights, which of them is in front can differ.
- A Terrain is drawn flat, whatever heights its layout stores. The xLights
  commit the viewer is checked against (`tools/xlights-oracle/XLIGHTS_COMMIT`)
  zeroes them when it loads the layout, so its preview shows the terrain flat
  until it is edited there, and the viewer draws it as loaded.
- A `MotionParent` chain that comes back round (a model that follows itself
  through others, or follows a model in such a loop) is refused: every model
  in it or leading into it stays at its saved position, and the Status
  drawer names the loop. xLights follows the loop round eight times and
  draws the result.
- A model that follows a moving part is drawn, picked, outlined and flown
  to where the part has moved it on the frame shown, and a flood lamp made
  of its lights moves with them, still aimed at the point it was aimed at.
  The preview sorts it by its saved position, as xLights sorts it
  (`ModelPreview::Render`). A moved DMX shape, picture or text is picked
  and outlined by its saved box moved by the part, so the box can be looser
  than the shape.
- Picking a light ignores the house mesh, so a light behind a wall can be
  picked through it.
- A fly-to frames the model in the whole window, so the bottom of a low prop
  can sit under the control bar.
- By day only the house meshes and the controllers' enclosures cast shadows;
  props, bulbs and the ground cast none, and translucent materials let the
  sun through. The sun follows the opening camera's heading, so a layout whose
  first saved camera faces the back of the house is lit from the back.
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

- View-object pictures were drawn in Chromium only, from a made-up PNG. The
  viewer sets a picture's EXIF orientation to "as stored" in its bytes before
  the browser decodes it (src/core/exif-orientation.ts), and e2e/dev.spec.ts
  decodes a turned JPEG and PNG that way in Chromium; no phone photo has
  been tried, nor Safari or Firefox.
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
