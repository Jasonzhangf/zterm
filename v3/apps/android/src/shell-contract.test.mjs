import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  ANDROID_FLOW_OWNER,
  THROUGHPUT_CONTRACT_PATH,
  buildAndroidHostContract,
  createGenerationFence,
  evaluateTransportFlowSnapshot,
  projectSafeAreaAndIme,
  readAndroidThroughputContract,
} from "./shell-contract.mjs";

describe("android thin host shell contract", () => {
  it("loads watermarks directly from the authoritative JSON contract without hardcoded drift", () => {
    const raw = JSON.parse(readFileSync(THROUGHPUT_CONTRACT_PATH, "utf8"));
    const loaded = readAndroidThroughputContract();
    assert.equal(loaded.owner, ANDROID_FLOW_OWNER);
    assert.equal(loaded.sendHighWatermarkBytes, raw.android_send_high_watermark_bytes);
    assert.equal(loaded.sendLowWatermarkBytes, raw.android_send_low_watermark_bytes);
    assert.equal(loaded.wireChunkBytes, raw.wire_chunk_bytes);
    assert.equal(loaded.uploadWindowChunks, raw.upload_window_chunks);
    assert.equal(Object.isFrozen(loaded), true);
  });

  it("enforces hysteresis watermarks without triggering reconnect on OPEN congestion", () => {
    const contract = readAndroidThroughputContract();
    const belowHigh = evaluateTransportFlowSnapshot(contract, {
      nativeBufferedBytes: contract.sendHighWatermarkBytes - 1,
      serviceQueuedBytes: 0,
      backpressured: false,
    });
    assert.equal(belowHigh.backpressured, false);
    assert.equal(belowHigh.triggersReconnect, false);

    const hitHigh = evaluateTransportFlowSnapshot(contract, {
      nativeBufferedBytes: contract.sendHighWatermarkBytes,
      serviceQueuedBytes: 0,
      backpressured: false,
    });
    assert.equal(hitHigh.backpressured, true);
    assert.equal(hitHigh.triggersReconnect, false);

    const inHysteresis = evaluateTransportFlowSnapshot(contract, {
      nativeBufferedBytes: contract.sendLowWatermarkBytes + 1,
      serviceQueuedBytes: 0,
      backpressured: true,
    });
    assert.equal(inHysteresis.backpressured, true);
    assert.equal(inHysteresis.triggersReconnect, false);

    const drained = evaluateTransportFlowSnapshot(contract, {
      nativeBufferedBytes: contract.sendLowWatermarkBytes,
      serviceQueuedBytes: 0,
      backpressured: true,
    });
    assert.equal(drained.backpressured, false);
    assert.equal(drained.triggersReconnect, false);
  });

  it("fences stale transport generations monotonically", () => {
    const fence = createGenerationFence(3);
    assert.equal(fence.current(), 3);
    assert.equal(fence.accepts(3), true);
    assert.equal(fence.accepts(2), false);
    assert.equal(fence.next(), 4);
    assert.equal(fence.accepts(3), false);
    assert.equal(fence.accepts(4), true);
  });

  it("projects safe-area and IME insets without direct tmux resize", () => {
    const fixed = projectSafeAreaAndIme({
      topInsetPx: 44,
      bottomInsetPx: 24,
      imeHeightPx: 300,
      prevImeHeightPx: 120,
      widthMode: "mirror-fixed",
    });
    assert.equal(fixed.paddingBottomPx, 300);
    assert.equal(fixed.netImeDeltaPx, 180);
    assert.equal(fixed.mutatesTmuxGeometryDirectly, false);
    assert.equal(fixed.canRequestAdaptiveWidthLease, false);

    const adaptive = projectSafeAreaAndIme({
      topInsetPx: 44,
      bottomInsetPx: 24,
      imeHeightPx: 0,
      prevImeHeightPx: 300,
      widthMode: "adaptive-phone",
    });
    assert.equal(adaptive.paddingBottomPx, 24);
    assert.equal(adaptive.netImeDeltaPx, -300);
    assert.equal(adaptive.mutatesTmuxGeometryDirectly, false);
    assert.equal(adaptive.canRequestAdaptiveWidthLease, true);

    assert.throws(
      () =>
        projectSafeAreaAndIme({
          topInsetPx: 0,
          bottomInsetPx: 0,
          imeHeightPx: 0,
          widthMode: "invalid-mode",
        }),
      RangeError,
    );
  });

  it("binds cleanly to real @zterm/v3-runtime and @zterm/v3-ui-kit delegates", () => {
    const host = buildAndroidHostContract({ initialGeneration: 1 });
    assert.equal(host.platform, "android");
    assert.equal(host.shellKind, "capacitor");
    assert.equal(host.runtimePackage, "@zterm/v3-runtime");
    assert.equal(host.uiKitPackage, "@zterm/v3-ui-kit");
    assert.ok(host.slotIds.includes("terminal.shell"));
    assert.equal(host.fence.current(), 1);
  });
});
