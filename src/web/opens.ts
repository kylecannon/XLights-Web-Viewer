// The opens the page starts (a folder, a sequence, Try again, a reload of
// the sequence on screen; src/web/app.tsx), each one a turn. Two questions
// with different answers:
//
// - Whose busy text, error and end show: the newest turn's (latest). An older
//   open that finishes late changes none of them.
// - What is on screen: the player puts a load's show up unless a later load
//   began (Player.load), and a newer open that fails before it loads, or that
//   lists a folder of several sequences, loads nothing. So an older turn's
//   load can still end on screen, and the page's account of the sequence on
//   screen (what the lights send, what Try again repeats, the files watched)
//   follows the load (Turn.load), never latest.

export class Turn {
  private readonly newest: () => boolean;
  // Aborted the moment a newer open begins: for work worth stopping then
  // rather than at its next look at latest (the demo show's workers).
  readonly signal: AbortSignal;

  constructor(newest: () => boolean, signal: AbortSignal = new AbortController().signal) {
    this.newest = newest;
    this.signal = signal;
  }

  // No newer open has begun.
  get latest(): boolean {
    return this.newest();
  }

  // Runs the player's load (true when it put its show on screen) and, when it
  // did, onScreen keeps the page's account of that sequence, newest turn or
  // not. Resolves what the load did.
  async load(load: () => Promise<boolean>, onScreen: () => void): Promise<boolean> {
    const took = await load();
    if (took) onScreen();
    return took;
  }
}

export class Opens {
  private count = 0;
  private current: AbortController | null = null;

  begin(): Turn {
    this.current?.abort(new DOMException('A newer open began.', 'AbortError'));
    const n = ++this.count;
    this.current = new AbortController();
    return new Turn(() => n === this.count, this.current.signal);
  }
}
