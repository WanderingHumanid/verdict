import { Component, type ErrorInfo, type ReactNode } from "react";

/**
 * The whole app is wrapped in this boundary.
 *
 * Most of the product is loaded lazily, so a stale deployment or a flaky
 * network can fail a chunk import and blank the screen with nothing the
 * learner can do. A failed chunk is usually fixed by fetching the newest
 * build, so the boundary offers a reload that also clears the module cache.
 */
export class AppErrorBoundary extends Component<
  { children: ReactNode },
  { failed: boolean; message: string }
> {
  state: { failed: boolean; message: string } = { failed: false, message: "" };

  static getDerivedStateFromError(error: unknown) {
    return {
      failed: true,
      message: error instanceof Error && error.message
        ? error.message
        : "The page could not be loaded.",
    };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error("Verdict failed to render", error, info.componentStack);
  }

  /** A reload that bypasses the browser's stale-chunk cache. */
  reload() {
    // A chunk URL is fingerprinted by build, so the old one is gone for good.
    // Clearing the caches makes the browser ask for the current entry point
    // instead of the one that failed.
    if (typeof window !== "undefined" && "caches" in window) {
      void window.caches.keys()
        .then((keys) => Promise.all(keys.map((key) => window.caches.delete(key))))
        .catch(() => undefined);
    }
    window.location.reload();
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="app-fatal" role="alert">
        <div className="app-fatal-card">
          <span>VERDICT</span>
          <h1>This screen could not be opened.</h1>
          <p>
            Usually this means the app was updated while your browser held an older
            version. Reloading picks up the current build. Your saved debates and
            reviews are untouched.
          </p>
          {this.state.message && <p className="app-fatal-detail">{this.state.message}</p>}
          <div className="app-fatal-actions">
            <button className="button button-dark" type="button" onClick={() => this.reload()}>Reload Verdict</button>
          </div>
        </div>
      </div>
    );
  }
}
