# Send to lights

The Lights button sends the sequence on screen to the show's DDP controllers
as it plays. Play, pause, seeks, frame steps, speed, section jumps and reloads
all reach the lights.

The button is on every page the dev server (`pnpm dev`) serves, and it can
send only when the server was started with `XLWV_SHOW`; without it, the
drawer says why it cannot. A browser cannot send UDP, so the page tells the
server what it plays and the server sends the frames. A static build, the
hosted site included, has no Lights button.

## Before anything is sent

- The drawer lists every controller it will send to, with its IP and channel
  range, and every one it will not, with the reason: E1.31, Art-Net, serial
  and other non-DDP outputs, and controllers set inactive in xLights. The
  ranges are the ones xLights gives the controllers with the show open: an
  `AutoSize="1"` controller holds the models on its ports, and the
  controllers after it move (see [compatibility.md](compatibility.md)). That
  needs `xlights_rgbeffects.xml`; without one that can be read, the sizes in
  `xlights_networks.xml` are used. Both files are read again when they change
  on disk, which is on every save of the layout in xLights. Sending stops
  only when a controller it sends to, its IP or its range is another, or an
  FPP was added, moved or taken out.
- The switch is off every time the page opens.
- Turning it on opens a confirmation every time. If FPP, xLights or another
  tab sends to the same controllers, the two fight and the lights flicker.
  Cancel, `Esc` or a click outside leaves the switch off.
- To fill in the confirmation, and again just before sending, the server asks
  each FPP in `xlights_networks.xml` for `/api/fppd/status`, with a 1.5 s
  limit. An FPP there is a controller of vendor FPP, a Player Only
  controller, or a board of another maker that xLights sets up through FPP
  (KulpLights, ScottNation, some Hanson Electronics and others; the list is
  `RUNS_FPP` in `src/core/controller-caps.ts`). A player that is
  playing is named in red. One found playing only as sending starts holds the
  start until you choose Send anyway or Cancel. One that does not answer is
  named, and sending goes ahead.

## While sending

- A red frame runs round the whole view, with "Sending to lights" and a Stop
  button at the top centre, through auto-hide and on phones. It is page
  markup, so recordings never show it.
- Only one tab sends at a time.
- **Lights offset**, in ms, shifts the lights against the song; positive makes
  them later, to make up for a delay in the sound. It is kept in the browser.
  Paused, the lights show the frame on screen with no offset.
- When the `.fseq` is saved again, the lights hold their last frame while it
  is written, then play the new render.
- The Status drawer shows the frame rate reached and late and skipped frames.
  Two chips above the bar's right end warn while playing:
  - **Lights N of M fps**: under 98% of the frames due went out over the last
    2 s, or one was skipped. It clears after 3 s of good output.
  - **Screen N of M fps**: the page drew under 95% of the frames due over the
    last 2 s. When the screen's refresh rate is the limit (125 fps due at 2x
    on a 60 Hz screen) its tooltip says so. The first 3 s a show plays are not
    judged: a slower computer draws them late while the scene goes to the GPU.

## Blackout

The lights go black (every channel 0, sent 3 times) when:

- the switch goes off, or another sequence opens;
- the tab closes, or the page stops answering for 1 s;
- the show's files change where the channels go or which FPPs there are
  (above);
- the sending thread fails or posts nothing for 3 s;
- the dev server stops (Ctrl-C, a closed terminal, `kill` with its default
  signal);
- a controller's packets are refused and sending stops (see below). The
  refused one gets nothing more, and the notice names which controllers took
  the blackout and which did not.

`kill -9` and a crash of the dev server itself send no blackout.

## Nothing reaches the lights?

The Lights drawer's **Packets** list shows, per destination, the packets the
computer sent and the sends it refused since the last switch-on, with the
last error; it stays after a stop. The confirmation repeats the last refusal,
and `GET /__live/status` carries the same as `destinations`. A packet counts
as sent only when the system took it. Nothing is probed before sending
starts: the first frame is the test.

- **Refused before any packet went.** `EHOSTUNREACH` or `ENETUNREACH` on the
  first packet to a controller means the computer is refusing, and sending
  stops at once with the address and the error in the drawer. On macOS, that
  (or `EPERM`, `EACCES`) usually means Local Network privacy is blocking the
  dev server: in System Settings > Privacy & Security > Local Network, turn
  on the app that started it (your terminal, your editor, or Claude Code),
  then restart the dev server.
- **Refused by the network.** `ECONNREFUSED`, first packet included, means
  nothing listens at that address; `EHOSTUNREACH` or `ENETUNREACH` after
  packets went means a router cannot reach it. One alone passes, as when a
  controller restarts; when they keep coming for a second, sending stops.
- **A full send buffer** (`ENOBUFS`, `EAGAIN`, `EWOULDBLOCK`) or an
  interrupted send (`EINTR`) passes, unless nothing has gone for a second.
- **Any other error**, `EPERM` and `EACCES` included, stops sending at once,
  whenever it comes.
- **Behind a router.** The Mac must be able to route to the controller's
  address. When that address is on none of the Mac's networks, the drawer
  and the confirmation say so: its packets go to the router, and "sent" means
  only that the Mac sent them. If the lights stay dark, put the Mac on the
  controller's network.

## Timing and packets

The server keeps the clock. The page sends its playback time four times a
second and at every change; the server follows it to within a few ms and
sends each frame as it comes due, at the sequence's own rate (40 fps for
25 ms frames) whatever the speed. At 2x every other frame goes out, at 0.5x
each goes out twice. Paused, the paused frame goes out twice a second so
controllers do not time out. Frames are read from the `.fseq` on disk, a
little ahead.

The packets match xLights' `src-core/outputs/DDPOutput.cpp`: a 10-byte header
with flags 0x40 and PUSH (0x01) on a frame's last packet, a sequence number
1 to 15, data type 0, id 1, the offset and the length, then up to
ChannelsPerPacket channels (1440 at most). The offset starts at 0, or at the
controller's first channel less one when KeepChannelNumbers is set. Channels
the `.fseq` does not store go out as 0.

## Testing without controllers

| variable | what it does |
| --- | --- |
| `XLWV_DDP_TARGET=host:port` | every packet goes here instead of the controllers. A value that cannot be read turns sending off rather than falling back to the controllers. |
| `XLWV_FPP_URL=http://host:port` | ask this server for FPP status instead of each player's IP. With `XLWV_DDP_TARGET` set and this unset, no FPP is asked. |
| `XLWV_LIVE_LOG=/path/file` | one line per frame sent: frame, due time, send time and song time |

For example, run a DDP receiver on `127.0.0.1:14048` and start the server
with `XLWV_DDP_TARGET=127.0.0.1:14048`. `GET /__live/status` returns what the
server is doing, as JSON.

## The code

| file | part |
| --- | --- |
| `tools/live-output.ts` | the Vite plugin: the switch, the FPP check, the watchdog |
| `tools/live-engine.ts` | the worker thread that reads frames and sends packets |
| `tools/ddp-socket.ts` | the sockets, which refusals stop sending, and the blackout |
| `src/core/ddp.ts` | packets and the channel plan |
| `src/core/live-clock.ts` | the clock and the send slots |
| `src/web/live.ts` | the page's side |
| `src/web/ui/LightsGuard.tsx` | the confirmation and the red frame; the build leaves it out |
| `src/web/ui/LightsDrawer.tsx` | the drawer, the button and the figures; the build leaves it out |
| `src/web/frame-rate.ts` | the fps chips |
