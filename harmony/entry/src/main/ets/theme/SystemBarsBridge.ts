// Only the explicit Web notification can change this window's theme. Serial
// application prevents a slow earlier native call from winning a later change.
export class SystemBarsBridge {
  private pending: Promise<void> = Promise.resolve();

  constructor(
    private apply: (light: boolean, background: string, foreground: string) => Promise<void>,
    private reportError: (message: string) => void
  ) {}

  applyTheme(light: boolean, background: string, foreground: string): void {
    if (typeof light !== 'boolean' || typeof background !== 'string' || typeof foreground !== 'string' ||
      !/^#[\da-f]{6}$/i.test(background) || !/^#[\da-f]{6}$/i.test(foreground)) {
      this.reportError('Invalid Web system bar theme');
      return;
    }
    this.pending = this.pending.then(() => this.apply(light, background, foreground)).catch((error: Error) => {
      this.reportError(error.message);
    });
  }
}
