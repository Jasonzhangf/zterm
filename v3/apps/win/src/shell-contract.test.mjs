import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  WIN_BRIDGE_CHANNELS,
  WIN_PIPE_PREFIX,
  WIN_TRAY_ITEMS,
  WIN_WINDOW_SPEC,
  registerWinHostShell,
  validateWinBridgeInvocation,
} from "./shell-contract.mjs";

describe("Windows thin host shell contract", () => {
  it("declares flat DESIGN.md-aligned window spec, tray entries, and allowlisted channels", () => {
    assert.equal(WIN_WINDOW_SPEC.backgroundColor, "#0d0f11");
    assert.equal(WIN_WINDOW_SPEC.hasShadow, false);
    assert.equal(WIN_WINDOW_SPEC.minWidthPx, 390);
    assert.ok(WIN_TRAY_ITEMS.length >= 3);
    assert.ok("wezterm-mux-pipe" in WIN_BRIDGE_CHANNELS);
    assert.ok("win32-window-bounds" in WIN_BRIDGE_CHANNELS);
  });

  it("validates bridge invocations and rejects stale windowBoundsTopLeftPx", () => {
    const okPipe = validateWinBridgeInvocation({
      channel: "wezterm-mux-pipe",
      transportGeneration: 7,
    });
    assert.equal(okPipe.side, "data-plane");
    assert.equal(okPipe.transportGeneration, 7);

    const okBounds = validateWinBridgeInvocation({
      channel: "win32-window-bounds",
      transportGeneration: 8,
      windowBounds: { x: 10, y: 20, width: 640, height: 480 },
    });
    assert.deepEqual(okBounds.windowBounds, { x: 10, y: 20, width: 640, height: 480 });

    assert.throws(
      () =>
        validateWinBridgeInvocation({
          channel: "win32-window-bounds",
          transportGeneration: 8,
          windowBoundsTopLeftPx: { x: 10, y: 20 },
        }),
      /windowBoundsTopLeftPx/,
    );

    assert.throws(
      () =>
        validateWinBridgeInvocation({
          channel: "win32-window-bounds",
          transportGeneration: 8,
          windowBounds: { x: 0, y: 0, width: 0, height: 480 },
        }),
      RangeError,
    );

    assert.throws(
      () =>
        validateWinBridgeInvocation({
          channel: "unknown-channel",
          transportGeneration: 1,
        }),
      RangeError,
    );
  });

  it("requires valid Windows named pipe prefix and delegates to real runtime and ui-kit", () => {
    assert.throws(
      () => registerWinHostShell({ weztermPipeName: "/tmp/not-a-win-pipe" }),
      /\\\\\.\\pipe\\/,
    );
    const shell = registerWinHostShell({
      weztermPipeName: `${WIN_PIPE_PREFIX}zterm-v3-wezterm`,
    });
    assert.equal(shell.platform, "win");
    assert.equal(shell.shellKind, "electron");
    assert.equal(shell.uiKitPackage, "@zterm/v3-ui-kit");
    assert.equal(shell.runtimePackage, "@zterm/v3-runtime");
    assert.equal(shell.uiKit.resolveThemeTokens("dark").colors.background, WIN_WINDOW_SPEC.backgroundColor);
  });
});
