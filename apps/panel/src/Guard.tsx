import { Component, type ReactNode } from 'react';

/**
 * A mistake in one part of the panel must not leave a black page: without this, whatever one card could
 * not draw took the whole panel with it, and a refresh brought the same data and the same black page.
 * What failed is said in place, the menu above stays, and the other tabs open as before.
 */
export class Guard extends Component<{ children: ReactNode; where: string; place?: string; whole?: boolean }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  /** Going to another place is a fresh try. Only the message is dropped: what is inside is never drawn anew because of this guard. */
  componentDidUpdate(before: { place?: string }) {
    if (this.state.error && before.place !== this.props.place) this.setState({ error: null });
  }

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error) {
    console.error(`[панель] ${this.props.where}:`, error);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="empty" role="alert">
        <p>{this.props.whole ? 'Панель не открылась.' : `Эта часть панели не открылась: ${this.props.where}. Остальное работает.`}</p>
        <p>Что случилось: {this.state.error.message || 'неизвестная ошибка'}</p>
        <p>
          <button type="button" className="btn" onClick={() => this.setState({ error: null })}>
            Попробовать ещё раз
          </button>
        </p>
      </div>
    );
  }
}
