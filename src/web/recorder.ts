// Records what the viewer shows, with the song, in real time, to a downloaded
// video file.
//
// The player copies its WebGL canvas into a 2D canvas of its own right after
// each render (CanvasRecording.draw), in the same task, so the WebGL canvas
// keeps preserveDrawingBuffer false and the visible rendering does not change.
// The copy is sized once at the start: the canvas scaled down to fit 3840x2160,
// even width and height; a canvas that fits is copied 1:1 (copyRects).
// MediaRecorder records captureStream() of the copy plus the song tap
// (audio.ts openSongTap), if the sequence has a song. The end is told twice:
// onEnd at once, onSaved when the browser has handed over the file and it is
// known whether anything was saved.
//
// The pure parts (the type choice, the sizes, the file name, the notices) come
// first and are tested in test/recorder.test.ts. Nothing here touches a DOM
// global at module load, so the tests can import it under Node.

import type { SongTap } from './audio.ts';

// Why a recording ended. 'user' is the person's Stop; the others say so in a
// notice (stopNotice).
export type StopReason = 'user' | 'end' | 'load' | 'hidden' | 'error' | 'closed';

export const VIDEO_BITS_PER_SECOND = 16_000_000;
export const AUDIO_BITS_PER_SECOND = 192_000;
export const MAX_RECORD_WIDTH = 3840;
export const MAX_RECORD_HEIGHT = 2160;

// A dataavailable event this often, so the browser holds the recording as a
// list of blobs rather than one growing buffer.
const TIMESLICE_MS = 1000;

// How long the download's object URL stays valid; revoking it at once can
// cancel a download that has not started reading.
const REVOKE_AFTER_MS = 120_000;

// The file name stem's longest length in UTF-8 bytes; file systems allow 255
// for the whole name, and the date and extension follow the stem.
const MAX_STEM_BYTES = 150;

// The types tried, best first: MP4 with H.264 and AAC, else WebM with VP9 or VP8
// and Opus. avc1.640033 is High profile level 5.1, enough for 3840x2160;
// avc1.42E01E (Baseline 3.0) and bare avc1 are the strings browsers most often
// accept. A bare 'video/mp4' is left out: the codecs it picks are the
// browser's, and an MP4 holding VP9 does not play everywhere an MP4 should.
export const RECORD_TYPES = {
  withAudio: [
    'video/mp4;codecs=avc1.640033,mp4a.40.2',
    'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
    'video/mp4;codecs=avc1,mp4a.40.2',
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
  ],
  videoOnly: ['video/mp4;codecs=avc1.640033', 'video/mp4;codecs=avc1.42E01E', 'video/mp4;codecs=avc1', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8'],
} as const;

// The first type of the list isSupported accepts, or undefined. A predicate
// that throws counts as no.
export function chooseRecordType(isSupported: (type: string) => boolean, withAudio: boolean): string | undefined {
  for (const t of withAudio ? RECORD_TYPES.withAudio : RECORD_TYPES.videoOnly) {
    try {
      if (isSupported(t)) return t;
    } catch {
      // not supported
    }
  }
  return undefined;
}

// The recording's size for a canvas of width x height: scaled down (never up)
// to fit max, keeping the shape, with even sides (H.264 needs them), at least
// 2x2. A canvas that fits has an odd side rounded down, so copyRects can copy
// it 1:1 less its last column or row; a scaled one is rounded to nearest.
export function fitRecordSize(width: number, height: number, maxWidth = MAX_RECORD_WIDTH, maxHeight = MAX_RECORD_HEIGHT): { width: number; height: number } {
  const w = Number.isFinite(width) && width > 0 ? width : 2;
  const h = Number.isFinite(height) && height > 0 ? height : 2;
  const k = Math.min(1, maxWidth / w, maxHeight / h);
  const round = k === 1 ? Math.floor : Math.round;
  const even = (v: number, max: number): number => Math.min(max - (max % 2), Math.max(2, 2 * round(v / 2)));
  return { width: even(w * k, maxWidth), height: even(h * k, maxHeight) };
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

// Where a source of srcW x srcH goes in a destination of dstW x dstH: as large
// as fits, shape kept, centred, whole pixels. The canvas can change size during
// a recording while the recording's own size cannot; the rest is left black.
export function fitRect(srcW: number, srcH: number, dstW: number, dstH: number): Rect {
  if (!(srcW > 0 && srcH > 0)) return { x: 0, y: 0, width: dstW, height: dstH };
  const k = Math.min(dstW / srcW, dstH / srcH);
  const width = Math.min(dstW, Math.round(srcW * k));
  const height = Math.min(dstH, Math.round(srcH * k));
  return { x: Math.floor((dstW - width) / 2), y: Math.floor((dstH - height) / 2), width, height };
}

// The part of the source drawn (src) and where it goes in the copy (dst). A
// source the copy's size, or one pixel over on a side (an odd side
// fitRecordSize rounded down), is copied 1:1 with that last column or row
// left off, so frames are not resampled and single-pixel lights stay sharp.
// Any other size is scaled to fit (fitRect).
export function copyRects(srcW: number, srcH: number, dstW: number, dstH: number): { src: Rect; dst: Rect } {
  const overW = srcW - dstW;
  const overH = srcH - dstH;
  if (overW >= 0 && overW <= 1 && overH >= 0 && overH <= 1) {
    const r = { x: 0, y: 0, width: dstW, height: dstH };
    return { src: r, dst: { ...r } };
  }
  return { src: { x: 0, y: 0, width: srcW, height: srcH }, dst: fitRect(srcW, srcH, dstW, dstH) };
}

// The file extension for a MediaRecorder type.
export function extensionFor(mimeType: string): string {
  const container = mimeType.split(';')[0].trim().toLowerCase();
  if (container === 'video/mp4' || container === 'audio/mp4') return 'mp4';
  if (container === 'video/x-matroska') return 'mkv';
  if (container === 'video/quicktime') return 'mov';
  return 'webm';
}

// A label made safe as a file name on macOS, Windows and Linux: no path
// separators, reserved characters or control characters, no leading dot (a
// hidden file) or trailing dot or space (Windows drops them), a trailing .fseq
// removed, cut to MAX_STEM_BYTES of UTF-8 on a character boundary. '' when
// nothing is left.
export function safeFileStem(label: string): string {
  const cleaned = label
    .normalize('NFC')
    .replace(/\.fseq$/i, '')
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '');
  const enc = new TextEncoder();
  let out = '';
  let bytes = 0;
  for (const ch of cleaned) {
    bytes += enc.encode(ch).length;
    if (bytes > MAX_STEM_BYTES) break;
    out += ch;
  }
  return out.replace(/[.\s]+$/g, '');
}

function two(n: number): string {
  return n < 10 ? `0${n}` : `${n}`;
}

// "<label> YYYY-MM-DD HH.MM.SS.<ext>", local time. Dots, not colons, in the
// time: macOS's Finder and Windows refuse colons.
export function recordingFileName(label: string, at: Date, mimeType: string): string {
  const stem = safeFileStem(label) || 'Recording';
  const date = `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
  const time = `${two(at.getHours())}.${two(at.getMinutes())}.${two(at.getSeconds())}`;
  return `${stem} ${date} ${time}.${extensionFor(mimeType)}`;
}

// What the notice says once a recording has ended and its file is known:
// fileName is the download's name, or undefined when the browser delivered
// nothing and nothing downloaded. Undefined for the person's Stop that saved
// a file.
export function stopNotice(reason: StopReason, fileName: string | undefined, detail?: string): string | undefined {
  const saved = fileName === undefined ? 'Nothing was recorded, so no file was saved.' : `Saved ${fileName}.`;
  switch (reason) {
    case 'user':
      return fileName === undefined ? saved : undefined;
    case 'end':
      return `Recording stopped at the end of the sequence. ${saved}`;
    case 'load':
      return `Recording stopped because another sequence was opened. ${saved}`;
    case 'hidden':
      return `Recording stopped because the tab was hidden; the browser stops drawing it. ${saved}`;
    case 'closed':
      return `Recording stopped because the player was closed. ${saved}`;
    case 'error':
      return `Recording failed${detail ? ` (${detail})` : ''}. ${fileName === undefined ? saved : `What was recorded was saved as ${fileName}.`}`;
  }
}

// Why recording cannot work here, from what the browser has; undefined when
// it can.
export function recordUnavailableReason(env: { mediaRecorder: boolean; captureStream: boolean; videoType: string | undefined }): string | undefined {
  if (!env.mediaRecorder) return 'Recording needs MediaRecorder, which this browser does not have.';
  if (!env.captureStream) return 'Recording needs canvas captureStream, which this browser does not have.';
  if (env.videoType === undefined) return 'This browser cannot record MP4 (H.264) or WebM (VP9, VP8) video.';
  return undefined;
}

// recordUnavailableReason for this browser.
export function browserRecordUnavailable(): string | undefined {
  const mediaRecorder = typeof MediaRecorder === 'function' && typeof MediaRecorder.isTypeSupported === 'function';
  const captureStream = typeof HTMLCanvasElement === 'function' && typeof HTMLCanvasElement.prototype.captureStream === 'function';
  const videoType = mediaRecorder ? chooseRecordType((t) => MediaRecorder.isTypeSupported(t), false) : undefined;
  return recordUnavailableReason({ mediaRecorder, captureStream, videoType });
}

// ------------------------------------------------------------------ the recording

export interface RecordingOptions {
  source: HTMLCanvasElement; // the WebGL canvas; its size now sets the recording's
  label: string; // the sequence label, for the file name
  audio: SongTap | null; // the song, or null to record the picture only; closed when the recording ends
  // Called once, as the recording ends for any reason; another can start at
  // once. The browser has yet to hand over the last of the file.
  onEnd(reason: StopReason): void;
  // Called once, after onEnd, when the browser has handed over the last of
  // the recording. fileName is the name the download got, or undefined when
  // nothing was delivered and nothing downloads.
  onSaved(reason: StopReason, fileName: string | undefined, detail?: string): void;
}

function download(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), REVOKE_AFTER_MS);
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// One recording, from start() to its end. The owner calls draw() after each
// render, syncAudio() each animation frame, setPaused() as playback pauses and
// resumes, and stop(). It ends by itself when the tab is hidden
// (requestAnimationFrame stops there, so the picture would freeze) or when
// MediaRecorder fails, and says so through onEnd and onSaved.
export class CanvasRecording {
  readonly mimeType: string;
  readonly fileName: string;
  private readonly copy: HTMLCanvasElement;
  private readonly ctx2d: CanvasRenderingContext2D;
  private readonly video: MediaStream;
  private readonly audio: SongTap | null;
  private readonly recorder: MediaRecorder;
  private readonly chunks: Blob[] = [];
  private readonly onEnd: RecordingOptions['onEnd'];
  private readonly onSaved: RecordingOptions['onSaved'];
  private ended = false;
  // Why it ended, kept for onSaved.
  private endReason: StopReason = 'user';
  private endDetail: string | undefined;
  private isPaused = false;
  private recordedMs = 0; // before runningSince
  private runningSince = 0;
  // The source size last drawn and what of it goes where in the copy.
  private srcW = 0;
  private srcH = 0;
  private rects: { src: Rect; dst: Rect } = copyRects(0, 0, 0, 0);

  private readonly onVisibility = (): void => {
    if (document.visibilityState === 'hidden') this.stop('hidden');
  };

  private readonly onData = (e: BlobEvent): void => {
    if (e.data.size > 0) this.chunks.push(e.data);
  };

  // The event is a MediaRecorderErrorEvent (not in TypeScript's DOM types)
  // whose error is a DOMException; its message can be empty, its name not.
  private readonly onError = (e: Event): void => {
    const err = (e as Event & { error?: unknown }).error;
    const detail = err instanceof DOMException ? err.message || err.name : err === undefined ? undefined : errorText(err);
    this.stop('error', detail);
  };

  // MediaRecorder's last event, after the last dataavailable, whether stop()
  // asked for it or the recorder stopped by itself; chunks is complete here.
  private readonly onStopped = (): void => {
    if (!this.ended) this.stop('error', 'the browser stopped the recording');
    this.release();
    const saved = this.chunks.length > 0;
    if (saved) download(new Blob(this.chunks, { type: this.mimeType }), this.fileName);
    this.chunks.length = 0;
    this.onSaved(this.endReason, saved ? this.fileName : undefined, this.endDetail);
  };

  // Starts recording; throws when it cannot, having released what it took
  // (the song tap included).
  static start(o: RecordingOptions): CanvasRecording {
    return new CanvasRecording(o);
  }

  private constructor(o: RecordingOptions) {
    this.audio = o.audio;
    this.onEnd = o.onEnd;
    this.onSaved = o.onSaved;
    const size = fitRecordSize(o.source.width, o.source.height);
    this.copy = document.createElement('canvas');
    this.copy.width = size.width;
    this.copy.height = size.height;
    let video: MediaStream | null = null;
    try {
      const ctx = this.copy.getContext('2d', { alpha: false });
      if (!ctx) throw new Error('no 2D canvas for the copy');
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, size.width, size.height);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      this.ctx2d = ctx;
      // No frame rate: a frame is taken each time the copy changes, which is
      // each render.
      video = this.copy.captureStream();
      this.video = video;
      const tracks = [...video.getVideoTracks(), ...(o.audio ? o.audio.stream.getAudioTracks() : [])];
      const type = chooseRecordType((t) => MediaRecorder.isTypeSupported(t), o.audio !== null);
      if (type === undefined) throw new Error('no supported video type');
      this.recorder = new MediaRecorder(new MediaStream(tracks), {
        mimeType: type,
        videoBitsPerSecond: VIDEO_BITS_PER_SECOND,
        audioBitsPerSecond: AUDIO_BITS_PER_SECOND,
      });
      this.recorder.addEventListener('dataavailable', this.onData);
      this.recorder.addEventListener('error', this.onError);
      this.recorder.addEventListener('stop', this.onStopped);
      this.recorder.start(TIMESLICE_MS);
      this.mimeType = this.recorder.mimeType || type;
    } catch (err) {
      if (video) for (const t of video.getTracks()) t.stop();
      if (o.audio) o.audio.close();
      throw err;
    }
    this.fileName = recordingFileName(o.label, new Date(), this.mimeType);
    this.runningSince = performance.now();
    document.addEventListener('visibilitychange', this.onVisibility);
  }

  get paused(): boolean {
    return this.isPaused;
  }

  // Seconds recorded so far, the paused stretches left out.
  elapsed(now = performance.now()): number {
    return (this.recordedMs + (this.isPaused || this.ended ? 0 : now - this.runningSince)) / 1000;
  }

  // Copies the source into the recording. Call in the same task as the render
  // (the drawing buffer is not preserved past it). Allocates only when the
  // source changes size.
  draw(source: HTMLCanvasElement): void {
    if (this.ended) return;
    const w = source.width;
    const h = source.height;
    if (w !== this.srcW || h !== this.srcH) {
      this.srcW = w;
      this.srcH = h;
      this.rects = copyRects(w, h, this.copy.width, this.copy.height);
      this.ctx2d.fillRect(0, 0, this.copy.width, this.copy.height);
    }
    const { src, dst } = this.rects;
    this.ctx2d.drawImage(source, src.x, src.y, src.width, src.height, dst.x, dst.y, dst.width, dst.height);
  }

  // Keeps the song's delay with the output lag (SongTap.update). Call each
  // animation frame; it measures a few times a second.
  syncAudio(): void {
    if (!this.ended && this.audio) this.audio.update();
  }

  setPaused(paused: boolean): void {
    if (this.ended || paused === this.isPaused) return;
    const now = performance.now();
    if (paused) {
      this.recordedMs += now - this.runningSince;
      if (this.recorder.state === 'recording') this.recorder.pause();
    } else {
      this.runningSince = now;
      if (this.recorder.state === 'paused') this.recorder.resume();
    }
    this.isPaused = paused;
  }

  // Ends the recording; the file downloads when MediaRecorder has delivered
  // the last of it, and onSaved follows. Calls onEnd once; later calls do
  // nothing.
  stop(reason: StopReason, detail?: string): void {
    if (this.ended) return;
    if (!this.isPaused) this.recordedMs += performance.now() - this.runningSince;
    this.ended = true;
    this.endReason = reason;
    this.endDetail = detail;
    document.removeEventListener('visibilitychange', this.onVisibility);
    if (this.recorder.state !== 'inactive') {
      try {
        this.recorder.stop();
      } catch {
        // already stopping
      }
    }
    this.onEnd(reason);
  }

  // The tracks and the tap end only once the recorder has flushed, so the
  // last of the sound is in the file.
  private release(): void {
    this.recorder.removeEventListener('dataavailable', this.onData);
    this.recorder.removeEventListener('error', this.onError);
    this.recorder.removeEventListener('stop', this.onStopped);
    for (const t of this.video.getTracks()) t.stop();
    if (this.audio) this.audio.close();
  }
}
