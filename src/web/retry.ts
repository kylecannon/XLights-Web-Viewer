// What Try again does: the last open the page started (a folder, a sequence,
// the dev server's show, the files picked). Each open remembers itself as a
// function here; every error display runs it through one button. `changed`
// hears whether there is something to retry, so the interface offers the
// button only then.

// What it resolves to is not used.
export type OpenAction = () => void | Promise<unknown>;

export class LastOpen {
  private action: OpenAction | null = null;
  private readonly changed: (available: boolean) => void;

  constructor(changed: (available: boolean) => void) {
    this.changed = changed;
  }

  get available(): boolean {
    return this.action !== null;
  }

  // The open now under way, or just failed, replaces the one before it.
  remember(action: OpenAction): void {
    const was = this.action !== null;
    this.action = action;
    if (!was) this.changed(true);
  }

  // An open that cannot be repeated (a drop, whose files are only readable
  // inside the drop event) leaves nothing to retry.
  forget(): void {
    if (this.action === null) return;
    this.action = null;
    this.changed(false);
  }

  // Safe to call from a button: the opens report their own failures.
  readonly run = (): void => {
    const action = this.action;
    if (action) void action();
  };
}
