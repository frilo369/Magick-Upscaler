import { Component, type ErrorInfo, type ReactNode } from "react";

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("Magick Upscaler UI error:", error, info);
  }

  render() {
    if (this.state.error) {
      return (
        <div
          style={{
            height: "100%",
            display: "grid",
            placeItems: "center",
            padding: 24,
            background: "var(--bg)",
            color: "var(--text)",
          }}
        >
          <div className="panel" style={{ maxWidth: 460, padding: 24, display: "flex", flexDirection: "column", gap: 12 }}>
            <h2 style={{ fontSize: 18 }}>Something went wrong in the Studio UI</h2>
            <p className="muted" style={{ fontSize: 12.5, lineHeight: 1.5 }}>
              {this.state.error.message || "An unexpected rendering error occurred."}
            </p>
            <div className="row" style={{ gap: 8 }}>
              <button className="btn primary" onClick={() => window.location.reload()}>
                Reload Studio
              </button>
              <button className="btn" onClick={() => this.setState({ error: null })}>
                Dismiss
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
