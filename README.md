# xLights Web Viewer

A browser player for sequences xLights has already rendered. Open your show
folder, pick a sequence, and it plays the `.fseq` xLights wrote in your own 3D
layout, with the song, the house mesh and its textures, and your saved
cameras. Nothing is uploaded: the files are read in the browser.

With no show at hand, the open screen's "Try the demo show" plays a 102-second
show made in the browser (src/web/demo/): a modern two-storey house with
about 60,000 lights round it, to Kevin MacLeod's "Jingle Bells". Web workers
build its sequence, a zlib-compressed `.fseq` of about 33 MB in 25 ms frames,
while the page fetches the song (a 2 MB MP3 the site serves, asked for only
on that click) and the open screen counts the percent; from the click to the
first frame took 4.5 to 5.0 s in Chromium on an M1 Max that was busy with
other work. The same button stops the build. The lights follow a timing map measured from the song
(`src/web/demo/song.ts`): 120 bpm with its first beat at 10 ms, and its
sections (Intro, Verse, Chorus, Verse 2, Chorus 2, Verse 3, Final chorus,
Ending), which the timeline shows. Its camera fits the whole yard to the
window, again whenever the window changes shape. "Take the tour" plays it
with six short steps over the controls; the tour is also in the shortcut
sheet and never opens by itself.

The song's credit, which the Status drawer shows while the demo is on screen
and `THIRD-PARTY-LICENSES.txt` carries (`licenses/demo-song.md`):

"Jingle Bells" Kevin MacLeod (incompetech.com). Licensed under Creative Commons: By Attribution 4.0 License, https://creativecommons.org/licenses/by/4.0/. Source: https://incompetech.com/music/royalty-free/index.html?isrc=USUAN1100187 Re-encoded.

It was re-encoded from the 320 kbps original to 160 kbps with LAME 4.0
(`lame -b 160 --cbr -q 2`), which keeps all 102 s; the file is
`src/web/demo/jingle-bells.mp3`, 2,041,469 bytes.

Status: slice 2. It reads xLights' own files as they are, zstd-compressed
sequences included. Supported model types: Arches, Custom, Matrix
(Horiz/Vert), Poly Line, Single Line, Tree (all variants), Window Frame. Other
types are listed in the Status drawer as skipped, with the reason.

## Running it

Node 26 (`.node-version` pins 26.15.0) and pnpm 10.30.3 (`packageManager`).
Install from the lockfile, without install scripts:

```sh
pnpm install --frozen-lockfile --ignore-scripts
```

Then start the dev server and open http://127.0.0.1:5180/:

```sh
pnpm dev
```

To have the page offer your own show folder (a button on the open screen,
on the local servers only), start it with `XLWV_SHOW` naming the folder:

```sh
XLWV_SHOW="/path/to/show folder" pnpm dev
```

| command | what it does |
| --- | --- |
| `pnpm dev` | Vite dev server on http://127.0.0.1:5180/ (`--port <n>` for another) |
| `pnpm build` | type-check, then the production build into `dist/`, which fails if the build is not fit to deploy (see Deploying to Cloudflare) |
| `pnpm build:prod` | the build to deploy: refuses uncommitted changes, runs the tests, then `pnpm build`'s steps |
| `pnpm preview` | serves `dist/` on http://127.0.0.1:5181/ as Pages does: the headers from `dist/_headers`, and `404.html` with status 404 for a path that is not a file |
| `pnpm typecheck` | `tsc -p .` (TypeScript 7, native) |
| `pnpm test` | `node --test test/` |

Vite is the only build. The page is React (`src/web/app.tsx`, `src/web/ui/`)
and decodes zstd with `fzstd`, so the old type-strip-only path
(`scripts/build.ts`, `scripts/serve.ts`) no longer makes a working viewer;
those scripts remain only for their own tests.

Vite's root is `src/web`. The dev server serves `index.html` (the viewer)
and each `src/web/dev/*.html` (test pages, at `/dev/<name>.html`); the build
holds the viewer only. The build's asset URLs are relative (`base: './'`), so
`dist/` works at a site's root or in a folder under it. Both servers
bind to 127.0.0.1 only and fail rather than move to another port when theirs
is taken. `src/web/public/_headers` is the one home of the response headers
(`tools/pages-headers.ts` reads it): the dev server sends its COOP
`same-origin` and COEP `require-corp` (not the Content-Security-Policy, which
Vite's dev client breaks), and preview sends every header the built copy gives
a path, so a page change the policy blocks shows up there before a deploy.

`tsc -p .` checks `src/core` and `src/web` only, strict, with no Node types.
`src/node`, `scripts`, `tools`, `test` and `vite.config.ts` use Node built-ins,
and there is no `@types/node`, so nothing type-checks them; Node strips their
types when it runs them.

### The show folder on the dev server

With `XLWV_SHOW` set, either server serves that folder under `/__show/`
(`tools/show-route.ts`). The dev server's page asks for it. The build to
deploy leaves the request out; to try the minified build on the server's show,
build it with `XLWV_PREVIEW_SHOW=1`, which puts back the request, the open
screen's button and `window.__xlwv`:

```sh
XLWV_PREVIEW_SHOW=1 pnpm build
XLWV_SHOW="/path/to/show folder" pnpm preview
```

The policy's `connect-src 'self'`, there for the demo show's song, lets the
page read `/__show/`. A `dist/` built that way is for preview only: `pnpm build:prod`
refuses `XLWV_PREVIEW_SHOW` and rebuilds `dist/` without it.

The route writes one file in the folder and nothing else:

| path | answer |
| --- | --- |
| `/__show/__info.json` | `{"available":true}`, or `{"available":false}` when `XLWV_SHOW` is unset |
| `/__show/__index.json` | `{"files":[{"path","size","mtime"}]}`: every file at most 4 folders below the root, leaving out `Backup/`, `RenderCache/`, names starting with `.` and folders the server cannot read; `mtime` in ms |
| `/__show/<path>` | the file, with single byte ranges (206), sent with `Content-Security-Policy: sandbox; default-src 'none'` and `X-Content-Type-Options: nosniff`, so an XML file opened by its URL runs no script |
| `PATCH /__show/xlights-web-viewer.json` | `{"props":{"<xlId>": entry or null}}`: merges the props a tab changed into the viewer's settings file at the folder root, and answers with the file written (200) |

GET and HEAD for every file; PATCH only for `xlights-web-viewer.json` at the
root, spelled exactly so (no escapes, folders or other case): a PATCH to any
other path is 403, and so is one from another site's page or over a settings
file that is a symlink or folder. The body must be of that shape (else 400),
and it and the file it makes at most 4 MB (else 413). An entry replaces the
prop's, null removes it, and every other prop and key in the file stays. A
file there the page could not read, or of another version, is left as it is
(409). One merge runs at a time; the file goes to a dot-named temporary file
and is renamed into place. Other methods are 405. A path that leaves the folder, directly or
through a symlink, is 403; a directory is 404. With `XLWV_SHOW` unset
everything under `/__show/` except `__info.json` is 404. Sequences are read
over byte ranges: opening one and showing 3 frames of a 15 MB sequence
fetched about 650 KB.

The dev server, not preview, also watches the folder (`fs.watch`, recursive
where the platform has it, else each folder the index enters as it is at
start) and sends the page the custom HMR event `xlwv:show-files`:
`{"kind":"changing","paths":[…]}` when a file the index would list starts
being written, and `{"kind":"settled","paths":[…]}` once its size and date
have held for 600 ms. It never reloads the page itself. Reloading when files
change, below, is what listens.

## Deploying to Cloudflare

The site is deployed privately until it is released: a Worker with no public
address, and no source in the build (Private until release, below).

`pnpm build:prod` makes the site to deploy, in `dist/`, for a Cloudflare
Worker (static assets, no Worker script) or a Pages project, built by
Cloudflare on each push or uploaded from here. It refuses a working tree that
differs from HEAD (uncommitted or untracked files), so a deployed build can be
made again from its commit, and the local-only switches `XLWV_PREVIEW_SHOW`
and `XLWV_SOURCEMAP` (`tools/release-guard.ts`); then it runs every test,
type-checks and builds these files:

| file | what it is |
| --- | --- |
| `index.html`, `assets/*.js`, `assets/*.css` | the viewer, minified, with content-hashed names |
| `assets/jingle-bells-*.mp3` | the demo show's song, byte for byte `src/web/demo/jingle-bells.mp3`, fetched only when the demo is opened |
| `_headers` | the response headers Cloudflare applies, read and never served (from `src/web/public/_headers`) |
| `404.html` | the answer, with status 404, for any path that is not a file (from `src/web/public/`) |
| `LICENSE.txt` | this project's GPL-3.0, copied from `LICENSE` by the build |
| `THIRD-PARTY-LICENSES.txt` | each bundled package's licence, written by the build from `node_modules` (`build.license`), then the demo song's licence and credit (`licenses/demo-song.md`), then the project's copyright and the notices of the code ported from xLights, GLM, pugixml and tinyobjloader (`licenses/ported-code.md`) |

The build targets Chrome and Edge 111, Firefox 114, Safari and iOS 16.4
(Vite's `baseline-widely-available`, stated in `vite.config.ts`). It writes no
source maps; `XLWV_SOURCEMAP=1 pnpm build` adds `assets/*.js.map` for
debugging a build locally. Every build, `pnpm build` too, then checks what it
wrote (`tools/check-dist.ts`) and fails if a test page, a dev-server
request, a private path, one of the files above, or a notice for code `src/`
names as ported is wrong or missing; with `XLWV_SHOW` set, also if a name from
that show folder is in it. It also fails on anything that ships source: an
archive (`.tgz`, `.tar`, `.gz`, `.zip` and the like, or a file starting with
an archive's bytes), a source map or a `sourceMappingURL`, a `.ts` or `.tsx`
file, a link from the page to an archive, a file naming a file or folder that
exists under `src/` or `tools/` (as `src/web/app.tsx`, from Vite's root as
`/ui/Notices.tsx`, from the importing file as `../core/fseq.ts`, or by name
alone as `shadow.ts`), a `//` comment of 24 characters or more from the
TypeScript under `src/` or `tools/` (an inlined file carries them), or a
comment line in a script. Minifying keeps the shaders' text whole, so their
`//` comments are taken out as each module is compiled
(`tools/shader-comments.ts`, on the dev server too), keeping every line in
its place. A file inlined with no key and no comment of that length is not
caught. `test/dist.test.ts` runs each check as a test and shows that they
catch a bad build.

`_headers` sends, for every path: a Content-Security-Policy that allows the
page's own script and stylesheet, the `data:` favicon, the song as a `blob:`
URL and fetching from its own origin (`connect-src 'self'`, for the demo
show's song) and nothing else (no other origin, no inline code, no framing);
COOP `same-origin` and COEP `require-corp`, as the dev server does;
`X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`,
`X-Frame-Options: DENY` and a Permissions-Policy that turns off camera,
microphone, location, motion sensors, payment and USB. `/assets/*` is cached
for a year as immutable; `/` revalidates on every visit (ETag, 304). The
top-level `404.html` also turns off the fallback of serving `index.html` for
unknown paths, which left a blank page at any path two folders deep.

The two hosts cache a 404 differently. Pages sends `Cache-Control: no-store`
for it whatever `_headers` says. A Worker applies `_headers` to a 404 as to
any answer: a 404 gets `public, max-age=0, must-revalidate` with an ETag, and
a missing file under `/assets/` gets the year-long immutable rule. That last
case needs a browser that has the new page to ask a location still on the old
version for a new asset, in the few seconds a deploy takes to spread; that
browser then keeps the 404 for that file until it evicts it. Only a Worker
script could set headers by status, so the site accepts this.

The two container checks below ran while the build still shipped the source
archive, so their file counts and the archive they name describe that build. They have not been run again since.

Checked on 2026-12-16, the Worker path: the branch cloned from a `git bundle`
in a `linux/amd64` `node:26.15.0-bookworm` container, `CI=true pnpm install
--frozen-lockfile`, then Wrangler 4.172.1. With `wrangler.jsonc` committed,
`WORKERS_CI=1 wrangler setup` (the automatic configuration) answered "Your
project is already setup to deploy to Cloudflare" and changed nothing: no
`@cloudflare` package in `node_modules`, `package.json` or the lockfile, and
`git status` empty. `WORKERS_CI=1 pnpm build:prod` passed with 9 files in
`dist/`, `wrangler deploy --dry-run` read them with no bindings, and the tree
stayed clean through `wrangler dev`. `wrangler dev` sent every header above on
`/`, the assets, the licence files and the archive (`application/gzip`);
`max-age=31536000, immutable` on the assets; 404 with `404.html`'s bytes for
`/nope`, `/a/b/c` and `/assets/x.js`; 404 for `/_headers`; a 307 from
`/index.html` to `/`; and 304 for a repeat of `/` with its ETag. Nothing was
deployed to Cloudflare from here.

Checked on 2026-12-16, the Pages path: the branch cloned from a `git bundle` in a
`linux/amd64` `node:26.15.0-bookworm` container and built with `CI=true pnpm
install --frozen-lockfile && pnpm build:prod`, starting from pnpm 10.11.1
(the v3 image's default, which switched itself to 10.30.3 from
`packageManager`) with `CF_PAGES=1`, and from 10.30.3 without it; the clone
was clean after the install, so the guard passed both times. Both ran every
test and gave the same files as this Mac, byte for byte, the source
archive too (git 2.39.5 there, 2.54.0 here). `wrangler pages dev dist`
(Cloudflare's own asset server, run in a container) sent the same headers as
`pnpm preview` on `/`, an asset, a 404 and the licence and source files, and
Chromium played a show copy from preview with no policy violation or page
error. Run again with `wrangler.jsonc` committed, `wrangler pages dev dist`
still sent `no-store` on 404s, `application/gzip` for the archive and the
same headers.

### Cloudflare Workers, Git integration (Cloudflare builds on each push)

This is the Worker that Workers & Pages, Create, Import a repository makes.
`wrangler.jsonc` at the repository root configures it: `dist/` as static
assets with no Worker script, `404.html` with status 404 for unknown paths
(no single-page fallback), no `workers.dev` address (`workers_dev: false`)
and no public preview URL for each uploaded version (`preview_urls: false`),
so the deployed Worker has no public address. Cloudflare's automatic configuration runs only where
Wrangler finds no configuration file, so the committed file keeps it from
running. Without the file, Workers Builds adds `@cloudflare/vite-plugin` to
the build, the plugin writes `wrangler.json` and `.assetsignore` into
`dist/`, and the build's check fails with a message naming the setting below.
No dashboard setting turns automatic configuration off.

In the Worker's Settings, Build:

| setting | value |
| --- | --- |
| Git repository | this repository |
| Build command | `pnpm build:prod` (the import fills in `pnpm run build`, which skips the release guard and the tests) |
| Deploy command | `npx wrangler@4.172.1 deploy` |
| Non-production branch deploy command (newer dashboards: Preview command) | leave the default; it runs only for non-production builds, which are off |
| Root directory | empty (the repository root, which holds `wrangler.jsonc`) |
| Build variables and secrets | none |
| Branch control, Production branch | `main` |
| Branch control, Builds for non-production branches (newer dashboards: Enable Preview Builds) | off |
| Build watch paths | the default (every file) |

In Settings, Domains & Routes, workers.dev and Preview URLs are off; each
deploy sets both from `wrangler.jsonc` (`workers_dev`, `preview_urls`), so
turning workers.dev on in the dashboard lasts only until the next deploy.

- The deploy command names a Wrangler version because Wrangler is not a
  dependency of this project: the default `npx wrangler deploy` works too, but
  fetches the latest Wrangler on every build. 4.172.1 is the version the
  container check used; raise it here when moving on.
- Node and pnpm need no variable; set neither `NODE_VERSION` nor
  `PNPM_VERSION`. Cloudflare's build image documentation says Node comes from
  `.node-version` (26.15.0, not one of the image's preinstalled 24.22.1 and
  22.23.4) and that pnpm runs through Corepack, which takes 10.30.3 from
  `packageManager` ahead of `PNPM_VERSION`. It installs from `pnpm-lock.yaml`
  with `CI=true`, which makes pnpm's install frozen; the documentation does
  not say so itself. The first build log confirms all three.
- Workers Builds sets `WORKERS_CI=1`, and the release guard then lists any
  change it finds in the clone instead of refusing it, as on Pages; the
  build's own check of `dist/` stays the gate.
- Automatic configuration comes back if Root directory names a folder without
  `wrangler.jsonc`, or a branch without the file is built. Its edits get into
  the code if Cloudflare's configuration pull request is merged or `wrangler
  setup` is run here and committed; the build's check then fails with the
  same message, and the fix is to take `@cloudflare/vite-plugin` and
  `wrangler` out of `package.json` and the lockfile and `cloudflare()` out of
  `vite.config.ts`.
- `wrangler.jsonc` names the Worker `xlights-web-viewer`, and the Worker in
  the dashboard must have the same name: change `name` to match before
  merging. Cloudflare's Workers Builds documentation says a different name
  fails the build; Wrangler 4.172.1 in the container instead warned and
  deployed under the dashboard's name. Which of the two happens on
  Cloudflare was not tried.
- To turn previews on later, use `npx wrangler@4.172.1 preview` as the
  Preview command (or `npx wrangler@4.172.1 versions upload` as the
  Non-production branch deploy command) and add a `previews` block to
  `wrangler.jsonc`. Previews are public. Not tried here.

After the first build on `main`, the build log should show Node 26.15.0,
`pnpm v10.30.3`, no `@cloudflare/vite-plugin`, and the deploy step reading
the files of `dist` (10 while the archive shipped; the count without it has
not been seen on Cloudflare). Then, at the Worker's private address (Private until
release, below) and signed in, the browser's network panel should show on `/`
the policy, COOP and COEP and `max-age=0, must-revalidate`; on an `/assets/`
file `immutable`; 404 for `/nope` and for `/xlights-web-viewer-source.tgz`.

### Cloudflare Pages, Git integration (Cloudflare builds on each push)

Not before release: a Pages project is public at `<project>.pages.dev`
unless Access is put on it, and `workers_dev: false` does not apply to it.

Pages ignores `wrangler.jsonc`: without `pages_build_output_dir` it is not a
Pages configuration. In the Cloudflare dashboard, Workers & Pages, Create,
Pages, Connect to Git:

| setting | value |
| --- | --- |
| Framework preset | None |
| Build command | `pnpm build:prod` |
| Build output directory | `dist` |
| Root directory | empty (the repository root) |
| Environment variables, Production and Preview | `PNPM_VERSION` = `10.30.3` |
| Production branch | `main` |
| Preview branches | None, or Custom with the branches to preview |

Node comes from `.node-version` (26.15.0), so `NODE_VERSION` is not needed.
Cloudflare installs from `pnpm-lock.yaml` before the build command; with its
`CI=true` the install is frozen. `PNPM_VERSION` is the only pnpm pin the Pages
documentation names, and Pages needs it where a Worker does not; without it
pnpm 10.11.1 starts and switches itself to `packageManager`'s 10.30.3, as the
container check showed. Cloudflare builds
from a fresh clone (`CF_PAGES=1`), so there the guard lists any change it
finds instead of refusing it.

Preview deployments are public at `<hash>.<project>.pages.dev` and
`<branch>.<project>.pages.dev` unless the preview access policy is turned on,
even while the repository is private. When installing the Cloudflare GitHub
app, give it Only select repositories. A Git project cannot later become a
direct-upload project, or the other way round.

### Direct upload (build here, upload `dist/`)

```sh
pnpm install --frozen-lockfile --ignore-scripts
# a Worker: reads wrangler.jsonc
pnpm build:prod && pnpm dlx wrangler@4.172.1 deploy
# or a Pages project (public, so not before release)
pnpm build:prod && pnpm dlx wrangler pages deploy dist --project-name <project> --branch main
```

Wrangler uploads whatever `dist/` holds and checks none of it, so the upload
runs only after `pnpm build:prod` succeeds. When the release guard or a test
stops it, `dist/` is still the last build (one made at 0e26f39 or earlier
holds the source archive); when a check stops it, `dist/` is the refused one.

The Worker upload is the deploy command Workers Builds runs, from this Mac.
`pnpm dlx wrangler@4.172.1 deploy --dry-run` was run in the container (it
read the 10 files of the build that still shipped the archive and left the
tree clean; pnpm skips the build scripts of
Wrangler's esbuild and workerd, and the dry run did not need them); an upload to
Cloudflare was not.

With `XLWV_SHOW="/path/to/show folder"` in front of `pnpm build:prod`, the
tests and the build also look for that show's names in the repository and in
`dist/`.

Wrangler is not a dependency of this project; `pnpm dlx` fetches it for the
one command, and the first run asks to log in to Cloudflare.

- The Worker: `wrangler deploy` has no branch. From whatever branch is
  checked out, it makes a new version and sends all traffic to it, so it
  replaces production at once. Run it only from `main`.
- Pages: without `--branch main` Wrangler takes the branch from git, so a run
  from any other branch makes a preview, not production. Run it from the
  repository root, which has no `functions/` folder (Wrangler uploads one if
  it finds it). Dragging the `dist/` folder onto the Pages project's upload
  page deploys the same files.

### What the hosted site does

- It plays a show folder from the visitor's own computer. The files are read
  in the browser; nothing is uploaded, and the page asks for nothing but its
  own files (no analytics, fonts or other sites). Leave Cloudflare Web
  Analytics' automatic setup off: the policy would block its script.
- Chrome and Edge open a folder with Choose show folder or by dropping it, so
  Reload when files change works. Per-prop settings save into a folder opened
  with Choose show folder (after the browser asks); for a dropped folder they
  are offered as a download of `xlights-web-viewer.json`.
- Firefox and Safari get copies of the files (folder input, or a drop without
  a folder handle): the show plays, nothing reloads, and changed settings are
  offered as a download of `xlights-web-viewer.json`.
- Not on the hosted site: the server's show button, Send to lights,
  `window.__xlwv` and the test pages under `/dev/`. `?debug=input` (the
  wheel and gesture readout) still works; it shows only on that page and
  sends nothing.
- After release, production at `<worker>.<account-subdomain>.workers.dev` or
  `<project>.pages.dev` is indexed by search engines. With a custom domain,
  add a rule to `src/web/public/_headers` so that copy is not: for example
  `https://<project>.pages.dev/*` with `X-Robots-Tag: noindex`.

### Private until release

The site stays private until its owner releases it. The Worker has no public
address (`workers_dev` and `preview_urls` false in `wrangler.jsonc`) and the
build ships no source (`tools/check-dist.ts` refuses anything that would), so
the GPL-3.0 code ported from xLights is not given to the public without its
source. The open screen and the keys sheet (?) show the copyright, the
GPL-3.0, that there is no warranty, and the copyrights and third-party
licences.

To see the deployed site, put Cloudflare Access in front of the Worker, then
give it an address. Neither has been done or tried from here; the labels are
Cloudflare's documentation's:

1. Zero Trust, Access controls, Applications, Add an application,
   Self-hosted: select the Worker `xlights-web-viewer` as the destination,
   which covers every address it gets, with a policy that allows only your
   email address.
2. Workers & Pages, the Worker, Settings, Domains & Routes (newer dashboards:
   the Domains tab), Add, Custom Domain: a hostname on a zone you have on
   Cloudflare, such as `viewer.example.com`. Add it after step 1, so it never
   answers without sign-in.

Without either, `pnpm build:prod && pnpm preview` shows the same build on
this Mac.

Before a public release:

1. Give the public the source, one of two ways. `pnpm build:prod` runs the
   tests before it builds, so each way names the tests that change with it.
   - Make the repository public and link its root from the notices line
     (`src/web/ui/Notices.tsx`). In `test/dist.test.ts`, "the build ships no
     source and the page links none", drop the assertion that the bundle has
     no "Source code".
   - Or put back the source offer that 0e26f39 (3f9e108's parent) had: the
     build wrote `git archive HEAD` as `xlights-web-viewer-source.tgz` beside
     the page and the notices linked it. From 0e26f39, restore
     `sourceArchive()` in `vite.config.ts`, the archive's rule in
     `src/web/public/_headers`, the Source code link in `Notices.tsx`, and in
     `tools/check-dist.ts` the archive in the expected top-level files, its
     `_headers` rule and headers checks, the check "the source: the committed
     tree, whole, beside the page", and its link in the links check, with
     their tests in `test/dist.test.ts`. Then let that one file through in
     `tools/check-dist.ts`: the "no source" check (by name and by bytes), the
     archive-link refusal in the links check, and the private-path and
     show-name checks, which read every file (0e26f39's skipped the
     archive). In the tests,
     change "the build ships no source and the page links none" and "the
     links check refuses a page that links an archive" in
     `test/dist.test.ts`, and the rule list `['/*', '/assets/*', '/']` and
     the archive's missing Content-Type in `test/pages-headers.test.ts`.

   Either way, replace the private-deployment sentence at the top of
   `licenses/ported-code.md`, which ships in `THIRD-PARTY-LICENSES.txt`, with
   where the source is.
2. Set `workers_dev` to `true` in `wrangler.jsonc` and in
   `test/deploy-config.test.ts`.

## Using the page

The open screen offers four ways in:

- **Choose show folder**: the folder holding `xlights_rgbeffects.xml`. Chrome
  and Edge use the folder picker; other browsers get a folder input.
- **Drop** the show folder, or files, anywhere on the page.
- **Choose files**: a `.fseq` alone plays from the layout embedded in it, with
  no song and no house; add the song, the layout XMLs, the `.obj`, its `.mtl`
  and textures, and `xlights-web-viewer.json`, if you have them, at once or in
  several goes.
- **Open the show this server was started with**, when the dev server has
  `XLWV_SHOW`.

A folder lists every `.fseq` up to 4 folders deep (skipping `Backup`,
`RenderCache` and dot-names), with its size and whether its song was found.
Picking one opens it as it is: the layout and networks come from the folder's
XMLs (else the copies embedded in the `.fseq`), the timing tracks from the
`.xsq` beside it (else the embedded one), the song from the name the sequence
saves, and the house from the layout's Mesh object, matched by file name the
way xLights' FixFile does. What cannot be found is said in a notice over the
player, and the sequence plays without it.

### Reloading when files change

With a sequence open, saving or rendering it in xLights, or saving the
layout, opens it again by itself. The files watched are the `.fseq`, its
`.xsq` (where it would be, if the sequence carries its own), its song, and the
show's `xlights_rgbeffects.xml` and `xlights_networks.xml`. The view keeps
its place: the time (clamped to the end if the sequence got shorter), playing
or paused, the camera, saved or moved, the look, the speed and the Scene
settings. "Updated from disk" shows at the top right. A layout change builds
the props again too.

A render writes the `.fseq` over seconds, so nothing happens until every
changed file has kept its size and date for 600 ms, and then it reloads once.
Meanwhile no frames are read from the half-written file: the last one drawn
stays. A frame read that fails with no change seen yet waits 2.5 s for one
before its error shows; a change in that time means the error is never shown.
A file that settles but cannot be read shows the usual error with Try again,
and saving it again from xLights reloads it without the click. A reload that
fails while a file is still changing (the `.xsq` saved just as the render
starts) shows nothing and tries again once it settles. Try again on the
sequence on screen opens it in place as well, and its files stay watched
whether or not it works. Opening another sequence or folder leaves the one on
screen watched until the new one takes its place, so a failed open loses
nothing; a change seen meanwhile reloads it once the open has failed.

A reload ends a recording and stops aiming a flood, so while either is under
way the reload waits for it to end, and a note says so. If the `.fseq`
changed, the lights hold still until then: frames read from the old copy
after a render would be wrong. The prop selected stays selected.

How changes are seen depends on how the show was opened:

- the dev server's show: the server watches the folder and tells the page
  (above). Any file it says settled makes the page list the folder again at
  the next open or reload, so a sequence rendered while another was open is
  read at its new size;
- a folder chosen with Choose show folder, or a folder dropped in Chrome or
  Edge: the page looks at each watched file's size and date every second
  while it is visible, every quarter second while one is changing, and at
  once when the tab comes back;
- picked files, a folder input (browsers without the folder picker) or a
  folder dropped where the browser gives no handle: these are copies taken
  when picked and cannot change. Nothing is watched.

"Reload when files change", at the bottom of the Scene drawer, turns it off.
It is on unless turned off, kept in this browser under `xlwv.reload.v1` and
shared by open tabs. `window.__xlwv.reload()` says whether it is on, what is
watched and how, and how many reloads there have been. The pieces:
`src/web/hot-reload.ts` (when to reload), `src/web/sources/watch.ts` (when a
file has settled, and the poll), `tools/show-route.ts` `watchShow` (the dev
server's watch).

### Sending to the lights

On the dev server (`pnpm dev` with `XLWV_SHOW`), the Lights button opens a
drawer that sends the sequence on screen to the show's DDP controllers as it
plays: play, pause, scrubbing, stepping, speed, section jumps and reloads all
show on the real lights. A static build has no Lights button.

The drawer lists every controller it would send to, with its IP and channel
range, before anything is sent, and lists the controllers it will not send
to and why: only DDP is supported, so E1.31, Art-Net, serial and the rest are
listed as not sent, as are controllers set inactive in xLights. "Send to
lights" is off every time the page opens.

Turning it on opens a confirmation every time, and nothing is sent until it
is confirmed: if FPP, xLights or another tab sends to the same controllers,
the two fight and the lights flicker. It lists the controllers that will get
data and what each FPP is doing. Cancel, Esc or a click outside leave the
switch off. While the tab sends, a red frame runs around the whole view with
a red "Sending to lights" label and a Stop button at its top centre, through
auto-hide, on phones too; it goes the moment sending stops for any reason.
The frame is page markup, so recordings never show it.

To fill in the confirmation, and again before it starts, the server asks
each FPP in `xlights_networks.xml` (vendor FPP, or a Player Only controller)
for `/api/fppd/status`, with a 1.5 s limit. One playing is named in red in
the confirmation, and confirming then goes on. One found playing only as
sending starts (confirmed before its answer came, or started since) holds the
start: the drawer says so and waits for Send anyway or Cancel. One that does
not answer is named, and sending starts.

The packets are the ones xLights sends (`src-core/outputs/DDPOutput.cpp`):
a 10-byte header with flags 0x40, PUSH (0x01) on a frame's last packet,
a sequence number 1 to 15 per packet, data type 0, id 1, the offset and the
length, then up to ChannelsPerPacket channels (1440 at most). The offset
starts at 0, or at the controller's first channel less one when
KeepChannelNumbers is set. Channels the `.fseq` does not store go out as 0.

The server keeps the clock. The page sends its playback time four times a
second and at every change; the server follows it to within a few ms and
sends each frame as it comes due, at the sequence's own rate (40 fps for
25 ms frames, 62.5 for 16 ms) whatever the speed. At 2x every other frame
goes out, at 0.5x each goes out twice. Paused, the paused frame goes out
twice a second so controllers do not time out. Frames are read from the
`.fseq` on disk, a little ahead.

When the `.fseq` is saved again, the lights hold their last frame while the
file is written, then read it afresh and play the new render, whether or not
the page reloads it.

The lights go black (every channel 0, sent 3 times) when the switch goes
off, when another sequence opens, when the tab closes, when the networks
file changes, when the page stops answering for a second, when the thread
that sends the frames fails or posts nothing for 3 s (it hung; the dev server
ends it), and when the dev server stops (Ctrl-C, a closed
terminal, or `kill` with its default signal). Only one tab sends at a time.
`kill -9` and a crash of the dev server itself send no blackout.

**Lights offset**, in ms, moves the lights against the song: positive makes
them later, to make up for a delay in the sound. It is real time at any
speed, and it is kept in this browser. Paused, the lights show the frame on
screen, with no offset.

While sending, the Status drawer shows the frame rate reached, late and
skipped frames, and timing. Two chips at the left of the bar warn when
playback falls behind, and are never shown paused:

- **Lights 54 of 60 fps**: under 98% of the frames due went out over the last
  2 s, or one was skipped. It clears after 3 s of good output.
- **Screen 48 of 60 fps**: the page drew under 95% of the frames due over the
  last 2 s, with or without the lights. When the screen's refresh rate is
  the limit (125 fps due at 2x on a 60 Hz screen), its tooltip says so.

**Nothing reaches the lights?** The drawer lists, per destination, the
packets the computer sent and the sends it refused since the last switch-on,
and the confirmation repeats any refusal. Sends the Mac refuses stop sending
within a second, with the address and the error in the drawer; nothing is
probed before that, the first frame is the test. On macOS, `EHOSTUNREACH`
(or `ENETUNREACH`, `EPERM`, `EACCES`) on the first packet to a controller
usually means Local Network privacy is blocking the dev server: in System
Settings > Privacy & Security > Local Network, turn on the app that started
it (your terminal, your editor, or Claude Code), then restart the dev server.
Refusals the network sends back once packets have gone (nothing listening,
or a router that cannot reach the address) stop sending when they keep
coming for a second. The Mac must also be able to route to the controller's
address. When that address is on none of the Mac's networks, the drawer and
the confirmation say so: its packets go to the router, and "sent" means only
that the Mac sent them. If the lights stay dark, put the Mac on the
controller's network.

Settings for the dev server, all optional:

| variable | what it does |
| --- | --- |
| `XLWV_DDP_TARGET=host:port` | every packet goes to this address instead of the controllers. Used by tests with a receiver on 127.0.0.1. An address that cannot be read turns sending off rather than falling back to the controllers. |
| `XLWV_FPP_URL=http://host:port` | where to ask for FPP's status, in place of each player's own IP. With `XLWV_DDP_TARGET` set and this unset, no FPP is asked. |
| `XLWV_LIVE_LOG=/path/file` | one line per frame sent: frame, due time, send time and the song's time. |

For example, to try it without real controllers, run a DDP receiver on
`127.0.0.1:14048` and start the server with
`XLWV_DDP_TARGET=127.0.0.1:14048`. The pieces: `tools/live-output.ts` (the
Vite plugin: the switch, the FPP check, the watchdog), `tools/live-engine.ts`
(the worker thread that reads frames and sends packets), `tools/ddp-socket.ts`
(the sockets both threads send on, and the blackout), `src/core/ddp.ts`
(packets and the channel plan), `src/core/live-clock.ts` (the clock and the
send slots), `src/web/live.ts` (the page's side), `src/web/ui/LightsGuard.tsx`
(the confirmation and the red frame; the build leaves it out) and
`src/web/frame-rate.ts` (the chips).

### Per-prop settings: `xlights-web-viewer.json`

Settings that belong to one prop live in the show folder, in
`xlights-web-viewer.json` at its root, so they travel with the show:

```json
{ "version": 1,
  "props": { "<xlId>": { "name": "…", "lamp": "flood", "beamDegrees": 120,
                         "watts": 10, "aim": [[0, 0, 0], null, …] } } }
```

Props are filed under the `xlId` xLights gives each model, so renaming a prop
keeps its settings; `name` is written for a person reading the file and is
never read back. A model from a layout saved before xLights wrote `xlId`s
cannot have settings. The file is read when a show opens. A missing,
unreadable or other-`version` file, or an entry or field that does not check
out, is passed over and the show opens with the defaults. An unreadable file
or one of another version is never written over: changes made then last until
the page closes, and a note says so. An empty file counts as none. Keys this
viewer does not know, and values it cannot read under keys it does (a lamp
kind, beam width or wattage from a later viewer), are written back as they were read;
such a value goes only when a change here sets that key of that prop.

A change is saved about a second after the last one, and "Saved" shows at the
top right. Where it goes depends on how the show was opened:

- the dev server's show: through the route above;
- a folder chosen with the folder picker: into the folder, after the browser
  asks once for permission to save there (from a click: an Allow button when
  the save itself cannot ask);
- a dropped folder, or picked or dropped files: the page offers the file as a
  download (one button, until the next change); put it in the show folder and
  it is read the next time the show opens. Files picked in a later go join the
  same show and keep its settings.

Opening another show while changes wait on a download or an Allow keeps them:
the note stays, now for "the show you had open before", until they are
downloaded or allowed, or Discard lets them go. Reopening the same folder
keeps them in use instead, so Allow there saves them. Closing the page with changes
that would not land asks first; a change waiting on the dev route is sent as
the page closes.

Several tabs can have one show open. Each save replaces only the props
changed in that tab since its last save, a prop set back to a bulb included;
every other prop is kept as the file has it, and the tab shows it from then
on. When two tabs change one prop, the last to save has it. On the dev
server's show the server does the merge, so saves from two tabs at the same
moment, and the save sent as a page closes, keep each other's props. A picked
folder's save reads the file again first and merges in the page. A file that
no longer reads at a save is left as it is, and the note says so. A dropped folder, or a picked one that may not be
written, reads its file again into the download; loose files cannot.

`lamp: "flood"` turns a prop into flood lamps in the cinematic look (Flood
lamps, below); `beamDegrees`, `watts` and `aim` shape them. `beamDegrees`
is the full beam angle, over 0 and up to 180 (120 when absent). `watts` is
each lamp's output, over 0 and up to 1000 (10 when absent, the common RGB
pixel flood); a value outside that, or not a number, is passed over and the
lamp gets 10. `aim` holds one entry
per node from the prop's first: the world point that lamp aims at, or `null`
for one the viewer aims (as is every node past the list's end). The Models drawer sets
`lamp` and `aim` (its Lamp choice and Aim, below); `beamDegrees` and `watts`
have no control yet. `window.__xlwv.settings` has
`get(xlId)`, `set(xlId, settings)`, `ids()`, `status()` and `flush()` for
checks. The store is `src/web/prop-settings.ts`; code that uses the settings
subscribes to its `SettingsOwner`, which outlasts opening another show.

A sequence starts in the cinematic look on the layout's first saved 3D camera;
a layout with none gets a camera framing every drawn model.

A layout file without a LayoutMode3D setting is 3D when it has a saved 3D
viewpoint or an active mesh and 2D otherwise: xLights falls back to the
machine's own preference there, which the viewer cannot read.

A 2D layout (xLights' LayoutMode3D off) is shown straight on: every light on
one plane (z dropped, as xLights' orthographic 2D view drops it), one camera
fitted to every model above the bar, no ground, no meshes (xLights draws
them only in 3D; the Status drawer lists each one left out), and a drag, one-finger touch
or trackpad swipe pans where it would turn the view (Scene > Controls has no
turn speeds for it). A flood prop cannot be aimed there: there is no house or
ground for it to light. Its saved viewpoints are
not offered: a 2D one depends on the size xLights' window had when it was
saved, which the file does not keep. xLights' 2D preview itself and its
background image are not drawn. A note beside the player says so when such a
show opens, until "Got it", which keeps it away for that show in this browser
(stored as digests of a few model xlIds, or of the whole list of model names
for a layout without xlIds, `xlwv.layout2d.v1`); the Status
drawer's Notes keep a line about it either way.

The bar has
back to the start, previous/next section (only when the sequence has
sections), one frame back and forward either side of play/pause, the time
(while paused to the millisecond, with "frame N of M"), the timeline (sections as labelled bands,
beat ticks; click or drag to seek), the volume, the speed menu, the look toggle (Cinematic,
or xLights for what xLights' 3D preview draws), the camera menu, the Models drawer (pick a
model to fly to it), the Scene drawer, the Status drawer (skipped models,
models whose channels the sequence does not store, notes), for a folder,
the sequence list, and a keyboard button that opens the shortcut sheet.

Speed: the chip in the bar shows the speed (1x) and opens a menu of 0.25x,
0.5x, 0.75x, 1x, 1.25x, 1.5x, 2x, 3x and 4x; it is lit when not at 1x. Lights
and song play at that speed and the song keeps its pitch. The speed holds for
every sequence opened in the tab and is not saved. The song is decoded once
and the decoded buffer is kept (`src/web/audio.ts`). At 1x it plays from that
buffer with an `AudioBufferSourceNode` started at a known context time, and
the clock is that start plus the context's audible time since, so sound and
picture are sample-exact. At any other speed it plays as a 16-bit WAV of the
same samples through an audio element (`playbackRate`, `preservesPitch`)
routed into the page's AudioContext, so a seek lands on the exact sample;
there the clock follows the context's audible time at the speed, holds after a
play or seek until the element has started, and is pulled toward the
element's `currentTime` when the two drift more than 8 ms of song apart. A
song with more than two channels is folded to stereo in the WAV as the
speakers fold it at 1x (quad and 5.1; other layouts keep the first two).

1x went back to the buffer source because the element at 1x put the sound
late on a real show. Three 42 s recordings of each build, taken in turn on
the same show and passage, measured sound after picture at 96, 107 and
105 ms with the element at 1x, 58, 57 and 57 ms before speeds were added,
and 59, 58 and 57 ms with the buffer source back. On made-up data the
element at 1x was not late (see below), so the click track does not show
this; the show does.

A speed change while playing hands over between the two with no gap and no
hold. To another speed: the buffer and the picture carry on at 1x while the
element starts muted next to the position being played; once it is seen
moving, the buffer stops and the element is heard from the context time where
their song positions meet, and the picture turns to the new speed there. The
new speed is heard about 0.3 s after it is chosen, about 0.5 s the first time
on a 7-minute song while the WAV is built. Back to 1x: 20 ms after the
change a buffer source starts from where the element is and the element is
muted at that same instant. Within the last second of the song a change from
1x is not handed over: the song plays out at 1x. A pause from outside the
page (a media key, the system's Now Playing, headphones taken out) pauses the
lights with the song at speeds other than 1x; a play from outside is refused
at any speed. Previous/next section and the 5 s arrow seeks start from the
clock's time at the key press.

Volume: a speaker button and a slider beside the speed chip, and M. The
button (and M) mutes and unmutes; unmuting with the slider at 0 sets it to
50%. The slider goes from 0 to 100% and the song's gain is the level squared
(50% is -12 dB, 10% is -40 dB); moving it unmutes. Changes glide over about
20 ms, so they do not click. The level and mute are kept in this browser
(`xlwv.volume.v1`) and shared by open tabs. The gain sits between the song bus
and the speakers (`src/web/audio.ts` `setSongVolume`), so it changes the song
and the frame steps at every speed and nothing else: a recording taps the bus
before it and keeps the song at full level, and the clock's time and its
output-lag correction do not move. On phones from 360 to 384 px wide the
slider is shorter (30 to 44 px); under 360 px only the button shows. Up and Down are not volume
keys: the sequence list, the menus, the Models drawer and a focused slider
use them. After a mouse drag the slider lets go of focus, so the arrows seek
again; reached with Tab it keeps them.

The output is kept awake (a -120 dBFS constant straight to the speakers, not
through the volume) while the page is in use and while a song plays, in a
hidden tab too, so a muted song does not let Chromium park the output, and
unmuting is heard at once.

Memory: a session that stays at 1x holds the song once, as the decoded float
buffer (about 23 MB per minute of stereo song at 48 kHz). The WAV for the
audio element is built the first time another speed is chosen, about 5 ms of
work at a time between frames (about 0.2 s in all for a 7-minute song in
Chromium on an M1 Max); the song plays on at 1x until it is ready. It adds
about half the buffer's size again and is kept until the next song is loaded.

Frame step (, and ., or the two buttons beside play): one frame is one
`.fseq` step (`stepMs`, often 25 or 50 ms). A step pauses playback if it is
running, then goes from the frame shown to the one next to it (forward to
frame + 1, back to frame - 1, from anywhere inside the frame) and sets the
time to that frame's start. It is clamped to the first and last frame: from
inside either of those (or from past the sequence's end when the song runs
longer, which moves the time back), a step goes to that frame's start, and
from there it goes nowhere and is silent. A held key
keeps stepping at the keyboard's repeat rate. Each step plays the song's sound
for the frame it lands on: one frame long, from the frame's start, forwards in
both directions, at 1x whatever the speed, with a 3 ms fade in and out. A new
step cuts the one before short, so a held key does not pile them up. With no
song, or in the silent tail after the song's end, a step is silent. The sound
is copied out of the decoded song the clock keeps (the frame's samples, a few
KB per step) and goes through the song's own gain node
(`src/web/frame-sound.ts`), so no second copy of the song is kept for it.
While paused the readout shows the time to the millisecond and "frame N of
M", N counted from 1, so a frame can be found again. The readout keeps the
size of its widest form playing or paused, so play and pause move nothing else
in the bar. Steps do nothing while a
recording runs, and the buttons say so. The keys are comma and period without
Shift; with Shift they type < and >, the speed keys. On a layout where period
needs Shift (AZERTY), forward has only its button.

The Models drawer lists the drawn models grouped by type under headers that
fold, sorted by name in natural order (Prop-2 before Prop-10) or by node count;
the filter matches every word against name and type. The sort and the folded
groups are kept in local storage (`xlwv.models.v1`). Picking a model, from the
list or by double-clicking it in the scene, selects it and flies to it: a
bracketed box outlines it in both looks, drawn on a separate layer so the
xLights look and recordings never show it, and a bar under the title names it,
with Back to camera and a clear button. Back to camera, Esc with no drawer open
and a double-click on the sky all drop the pick and fly back; a double-click on
the house or the ground drops it and glides there; the clear button drops it
where the camera is.

Each prop in the Models drawer has a Lamp choice beside its name, Bulb or
Flood, and a note above the list says what Flood does. Flood draws the prop's
lights as flood lamps at once (Flood lamps, below), its row is tinted and
says "flood lamps", and under it are Aim, Auto-aim and a line saying how many
of its lights are floods and whether they are auto-aimed or aimed by hand.
Aim starts aiming: a bar over the scene says which light the next click
aims, and the overlay rings and numbers the prop's lamps, the next one
brighter, with a dashed line to where it points now. Each click on the house
or the ground points that light there and moves its wash at once; after the
last light, or on Esc or Stop, aiming ends. Only the lights clicked are
stored; the others stay auto-aimed. A drag still turns and pans the
view, a click on the sky aims nothing and says so, and clicks while aiming
never make a double-click, so they neither glide nor fly. Esc stops aiming
ahead of closing a drawer, but an open menu or the shortcut sheet closes
first, and a filter or search with text clears first. Auto-aim drops the
aim set by hand and the viewer aims the lights again. Setting a prop back to
Bulb keeps its aim in the file, so Flood brings it back. Every change goes to
`xlights-web-viewer.json` by itself (Per-prop settings, above). Aim works in
the cinematic look only; in the xLights look it is unavailable, the line
says why and a Switch to Cinematic button sits beside it, and switching to
the xLights look while aiming ends it. Aim is also unavailable for a flood
prop past the 8 lamps that light the house, and a prop partly past them
says how many of its lights are floods. Opening another show folder takes
Lamp and Aim out of the drawer until one of its sequences loads, so the show
still on screen is never written into the new folder's file. A prop from a layout without
`xlId`s cannot change its lamp, and says so. The rows are buttons with names
a screen reader reads: "Lamp for <prop>" groups Bulb and Flood (each
`aria-pressed`), Aim and Auto-aim are named "Aim <prop>" and "Auto-aim
<prop>", and the aiming bar's line is a live status.

The Scene drawer tunes the cinematic look: glow, bulb halo, halo size, bulb
brightness, smallest bulb, exposure, house light, light spill, haze and
vignette.
Smallest bulb keeps small or far-off bulbs at least that share of the prop's
xLights pixel size across, at full brightness, so dense props such as
snowflakes stay readable from a distance; at 0 bulbs keep their physical size
and spread their light when enlarged to one pixel. The settings apply
to every sequence and are kept in this browser's local storage
(`xlwv.scene.v1`), shared by its open tabs; every slider back at its default,
Time of day at Night included, removes the saved copy. Reset brings back the
defaults of the sliders and switch under Time of day and leaves Time of day
where it is. Double-click a slider to reset it alone. The xLights look has no
settings.

Time of day, the slider at the top of the Scene drawer, runs from Night
through Dusk to Day, with a mark under each that moves it there. It starts at
Night, which draws exactly the picture the viewer drew before the slider
existed. The other sliders tune the night end only; moving toward Day blends
them toward fixed daylight values (`src/web/render/daylight.ts`). At Dusk the
sky is a warm gradient, a low sun warms the front of the house and the lights
still glow with their halos and spill. At Day the sky is blue and a sun 40°
up lights the house and the yard by each face's angle to it. The sun stands
behind and to the left of the camera the show opens on (its first saved 3D
camera) and stays there in the world while the camera moves. House light,
exposure and glow move to daylight values. Lit bulbs keep their coloured
cores while their halos and the light they spill on the house fade out, and
unlit bulbs are pale plastic. The house meshes cast the sun's shadows: the
eaves shade the walls and window reveals under them, and the house throws a shadow on
the yard and the ground round it, long and faint at Dusk, short and dark at
Day, gone at Night with the sun. The shadow map (`src/web/render/shadow.ts`)
is a 2048x2048 depth texture drawn from the sun over the meshes' footprint,
redrawn only when the sun or the meshes move, and looked up with 16 filtered
taps for a soft edge. Props and their bulbs cast none. A GPU that cannot
render into a depth texture keeps the cinematic look without shadows, and the
look's notes say so. Time of day is kept with
the other settings in `xlwv.scene.v1` as `timeOfDay` (0 Night, 0.5 Dusk,
1 Day); a copy saved before it existed loads at Night.

Flood lamps: a prop whose settings say `lamp: "flood"` draws each node as a
small dark lamp head, its lens lit in the node's colour and facing where the
lamp aims, instead of a bulb. Each throws a beam of that colour onto the
house and the yard, frame by frame from the sequence, on the same scale as
the bulbs' own spill on the house (`src/web/render/floods.ts`). The spill
lights a face at distance d from a lone bulb of colour c with Light spill x
spacing² x c / d², the light spacing standing in for the unit a layout lacks.
(The spill lights through clusters of bulbs, softened by half a cluster's
size, so within that distance of a string the bulbs light less than this and
a flood outshines them by more than the ratio below.)
A bulb counts as 0.5 W given out evenly in every direction, and a flood as
its `watts` (10 by default) poured into its beam, whose intensity falls off
the axis as cos^m, with m set so it is half at the edge of `beamDegrees`
(m = 1 at 120°). On its axis a flood is then 2(m + 1) x watts / 0.5 bulbs of
its colour, 80 for a 10 W, 120° lamp. The light falls off as 1/d² from a
lamp the size of its lens (0.4 light spacings, 3 to 4 cm) and by the cosine
of the face's angle to it, so a lamp at the foot of a wall lights a bright
band low down that fades up to the eaves. The node's colour is read through
its controller as the bulbs' is (Use controller brightness, below). The
profile fades out from where it is 0.4 of its peak and is cut where it is a
quarter (75.5° off the axis for 120°, never past 84°), inside a shadow map
just wider than the cut (153° for 120°), so no light reaches a face the map
cannot shadow. A beam is drawn at most 156° across, the widest whose
half-angle stays 6° inside the 84° cut. A face lights only on the side turned toward the lamp, and
the house shadows it through a 1024x1024 shadow map per lamp, drawn again
only when a lamp's aim or the meshes change. A node with no point in
the prop's `aim` list is aimed by the viewer (`src/web/floods.ts`):
horizontal rays round the lamp, a quarter of the way up from it to the top
of the meshes, find the nearest near-vertical face, so a curb, step or low
fence in the yard does not take the aim. Rays stepped up that face find its
top, and the lamp aims a little above half way up it, never steeper than
45°. With no wall at that height the rays are cast again at the lamp's
height, and with no wall in reach at all it heads for the middle of the
meshes, 20° up. The wash scales with Light spill at the time of day, so it
is gone at Day while the heads stay. Haze, off by default, adds a faint beam
in the air along each lit cone, as bright as the light 6 light spacings
down the beam's axis times Haze: it follows the lamp's watts, beam and
colour and Light spill, and not how far away the lamp is aimed. At most 8
flood nodes light the house, in
layout order, and only those are aimed; past 8 the others stay bulbs and the
Status drawer says so. The xLights look draws flood props as it always did.

Use controller brightness, a switch at the top of the Scene drawer and on by
default, lights each prop the way its controller drives it. A controller
applies a brightness and gamma to every byte it sends, which the `.fseq` and
xLights' own preview leave out. Only pixel ports apply them: a prop with no
port on its controller connection, or on a DMX, serial, matrix or PWM output,
or on no controller, gets 100% and 1.0. A prop on a pixel port takes the
Brightness and gamma on its controller connection when they are set, else the
DefaultBrightnessUnderFullControl and DefaultGammaUnderFullControl of the
controller its start channel lands on. Some controllers work per port, picked
by the controller's vendor: on a Falcon, a prop that sets nothing and directly
follows another on the same port runs at that prop's values, as xLights
merges them into one virtual string; on HinksPix, SanDevices, HolidayCoro
AlphaPix and Advatek PixLite the whole port takes its first prop's brightness.
A light then gives brightness/100 × (byte/255)^gamma of full output per
channel, as linear light, where the byte is the one the controller receives
(a prop's dimming curve is put back first). A custom-colour or superstring
bulb has one byte, so the controller changes how bright it is and keeps its
colour. Off, the lights read their colour as sRGB, as before the switch
existed. Even at 100% and 1.0 the switch changes the picture: a half byte
gives half the light, where sRGB gives about a fifth, so props with no gamma
set look paler, as such pixels do. The Status drawer counts how many models
use their own brightness, another prop's on their port, their controller's,
or none. The switch is kept with the sliders in `xlwv.scene.v1`; a copy saved
before it existed loads with it on.

Controls, under the look settings in the Scene drawer, set how fast the camera answers
each gesture, in both looks: pinch zoom speed (a trackpad pinch, 0.2x to 4x on
a log scale; a touch-screen pinch always follows the fingers), swipe turn speed
(trackpad two-finger swipe, 0.25x to 3x), drag turn speed (mouse drag, trackpad
click-drag and one-finger touch, 0.25x to 3x) and wheel zoom per notch (2% to
30%). Each speed is a multiple of the rate given below; the defaults (1x and
10%) are those rates exactly. A change applies at the next gesture event. They
are kept in `xlwv.controls.v1`, shared by open tabs, apart from the look
settings: a saved value that is missing, damaged or outside its range loads as
its default. Double-click a slider to reset it; Reset controls to defaults
resets the four and removes the saved copy. The shortcut sheet links to them.

Mouse: left drag orbits, half a degree a pixel by default; a drag that starts
on a prop or on a mesh (the house, a lawn) turns around the point pressed,
which stays where it is on screen, and on empty space (the sky, or ground with
no mesh on it) around the spot of the last glide, else the camera's orbit
centre. Tilt stops 1 degree short of
straight down and straight up, so the view never turns over; a saved camera
already past that is left as it is and can only be dragged back. Right, middle,
Shift + left or Ctrl + left drag pans (Ctrl-click is a Mac trackpad's
secondary click; the canvas shows no context menu): the point pressed (the
prop's light or the mesh point, else a point at the orbit centre's depth)
stays under the cursor at any tilt and distance. A Ctrl-click never counts
toward a double-click. The wheel zooms toward the pointer (10% a notch by
default), Shift + wheel pans. A press becomes a drag after 4 px. Double-click
a model to select it and fly to it.

Double-click anything that is not a model to glide toward it, as street-level
map viewers do: the house or another mesh, else the ground plane under the
scene, in both looks (the plane the cinematic look draws; the xLights look
draws none): just under the lowest light or mesh, out to where the cinematic
fog ends, 14 times the scene's radius from its centre. The camera keeps its
angles and ends with that spot at the centre of the view at half its distance
from the eye; each double-click halves it again, down to 2% of the scene's
radius (at least 10 units), and a spot nearer than that is only centred. When
the camera that centres the spot would not see it (a wall in the way, the eye
across or within a unit of the face clicked, as with a side wall seen at an
angle, or the eye on or under the ground, as when a level camera glides to the
ground), the eye moves halfway along its line of sight instead, and the spot
keeps its place on screen. A Mesh Only (wireframe) mesh is not a surface: a
double-click or press on it goes through to what is behind it. A prop's
padded box (a model picked by its box rather than a light) behind the house,
or around the eye after a glide, does not catch a double-click or a press. After a glide a drag that presses on empty space turns
around the spot, until a pan, a zoom, another flight or a camera change.
Double-click the sky (no mesh, and the ground behind the camera, above the
horizon or past the fog) to fly back to the chosen camera. Every double-click
off a model drops the pick. Any press, a new wheel or swipe, or a touch stops a
flight; the momentum of a swipe begun before the double-click does not.

Trackpad: a two-finger swipe orbits (sideways turns around the scene, up and
down tilts, diagonals both), a quarter degree a pixel by default, around the
prop or mesh under the pointer when the swipe starts, else the spot of the
last glide, with the same tilt stop as a drag; pinch zooms toward the pointer,
at a fifth of the fingers' spread by
default (Scene > Controls changes all four rates), Shift + two-finger
swipe pans, and in Safari a two-finger twist turns the view. Click-drag works as
a mouse drag, Ctrl-click-drag pans. Wheel events do not say which device sent them: a stream of them
(events under 180 ms apart) is classed once, as a notched mouse wheel or a
trackpad, by `classifyWheel` in `src/web/camera.ts`; a smooth-scrolling mouse
or a Magic Mouse is treated as a trackpad. The shortcut sheet says which of the
two the last stream was (a Ctrl + wheel in pixels is a pinch and does not
change it).

Touch: one finger orbits as a left drag does, two fingers pinch to zoom and
move together to pan, keeping the point between them under them,
a double tap works like a double-click.

Record (R): records what the viewer shows with the song, in real time, and
downloads it when it stops: MP4 (H.264 and AAC) where the browser can write it,
else WebM. Playback starts if paused; camera moves, look and Scene changes and
seeks are recorded, and so is the speed: the file runs in real time with the
lights and song at the speed played. Space pauses playback and the recording together. It stops
on Stop or R, at the end of the sequence, when another sequence loads or when
the tab is hidden, and a notice says why when it was not Stop. The picture is
the canvas scaled to fit 3840x2160 with even sides; a sequence with no song
records picture only. Expect about 150 MB a minute at 2400x2100.

Keys: Space play/pause, Left/Right 5 s, Shift+Left/Right previous/next
section (previous goes to the start when there are none), 0, Option
(Alt)+Left or Home back to the start, Option+Right or End to the end, , and .
one frame back and forward (held, they keep stepping), < and >
slower and faster (one step of the speed menu, stopping at 0.25x and 4x), C
next camera, L look, F fly to the selected model, R record or stop, / opens
the Models drawer at its filter (then Up/Down pick and fly through the list,
Enter picks), ? opens the shortcut sheet, Esc stops aiming a flood prop,
else closes a menu, drawer or the
sheet, else drops the pick and flies back to the camera (a held Esc or ? acts
once). 0 also matches with Shift, as French layouts type it. Every seek has a key
a Mac laptop has (no Home, End or Page keys there). Ctrl and Cmd combinations
are left to the browser, so Cmd+Left and Cmd+Right stay Back and Forward.
While a Scene slider has focus, the arrows, Home/End and Page Up/Down move the
slider instead of seeking; the other keys still act on the player.

The shortcut sheet (? or the keyboard button) lists every key, mouse, trackpad
and touch control by group (Playback, Camera, Models, Scene and recording),
from the same list the key handler binds (`src/web/ui/shortcuts.ts`), says
which wheel device the viewer last detected, and links to Scene > Controls
for the gesture speeds. On a Mac it prints ⌥ and ⇧ and
says Ctrl-click; elsewhere Alt, Shift and Ctrl. The sheet also lists the keys
the Models drawer, the Sequences list, the menus and the Scene sliders handle
themselves. It is a modal dialog:
focus moves in and back, Tab stays inside, and only Esc and ? act while it is
open (both close it, as does a click outside).

The frame shown is `floor(time * 1000 / stepMs)`, clamped to the sequence.
On the dev server, `window.__xlwv` exposes the player, its state, the clock
time and frame on screen (`live()`), how the last sequence was opened
(`opened()`) and the catalogue counts, for browser checks. The build has no
`window.__xlwv`.

## What works, what does not

Checked in a real tab (Chromium, Apple M1 Max) on a real show of 54
sequences:

- zstd sequences as xLights 2026 writes them, read over byte ranges or
  `File.slice`; frames, the embedded layout and the embedded `.xsq`.
- Song and house mesh found by themselves; the mesh with its `.mtl` materials
  and textures.
- Picture and sound in sync: on every sample the frame on screen equalled
  `floor(time * 1000 / stepMs)`.
- The exact-colour gate (`/dev/gate.html`) passes in the xLights look: every
  light's byte on screen equals the node colour.
Playback speed was checked on made-up data only (Chromium, 48 kHz context,
32 ms output latency):

- `/dev/sync.html` plays a synthetic click track, finds each click on the song
  bus and compares the clock with when the context says that click is heard.
  It listens downstream of the element, so it sees the element's own
  buffering. Before 1x went back to the buffer source, the element clock at 1x
  was within 2.3 ms of the buffer-source clock there after a play, a seek and
  a resume. With the buffer source at 1x now: 0.0 ms after a play, a seek and
  a resume (an earlier run read 5.3 ms after the first play). At 2x, 4x and
  0.5x every phase (play, seek, resume, speed change) had its clicks.
- Recordings of a made-up click track (40 clicks at irregular times) with a
  one-prop sequence that flashes white on each click, 42 s at 1x with Record,
  picture against sound by cross-correlation: this change gave 45, 42 and 44
  ms sound after picture, the code before speeds 44, 36 and 40 ms, and the
  element at 1x 44, 42 and 34 ms. The same flashes moved one frame early read
  62 to 67 ms, so the method sees one frame. On this made-up data the element
  at 1x was not late, so these runs cannot show whether the change cures the
  show's figure. A longer song (7 minutes at 44.1 kHz), 15 ms of extra
  main-thread work per frame and Record pressed mid-song did not bring the
  difference out either. A recording at 2x saved with sound.
- The clock's rate from `timeNow()` over 3 s, at 0.25x, 0.5x, 1x, 2x and 4x, is
  within 0.05% of the speed (0.043% at 4x). On the viewer, at speed changes mid-play between
  1x and 0.5x, 2x and 4x, both ways, the time never held, never went back and
  never ran faster than the new or old speed.
- Hand-overs on the song bus, with the WAV built first: a steady tone across
  1x, r and back to 1x for r = 0.5, 2 and 4 had no silent block and no block
  louder than one source. A click every 0.25 s of song put the song position
  where the sound went on at a swap 20 to 22 ms of song ahead at 0.5x and
  0.75x and 22 ms (2x) and 49 ms (4x) back, and going back to 1x 12 to 17 ms
  back from 0.5x and 0.75x and 12 ms (2x) and 30 ms (4x) ahead. Clicks
  played by the element alone spread by 24 to 37 ms within a run, so these
  are of the size of the time-stretching's own smear.
- Building the WAV for a made-up 7-minute stereo song at 48 kHz in Chromium:
  20 slices, 5.9 ms each on average and 15.7 ms at most, 188 ms in all;
  building it in one go took 85 to 175 ms. The first choice of 2x (and, on a
  new load, of 0.5x) mid-play on that song as a steady tone, with no WAV built
  before: the click itself took 28 ms (6 ms for 0.5x), no frame gap after it
  was over 15.7 ms, the time never held or went back, the bus had no silent
  and no doubled block, and the new speed was heard 566 ms (439 ms) after the
  choice.
- At 1x in Chromium: play, a seek mid-play, pause, a frame step, play again
  and running out at the song's end all played from the buffer, with no
  element made.
- At 0.25x and 4x the clicks reach the song bus and a tone gives a non-zero
  level at the recording tap. Nobody listened.
- On the viewer page with a made-up one-prop sequence and a generated 6 s song:
  the clock ran at 1.99x for 2x, the frame shown matched the time, a recording
  at 2x started with an MP4 audio and video type and saved, the clock ran from
  the song's end into the silent tail at 2x and stopped at the end, and the
  speed held across a second load.
- The speed menu, the < and > keys and the lit chip on `/dev/ui.html`.
- On `/dev/ui.html` in Chromium (Playwright, macOS): 0, Option+Left and
  Option+Right seek to the start and the end; Cmd+Left does nothing; Space,
  the arrows, Home, End, C, L, R, F, /, Esc, a held Space and a held < act as
  before; ? and the keyboard button open the sheet with focus in it, Space does
  not play while it is open, Tab stays inside, Esc closes it without moving
  the camera and focus goes back to the button; the bar without sections (`?sections=0`)
  shows back to the start and no section buttons; the bar and the sheet fit a
  390 px wide window.
- Frame step on `/dev/ui.html` (the stand-in player, which has no sound) in
  Chromium: . from 2:05.400 shows 2:05.425 and frame 5,018 of 16,000; a held
  , steps once per repeat; a step while playing pauses; while recording the
  buttons are greyed with "Not while recording." and neither key nor button
  pauses or steps. Measured paused, playing and recording at 1920, 1280,
  800, 760 and 721 px wide, 390x844, 375x667 and 667x375, each with
  sections, without (`?sections=0`) and with a 4,000 s, 160,000-frame
  stand-in (`?duration=4000`): the play and Record buttons are in the same
  place playing and paused, Record stays inside the window (it goes under
  the buttons at 721 px with the long stand-in, and while recording at
  760 px with the long one and at 721 px with the 400 s one), the
  time and Record wrap to a second row on an upright phone, and an open
  Models drawer ends 8 px above the bar's controls at every size, resized
  live too. On the viewer with a made-up one-prop
  sequence of 400 frames and no song, in both looks: from 1.0375 s . showed
  frame 42 at 1.050 s and two , frame 40 at 1.000 s, a step while playing
  paused, and the first and last frames held (checked before steps at the
  ends went to the end frame's start; that clamp was then checked on
  `/dev/ui.html`: , from 0:00.010 went to 0:00.000 and then stayed, . from
  6:39.990 went to 6:39.975, frame 16,000 of 16,000, and then stayed). The frame maths, the slice's sample offsets at
  44.1 and 48 kHz, the fades, a new step cutting the old one short and the
  silent tail were checked against stand-in audio nodes only
  (`test/frame-step.test.ts`).
- Scene > Controls in Chromium (Playwright, macOS), paused and silent: on
  `/dev/ui.html` the sheet's link (sheet opened with ? and with the keyboard
  button) closes it and opens the Scene drawer with Controls at the top and
  focused, in both looks; the arrows move a Controls
  slider without seeking, a double-click and Reset controls to defaults bring
  the defaults back, and the sheet's wheel line follows the notch setting. On
  the viewer with nothing loaded, a change in one tab reached the other tab's
  camera through the storage event, setting the defaults back (through
  `window.__xlwv.player`, not the button) removed `xlwv.controls.v1`, and
  a line-mode wheel event zoomed by 10% and then 20% a notch. The gesture
  rates themselves were checked against test doubles only
  (`test/camera.test.ts`), not with a real trackpad, mouse or touch screen.
- Double-click glides in Chromium (Playwright, macOS), paused and silent, on a
  Player built on a dev page with a made-up scene (one two-light prop, one wall
  mesh, no song), calling the controller's double-click handler: a prop
  double-click selected it; a wall double-click dropped the pick and landed
  with the spot at the centre (within 0.0001 px) at half the distance (359
  to 180), angles unchanged, focus on the spot; a ground double-click and
  seven more halved 50, 25, 12 and then held at the 10-unit minimum, centred,
  the eye 3.4 units above the ground; the sky flew back. Real mouse and
  touch clicks, and a real show, were not tried.
- In Chromium, with a generated 3 s song in a 5 s TailClock: the song's end
  hands over to the silent tail and stops at 5 s; `pause()` called on the
  audio element mid-song (as a media key would) pauses the clock within two
  frames at 0.959 s and it holds; `play()` called on it while paused is
  undone and the time does not move. That was checked when 1x also played
  through the element; since 1x went back to the buffer source those cases
  are covered at other speeds by stand-in tests only (`test/clock.test.ts`).
- Time of day in Chromium (Playwright, macOS), paused and silent, on a real
  show with a textured house at its first saved camera: at Night the
  1400x860 page was identical, pixel for pixel, to the same frame drawn
  before the slider existed; Dusk and Day were looked at by eye. The slider
  started at Night, the Dusk and Day marks moved it, Day survived a reload,
  Reset at Day put the exposure back and kept Day, and Night cleared the
  saved copy. The house shader's sun term was run in WebGL on a wall with
  ScaleX 5 and gave N·L 0.60, the value the inverse transpose gives. The
  blend and the sun's place for opening cameras at angleY 0, 5, 30, 90, 180
  and 325 are tested in `test/daylight.test.ts`, the saved value in
  `test/scene.test.ts`.
- Sun shadows in the same setup: at Night both the opening camera and a
  closer one gave pages identical, pixel for pixel, to the frame drawn before
  shadows existed. Dusk and Day were looked at by eye from both, with 2x
  crops of a wall under its eaves and of the lawn (the Dusk ones brightened
  4 to 5x) showing no acne or striping. Thirty camera moves and a seek at Day drew
  31 frames and the shadow map once; each move of the sun redrew it once.
  The sun's frame and the once-per-version drawing are tested in
  `test/shadow.test.ts`.
- Flood lamps in the same setup, on a 4-node prop set to Flood through
  `window.__xlwv.settings`: with no prop set to Flood the 1400x860 page at
  Night was identical, pixel for pixel, to the same frame drawn before floods
  existed, and so was the page after the prop was set back to Bulb; the
  xLights look was identical with and without the flood. Night, Dusk and Day
  were looked at by eye from the opening camera and closer ones. The four
  lamps auto-aimed straight at the front wall, 45° up. Drawn once more with
  the lamps' shadow maps switched off, the gable above the eaves lit up: the
  eaves shade it. A camera behind the house showed none of the floods' light.
  Each map was drawn once over every frame and camera move, through two
  changes to another prop's settings and through Day and back. With a second
  prop of 33 nodes also set to Flood, 8 lamps lit the house, the rest drew
  as bulbs and the Status note said so; it went when that prop went back to
  Bulb. An 800-node prop set to Flood took 3.5 ms, since only the 8 that
  light the house are aimed, and setting every prop back to Bulb freed the
  maps. A lost and restored WebGL context drew the same flood picture, pixel
  for pixel, and Haze back at 0 the same as before it moved. The aim, the
  uniforms, the shadow frame and the clusters that leave flood lights out
  are tested in `test/floods.test.ts`.
- Flood strength on the spill's scale, in the same setup: `floodWash`, the
  JavaScript copy of the house shader's flood term, run on the uniforms read
  back from the page, gave the light on the wall straight ahead of a lamp 51
  units (19 light spacings) in front of it, per unit of node colour and
  without shadows: 0.12 at the foot, 0.17 a little above the lamp, 0.08 at
  the aim point and 0.03 under the eaves, where the light set by the throw
  had given 0.37, 3.4, 1.4 and 0.54. At that frame the bulbs' spill there
  was 0.03 to 0.07. Night from the opening camera and two closer ones was
  looked at by eye before and after: a dim tint of the node's colour low on
  the wall, fading up, in place of a wall lit nearly evenly to the eaves;
  at 1x it is faint, and plain only in a crop brightened 3 times. Set to
  `watts: 100` through `window.__xlwv.settings`, the lamps read 100 W, their
  colour uniforms were 10 times the 10 W ones and the wall's lower part lit
  plainly, with no striping; set to 100 W and back in one page, the colour
  uniforms followed each change. `watts: -5` written into the file gave
  10 W. Drawn again with the lamps' maps off, the gable above the eaves lit
  up, so the eaves still shade it through the wider maps. At Haze 100% the
  front view showed a plain shaft over each lamp, as it did before floods
  had watts. With no prop set to
  Flood the page at Night was identical, pixel for pixel, to the same frame
  drawn before the change, but for the fading "Saved" note. Half the light at
  the half-angle, cos^m inside the beam, 1/d² between two distances, the
  ratio to a bulb's spill, the cut inside the shadow map, haze that does not
  change with the throw and `watts` in the settings file are tested in
  `test/floods.test.ts` and
  `test/prop-settings.test.ts`.
- The Lamp choice and Aim in the same setup, driven through the drawer's
  buttons by role and name from a settings file that did not exist: Flood
  drew the four lamps and their washes in the next frame and Bulb took them
  away, each saved to the file within about a second. Aim then four clicks
  on the house (the garage door, beside a window, between the windows, the
  end of the wall) pointed lamps 1 to 4 there in order, each wash moving as
  it was clicked, the bar counting the light, and the camera unmoved; the
  file then held the four points. Auto-aim drew the same aims as before
  Aim and removed `aim` from the file. Esc after one click stopped aiming
  with the drawer still open, and a double-click on the house glided again
  afterwards. While aiming, a drag turned the view and aimed nothing, a
  double-click aimed two lamps and did not glide, and a click on the sky
  aimed nothing and said so. A fresh page read Flood and the four aims back
  from the file and drew them. By keyboard: Tab from the filter reached the
  prop's row, Bulb and Flood (Enter and Space), Aim (Enter started aiming)
  and Esc on the focused button stopped it. Enter on the bar's Stop, Esc
  with focus in the bar and Enter on Switch to Cinematic each left focus on
  the row's Aim, and a held Esc stopped aiming and left the drawer open.
  Each click's aim point, projected back, landed on the pixel clicked. With
  two 48-node props after it also set to Flood, the first said 4 of its 48
  lights were floods and aimed 4, and the second's Aim was unavailable with
  the reason. The xLights look ended aiming
  and left Aim unavailable with its reason as the button's description. The
  pure parts are tested in `test/lamps.test.ts`, `test/floods.test.ts`
  (the aim list), `test/outline.test.ts` (the guide) and
  `test/camera.test.ts` (clicks taken for aiming).

Not done or not checked:

- At speeds other than 1x the browser's time-stretching smears short clicks:
  the same page puts the picture about 10 to 25 ms of song ahead at 2x and 4x
  (one run at 4x after a resume: 54 ms) and 20 to 40 ms of song behind at 0.25x
  and 0.5x. The clock follows the audio element's own `currentTime`, which
  agrees with those numbers. Not measured with a real song or by ear.
- The frame step's sound has not been heard: nobody has listened for clicks,
  for the 3 ms fades or for a held key's slices running together, with a
  real song or a made-up one.
- Speed has not been tried with a real show's song, in Safari, Firefox or on
  iOS, or with a real media key. Nobody has listened to a hand-over. The
  quad and 5.1 fold was checked on numbers only (`test/wav.test.ts`).
- The song-position jump at a hand-over (12 to 49 ms of song, above) is not
  corrected. Each figure is one run averaged over four clicks.
- Why the element at 1x is late on a real show but not on the made-up click
  track is not known.

- Light positions follow xLights' geometry code and are tested against channel
  tiling (every model's nodes cover its channels once, with no gap). They have
  not been compared pixel for pixel with an xLights screenshot.
- The cinematic look is this viewer's own night rendering, not xLights'.
- By day only the house meshes cast shadows; props, bulbs and the ground plane
  cast none, and translucent materials let the sun through whole. The sun
  follows only the opening camera's heading, so a layout whose first saved
  camera looks at the back of the house is lit from the back.
- Flood lamps were looked at on one show only, where the lamps stand close to
  a flat wall whose windows are texture, so no window frame casts a shadow
  there. Beam width and watts have no control. A flood's strength rests on
  two assumptions, not measurements: a pixel bulb gives out 0.5 W (a 12 V
  WS2811 bullet pixel at full white) evenly in every direction, and floods
  and pixels turn watts into light alike. The wash has not been compared
  with a photograph of a real flood on a wall. The profile is cut where it
  falls to a quarter, 75.5° off the axis at 120°, where a real lamp's
  housing may cut it sooner or later; the fade and cut keep 89% of a
  120° lamp's light. Its shadow map opens to 153° to hold that cut where it
  was 130°, so its texels are twice as wide: on a wall 51 units from the
  lamp the lookup lifts 0.6 units off the wall (it was 0.3) and the shadow
  edge blurs over about 1.7 (it was 0.85), so trim standing less than that
  off the wall casts no flood shadow. The light spacing that sets the
  spill's and the floods' scale is the median over every model's, the
  flood props' lamp spacing included; one flood prop barely moves it on a
  show of many models, and it moves the bulbs' light with the floods'.
  The tests check `floodWash`, the JavaScript copy of the shader's flood
  term; the shader itself was checked only by eye and by the uniforms read
  back from the page. Aiming by touch and with a screen
  reader running was not tried; the roles and names were checked in
  Chromium's accessibility tree. Props, bulbs and the lamp heads cast no flood
  shadows, a lamp does not light its own head, and translucent materials let
  the light through whole. Haze is a cone drawn over the scene, not light
  scattered in the air: where a beam runs into a wall at a slant, part of it
  can show just past the wall's edge.
- The sun's shadow map covers the meshes as the sun sees them, so its texels
  grow with the meshes: a house with a large yard mesh gets softer, blurrier
  shadow edges than a house alone. It was looked at on one show only.
- Time of day was not tried without `EXT_color_buffer_float`. There the HDR
  target is RGBA8, and by day sunlit walls brighter than 1.0 clip to one flat
  colour before tonemapping.
- Controller brightness and gamma were checked on made-up layouts and on
  `/dev/look.html` and `/dev/ui.html` only, not on a real show. Not modelled:
  what a controller keeps when xLights uploads nothing for it (without
  FullxLightsControl, or a per-port vendor port whose first prop sets
  nothing), the older Falcon uploader (before V4), which gives an unset
  string its port's first string's values, the Minleon uploader, which sends
  no brightness, PWM port
  settings, the extra ports of a prop with several strings, and the
  controller's own gamma table. The light is worked out from the displayed
  colour, not the channel bytes: exact for RGB, white and single red, green or
  blue props, exact to within rounding for custom-colour and one-colour
  superstring props with no dimming curve, close for RGBW props
  in their mixed white modes and for superstrings of several colours.
- Not yet run in a browser, only against test doubles or type-checked: the
  folder picker (`showDirectoryPicker`), the folder-input fallback, a real
  folder or file drop, touch, the Status drawer, drag scrubbing on the
  timeline and the auto-hide of the controls. The keys, the Models drawer and
  F were run on `/dev/ui.html` only, not on the viewer with a show.
- Ctrl-click-drag on a real Mac trackpad, Option+arrows in Safari and
  Firefox, the sheet's wording on Windows and Linux, and its wheel line after
  real trackpad and mouse input: only the test doubles and the stand-in page.
- A fly-to frames the model in the whole canvas, so the bottom of a low prop
  can sit under the control bar.
- Remaining model types: Candy Canes, Circle, Cube, Icicles, Matrix in low
  definition, MultiPoint, Sphere, Spinner, Star, Wreath, DMX and others; the
  Gridlines view object.
- Picking a light ignores the house mesh: a light behind a wall can be
  picked through it. A prop's padded box behind a wall, or around the eye,
  is passed over.
- A glide or drag press tests every mesh triangle whose 64-triangle run's
  box the ray enters. A mesh exported with its triangles in no spatial order
  costs about 23 ms a press at a million triangles.
- No GPU timing in the viewer itself; `/dev/look.html` measures ms/frame per
  look.

## Preparing an uncompressed copy

Not needed to play anything; useful for tests that compare frames:

```sh
node scripts/prepare.ts <sequence.fseq> local/<name>/
```

writes `local/<name>/sequence.fseq` uncompressed, plus the layout files
embedded in it.

## Testing with big shows

`tools/fake-show.ts` writes a made-up show folder of any size, to see how the
viewer copes with more lights than a real show to hand. The layout has
matrices, megatrees, minitrees, arches, Custom props, rooflines, windows,
poles, fences, RGBW and single-colour strings on DDP, E1.31 and DMX
controllers; the sequence is 25 ms frames with no song, plus section and beat
timing tracks. Nothing comes from a real show, every name is coded
(`FS <kind> <number>`), and the same arguments write the same bytes.

```sh
node tools/fake-show.ts --pixels 250000 --out local/fake-shows/250k
XLWV_SHOW="$PWD/local/fake-shows/250k" pnpm dev
```

Then press the open-show button: the folder holds one sequence, so it opens
straight away. `--seconds` (default 60), `--seed` (default 1) and `--name`
are optional. `--out` must be new, empty, or a fake show written earlier; any
other folder is refused, and rewriting a fake show replaces its sequence.
Before writing, the generator loads the layout through the viewer's own
loader and stops if a model is skipped, warns, or falls outside the sequence.

Measured with these shows in December 2026 on an M1 Max in Chrome: every
frame plays at 250,000 nodes (with some judder) and playback falls behind at
500,000, held back by zstd decode and colour preparation on the main thread.

## Tests

```sh
node --test test/
XLWV_SHOW="/path/to/show folder" node --test test/
```

Tests that read a real show folder run only when `XLWV_SHOW` names it.
`test/real-show.test.ts` is the channel check; `test/sources.test.ts` opens
the real folder through a directory-handle stand-in and through the dev
route; `test/privacy.test.ts` fails if any name, path or camera value from the
show folder appears in a file git would commit. Tests that save the settings
file (`test/prop-settings.test.ts`, `test/show-route.test.ts`) write only to
temporary folders, never to `XLWV_SHOW`.

`local/` holds show data and screenshots and is gitignored, as are `.fseq`,
`.xsq`, audio and mesh files, all but `src/web/demo/jingle-bells.mp3`, the
demo show's song. Real show data never enters git.

## Licence

GPL-3.0-only, because the model geometry, colour handling and timing rules are
ported from xLights, which is GPL-3.0. See `LICENSE`. Copyright (C) 2026
Kyle Cannon; the ported parts keep their authors' copyright,
and `licenses/ported-code.md` gives their notices (xLights, GLM, pugixml,
tinyobjloader). The build ships `LICENSE` as `LICENSE.txt` beside
`THIRD-PARTY-LICENSES.txt` (fzstd, react, react-dom and scheduler, all MIT,
then `licenses/ported-code.md`), and the page links both. It ships no
source: the site is deployed privately, with no public address, until it is
released (Private until release, under Deploying to Cloudflare, which lists
what a public release needs first).
