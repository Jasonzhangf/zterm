import { afterEach, describe, expect, it, vi } from "vitest";
import {
  isKeyboardViewportAlreadyResized,
  resolveCurrentLayoutViewportHeight,
  resolveKeyboardOcclusionCssPx,
  resolveTerminalBottomChromeLiftPx,
  resolveKeyboardLiftPx,
  resolveTerminalHeaderTopInsetPx,
  resolveWindowKeyboardViewportProjection,
} from "./terminal-keyboard-lift";

describe("terminal-keyboard-lift", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("returns 0 when inset is zero", () => {
    expect(resolveKeyboardLiftPx(0, 1000)).toBe(0);
  });

  it("caps reported inset by actual occluded bottom", () => {
    vi.stubGlobal("window", {
      innerHeight: 1000,
      visualViewport: {
        height: 700,
        offsetTop: 0,
      },
    });
    expect(resolveKeyboardLiftPx(500, 1000)).toBe(300);
  });


  it("keeps portrait lift when a reported keyboard inset is present", () => {
    vi.stubGlobal("window", {
      innerWidth: 1080,
      innerHeight: 2000,
      document: {
        documentElement: {
          clientWidth: 1080,
        },
      },
      visualViewport: {
        height: 2000,
        offsetTop: 0,
      },
    });
    // 2000 * 0.45 = 900
    expect(resolveKeyboardLiftPx(1600, 2000)).toBe(900);
  });

  it("keeps landscape lift when a reported keyboard inset is present", () => {
    vi.stubGlobal("window", {
      innerWidth: 2000,
      innerHeight: 1000,
      document: {
        documentElement: {
          clientWidth: 2000,
        },
      },
      visualViewport: {
        height: 1000,
        offsetTop: 0,
      },
    });
    // 1000 * 0.38 = 380
    expect(resolveKeyboardLiftPx(900, 1000)).toBe(380);
  });

  it("normalizes Android physical-pixel keyboard heights before applying lift", () => {
    vi.stubGlobal("window", {
      innerWidth: 393,
      innerHeight: 900,
      devicePixelRatio: 2,
      document: {
        documentElement: {
          clientWidth: 393,
          clientHeight: 900,
        },
      },
      visualViewport: {
        height: 900,
        offsetTop: 0,
      },
    });

    expect(resolveKeyboardLiftPx(760, 900)).toBe(380);
  });

  it("does not add lift when WebView has already resized to the keyboard top", () => {
    vi.stubGlobal("window", {
      innerWidth: 1080,
      innerHeight: 620,
      document: {
        documentElement: {
          clientWidth: 1080,
          clientHeight: 620,
        },
      },
      visualViewport: {
        height: 618,
        offsetTop: 2,
      },
    });

    expect(resolveCurrentLayoutViewportHeight()).toBe(620);
    expect(isKeyboardViewportAlreadyResized(320, 900)).toBe(true);
    expect(resolveKeyboardLiftPx(320, 900)).toBe(0);
  });

  it("keeps overlay lift when visual viewport shrinks inside a stable layout viewport", () => {
    vi.stubGlobal("window", {
      innerWidth: 1080,
      innerHeight: 900,
      document: {
        documentElement: {
          clientWidth: 1080,
          clientHeight: 900,
        },
      },
      visualViewport: {
        height: 620,
        offsetTop: 0,
      },
    });

    expect(resolveCurrentLayoutViewportHeight()).toBe(900);
    expect(isKeyboardViewportAlreadyResized(320, 900)).toBe(false);
    expect(resolveKeyboardLiftPx(320, 900)).toBe(280);
  });

  it("ignores tiny visual viewport remainder when the keyboard inset is much larger", () => {
    vi.stubGlobal("window", {
      innerWidth: 712,
      innerHeight: 770,
      devicePixelRatio: 3.25,
      document: {
        documentElement: {
          clientWidth: 711,
          clientHeight: 770,
        },
      },
      visualViewport: {
        height: 770,
        offsetTop: 0,
      },
    });

    expect(resolveCurrentLayoutViewportHeight()).toBe(770);
    expect(isKeyboardViewportAlreadyResized(293, 778)).toBe(false);
    expect(resolveKeyboardLiftPx(293, 778)).toBe(293);
  });

  it("uses reported inset when visualViewport is absent", () => {
    vi.stubGlobal("window", {
      innerHeight: 1000,
      visualViewport: undefined,
    });
    expect(resolveKeyboardLiftPx(280, 1000)).toBe(280);
  });

  it("resolves non-android header inset from visual viewport", () => {
    vi.stubGlobal("window", {
      visualViewport: { offsetTop: 23 },
    });
    expect(resolveTerminalHeaderTopInsetPx(false)).toBe(23);
    expect(resolveTerminalHeaderTopInsetPx(true)).toBe(16);
  });

  it("uses Android CSS safe-area top when it is larger than the minimum header inset", () => {
    const element = {
      style: {
        position: "",
        visibility: "",
        pointerEvents: "",
        paddingTop: "",
      },
      remove: vi.fn(),
    };
    vi.stubGlobal("document", {
      createElement: vi.fn(() => element),
      body: {
        appendChild: vi.fn(),
      },
    });
    vi.stubGlobal("window", {
      getComputedStyle: vi.fn(() => ({
        paddingTop: "44px",
      })),
    });

    expect(resolveTerminalHeaderTopInsetPx(true)).toBe(44);
  });

  it("does not add bottom chrome lift for normal portrait phone width", () => {
    expect(resolveTerminalBottomChromeLiftPx({
      viewportWidth: 393,
      viewportHeight: 852,
      landscape: false,
    })).toBe(0);
  });

  it("raises foldable portrait bottom chrome above the bottom quick controls", () => {
    expect(resolveTerminalBottomChromeLiftPx({
      viewportWidth: 712,
      viewportHeight: 770,
      landscape: false,
    })).toBe(14);
  });

  it("raises landscape bottom chrome with a compact shell lift", () => {
    expect(resolveTerminalBottomChromeLiftPx({
      viewportWidth: 900,
      viewportHeight: 393,
      landscape: true,
    })).toBe(10);
  });

  it("does not add bottom chrome lift for desktop-like landscape height", () => {
    expect(resolveTerminalBottomChromeLiftPx({
      viewportWidth: 1024,
      viewportHeight: 768,
      landscape: true,
    })).toBe(0);
  });

  it("does not treat a wide short viewport as foldable portrait when orientation input is stale", () => {
    expect(resolveTerminalBottomChromeLiftPx({
      viewportWidth: 1024,
      viewportHeight: 768,
      landscape: false,
    })).toBe(0);
  });

  it("allows up to 48% keyboard lift on unfolded foldable viewports (>= 600px tall)", () => {
    vi.stubGlobal("window", {
      innerWidth: 780,
      innerHeight: 740,
      devicePixelRatio: 1,
      document: { documentElement: { clientWidth: 780, clientHeight: 740 } },
      visualViewport: { width: 780, height: 740, offsetTop: 0 },
    });
    expect(resolveKeyboardLiftPx(330, 740, false)).toBe(330);
    expect(resolveKeyboardLiftPx(400, 740, false)).toBe(Math.round(740 * 0.48));
  });

  it("returns normalized CSS keyboard occlusion even when viewport is already resized", () => {
    vi.stubGlobal("window", {
      innerWidth: 393,
      innerHeight: 520,
      devicePixelRatio: 2,
      document: {
        documentElement: {
          clientWidth: 393,
          clientHeight: 520,
        },
      },
      visualViewport: {
        height: 520,
        offsetTop: 0,
      },
    });

    expect(isKeyboardViewportAlreadyResized(760, 900)).toBe(true);
    expect(resolveKeyboardLiftPx(760, 900, true)).toBe(0);
    expect(resolveKeyboardOcclusionCssPx(760, 900)).toBe(380);
  });

  it("lifts by exact remaining height on partial layout shrink instead of zeroing out", () => {
    vi.stubGlobal("window", {
      innerWidth: 390,
      innerHeight: 744,
      devicePixelRatio: 3,
      document: {
        documentElement: {
          clientWidth: 390,
          clientHeight: 744,
        },
      },
      visualViewport: {
        height: 744,
        offsetTop: 0,
      },
    });

    expect(isKeyboardViewportAlreadyResized(340, 844)).toBe(false);
    expect(resolveKeyboardLiftPx(340, 844)).toBe(240);
  });

  it("does not divide or over-cap compact landscape phone keyboard heights", () => {
    vi.stubGlobal("window", {
      innerWidth: 844,
      innerHeight: 390,
      devicePixelRatio: 3,
      document: {
        documentElement: {
          clientWidth: 844,
          clientHeight: 390,
        },
      },
      visualViewport: {
        height: 390,
        offsetTop: 0,
      },
    });

    expect(resolveKeyboardOcclusionCssPx(220, 390)).toBe(220);
    expect(resolveKeyboardLiftPx(220, 390)).toBe(220);
  });

  it("allows tall portrait phone Chinese IME up to 52% of viewport height", () => {
    vi.stubGlobal("window", {
      innerWidth: 393,
      innerHeight: 852,
      devicePixelRatio: 3,
      document: {
        documentElement: {
          clientWidth: 393,
          clientHeight: 852,
        },
      },
      visualViewport: {
        height: 852,
        offsetTop: 0,
      },
    });

    expect(resolveKeyboardOcclusionCssPx(410, 852)).toBe(410);
    expect(resolveKeyboardLiftPx(410, 852)).toBe(410);
  });

  it("keeps syncStableHeight false on HarmonyOS (!isAndroid) while IME is active", () => {
    vi.stubGlobal("window", {
      innerWidth: 412,
      innerHeight: 500,
      devicePixelRatio: 3,
      document: {
        documentElement: {
          clientWidth: 412,
          clientHeight: 500,
        },
      },
      visualViewport: {
        height: 500,
        offsetTop: 0,
      },
    });
    const out = resolveWindowKeyboardViewportProjection({
      reportedKeyboardInsetPx: 320,
      stableLayoutViewportHeightOverride: 820,
      rawShellHeight: 500,
      isAndroid: false,
      terminalKeyboardRequested: true,
    });
    expect(out.viewportAlreadyResized).toBe(true);
    expect(out.keyboardOcclusionPx).toBe(320);
    expect(out.keyboardLiftPx).toBe(0);
    expect(out.syncStableHeight).toBe(false);
    expect(out.imeActive).toBe(true);
  });
});
