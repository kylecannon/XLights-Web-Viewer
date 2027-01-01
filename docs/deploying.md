# Deploying to Cloudflare

The site is static: `pnpm build:prod` writes it to `dist/`, and Cloudflare
serves it as a Worker's static assets (no Worker script) or as a Pages
project, built by Cloudflare on each push or uploaded from your machine.
Production is public; the page links its source
([Source code and licences](#source-code-and-licences)).

## The build

`pnpm build:prod` runs, in order:

1. `tools/release-guard.ts`: refuses a working tree that differs from HEAD
   (uncommitted or untracked files), so a deployed build can be made again
   from its commit, and refuses the local-only switches `XLWV_PREVIEW_SHOW`
   and `XLWV_SOURCEMAP`. On Cloudflare (`CF_PAGES=1` or `WORKERS_CI=1`) it
   lists changes instead of refusing.
2. the unit tests (`node --test test/`), then `tsc -p .`, then `vite build`.
   The browser tests (`pnpm e2e`) are not part of it.

`dist/` then holds:

| file | what it is |
| --- | --- |
| `index.html`, `assets/*.js`, `assets/*.css` | the viewer, minified, with content-hashed names. The page loads `index-*.js` and `index-*.css`; the demo and its worker, the worker that unpacks meshes (`mesh-worker-*.js`) and the one that decodes big sequences (`block-worker-*.js`) are separate, loaded when needed, and the code that fetches meshes and fonts and starts that decoder (`site-parts-*.js`) a second after the page |
| `start.js` | the page's first script, from `src/web/start.ts`: asks again for a script or style that did not come ([Response headers](#response-headers)) |
| `assets/jingle-bells-*.mp3` | the demo show's song, byte for byte `src/web/demo/jingle-bells.mp3`, 2,041,469 bytes, fetched only when the demo is opened, which starts on the first seconds of it |
| `assets/label-font-*.png`, `assets/label-font-metrics-*.json` | the Label models' bitmap fonts, byte for byte `src/web/label-fonts/`, fetched only for a show with a Label or a labelled controller, and only the sizes it uses (the demo's are 20 and 40: 34,450 bytes, and the metrics' 20,478) |
| `assets/*.mesh`, `assets/Stone_Brushed_Khaki-*.jpg` | xLights' own meshes, packed ([below](#the-mesh-packs)), and the Skull's texture, byte for byte `src/web/meshpacks/` and `src/web/meshobjects/`, fetched only for a show whose Moving Head Adv, Servo 3D or Skull draws them, or a 3D show that draws a Controller view object: 41,515 bytes for the default moving head, 29,338 for the older MovingHead3D set, 533,485 for the Skull with its texture, after the show is on screen, and 2,036 for the controller enclosure. The demo show draws all but the older set |
| `_headers` | the response headers, from `src/web/public/_headers`; read by Cloudflare, never served |
| `404.html` | the answer, with status 404, for any path that is not a file (from `src/web/public/`) |
| `LICENSE.txt` | this project's GPL-3.0, copied from `LICENSE` |
| `THIRD-PARTY-LICENSES.txt` | each bundled package's licence, then the demo song's licence and credit (`licenses/demo-song.md`), then `licenses/ported-code.md` |

The build targets the browsers in
[compatibility.md](compatibility.md#browsers): Vite's default target, written
out in `vite.config.ts`. It writes no source maps;
`XLWV_SOURCEMAP=1 pnpm build` adds them for a local build. Asset URLs are
relative (`base: './'`), so `dist/` works at a site's root or in a folder.

### The mesh packs

Cloudflare compresses scripts, styles, HTML and JSON as it sends them, and
sends a `.obj` (`model/obj`) as it is: the Skull's head and jaw are 11,455,061
bytes that way. So the build ships each of xLights' `.obj` files as a pack
that carries its own zlib compression, 593,993 bytes for all ten.
`node tools/mesh-packs.ts` makes them from `src/web/meshobjects/` into
`src/web/meshpacks/`, which is committed with its generated `index.ts`:

- a small `.obj` is packed as its own text;
- the Skull's head and jaw (500,774 bytes together) keep each number as its
  distance from a guess, `src/web/mesh-pack-faces.ts`. The page gets back the
  same arrays, bit for bit, that it would read from the `.obj`, in about a
  quarter of the time.

Run the tool again after changing `src/web/meshobjects/`. The build fails
while a pack does not give back its `.obj`'s mesh.

## What every build checks

Every build, `pnpm build` too, runs `tools/check-dist.ts` on what it wrote and
fails if:

- a test page, a dev-server request or a private path is in it, or a file
  from the table above is wrong or missing (the song must be one MP3, the
  source file byte for byte, and each mesh pack must unpack to its `.obj`'s
  mesh);
- the first load (the page, `start.js`, its script and its style) is over
  274,000 bytes gzipped, or the mesh packs are over 700,000 bytes together;
- the page does not load `start.js` before anything else;
- anything of Send to lights is in it;
- a notice is missing for code that `src/` names as ported;
- it ships source: an archive (by name or by its first bytes), a source map or
  `sourceMappingURL`, a `.ts` or `.tsx` file, a link to an archive, a file
  naming a file or folder under `src/` or `tools/`, a `//` comment of 24
  characters or more from the TypeScript, or a comment line in a script;
- with `XLWV_SHOW` set, a name from that show folder is in it.

Minifying keeps shader text whole, so `tools/shader-comments.ts` strips the
shaders' `//` comments as each module compiles, on the dev server too,
keeping every line in place. A source file inlined with no key and no
comment of that length is not caught. `test/dist.test.ts` runs each check as
a test and shows that it catches a bad build.

## Response headers

`src/web/public/_headers` is the one home of the headers;
`tools/pages-headers.ts` reads it for the dev server and `pnpm preview`. For
every path:

- a Content-Security-Policy that allows the page's own script and stylesheet,
  the `data:` favicon, the song as a `blob:` URL and fetching from its own
  origin (`connect-src 'self'`, for the demo's song and for the meshes and
  fonts in the table above), and nothing else: no other origin, no inline
  code, no framing;
- COOP `same-origin` and COEP `require-corp`, as the dev server sends (the
  demo's workers, the one that unpacks meshes and the one that decodes a
  sequence's blocks inherit the page's COEP);
- `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`,
  `X-Frame-Options: DENY`, and a Permissions-Policy that turns off camera,
  microphone, location, motion sensors, payment and USB.

`/assets/*` is cached for a year as immutable; `/` revalidates on every visit.
The top-level `404.html` also stops the host serving `index.html` for unknown
paths.

The hosts cache a 404 differently. Pages sends `Cache-Control: no-store`
whatever `_headers` says. A Worker applies `_headers` to a 404 as to any
answer, so a missing file under `/assets/` gets the year-long rule. That
matters only when a browser with the new page asks a location still serving
the old version for a new asset during the seconds a deploy takes to spread;
that browser keeps the 404 until it evicts it. Only a Worker script could set
headers by status, so the page gets past it by itself, asking the server and
not the cache after a failure:

- for its first script and its style, `start.js` does (`src/web/start.ts`):
  it asks for what did not come and reloads the page, up to four times over
  15 seconds, then says that the page could not be loaded;
- for the scripts that come later and the ones they import, `pageScript` in
  `src/web/site-code.ts`, once. It needs the browser's error to name the
  script, as Chrome's and Firefox's do; without that a reload may not help
  until the 404 goes;
- for the meshes, fonts and song, `src/web/download.ts`.

`start.js` has no rule of its own in `_headers`, so it gets the hosts' default,
`public, max-age=0, must-revalidate`, as its name never changes.

## Cloudflare Workers, Git integration

Workers & Pages, Create, Import a repository makes this Worker.
`wrangler.jsonc` at the repository root configures it: `dist/` as static
assets with no Worker script, `404.html` with status 404 for unknown paths,
production at its `workers.dev` address (`workers_dev: true`), and a Preview
for each pull request at its own `workers.dev` address (`preview_urls: true`
and an empty `previews` block).

The committed `wrangler.jsonc` also keeps Cloudflare's automatic
configuration from running. Without it, Workers Builds adds
`@cloudflare/vite-plugin`, which writes `wrangler.json` and `.assetsignore`
into `dist/`, and the build's check fails with a message naming the fix. No
dashboard setting turns automatic configuration off.

In the Worker's Settings, Build:

| setting | value |
| --- | --- |
| Build command | `pnpm build:prod` (the import fills in `pnpm run build`, which skips the release guard and the tests) |
| Deploy command | `npx wrangler@4.172.1 deploy` |
| Non-production branch deploy command (Preview command) | `npx wrangler preview` (the default) |
| Root directory | empty (the repository root, which holds `wrangler.jsonc`) |
| Build variables and secrets | none |
| Production branch | `main` |
| Builds for non-production branches (Enable Preview Builds) | on |
| Build watch paths | the default |

- workers.dev and Preview URLs are set from `wrangler.jsonc` on each deploy,
  so changing either in the dashboard lasts only until the next deploy.
- Wrangler is not a dependency, so the deploy command pins its version;
  raise it when moving on.
- Set neither `NODE_VERSION` nor `PNPM_VERSION`. Cloudflare's build image
  takes Node from `.node-version` (26.15.0) and pnpm 10.30.3 from
  `packageManager` through Corepack, and installs from `pnpm-lock.yaml` with
  `CI=true`, which makes the install frozen. The first build log shows all
  three.
- Automatic configuration comes back if Root directory names a folder without
  `wrangler.jsonc`, or a branch without the file is built. If its edits reach
  the code (Cloudflare's configuration pull request merged, or `wrangler
  setup` committed), take `@cloudflare/vite-plugin` and `wrangler` out of
  `package.json` and the lockfile and `cloudflare()` out of `vite.config.ts`.
- `wrangler.jsonc` names the Worker `xlights-web-viewer`; the dashboard's
  Worker must have the same name. Cloudflare documents a different name as a
  build failure; Wrangler 4.172.1 locally warned and deployed under the
  dashboard's name.
- `npx wrangler preview` fails with "missing a `previews` block" on any branch
  whose `wrangler.jsonc` lacks one, so a branch made before the block was
  added fails its Preview until it takes the change from `main`.
- Previews are public. A Preview gets an address only after `main` has
  deployed with `preview_urls: true`; until then the pull request comment
  says No Preview URL. To turn Previews off, set `preview_urls` to `false` and
  turn off Builds for non-production branches.

After the first build on `main`, the log should show Node 26.15.0, pnpm
10.30.3 and no `@cloudflare/vite-plugin`. The browser's network panel should
show the policy, COOP, COEP and `max-age=0, must-revalidate` on `/`,
`immutable` on an `/assets/` file, and 404 for `/nope`.

## Cloudflare Pages, Git integration

A Pages project is public at `<project>.pages.dev`. Pages ignores
`wrangler.jsonc` (it has no `pages_build_output_dir`), so none of its settings
apply.

Workers & Pages, Create, Pages, Connect to Git:

| setting | value |
| --- | --- |
| Framework preset | None |
| Build command | `pnpm build:prod` |
| Build output directory | `dist` |
| Root directory | empty |
| Environment variables, Production and Preview | `PNPM_VERSION` = `10.30.3` |
| Production branch | `main` |
| Preview branches | None, or Custom with the branches to preview |

Node comes from `.node-version`. `PNPM_VERSION` is the only pnpm pin the Pages
documentation names; without it pnpm 10.11.1 starts and switches itself to
10.30.3. Preview deployments are public at `<hash>.<project>.pages.dev` and
`<branch>.<project>.pages.dev` unless the preview access policy is on. Give
the Cloudflare GitHub app Only select repositories. A Git project cannot later
become a direct-upload project, or the other way round.

## Direct upload

```sh
pnpm install --frozen-lockfile --ignore-scripts
# a Worker, configured by wrangler.jsonc
pnpm build:prod && pnpm dlx wrangler@4.172.1 deploy
# or a Pages project
pnpm build:prod && pnpm dlx wrangler pages deploy dist --project-name <project> --branch main
```

Wrangler uploads whatever `dist/` holds and checks none of it, so the upload
runs only after `pnpm build:prod` succeeds. When the release guard or a test
stops it, `dist/` is still the previous build; when a check stops it,
`dist/` is the refused one. `pnpm dlx` fetches Wrangler for
the one command; the first run asks you to log in to Cloudflare. With
`XLWV_SHOW="/path/to/show folder"` in front of `pnpm build:prod`, the tests and
the build also look for that show's names in the repository and in `dist/`.

- `wrangler deploy` has no branch: it replaces production at once from
  whatever is checked out. Run it only from `main`.
- `wrangler pages deploy` without `--branch main` takes the branch from git,
  so another branch makes a preview. Run it from the repository root, which
  has no `functions/` folder. Dragging `dist/` onto the Pages project's upload
  page deploys the same files.

## What the hosted site does

- It plays a show folder from the visitor's own computer. Nothing is
  uploaded, and the page requests nothing but its own files: no analytics,
  fonts or other sites. Leave Cloudflare Web Analytics' automatic setup off;
  the policy would block its script. On a custom domain, the zone's
  JavaScript Detections (always on while Bot Fight Mode is on) injects an
  inline script (`window.__CF$cv$params`) that the policy also blocks: the
  page works, but the console shows a Content Security Policy error until
  both are off.
- Browser differences are in [compatibility.md](compatibility.md#browsers).
- Not on the hosted site: the server's show button, Send to lights,
  `window.__xlwv` and the `/dev/` test pages. `?debug=input` still works.
- Production at `*.workers.dev` or `*.pages.dev` is indexed by search
  engines. With a custom domain, add a rule to
  `src/web/public/_headers` so that copy is not, for example
  `https://<project>.pages.dev/*` with `X-Robots-Tag: noindex`. The rule
  list is pinned in `tools/check-dist.ts` (the `_headers` check) and
  `test/pages-headers.test.ts`, so add the rule there too.

## The public address

The Worker answers at `xlights-web-viewer.<account subdomain>.workers.dev`
(`workers_dev: true` in `wrangler.jsonc`). To serve it on your own hostname
as well: Workers & Pages, the Worker, Settings, Domains & Routes, Add,
Custom Domain, with a hostname on a zone you have on Cloudflare. This
project's copy is served that way at https://xlights-viewer.kcannon.io/.
Then keep the `workers.dev` copy out of search engines as
[What the hosted site does](#what-the-hosted-site-does) describes.

Each pull request's Preview has a public `workers.dev` address of its own
(`preview_urls: true`). It serves that branch's build with the same headers.

## Source code and licences

The build ships no source: `tools/check-dist.ts` refuses an archive, a
source map, a TypeScript file, a source path or a source comment. The page
links the public repository instead. Its notices line, on the open screen and
in the keys sheet (`src/web/ui/Notices.tsx`), shows:

- the copyright and that there is no warranty;
- the GPL-3.0, as `LICENSE.txt` beside the page;
- **Source code**, linking https://github.com/kylecannon/XLights-Web-Viewer;
- the third-party licences, as `THIRD-PARTY-LICENSES.txt` beside the page,
  whose last part, `licenses/ported-code.md`, names the same repository.

`test/dist.test.ts`, "the build ships no source and the page links the
repository for it", fails a build without the link.

If you deploy a changed copy, publish your source and point both at it:
`SOURCE_HREF` in `src/web/ui/Notices.tsx` and the address in
`licenses/ported-code.md`, then the URL in that test.
