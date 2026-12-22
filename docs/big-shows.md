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

Measured in December 2026 on an M1 Max in Chrome: every frame plays at
250,000 nodes, with some judder, and playback falls behind at 500,000, held
back by zstd decoding and colour preparation on the main thread.

## Preparing an uncompressed copy

Not needed to play anything; useful for tests that compare frames.

```sh
pnpm prepare-sequence <sequence.fseq> local/<name>/
```

writes `local/<name>/sequence.fseq` uncompressed, plus the
`xlights_rgbeffects.xml`, `xlights_networks.xml` and `sequence.xsq` the
sequence embeds, when it has them.
