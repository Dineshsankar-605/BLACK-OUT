import { Component } from 'react';
import type { ErrorInfo, ReactNode } from 'react';

type ErrorFallbackProps = { onReload: () => void };

/** Recovery screen shown when a component throws while rendering. */
export function ErrorFallback({ onReload }: ErrorFallbackProps) {
  return (
    <main className="shell shell--center" role="alert">
      <h1 className="title-plate">
        <span className="title-main">BLACKOUT</span>
        <span className="title-sub">THE GRID IS LYING</span>
      </h1>
      <p className="banner banner--fault mono">SUBSTATION FAULT INTERCEPTED</p>
      <p className="mono loading">The console tripped a breaker. Your official time, if you started a shift, is safe on the server.</p>
      <button type="button" className="btn btn--neon" onClick={onReload}>
        [ RELOAD CONSOLE ]
      </button>
    </main>
  );
}

type ErrorBoundaryProps = { children: ReactNode };
type ErrorBoundaryState = { failed: boolean; attempt: number };

/**
 * Catches render errors in its subtree. "Reload" remounts the subtree with a
 * fresh key instead of navigating, which keeps it safe inside the Devvit frame.
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = { failed: false, attempt: 0 };

  static getDerivedStateFromError(): Partial<ErrorBoundaryState> {
    return { failed: true };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('BLACKOUT UI fault intercepted:', error, info.componentStack);
  }

  private readonly reload = (): void => {
    this.setState((previous) => ({ failed: false, attempt: previous.attempt + 1 }));
  };

  override render(): ReactNode {
    if (this.state.failed) return <ErrorFallback onReload={this.reload} />;
    return <div key={this.state.attempt} className="boundary-root">{this.props.children}</div>;
  }
}
