import { Component, type ErrorInfo, type ReactNode } from "react";
import { AlertTriangle } from "lucide-react";
import { Button, CodeBlock } from "../ui";

interface Props { children: ReactNode; compact?: boolean }
interface State { error: Error | null }

/** Last-resort boundary: keeps a single broken view from blanking the app. */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };
  static getDerivedStateFromError(error: Error): State { return { error }; }
  componentDidCatch(error: Error, info: ErrorInfo) { console.error("[renderkit] view crashed", error, info.componentStack); }
  render() {
    if (!this.state.error) return this.props.children;
    const { error } = this.state;
    return (
      <div className="flex min-h-[60vh] flex-col items-center justify-center px-6 text-center">
        <div className="flex size-12 items-center justify-center rounded-2xl border border-err/30 bg-err/10 text-err">
          <AlertTriangle className="size-6" />
        </div>
        <h1 className="mt-4 font-display text-xl font-semibold tracking-tight">This view hit an error</h1>
        <p className="mt-1 max-w-md text-xs leading-[1.45] text-ink-3">The rest of the Studio still works. You can retry or reload the page; the draft is saved locally.</p>
        {import.meta.env.DEV && error.message && <CodeBlock code={`${error.message}\n\n${error.stack || ""}`} lang="text" className="mt-4 w-full max-w-2xl" maxHeight={240} copyable={false} />}
        <div className="mt-5 flex gap-2">
          <Button variant="primary" onClick={() => this.setState({ error: null })}>Try again</Button>
          <Button onClick={() => location.reload()}>Reload</Button>
        </div>
      </div>
    );
  }
}
