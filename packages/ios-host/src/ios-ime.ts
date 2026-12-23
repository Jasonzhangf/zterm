// @policy-table
/**
 * iOS IME context contracts.
 * Owns: typed IME state projection from Capacitor Keyboard/Keyboard plugin.
 * Forbidden: raw native objects, UI truth, domain state, terminal data stream.
 */
import { IOS_IME_CONTEXT_CHIP } from './operators/host-validation-chips.ts';

export type IosImeVisibility = 'visible' | 'hidden';

export interface IosImeContext {
  readonly visibility: IosImeVisibility;
  readonly keyboardHeight: number;
  readonly inputMode: 'text' | 'numeric' | 'tel' | 'url' | 'email';
}

export interface IosImeBridge {
  getKeyboardHeight(): number;
  addKeyboardListener(listener: (event: { isShowing: boolean; keyboardHeight: number }) => void): { remove(): void };
  getInputMode(): string;
}

/** Projects a Capacitor keyboard event into a typed IME context. */
export function projectImeContext(
  isShowing: boolean,
  keyboardHeight: number,
  inputMode: string,
): IosImeContext {
const projection = IOS_IME_CONTEXT_CHIP.run({ isShowing: isShowing === true, keyboardHeight, inputMode });
return (projection.invalid) ? (() => {
    throw new TypeError(`keyboardHeight must be a non-negative safe integer: ${String(keyboardHeight)}`);
  })() : (() => {
return {
    visibility: projection.visibility,
    keyboardHeight: projection.keyboardHeight,
    inputMode: projection.inputMode,
  };
})();
}

export function createIosImeManager(bridge: IosImeBridge) {
  return {
    getCurrentContext(): IosImeContext {
      return projectImeContext(bridge.getKeyboardHeight() > 0, bridge.getKeyboardHeight(), bridge.getInputMode());
    },
    subscribe(listener: (ctx: IosImeContext) => void): { remove(): void } {
      return bridge.addKeyboardListener(({ isShowing, keyboardHeight }) => {
        listener(projectImeContext(isShowing, keyboardHeight, bridge.getInputMode()));
      });
    },
  };
}
