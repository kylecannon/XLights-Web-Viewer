# Big shows

## Testing with big shows

`tools/fake-show.ts` writes a made-up show folder of any size, to see how the
viewer copes with more lights than a real show has. The layout has matrices,
megatrees, minitrees, arches, Custom props, rooflines, windows, poles, fences,
RGBW and single-colour strings on DDP, E1.31 and DMX controllers. The
sequence has 25 ms frames, no song, and section and beat timing tracks. Every
name is coded (`FS <kind> <number>`), and the same arguments write the same
bytes.

```sh
node tools/fake-show.ts --pixels 250000 --out local/fake-shows/250k
XLWV_SHOW="$PWD/local/fake-shows/250k" pnpm dev
```

Then press **Open the show this server was started with**; the folder holds
one sequence, so it opens straight away.

| option | default |
| --- | --- |
| `--pixels N` | required |
| `--out <folder>` | required: a new or empty folder, or a fake show written earlier, whose sequence is replaced |
| `--seconds` | 60 |
| `--seed` | 1 |
| `--name <title>` | optional; letters, digits, spaces and `_ . ( ) -` |
| `--all-features` | off: see below |

`--all-features` stands the demo show's yard behind the made-up one, for
testing with every feature running at once. It adds 157 models, coded
`FS Yard <number>`: one or more of every model type and DMX type the viewer
draws, among them 26 DMX fixtures, three Images, a Label and 11 props that
follow another's moving part (MotionParent), and every kind of view object.
Each of the 157 changes on every frame, in the quiet sections too: the lights
play moving patterns, the heads sweep, the servos and the skull turn, the
floods fade. The folder also gets the pictures and meshes they draw and the
flood lamps' settings (`xlights-web-viewer.json`).

`--pixels` counts the added props' 56,214 lights, so it must be at least
56,314. The 176 channels of the DMX models, Images, Label and Channel Block
come on top: a show of 200,000 has 200,176 nodes. Use a new folder when you
add or drop the option, because the tool leaves the added files where they
are. Without the option, the layout and frames are the ones the tool wrote
before it had the option.

```sh
node tools/fake-show.ts --pixels 200000 --all-features --out local/fake-shows/200k-all
```

Before writing, the generator loads the layout through the viewer's own
loader and stops if a model is skipped, warns, gets a note, falls outside the
sequence, starts off the channel it was planned on, or shares a channel with
another model.

The layout is written as xLights saves it after laying the controller ports
out on opening (ReworkStartChannel): each prop chained on a port names the one
before it in `ModelChain`, each single-colour string gives its DMX channel,
and each controller is the size AutoSize leaves it. Earlier versions of the
tool did not: their folders chain props by start channel
(`StartChannel="&gt;FS Roof 001:1"` in `xlights_rgbeffects.xml`) and have no
`ModelChain` anywhere in that file. The viewer, like xLights, lays most of
the models of such a folder on the same channels. Write it again with the
tool; it replaces the folder's layout and sequence:

```sh
node tools/fake-show.ts --pixels 250000 --out local/fake-shows/250k
```

Measured in December 2026 on an M1 Max in Chrome, 1920x1080 on a 60 Hz
screen: at 200,000 with `--all-features` every frame plays in both looks and
none stays on screen longer than 40 ms. For 95 frames in 100 the page's main
thread works 5 ms or less and the GPU 10 ms or less (Cinematic), of the 25 ms
a frame has. It plays the same with 38 frames in each zstd block, as a
sequence with the old table of 255 blocks has. Larger shows have not been
measured since decoding moved to a web worker
([internals.md](internals.md#from-the-sequence-to-the-lights)).

## Preparing an uncompressed copy

Not needed to play anything; useful for tests that compare frames.

```sh
pnpm prepare-sequence <sequence.fseq> local/<name>/
```

writes `local/<name>/sequence.fseq` uncompressed, plus the
`xlights_rgbeffects.xml`, `xlights_networks.xml` and `sequence.xsq` the
sequence embeds, when it has them.
