# Development

Setup, the command list and the repository layout are in the
[README](../README.md#development).

## Stack

TypeScript 7 (`tsc` native), React 19, Vite 8, and `fzstd` for zstd. Every
file is an ES module that imports others by their `.ts` path. `tsc -p .`
checks `src/core` and `src/web` only, strictly and with no Node types.
`src/node`, `scripts`, `tools`, `test` and `vite.config.ts` use Node
built-ins; there is no `@types/node`, so nothing type-checks them, and Node
strips their types when it runs them. There is no build step for tools or
tests.

`pnpm-workspace.yaml` holds back packages released in the last 7 days
(`minimumReleaseAge`) and fails an install on a dependency build script that
was not approved (`strictDepBuilds`). Install with
`pnpm install --frozen-lockfile --ignore-scripts`.

## Dev server

`pnpm dev` serves `src/web` (Vite's root) on http://127.0.0.1:5180/:
`index.html` is the viewer, and each `src/web/dev/*.html` is a test page at
`/dev/<name>.html`. The build holds the viewer only. Pass `--port <n>` for
another port. `pnpm dev` and `pnpm preview` bind to 127.0.0.1 only, refuse
cross-origin reads (`cors: false`), and fail rather than move when their port
is taken.

Both send headers from `src/web/public/_headers`. The dev server sends only
COOP `same-origin` and COEP `require-corp`, since Vite's dev client breaks the
Content-Security-Policy. Preview sends every header the deployed site does,
so a change the policy blocks shows up there first.

### Environment variables

| variable | when | what it does |
| --- | --- | --- |
| `XLWV_SHOW=/path` | dev, preview, tests, build | serves that show folder under `/__show/`, offers it on the open screen, adds the real-show tests (see [Tests](#tests)), and makes the build check for its names |
| `XLWV_PREVIEW_SHOW=1` | build | puts back the `/__show/` request, the open-screen button and `window.__xlwv`, for `pnpm preview` against `XLWV_SHOW`. `build:prod` refuses it. |
| `XLWV_SOURCEMAP=1` | build | adds `assets/*.js.map`. `build:prod` refuses it. |
| `XLWV_DDP_TARGET`, `XLWV_FPP_URL`, `XLWV_LIVE_LOG` | dev | Send to lights testing; see [send-to-lights.md](send-to-lights.md#testing-without-controllers) |

To try the minified build against your show:

```sh
XLWV_PREVIEW_SHOW=1 pnpm build
XLWV_SHOW="/path/to/show folder" pnpm preview
```

The page reads `/__show/` under the policy's `connect-src 'self'`, which is
there for the demo show's song
([deploying.md](deploying.md#response-headers)). A `dist/` built this way is
for preview only; `pnpm build:prod` rebuilds it without.

### The show route

With `XLWV_SHOW` set, either server serves the folder under `/__show/`
(`tools/show-route.ts`, whose header comment is the full reference):

| request | answer |
| --- | --- |
| `GET /__show/__info.json` | `{"available":true}`, or `false` when `XLWV_SHOW` is unset |
| `GET /__show/__index.json` | `{"files":[{"path","size","mtime"}]}`: every file up to 4 folders deep, leaving out `Backup/`, `RenderCache/` and names starting with `.` |
| `GET`/`HEAD /__show/<path>` | the file, with single byte ranges (206), sent with `Content-Security-Policy: sandbox; default-src 'none'` and `nosniff` |
| `PATCH /__show/xlights-web-viewer.json` | `{"props":{"<xlId>": entry or null}}`: merges the props into the settings file and answers with the file written |

The PATCH is the only write. Any other path, another site's page, or a
settings file that is a symlink or folder gets 403; a bad body 400; over 4 MB
413; an unreadable or other-version file 409 (left as it is); other methods
405. A path that leaves the folder, directly or through a symlink, is 403; a
directory is 404. With `XLWV_SHOW` unset, everything under `/__show/` but
`__info.json` is 404. One merge runs at a time, written to a temporary file and
renamed into place.

The dev server, not preview, also watches the folder (`fs.watch`) and sends
the page the HMR event `xlwv:show-files`: `{"kind":"changing","paths":[…]}`
when a listed file starts being written, and `{"kind":"settled",…}` once its
size and date have held for 600 ms. `src/web/hot-reload.ts` listens.

## Test pages

Served by `pnpm dev` only, at `/dev/<name>.html`:

| page | what it shows |
| --- | --- |
| `gate` | the exact-colour gate: a synthetic grid of 252 lights in the xLights look, drawn as square, smooth and solid circle lights in turn, read back with `gl.readPixels` and compared with `src/core/color.ts`. Result in `window.__gate` and `#result`; `window.__gateRun()` runs it again. |
| `look` | Cinematic and xLights looks side by side; `?mode=synthetic`, `show` or `perf`, `&lights=N`. `window.__look` measures ms per frame per look. |
| `pixels` | synthetic lights in each pixel style around a cube mesh |
| `sync` | a click track through the audio clock, measuring clock against audible time; `?rates=` |
| `ui` | the whole interface on a stand-in player (400 s song, 24 sections), no show needed. Query: `screen=player\|list\|open`, `dev=1`, `play=0`, `t=`, `sections=`, `duration=`, `wheel=`, `tour=1`..`7`, `arriving=loading\|failed\|held` |

On the dev server, `window.__xlwv` exposes the player, its state, the clock
time and frame on screen (`live()`), a promise that everything of the show is
downloaded (`settled()`), how the last sequence was opened
(`opened()`), the catalogue counts, `reload()` (the watch state) and
`settings` (`get`, `set`, `ids`, `status`, `flush` for per-prop settings). The
build has none of it.

## Tests

`pnpm test` runs `node --test test/` with Node's own runner; fixtures are in
`test/fixtures/`. Tests that need a real show run only when `XLWV_SHOW` names
one. Two kinds read it:

- For any show: `test/privacy.test.ts` reads names, paths and camera values
  from the show (`tools/show-terms.ts`) and fails if any appears in a file git
  would commit; `test/dist.test.ts` checks the build the same way;
  `test/sources.test.ts` opens the folder through a directory-handle stand-in
  and through the dev route. To run only these:
  `XLWV_SHOW="/path/to/show folder" node --test test/privacy.test.ts test/dist.test.ts test/sources.test.ts`.
- For the maintainer's own show: `test/real-show.test.ts` (the channel
  oracle, which compares every model's node count and channel range with that
  show's) and the tests named "owner show" or "owner's" in the colour, layout,
  geometry and XML tests, with a few more that expect that show's house mesh
  and sequences. They fail on any other folder.

Tests that save the settings file (`test/prop-settings.test.ts`,
`test/show-route.test.ts`) write only to temporary folders.

### Shows to open

`test/shows/` holds small made-up show folders, to open by hand and in the
tests:

| folder | holds | should look like |
| --- | --- | --- |
| `port-counts` | rows on LOR Enhanced ports and on a controller with a universe for each string, one on the controller after it, and a tree that exports from its third strand | from 0:15 on a red, an orange, a green and a blue row and a white tree, each one colour from end to end |
| `string-starts` | a grid whose three strings have start channels of their own, and a rail chained to its end | from 0:15 on two rows each of red, green and blue, over a white line |
| `damaged` | two good rows, an arch of two billion lights and a Custom model with a node number of 300,000,007 | a red and a green row, and Status naming the other two |

`test/shows.test.ts` reads each light's colour out of the sequence. The colours
of `port-counts` are on the channels xLights' own code gives its models.
`e2e/preview.spec.ts` opens each in the built page, and `e2e/drawing.spec.ts`
compares a picture of it.

xLights writes to the show folder it opens, and the viewer saves a prop's
settings there, so open a copy to use xLights or to change a setting.

A pull request whose change shows on screen adds a folder here if none of
these shows it, and its steps to try it point there. Git ignores every `.fseq`
but those `.gitignore` names, so a new one needs its own line. Names are made
up, addresses are from 192.0.2.0/24, and `writeFseq` in `tools/fake-show.ts`
writes the sequence, with the source `xlights-web-viewer`. Never one that
xLights rendered: it holds the whole layout and the song's path, and
`test/shows.test.ts` fails on it. The demo show and the large made-up ones are
not kept here: `tools/demo-show.ts` and `tools/fake-show.ts` write them.

### The xLights oracle

`test/xlights-oracle.test.ts` checks every light the viewer places against
xLights' own model code. Each `test/fixtures/xlights-oracle/layouts/<name>.xml`
is a made-up layout. `test/fixtures/xlights-oracle/networks/<name>.xml`, when
there is one, is that layout's `xlights_networks.xml`, for start channels
written against controllers. `test/fixtures/xlights-oracle/<name>.json` is
what xLights draws for the layout once it has loaded the models and run the
start channel passes the app runs when it opens a show folder (two more
`RecalcStartChannels`, with `ReworkStartChannel` between them, which rewrites
the stored start channels of models on controller ports and on No Controller;
the `rework-*` layouts cover it): per
model, whether it is active, the centre the house preview sorts the models on
every frame, and per node the node's start channel and each light's world
position as `[x, y, z]` (a coord's `bufX` and `bufY` are not dumped: past the
first coord they are uninitialised memory for nodes a model's own code never
reaches, so they differ from run to run). Each file also carries
`dumpSources`, the hash of `Dockerfile`, `CMakeLists.txt` and `dump.cpp` that
names the image, and the test fails a fixture whose `dumpSources` is not the
current one. From drawing each model through the fake
graphics context of xLights' unit tests
(`tests/unit/core/test_modelcore_fakegfx.h`) it also has the program the
model's lights went to (solid or transparent) and, for the circle pixel
styles, every triangle vertex of every node. An Image or Label model has no
lights: its one node's two coords are the corners of its square, and the dump
adds the draw calls its `DisplayModelOnWindow` makes through the same fake
context: program, colour or brightness and alpha, and each vertex in world
units with its texture coordinates. An Image that names
`/layouts/oracle-picture.png`, the made-up picture beside the layouts at the
path the container mounts it at, draws its picture; any other draws its red
box and cross. The dump also lists the layout's view objects in xLights' draw
order with what each one draws: the vertices and colours of its lines and
triangles, the vertices, texture coordinates, brightness and alpha of its
pictures, a controller label's vertices, texture coordinates and colour, and
a controller enclosure's mesh file, matrix, vertex count and bounds, per
program (solid, then transparent). A controller object is drawn as the house
preview draws it: Visibility Always, and its controller in the layout's
networks file. Only the house preview's models (LayoutGroup `Default` or
`All Previews`) are listed, drawn and given channels; any other is named in
`outsidePreview`, where a preview model can still follow it. A layout with an `<oracleFrames>` element is then drawn frame
by frame as the house preview draws one, every model's channels set before
any model draws: per frame, a DMX model's draw calls, and for a model with a
`MotionParent` its preview motion and where its lights, Custom background
and Image or Label draws end up moved by it. It records the xLights commit and the
sha256 of the layout and networks files it was made from.

The test loads the same files with `loadShowLayout`, builds the light batch
with `buildShow`, and compares every model's centre, every node's channel and
every drawn light's position within 1e-4 of the model's size, which program
draws the model, and, for the circle styles, every disc triangle the
renderer's circle shader draws (`src/core/draw-order.ts` circleTriangles). It
compares an Image or Label's draws with the renderer's item for the model,
glyph by glyph for a Label, and builds the view objects' draws with
`sceneObjects` (`src/core/view-objects.ts`), compared within 1e-4 of the
object's size. It draws the same frames with `show.fillDmx` and compares the
DMX draws and every follower's moved lights, background and draws. A DMX
model's z is recorded as xLights' own matrices leave it in 2D (the dump
zeroes z there only for an Image or Label, whose `ScaleViewMatrix(1, 1, 0)`
the fake context cannot apply): the shapes that park on the 0.5 plane keep
z = 0.5 + 0.001 z, in front of the lights at z = 0.
`dmx-over-lights-2d` has a Moving Head and a General overlapped by a Single
Line listed after them, and a test that the DMX vertices are in front of the
line in the dump and in the viewer.

The dump also records how xLights draws ordinary lights. For every model
drawn as lights it records the `drawPoints` call (the point size and smooth
flag; the circle styles' `drawTriangles`), and for a layout with
`<oracleFrames>` the colour each node is handed to the graphics context with,
frame by frame, after RGBW handling, the dimming curve, ModelBrightness and
Transparency. For an Image it records the picture's brightness and alpha and
its colour overlay. The test compares them with the viewer: the size
(`max(PixelSize, 1)`) and smoothing of every light in every layout, every
node's colour byte for byte against `show.fillColours`, and an Image's
brightness and alpha against `imageBrightness(offBrightness,
imageChannelValue(r, g, b))` and `imageAlpha`. `light-colours.xml` holds the
colour cases: RGB, GRB, RGBW, WRGB, 4 Channel, RGBWW and Superstring strings,
each RGBWHandling, dimming curves, ModelBrightness, Transparency with
BlackTransparency on dark colours, every pixel style, and Images with
OffBrightness. The dump echoes what each attribute became in xLights (`look`),
and the test checks it against the layout, so a misspelt attribute (which
xLights loads as its default) fails; control models with the same channels
must draw differently. A StrobeRate string is drawn with `rand()` and is not
compared. The oracle is a plain Linux build and the shipped macOS build is
built with `-ffast-math`, which `src/core/color.ts` follows, so a byte can
differ by one: today the Custom colour's HSV conversion at a rounding
boundary (`Ramp Custom` and `Col Node Single`), where compiling the pinned
`NodeClassCustom::GetColor` and `xlColor` HSV code with and without
`-ffast-math` gives the oracle's and the viewer's value. Each such byte is
named in `LIGHT_TIES` in the test, with both values, and the test fails for a
difference not listed and for a listed one that went away. There is no
blanket tolerance, and `src/core/color.ts` follows the shipped build.

The dump also holds `meshFiles`, the sha256 of every mesh, material and
texture file under xLights' `resources/meshobjects` that a model or view
object loaded. The test compares them with the files in `src/web/meshobjects`
and fails if the viewer ships a file no fixture loads, so it needs no xLights
checkout. The page fetches packed copies of the `.obj` files
([deploying.md](deploying.md#the-mesh-packs)); `test/mesh-pack.test.ts`
checks that each gives back exactly the mesh of its `.obj`.

The test fails when a dump is missing, when a layout or networks file
changed since its dump, or when a dump is from another commit than the pin. It
reads only the committed JSON, so `pnpm test` needs neither Docker nor
xLights.

The xLights commit is pinned in `tools/xlights-oracle/XLIGHTS_COMMIT`. After
adding or changing a layout, regenerate the JSON from an xLights checkout that
has that commit (what it has checked out does not matter):

```sh
tools/xlights-oracle/run.sh /path/to/xLights
```

To move the oracle to a newer xLights, check that commit out and run the same
command with `--bump`, which writes HEAD to the pin, then regenerates every
layout. Do that in its own change, so moved reference positions are not mixed
into a new model type.

The script needs git and Docker; it builds and runs `linux/arm64` images
(tested under OrbStack). It exports the pinned commit with `git archive` and
reads its submodule commits with `git ls-tree`, and changes nothing in the
checkout. The image `xlwv-oracle:<commit>-<sources>` fetches every submodule
under `dependencies/` but Catch2 and pybind11, Ubuntu's packages and ISPC,
builds xLights' `src-core` as `tests/unit` does with `-DXL_TEST_FULL_CORE=ON`,
and links `tools/xlights-oracle/dump.cpp` against it. The first build of a
commit took 8 minutes on a 10-core Mac; later runs reuse the image and take
about 7 seconds. Each layout then runs in its own container with no network,
which is removed when it exits. The script deletes any `<name>.json` with no
`layouts/<name>.xml`.

The tag is the first 12 hex digits of the xLights commit, then the first 12 of
a sha256 over `Dockerfile`, `CMakeLists.txt` and `dump.cpp` in
`tools/xlights-oracle/`, the files that go into the image. Two checkouts whose
dump sources differ get different tags, so a run in one never builds over or
runs the other's image. Images of one commit share the xLights build layers,
so a new tag rebuilds only the dump. `XLWV_ORACLE_IMAGE=<name>` builds into
the repository `<name>` instead of `xlwv-oracle`, for a run that should not
share images with any other checkout. Each image is about 3 GB;
`docker images xlwv-oracle` lists them and `docker image rm xlwv-oracle:<tag>`
removes one.

`test/fixtures/xlights-oracle/caps/controller-caps.json` is the other thing the
run writes (the dump's `--caps`). `variants` is every controller variant in
xLights' `resources/controllers`, with its old variant names, its model's old
names (`AltNames`), what its `ControllerCaps` says that
`ReworkStartChannel` reads, and its `ConfigDriver`, which is `FPP` for a board
that runs FPP. `resolutions` is what xLights makes of a set of
old names: each variant under each of its old names, under a vendor that is
not there, and with its variant given as the model, each loaded as a Null
controller and read back after `Controller::SearchForNewVendor`.
`src/core/controller-caps.ts` is the viewer's copy of `variants`, and the
oracle test fails when it differs or when `resolveControllerVendor` gives any
of `resolutions` another answer. When a bump of the pin changes the file,
update the copy by hand.

A layout with no `networks/<name>.xml` was dumped with no controllers at all,
so the test loads it with an empty `<Networks/>`. The viewer reads a missing
networks file as controllers it does not know, and keeps the stored start
channels of the models on No Controller.

`props-plain`, `props-flat` and `props-ports` were made by a seeded random
generator that is not kept: models of the other layouts with their string
type, pixel style, transparency, place, turn, size and start channel drawn
again, so that attributes the other layouts try one at a time meet each other.

#### The demo show against xLights

```sh
node tools/xlights-oracle/demo.ts
```

sends the demo show's yard through the same image at 30 of the demo's own
frames, runs `test/xlights-oracle.test.ts` on the dumps (`XLWV_ORACLE_DIR`
points the test at another folder than the committed one) and throws the dumps
away. When nothing differs it writes `test/fixtures/demo-oracle.json`, a hash
per model and view object of what the viewer draws, rounded to a thousandth of
a unit. It takes about 9 seconds and needs the image `run.sh` built, under the
same `XLWV_ORACLE_IMAGE`. The two house meshes are not compared.

`test/demo-oracle.test.ts` makes the hashes again without Docker and names the
models that no longer match. Run the command after changing the demo's yard or
its lights, after a change to how the viewer draws a model, and after moving
the pin or changing the dump.

To look at the demo in xLights itself, write it to a new folder:

```sh
node tools/demo-show.ts --out <folder>
```

In xLights choose the folder as the show folder (Change Temporarily keeps your
own for the next start), open `Demo show.xsq` and show the House Preview. Its
lights are in the `.fseq` and there are no effects to edit. A copy of them is a
data layer of the sequence, so Render All brings them back.

A new model type gets its own `layouts/<type>.xml`, with one model per option
that moves a light. Within a layout no two models may come out with the same
lights, unless `SAME_ON_PURPOSE` in the test lists them: an attribute that
does nothing in xLights is usually misspelt. A model the viewer does not match
yet goes in the test's `TODO` with the reason. A model the viewer does not
build as lights at all (it lands in `layout.skipped`) goes in `NOT_BUILT` with
the reason.

### Browser tests

`pnpm e2e` runs the Playwright tests in `e2e/` (`playwright.config.ts`).
`pnpm test` stays Node only. A run starts two servers itself and stops them
when it ends, on the port `E2E_PORT` names (5370 unless set; 5370 to 5378)
and the next one, which must be free. Two checkouts run at once with
different ports, for example `E2E_PORT=5372 pnpm e2e`.

- `pnpm dev` on `E2E_PORT`, with `XLWV_SHOW` set to a made-up show that
  `e2e/shows.ts` writes under `local/e2e/` first (`tools/fake-show.ts`, 2,000
  nodes), and Send to lights pointed at ports on 127.0.0.1 where nothing
  listens. One test opens the Lights drawer, flips its switch and presses
  Cancel.
- `vite build` into `local/e2e/dist`, then `vite preview` of it on the next
  port, with every production header. `dist/` is left alone, and the build
  skips `tsc -p .`, so a type error stops `pnpm typecheck`, not the browser
  tests. A build that fails stops the whole run, dev tests included.

| project | runs | what it checks |
| --- | --- | --- |
| `chromium` | `e2e/dev.spec.ts` | the render gate reads `PASS exact 756/756`; the demo show plays, its clock moves, its sections show, the volume slider and `M` work and Status carries the song's credit; it opens with its controls up; on a phone the menus lie inside the window, the frame-rate chip moves no button and, held upright, the sign hides its posts; the server's show opens from Choose files and from its button, with every model listed and none skipped; `Space`, `L`, `M` and the arrows; the start of the demo's song decodes to the whole song's samples, and a song that grows while it plays is heard sample for sample |
| `chromium` | `e2e/gallery.spec.ts` | one screenshot per drawn model type, the view objects in both looks, and the Controller view objects in 3D and 2D, below |
| `chromium` | `e2e/drawing.spec.ts` | one screenshot per drawing scene, below, and per folder of [`test/shows`](#shows-to-open) |
| `chromium-preview` | `e2e/preview.spec.ts` | the open screen's buttons, the Source code and licence links, the demo show under the production policy at 1x and at 2x (the song as a `blob:` URL), its blocks decoded in a web worker and, with that script gone, in the page, a show opened from Choose files, those in `test/shows` and what Status says of each, and which meshes and Label fonts each show asks for: none on the open screen, each of its own once for the demo; the page whose script or style answers 404 at first, or for good, and the demo whose script does |
| `chromium-preview` | `e2e/slow.preview.spec.ts` | the built page on a throttled connection: a Skull show on screen before its meshes, which land with no task over 100 ms; the download stopped by another show; the note and Try again after a failure; Record waiting; Data Saver; the demo show at 1.6 and 0.4 Mbit/s, on the start of its song, then all of it, then with its Skull, and when the connection is lost (below) |
| `firefox`, `webkit` | the `@smoke` tests of `e2e/dev.spec.ts` | the same, in that browser |

A test tagged `@smoke` needs no GPU: all of them also pass with Chrome drawing
WebGL in software. GitHub runs them, those of `e2e/dev.spec.ts` and those of
`e2e/preview.spec.ts`, which open the production page:
`pnpm e2e --project chromium --project chromium-preview --grep @smoke`. On the
production page the demo's do everything but draw, which a runner without a GPU
is too slow for; the 2x test, not tagged, draws it.

Every test also fails on a console error, an uncaught exception or a
Content-Security-Policy violation (`e2e/helpers.ts`), in the page or in a
dedicated worker. A worker's listener is added when Playwright sees the
worker start, so a violation in its first moments can be missed.

Nothing is downloaded. Playwright drives only the browser builds of its own
release. Chromium is Playwright's own build when it is installed, else the
installed Google Chrome. The `firefox` and `webkit` projects run only when
Playwright's own builds of them are installed; otherwise the run prints one
line saying they were left out. `pnpm exec playwright install firefox webkit`
fetches them. A bare `pnpm exec playwright install` fetches Playwright's
Chromium too, which then draws the gallery in place of Chrome.

Results, the HTML report (`local/e2e/report`), the shows and the preview's
build go under `local/e2e/`. The one output kept in git is the baselines of the
gallery, the drawing scenes and the shows in `test/shows`.

#### Slow connections

`e2e/slow.preview.spec.ts` throttles the built page with Chromium's own
network emulation (CDP `Network.emulateNetworkConditions`) from just before
the click, and prints what it measured. Run alone, on an M1 Max with Chrome
159, from the click (`before` is main at 8520d47, which waited for all of the
song and every mesh; its demo had no Skull and no moving heads):

| connection | demo ready, before | demo ready | whole song here | demo's Skull here | Skull show ready, before | Skull show ready | Skull here |
| --- | --- | --- | --- | --- | --- | --- | --- |
| no limit | 3.0 s | 3.3 s | 0.3 s | 3.4 s | 0.5 s | 0.1 s | 0.2 s |
| 9 Mbit/s, 30 ms | 3.2 s | 3.5 s | 2.1 s | 3.9 s | 10.9 s | 0.1 s | 0.7 s |
| 1.6 Mbit/s, 150 ms | 11.4 s | 4.4 s | 11.5 s | 14.5 s | 58.8 s | 0.3 s | 3.3 s |
| 0.4 Mbit/s, 400 ms | 43.7 s | 8.0 s | 45.4 s | 56.8 s | 232 s | 0.8 s | 12.1 s |

The demo's times are the median of three runs or more; both `demo ready`
columns of the first two rows come from runs of the two builds in turn. With
the song no longer what it waits for, the demo opens 0.3 s later than the
smaller one before it: there is more of it to make. The Skull show is the
gallery's, one Skull and no song. `vite preview` sends scripts and styles with
gzip. Cloudflare sends them with brotli: the same measurements with brotli came
out within 0.1 s of these, as what the click downloads is nearly all song and
meshes, which neither compresses.

Other tests share the machine, so none of these times is a limit in the tests.
They hold back what has to be still on its way when they look: the demo has to
start on the first 600,000 bytes of its song, and the Skull show without the
Skull's head. What they print for the whole song and for the Skulls is later
than in the table for that reason. A small server between the page and the
preview server does the holding (`e2e/site.ts`), and hangs up in the test for a
lost connection, because the emulation lets an answer already begun finish.

#### The model-type gallery

`e2e/gallery.ts` lists one entry per model type the viewer draws, and
`test/e2e-gallery.test.ts` fails while a builder in
`src/core/geometry/index.ts` has none. A new type goes into the demo show's
yard too (`src/web/demo/yard.ts`): `test/demo-yard.test.ts` fails while a
builder, a DMX type or a kind of view object is missing there. Each entry becomes a show holding that
one model (an entry may add more, and a picture file for an Image), with each
node in its own colour in every frame (golden-ratio hue
steps, so neighbours along a string differ strongly) and a saved camera. The
test opens it through Choose files and switches to the xLights look with the
interface hidden. It then compares the view with
`e2e/__screenshots__/<platform>/<renderer>/gallery-<type>.png`, where the
renderer is `chrome` or `chromium` (`e2e/browsers.ts`). The tolerance is 10
pixels, and a pixel counts as different from about 3 of 255 off
(`COLOUR_THRESHOLD`), so a shader that draws a little too dark fails. Between
runs the baselines differed by 0 pixels; two neighbouring
lights swapped differed by 41, and one Matrix strand drawn in reverse by 296.
One state of each DMX type is also drawn in the Cinematic look, against
`gallery-cinematic-<type>.png`, because that look draws DMX shapes by a path
of its own. The servo pictures have a red top-left quarter, so their
baselines also fail on a picture drawn upside down or mirrored.

`gallery view objects` opens one more show (`SCENE_VIEW_OBJECTS` in
`e2e/gallery.ts`): a Single Line among a mesh cube and every other view
object type the viewer draws but Controller, with a made-up picture. It
checks that Status notes nothing, then compares `gallery-view-objects.png` in
the xLights look and `gallery-view-objects-cinematic.png` in the Cinematic
look by day.

`gallery controller-objects` and `gallery controller-objects-2d` open two
more (`CONTROLLER_OBJECTS` in `e2e/gallery.ts`): two Single Lines among
Controller view objects, one labelled, in a 3D and a 2D layout, with a third
object that the house preview does not show. Each checks that two objects are
drawn and nothing about them is noted, then compares
`gallery-controller-objects.png` and `gallery-controller-objects-2d.png` in
the xLights look, then `gallery-controller-objects-cinematic.png` and
`gallery-controller-objects-2d-cinematic.png` in the Cinematic look by day.

A missing baseline fails the test and writes nothing. Only
`pnpm e2e:update` writes baselines, and it writes every one it draws, also one
that differs by less than the tolerance. To add a type, add its line to `GALLERY`
in `e2e/gallery.ts`, then run
`pnpm e2e:update --grep "gallery (cinematic )?<Type>"`, which writes its
Cinematic picture too when it has one. Look at each new PNG before committing
it. A change that redraws an existing type on purpose updates that type's
baselines the same way. Baselines exist for
`darwin` with Google Chrome (`chrome`), drawn by Chrome 159; a Chrome update
puts another build behind the same baselines. On another platform or
renderer the gallery fails until that one's baselines are written with
`pnpm e2e:update --grep gallery` and each is looked at before committing.

#### The drawing scenes

`e2e/drawing.ts` lists made-up shows of a few models each, set up so that one
thing the house preview does shows on screen: the transparent program, the
order models are drawn in, circle lights in their model's plane, and a Custom
model's background image, and, in a 2D layout, DMX shapes covering the lights
of a Single Line listed after them (`DMX Over Lights 2D`, which sets `is3d` to
false and gives the channels' bytes in `frame`). They are written, opened and compared like the
gallery, against `e2e/__screenshots__/<platform>/<renderer>/drawing-<scene>.png`
with the same tolerance; `pnpm e2e:update --grep "drawing <Scene>"` writes a
scene's baseline. A scene with further saved cameras (Model Order's
`Behind`) switches to each in the same page and compares it against
`drawing-<scene>-<camera>.png`.

The `2D <Scene> at every zoom` tests have no screenshot. Each scene of
`COPLANAR` in the same file is a 2D layout with one model over another in one
plane, or with Moving Heads, which stand just in front of it, before a
picture drawn later. The test draws it at 240 camera distances, reads each frame back with
`readPixels`, and counts the pixels in the colour of the model on top: at
least nine in ten of what the same show has with nothing under that model.

The `broken DMX meshes` tests have none either. Their show, `BROKEN_MESHES` in
the same file, has a Moving Head Adv, a Servo 3D and a Skull with one broken
`.obj` each. They check the opening camera, the ground, the white pixels, a
click on the sky and the Status notes.

`local/` holds show data and screenshots and is gitignored, as are `.fseq`,
`.xsq`, audio and mesh files, all but the made-up and shipped ones `.gitignore`
lets in. Among those is `src/web/demo/jingle-bells.mp3`, the demo show's song.
Real show data never enters git. The song's MP3 was
re-encoded from the 320 kbps original to 160 kbps with LAME 4.0
(`lame -b 160 --cbr -q 2`), which keeps all 102 s, and is 2,041,469 bytes.

### The Label fonts

`src/web/label-fonts/` holds xLights' bitmap fonts for the Label model, one
grey PNG per size a Label can use and `label-font-metrics.json`, converted by
`node tools/label-fonts.ts /path/to/xLights` from `include/fonts/` at the
commit `tools/xlights-oracle/XLIGHTS_COMMIT` pins. Run it again after moving
the pin. `test/image-label.test.ts` checks the files against the metrics and
the pin.
