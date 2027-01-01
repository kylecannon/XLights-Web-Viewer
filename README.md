# xLights Web Viewer

Play your xLights sequences in a browser, in your own 3D layout, with the
song, the house model and your saved cameras. Open your show folder, pick a
sequence, and the viewer plays the `.fseq` that xLights rendered. Your files
are read in the browser and never uploaded.

| Cinematic look | xLights look |
| --- | --- |
| ![The demo show in the Cinematic look](docs/images/demo-cinematic.jpg) | ![The same frame in the xLights look](docs/images/demo-xlights.jpg) |

The built-in demo show, one frame in each look.

It is a viewer. It does not edit layouts, sequences or effects, and it does
not render: it plays what xLights has already rendered. It draws every model
type and every view object xLights draws, and moves a model that follows a
DMX model's servo, mesh or skull part (`MotionParent`) as xLights' preview
does. A few rare settings stop it drawing a model of any type; the Status
drawer names each model it skipped, and
[docs/compatibility.md](docs/compatibility.md#models-that-are-skipped) lists
those settings.

## Try it

Open **https://xlights-viewer.kcannon.io/** and click **Try the demo show**,
or open your own show folder there. Send to lights is the one part that
needs a local copy.

To run it on your own machine: the repo pins Node 26.15.0 in
`.node-version`, which is what the tests run on, and pnpm 10.30.3.

```sh
npm install -g pnpm@10.30.3        # if you have no pnpm
git clone https://github.com/kylecannon/XLights-Web-Viewer.git
cd XLights-Web-Viewer
# --ignore-scripts: no dependency needs a build script, and
# pnpm-workspace.yaml refuses unapproved ones
pnpm install --frozen-lockfile --ignore-scripts
pnpm dev
```

Open http://127.0.0.1:5180/ and pick one:

- **Try the demo show** builds a made-up show in your browser and plays it
  to Kevin MacLeod's "Jingle Bells", sung by a skull in a Santa hat. Its
  yard has one of everything the viewer draws, 157 props and about 56,000
  lights. From the click to the first frame took 3.3 s in Chrome on an M1 Max,
  and 8 s with the connection held to 0.4 Mbit/s, where the rest of the song
  downloads as it plays. **Take the tour** beside it walks through the
  controls.
- **Choose show folder** opens the folder that holds `xlights_rgbeffects.xml`.
  You can also drop the folder on the page.
- **Choose files** plays a `.fseq` on its own, from the layout embedded in it.
  Pick the song, the layout files and the house `.obj` with it to get those
  too.

The demo's song is licensed under CC BY 4.0
([licenses/demo-song.md](licenses/demo-song.md)), with this credit:

"Jingle Bells" Kevin MacLeod (incompetech.com). Licensed under Creative Commons: By Attribution 4.0 License, https://creativecommons.org/licenses/by/4.0/. Source: https://incompetech.com/music/royalty-free/index.html?isrc=USUAN1100187 Re-encoded.

To have the server offer your show on the open screen, which Send to lights
needs, start it with `XLWV_SHOW="/path/to/show folder" pnpm dev`. With no show
of your own, `node tools/fake-show.ts --pixels 5000 --out local/fake-show`
writes a made-up one (no song, no house), and
`XLWV_SHOW="$PWD/local/fake-show" pnpm dev` serves it.

Firefox and Safari play everything, but only Chrome and Edge can watch a
folder they opened for changes and save settings into it. Browser versions
and other limits are in [docs/compatibility.md](docs/compatibility.md).

## What it adds to xLights

- **Watch without xLights.** A current browser plays the show on any machine
  with a copy of the show folder. `pnpm build` writes a static site you can
  host ([docs/deploying.md](docs/deploying.md)).
- **A Cinematic look.** The show as a night photograph: glow, bulb halos, the
  house lit by the lights, sky and ground, and a Time of day slider from Night
  to Day with sun shadows. One key switches to the xLights look, which draws
  every light in the colour xLights' 3D preview gives it.
- **Controller brightness and gamma.** The Cinematic look applies each prop's
  controller brightness and gamma, which the `.fseq` and xLights' preview
  leave out.
- **Flood lamps.** Mark a prop as floods and each node throws a coloured beam
  onto the house, with shadows. Aim each lamp with a click, or let the viewer
  aim them.
- **Navigation that follows the pointer.** A drag turns around the point you
  press, the wheel zooms toward the pointer, and a double-click glides toward a
  spot or flies to a model. Your saved xLights cameras are one key away.
- **A timeline that knows the song.** Sections from the `.xsq` timing tracks
  show as labelled bands with beat ticks. Play at 0.25x to 4x with the pitch
  kept, or step one frame at a time and hear that frame's sound.
- **Record what you see.** Either look, camera moves included, with the song,
  to MP4 or WebM up to 3840x2160.
- **Reload on save** (a folder opened in Chrome or Edge, or the dev server's
  show in any browser). Save or re-render in xLights and the open sequence
  reloads by itself, keeping the time, the camera and your settings
  ([docs/using.md](docs/using.md#reloading-when-files-change)).

How large a show plays smoothly: [docs/big-shows.md](docs/big-shows.md).

## Keys

| key | does |
| --- | --- |
| `Space` | play or pause |
| `←` `→` | back or forward 5 s |
| `Shift+←` `Shift+→` | previous or next section |
| `,` `.` | one frame back or forward, with its sound |
| `<` `>` | slower or faster |
| `0`, `Home`, `Alt+←` | back to the start |
| `End`, `Alt+→` | to the end |
| `M` | mute or unmute |
| `C` | next saved camera |
| `L` | switch look |
| `/` | Models drawer, at its filter |
| `F` | fly to the selected model again |
| `R` | record, or stop and save the video |
| `Esc` | close a menu or drawer, else fly back to the camera |
| `?` | every key and gesture |

On a Mac, `Alt` is `Option`. Mouse, trackpad and touch gestures, the drawers
(Models, Scene, Status), the timeline and per-prop settings are in
[docs/using.md](docs/using.md).

## Send to lights

On the dev server, the **Lights** button plays the sequence on the show's DDP
controllers in step with the screen; it sends only when the server was
started with `XLWV_SHOW`. It is off
each time the page opens, asks for confirmation every time, and shows a red
frame with a Stop button while it sends. Setup, the FPP check and when the
lights black out: [docs/send-to-lights.md](docs/send-to-lights.md).

**Nothing reaches the lights?** The Lights drawer lists the packets sent and
refused for each destination address. On macOS, a refused first packet
usually means Local Network privacy is blocking the dev server;
[the fix, the other causes and which refusals stop sending](docs/send-to-lights.md#nothing-reaches-the-lights).

## Development

| command | what it does |
| --- | --- |
| `pnpm dev` | Vite dev server on http://127.0.0.1:5180/ |
| `pnpm test` | the unit tests: `node --test test/` |
| `pnpm e2e` | the browser tests in `e2e/` with Playwright, against a dev server and a preview it starts itself, on 5370 and 5371 unless `E2E_PORT` says otherwise ([docs/development.md](docs/development.md#browser-tests)) |
| `pnpm e2e:update` | the same, writing new gallery screenshots; add `--grep "gallery (cinematic )?<Type>"` for one type, in both looks |
| `pnpm typecheck` | `tsc -p .` over `src/core` and `src/web` |
| `pnpm build` | type-check, then the production build into `dist/`, checked by `tools/check-dist.ts` |
| `pnpm build:prod` | the build to deploy: refuses a dirty tree, runs the tests, then builds |
| `pnpm preview` | serves `dist/` on http://127.0.0.1:5181/ with the production headers |
| `pnpm prepare-sequence` | writes an uncompressed copy of a `.fseq` (see [docs/big-shows.md](docs/big-shows.md)) |

GitHub runs `pnpm typecheck`, `pnpm test`, `pnpm build` and the `@smoke` browser tests in Chromium, of the dev page and the production page, on every pull request and every push to main (`.github/workflows/ci.yml`). The exact-colour gate and the gallery screenshots stay on the Mac, because GitHub's runners draw WebGL in software: run `pnpm e2e` before you merge.

| path | holds |
| --- | --- |
| `src/core/` | DOM-free code: the `.fseq` reader, layout and XML parsing, model geometry (`geometry/`), colour, timing, DDP packets |
| `src/web/` | the React app: `app.tsx` is the entry, with `player.ts`, `renderer.ts` and `audio.ts` |
| `src/web/render/` | WebGL passes: bulbs, glow, bloom, floods, shadows, daylight, tonemapping |
| `src/web/sources/` | the ways a show is opened: folder handle, file copies, the dev server route |
| `src/web/ui/` | components; `shortcuts.ts` is the one list of keys and gestures |
| `src/web/demo/` | the demo show, built in web workers |
| `src/web/dev/` | test pages, served at `/dev/<name>.html` by `pnpm dev` only |
| `src/node/` | Node adapters the tests and tools use |
| `tools/` | Vite plugins (show route, Send to lights), build checks, the fake-show generator |
| `scripts/` | `prepare.ts`; `build.ts` (legacy, kept for `test/build.test.ts`) and `serve.ts` (legacy, nothing uses it) |
| `test/` | `node:test` files, one per module, and `shows/`, [small made-up shows to open](docs/development.md#shows-to-open) |
| `e2e/` | Playwright browser tests, the made-up shows they open, and the gallery's baseline screenshots |
| `docs/` | user guide, compatibility, deploying, Send to lights, big shows, development, internals |

**Tests.** `pnpm test` and `pnpm e2e` need no show; `pnpm e2e` makes its own
made-up ones. With `XLWV_SHOW` set, more `pnpm test` tests run,
and several of those check the maintainer's own show and fail on any other
folder. [docs/development.md](docs/development.md#tests) names the ones that
work on yours.

**The render gate.** `/dev/gate.html` on the dev server checks that each
light in the xLights look reaches the screen in exactly the colour
`src/core/color.ts` gives it ([test pages](docs/development.md#test-pages)).

More: [docs/development.md](docs/development.md) (dev server, show route,
environment variables), [docs/internals.md](docs/internals.md) (audio clock,
lighting maths), [docs/deploying.md](docs/deploying.md) (Cloudflare).

## Contributing

Issues and pull requests are welcome.

- Run `pnpm typecheck` and `pnpm test` before you commit.
- Keep show data out of git: put it under `local/`, which is gitignored.
  Before you open a pull request, run
  `XLWV_SHOW="/path/to/show folder" node --test test/privacy.test.ts test/dist.test.ts`
  against your show.
- Start each file with a comment saying what it does and why, as the
  existing files do.
- Add a dependency only when the platform and the existing dependencies
  cannot do the job.
- Write commit subjects in the imperative ("Refit the demo's camera on
  resize").

## Licence

GPL-3.0-only, because the model geometry, colour handling, timing, camera,
`.fseq` reader and shaders are ported from
[xLights](https://github.com/xLightsSequencer/xLights), which is GPL-3.0. See
[LICENSE](LICENSE).

Copyright (C) 2026 Kyle Cannon. Ported parts keep their authors' copyright;
[licenses/ported-code.md](licenses/ported-code.md) gives the notices for
xLights, GLM, pugixml and tinyobjloader. The build ships `LICENSE.txt` and
`THIRD-PARTY-LICENSES.txt` beside the page, and the page links both and this
repository.
