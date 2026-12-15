import { Component, type ErrorInfo, type ReactNode } from "react";
import { Button, Notice } from "./ui";

export class PageErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(error, info.componentStack);
  }

  override render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return <Notice announce tone="danger" actions={<Button variant="secondary" size="sm" onClick={() => window.location.reload()}>再読み込み</Button>}>
      更新履歴を表示できませんでした。
    </Notice>;
  }
}
