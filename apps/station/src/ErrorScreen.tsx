import { Component, type ReactNode } from 'react';
import { t } from './i18n';
import { reportError } from './error-reports';
import { Button, Screen } from './ui';

/** NFR-13: a screen that cannot be drawn is reported, and the app says so instead of stopping. */
export class ErrorScreen extends Component<
  { children: ReactNode; onShown?: () => void },
  { failed: boolean }
> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override componentDidCatch(error: unknown) {
    reportError(error, 'screen');
    this.props.onShown?.();
  }

  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <Screen
        title={t('app.failed')}
        subtitle={t('app.failedHow')}
        footer={
          <Button title={t('app.openAgain')} onPress={() => this.setState({ failed: false })} />
        }
      >
        {null}
      </Screen>
    );
  }
}
