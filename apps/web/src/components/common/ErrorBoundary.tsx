import { Component, type ReactNode } from "react";
import { ErrorAlert } from ".";

/**
 * Shows the render error instead of a blank page, or `fallback` in its place. "重新加载" reloads the page; a changed
 * `resetKey` clears the error.
 */
export class ErrorBoundary extends Component<
  { children: ReactNode; style?: React.CSSProperties; resetKey?: unknown; fallback?: ReactNode },
  { error: Error | null }
> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  componentDidUpdate(prev: { resetKey?: unknown }) {
    // New content (e.g. more of a streaming block) gets a fresh render attempt.
    if (this.state.error && prev.resetKey !== this.props.resetKey) this.setState({ error: null });
  }
  componentDidCatch(error: Error) {
    console.error(error);
  }
  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    if (this.props.fallback !== undefined) return this.props.fallback;
    return (
      <ErrorAlert error={error} style={this.props.style ?? { margin: 24 }}>
        <button className="btn xs" type="button" onClick={() => window.location.reload()}>
          重新加载
        </button>
      </ErrorAlert>
    );
  }
}
