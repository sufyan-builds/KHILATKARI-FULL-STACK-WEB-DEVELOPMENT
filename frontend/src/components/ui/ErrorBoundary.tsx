import { Component, type ErrorInfo, type ReactNode } from "react";

interface Props {
  children: ReactNode;
  /** Changing this value clears the error, so navigating away recovers the page. */
  resetKey?: string;
}

/** Keeps one failed page from blanking the whole site. */
export default class ErrorBoundary extends Component<Props, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("Page failed to render:", error, info.componentStack);
  }

  componentDidUpdate(prev: Props) {
    if (this.state.failed && prev.resetKey !== this.props.resetKey) {
      this.setState({ failed: false });
    }
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="min-h-[60vh] flex items-center justify-center bg-[#FAF8F5] px-4 py-20">
        <div className="text-center max-w-md bg-white border border-[#E0D8CE] p-8 shadow-sm" role="alert">
          <p className="text-display-sm text-[#1C1814] mb-3" style={{ fontFamily: "var(--font-display)" }}>
            This page did not load
          </p>
          <p className="text-[#6B5B4E] text-sm mb-6">Please check your connection and try again.</p>
          <button type="button" onClick={() => window.location.reload()} className="btn-primary">
            Reload page
          </button>
        </div>
      </div>
    );
  }
}
