import { Component, type ReactNode } from "react";
import { FormattedMessage } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { NodexButton } from "./button";

export interface RenderFailure {
  /** Trying again already failed for the same content. */
  readonly repeated: boolean;
  readonly retry: () => void;
}

interface RenderBoundaryProps {
  readonly children: ReactNode;
  /** Identifies what the children show. After a failure, a new value gets a fresh attempt. */
  readonly resetKey: unknown;
  readonly renderFailure: (failure: RenderFailure) => ReactNode;
  readonly onError?: (error: unknown) => void;
}

interface RenderBoundaryState {
  readonly failed: boolean;
  readonly retried: boolean;
  readonly resetKey: unknown;
}

/**
 * Contains a rendering failure and offers a way back from it. It only presents the failure: the
 * window's React root records every one, whichever boundary caught it.
 */
export class RenderBoundary extends Component<RenderBoundaryProps, RenderBoundaryState> {
  state: RenderBoundaryState = { failed: false, retried: false, resetKey: this.props.resetKey };

  static getDerivedStateFromError(): Partial<RenderBoundaryState> {
    return { failed: true };
  }

  /** Resetting while rendering shows new content at once, without a frame of the old failure. */
  static getDerivedStateFromProps(
    props: Readonly<RenderBoundaryProps>,
    state: RenderBoundaryState,
  ): RenderBoundaryState | null {
    if (Object.is(props.resetKey, state.resetKey)) return null;
    return { failed: false, retried: false, resetKey: props.resetKey };
  }

  componentDidCatch(error: unknown): void {
    this.props.onError?.(error);
  }

  private readonly retry = (): void => {
    this.setState({ failed: false, retried: true });
  };

  render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return this.props.renderFailure({ repeated: this.state.retried, retry: this.retry });
  }
}

export function RenderRetryLabel() {
  return <FormattedMessage id="ui.renderBoundary.retry" defaultMessage="Try again" />;
}

/** One line in place of a small part that failed, such as a message or a file tree. */
export function RenderFailureNotice({
  children,
  className,
  onRetry,
}: {
  readonly children: ReactNode;
  readonly className?: string;
  readonly onRetry: () => void;
}) {
  return (
    <div role="status" className={cn("flex min-w-0 items-center gap-2 text-tertiary", className)}>
      <span className="min-w-0 truncate">{children}</span>
      <NodexButton variant="secondary" size="xs" onClick={onRetry}>
        <RenderRetryLabel />
      </NodexButton>
    </div>
  );
}
