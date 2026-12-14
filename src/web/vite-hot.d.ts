// The part of Vite's import.meta.hot the page uses: the dev server's custom
// events (tools/show-route.ts SHOW_FILES_EVENT, tools/live-output.ts) both
// ways. Declared here because tsconfig loads no ambient types (vite/client
// among them). Absent outside the dev server.
interface ImportMeta {
  readonly hot?: {
    on(event: string, cb: (payload: unknown) => void): void;
    send(event: string, payload?: unknown): void;
  };
}
