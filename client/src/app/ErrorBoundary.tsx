import { t } from '../lib/i18n';
import { Component, type ReactNode } from 'react';
import { Button } from '../ui/Button';
import { EmptyState } from '../ui/States';

interface Props {
  children: ReactNode;
  /** Changing this clears a caught error: the next page gets a clean start. */
  resetKey: string;
}

/**
 * If a screen throws while rendering, the shell, the player and the music carry on and
 * only that screen is replaced by a plain message with a way to try again. The error is
 * logged for developers; the listener is never shown it.
 */
export class ErrorBoundary extends Component<Props, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown): void {
    console.error('[screen]', error);
  }

  componentDidUpdate(previous: Props): void {
    if (previous.resetKey !== this.props.resetKey && this.state.failed) this.setState({ failed: false });
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <EmptyState
        title={t("Off-beat")}
        body={t("Something went wrong showing this screen. The music is still playing.")}
        action={<Button onClick={() => this.setState({ failed: false })}>{t("Try again")}</Button>}
      />
    );
  }
}
