# Internals

How the clock, the lighting and the camera work, for anyone changing them.
Known limits are in [compatibility.md](compatibility.md#known-limits).

## The clock and the song

The frame shown is `floor(time * 1000 / stepMs)`, clamped to the sequence.
The song is decoded once and the buffer is kept (`src/web/audio.ts`).

- **At 1x** it plays from an `AudioBufferSourceNode` started at a known
  context time; the clock is that start plus the context's audible time
  since, so sound and picture are sample-exact. 1x went back to this from the
  audio element because the element put the sound 40 to 50 ms later on a
  real show. It was not late on a made-up click track, and why is not known.
- **At other speeds** it plays a 16-bit WAV of the same samples through an
  audio element (`playbackRate`, `preservesPitch`) routed into the page's
  AudioContext. The clock follows the context's audible time at the speed,
  holds after a play or seek until the element starts, and is pulled toward
  the element's `currentTime` when they drift more than 8 ms of song apart.
- **A speed change while playing** hands over with no gap. To another speed,
  the buffer and the picture carry on while the element starts muted; once it
  moves, the buffer stops and the element is heard where their positions
  meet. The new speed is heard about 0.3 s after it is chosen (0.5 s the
  first time on a 7-minute song, while the WAV is built). Back to 1x, a
  buffer source starts 20 ms after the change from where the element is.
  Within the last second of the song a change from 1x is not handed over.
- **Seeks.** Previous/next section and the 5 s arrow seeks start from the
  clock's time at the key press.
- **Outside controls.** A pause from a media key, the system's Now Playing or
  unplugged headphones pauses the lights with the song at speeds other than
  1x; a play from outside is refused at any speed.
- **Channels.** A song with more than two channels is folded to stereo in the
  WAV as the speakers fold it at 1x (quad and 5.1; other layouts keep the
  first two).
- **Memory.** At 1x the song is held once, as floats (about 23 MB per minute
  of stereo at 48 kHz). The WAV is built the first time another speed is
  chosen, about 5 ms of work at a time between frames, adds about half that
  again, and is kept until the next song loads.
- **A song still downloading** (the demo's). `AudioClock.load` takes the start
  of the file and `grow` a longer start, or all of it, while it plays. An MP3
  cut off anywhere decodes to the same samples as the whole file, but for its
  last few (12 in Chrome, about 530 in macOS's own decoder), so the last 50 ms
  of a part are not played. The new buffer takes over from the old on a whole
  sample 20 ms ahead, at the position the clock's line gives there, and the
  line is not touched. Past the end of what is here `TailClock`'s timer runs
  the lights on, and `songGrew` puts them back on the song. The player decodes
  again at each half as much more, or when under 4 s are left: seven decodes
  in all at 0.4 Mbit/s, four at 1.6. `e2e/dev.spec.ts` checks both facts in the browser: the cut
  decodes the same, and the sound of a song that grows twice is the song,
  sample for sample. Firefox and Safari are not checked; one that decodes a
  cut differently would be heard to blip as the song grows.
- **How much of it to wait for** (`src/web/demo/song-feed.ts`): 8 s, or what
  leaves the rest, coming 1.25 times slower than it has been, ahead of the
  time that plays. At 0.4 Mbit/s that is 8 s, and at 0.1 Mbit/s about half
  the song.
- **Volume** is a gain between the song bus and the speakers
  (`setSongVolume`), gliding over about 20 ms. A recording taps the bus
  before it.
- **Keep-alive.** A -120 dBFS constant goes straight to the speakers while
  the page is in use, so a muted song does not let Chromium park the output
  and unmuting is heard at once.
- **Frame step sound** (`src/web/frame-sound.ts`) copies the frame's samples
  out of the decoded song and plays them through the song's gain node, so no
  second copy of the song is kept.

## What comes after the first frame

A show goes on screen once everything its first frame needs is here. The
visitor's own files are on their computer, and the main script reads them
(`src/web/dmx-meshes.ts`); xLights' meshes and the Label fonts come from the
site, and `Player.fetchEarly` asks for all of those at once. The script that
fetches them is a separate one (`src/web/site-code.ts`), which the page asks
for a second after it has loaded, so a tab left open while the site changes
has it already. The large meshes, the Skull's (0.5 MB), wait until the show
plays:

- `planDmxMeshes` (`src/web/builtin-meshes.ts`) calls a built-in late when its
  pack is over 64 KB, or when only models waiting for one of those draw it,
  as the Skull's eyes. A mesh in the show folder is never late.
- They wait for a song still downloading, which is needed sooner.
- `LateMeshes` (`src/web/late-meshes.ts`) downloads them together, counting
  bytes, and unpacks them in one web worker (`mesh-worker.ts`), since the head
  and jaw take about 80 ms. A failed download is tried again once after 2 s;
  20 s with no data is a failure. A retry asks the server and not the
  browser's cache, which may hold the failure
  ([deploying.md](deploying.md#response-headers)).
- The player gives the renderer one mesh an animation frame, so no upload
  adds to another. A model shows none of its meshes until all are here or the
  rest have failed (`DmxGpu.setHidden`): the eyes alone are no Skull. After
  that second failure a mesh that lacks only its picture is drawn in its
  material's plain colour, and **Try again** asks for what is missing.
- Everything placed by a mesh's size (the opening camera, the ground, flood
  aims, the box a click lands in) is final at the first frame, because the
  sizes ship in the script (`src/web/meshpacks/index.ts`).
- Opening the same show again, or reloading it, draws the meshes it has at its
  first frame.

The demo show uses all of this. The page's own part of it is 5 KB of script
(`src/web/demo/plan.ts`: the sequence's size, its blocks and the files the
first frame draws). The code that makes the yard, 75 KB, goes only to the web
workers, and the song is the only download beside it. Once the first worker
answers, the page asks for the meshes and fonts. The Skull that sings comes
after the song, and the show is laid out to do without him until then: at
0.4 Mbit/s he arrives 49 s into it.

`PlayerState.arriving` lists what is on its way, has failed or is held back,
and is empty once the show is all there; `src/web/arriving.ts` has every
sentence the page says about it. It never goes through `state.report`: a new
report means another load to the page. `Player.settled()` resolves when
nothing is on its way, and the browser tests wait for it
(`waitReady` in `e2e/helpers.ts`).

## From the sequence to the lights

- **Reading ahead.** `FrameCache` (`src/web/frames.ts`) keeps the next 24
  frames read. xLights writes a sequence in compressed blocks of two frames
  or more, more the longer the song, and a frame needs its whole block.
- **Decoding** a block is done in a web worker (`src/web/block-worker.ts`),
  which `src/web/block-queue.ts` gives one block at a time. The others wait
  in the page. At each turn all of them are asked whether they are still
  needed, the newest first, and one that a seek or a drag has left behind is
  dropped; the oldest of the rest goes next. At 200,000 pixels a block takes
  about 7 ms with two frames in it and 122 ms with 38 (M1 Max). The first one
  of 4 MB or more decoded that has to wait starts a second worker, so a drag
  need not wait for a block it has passed. The page decodes a block itself
  when it is under 256 KB decoded, while the worker starts, when no worker can
  run, and until it is reloaded once each worker has died or lost a block on
  the way there or back. The script for this comes
  with the one above (`src/web/site-parts.ts`), and puts the worker to use in
  `pageDecoder` (`src/web/zstd.ts`), which the page opens every sequence with.
- **Colours.** `Show.fillColours` (`src/core/show.ts`) gives every node its
  colour. A node whose red, green and blue each follow one byte is read
  through tables, which `makeNodeColourPipeline` (`src/core/color.ts`) makes
  from the ported functions; RGBW, superstring and strobe nodes, and any whose
  channels are not stored in one run, go through those functions themselves.
  `test/colours.test.ts` checks that both give the same bytes.

## Controller brightness and gamma

With **Use controller brightness** on, each prop is lit the way its
controller drives it (`src/core/controller-output.ts`):

- Only pixel ports apply brightness and gamma. A prop on a DMX, serial,
  matrix or PWM output, with no port, or on no controller, gets 100% and 1.0.
- A prop on a pixel port takes the Brightness and Gamma on its controller
  connection when set, else the controller's DefaultBrightnessUnderFullControl
  and DefaultGammaUnderFullControl.
- Per-port vendors: on a Falcon, a prop that sets nothing and directly follows
  another on the same port takes that prop's values, as xLights merges them
  into one virtual string. On HinksPix, SanDevices, HolidayCoro AlphaPix and
  Advatek PixLite the whole port takes its first prop's brightness.
- A light gives brightness/100 × (byte/255)^gamma of full output per channel,
  as linear light, from the byte the controller receives (a prop's dimming
  curve is put back first). A custom-colour or superstring bulb has one byte,
  so the controller changes its brightness and keeps its colour.
- Off, colours are read as sRGB. Even at 100% and 1.0 the switch changes the
  picture: a half byte gives half the light, where sRGB gives about a fifth.

## Cinematic lighting

- **Light spill.** A bulb of colour c lights a face at distance d with
  Light spill × spacing² × c / d², the median light spacing over every model
  standing in for the unit a layout lacks. Spill is lit through clusters of
  bulbs, softened by half a cluster's size.
- **Smallest bulb** keeps small or distant bulbs at least that share of the
  prop's xLights pixel size across, at full brightness. At 0 bulbs keep their
  physical size and spread their light when enlarged to one pixel.
- **Time of day.** The other sliders tune the night end; toward Day they blend
  toward fixed values (`src/web/render/daylight.ts`). Night draws exactly what
  the viewer drew before the slider existed. The sun stands behind and to the
  left of the opening camera, low and warm at Dusk, 40° up at Day, and stays
  put in the world as the camera moves. By day unlit bulbs are pale plastic.
  It is saved in `xlwv.scene.v1` as `timeOfDay` (0 Night, 0.5 Dusk, 1 Day);
  a copy saved before it existed loads at Night, and every slider back at its
  default removes the saved copy.
- **Sun shadows.** `src/web/render/shadow.ts` draws a 2048x2048 depth map from
  the sun over the meshes' footprint, redrawn only when the sun or meshes
  move, sampled with 16 filtered taps.

## Flood lamps

`src/web/render/floods.ts` draws, `src/web/floods.ts` aims.

- A bulb counts as 0.5 W given out evenly. A flood pours its `watts` into a
  beam whose intensity falls off the axis as cos^m, with m set so it is half
  at the edge of `beamDegrees` (m = 1 at 120°). On its axis a flood is
  2(m + 1) × watts / 0.5 bulbs of its colour: 80 for a 10 W, 120° lamp.
- Light falls off as 1/d² from a lamp the size of its lens (0.4 light
  spacings) and with the cosine of the face's angle, so a lamp at the foot of
  a wall lights a bright band low down that fades toward the eaves.
- The profile fades from 0.4 of its peak and is cut at a quarter (75.5° off
  the axis at 120°, never past 84°), inside a shadow map just wider than the
  cut (153° at 120°). A beam is drawn at most 156° across. Each lamp has a
  1024x1024 shadow map, redrawn only when its aim or the meshes change.
- Auto-aim casts horizontal rays a quarter of the way from the lamp to the top
  of the house meshes to find the nearest near-vertical face (so a curb or low
  fence does not take it), steps up that face to find its top, and aims a
  little above half way up, never steeper than 45°. With no wall at that
  height it tries the lamp's own height, then the middle of the meshes, 20°
  up. The rays pass through controller enclosures and view-object pictures.
- The wash scales with Light spill at the time of day, so it is gone at Day.
  Haze draws a faint cone along each beam, as bright as the light 6 spacings
  down the axis times Haze.
- At most 8 flood nodes light the house, in layout order; only those are
  aimed.
- `floodWash` is the JavaScript copy of the shader's flood term that
  `test/floods.test.ts` checks.

## The camera

`src/web/camera.ts`, `src/web/flyto.ts`, `src/web/controls.ts`.

- Default rates: a mouse drag turns half a degree a pixel, a trackpad swipe a
  quarter, a pinch zooms a fifth of the fingers' spread, the wheel 10% a
  notch. Scene > Controls multiplies them. A press becomes a drag after 4 px.
- Tilt stops 1° short of straight up and down; a saved camera already past
  that is left as it is and can only be dragged back.
- Wheel events do not say what sent them. `classifyWheel` classes each stream
  (events under 180 ms apart) once, as a notched mouse wheel or a trackpad; a
  smooth-scrolling mouse or Magic Mouse counts as a trackpad, and a Ctrl+wheel
  in pixels is a pinch.
- A glide keeps the camera's angles and ends with the spot centred at half its
  distance, down to 2% of the scene's radius (at least 10 units). When the
  camera that centres the spot would not see it (a wall in the way, the eye
  near or behind the face, the eye under the ground) the eye moves halfway
  along its line of sight instead. The ground for a glide is a plane just
  under the lowest light or mesh, out to 14 times the scene's radius.
- xLights builds its projection with the near plane 1 unit from the eye and a
  depth of -1 to 1. Metal keeps the half from 0 to 1, so on a Mac the picture
  starts just under 2 units from the eye. The viewer draws with a near plane
  there, which puts the same number in its depth buffer, and puts the models
  in order with xLights' own matrix. With it a 24-bit depth buffer cannot tell
  a panel from the wall 3 units behind it from about 10,000 units away. Once
  anything drawn is 4,096 away, where the buffer steps by half a unit, the
  near plane moves half way out to the nearest thing drawn
  (`fittedDepthProjection`; `Renderer` keeps the boxes).
- A Mesh Only (wireframe) mesh is not a surface: clicks go through it. A
  prop's padded pick box behind the house, or around the eye, is passed over.
- A Ctrl-click never counts toward a double-click, and clicks while aiming a
  flood never make one.
