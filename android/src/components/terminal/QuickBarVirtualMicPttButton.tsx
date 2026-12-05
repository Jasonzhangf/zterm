import { useEffect, useMemo, useRef, useState } from "react";
import type { VirtualMicPttKey } from "@zterm/shared/protocol";
import { AmbientButton } from "../ambient";
import {
  VIRTUAL_MIC_PTT_KEY_CHANGE_EVENT,
  getVirtualMicPttKeyMeta,
  readStoredVirtualMicPttKey,
} from "../../lib/virtual-mic/virtual-mic-ptt-config";
import {
  QUICK_BAR_SIDE_PADDING,
  blurCurrentTarget,
} from "./terminal-quickbar-helpers";

export interface QuickBarVirtualMicPttButtonProps {
  active: boolean;
  supported: boolean;
  pttActive: boolean;
  onStartPtt?: (pttKey: VirtualMicPttKey) => void;
  onStopPtt?: () => void;
}

export function QuickBarVirtualMicPttButton({
  active,
  supported,
  pttActive,
  onStartPtt,
  onStopPtt,
}: QuickBarVirtualMicPttButtonProps) {
  const [virtualMicPttKey, setVirtualMicPttKey] = useState<VirtualMicPttKey>(
    () => readStoredVirtualMicPttKey(),
  );
  const pttHoldActiveRef = useRef(false);

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }
    const syncKey = () => setVirtualMicPttKey(readStoredVirtualMicPttKey());
    window.addEventListener(VIRTUAL_MIC_PTT_KEY_CHANGE_EVENT, syncKey);
    window.addEventListener("storage", syncKey);
    return () => {
      window.removeEventListener(VIRTUAL_MIC_PTT_KEY_CHANGE_EVENT, syncKey);
      window.removeEventListener("storage", syncKey);
    };
  }, []);

  const selectedPttKeyMeta = useMemo(
    () => getVirtualMicPttKeyMeta(virtualMicPttKey),
    [virtualMicPttKey],
  );

  if (!active) {
    return null;
  }

  const releaseHold = () => {
    if (pttHoldActiveRef.current) {
      pttHoldActiveRef.current = false;
      onStopPtt?.();
    }
  };

  return (
    <div
      data-testid="virtual-mic-ptt-bar"
      style={{
        position: "absolute",
        right: `${QUICK_BAR_SIDE_PADDING}px`,
        top: "-52px",
        zIndex: 25,
        display: "flex",
        alignItems: "center",
      }}
    >
      <AmbientButton
        type="button"
        data-testid="virtual-mic-ptt-button"
        aria-label={`按住语音输入 (${selectedPttKeyMeta.shortLabel})`}
        tabIndex={-1}
        disabled={!supported}
        onPointerDown={(event) => {
          event.preventDefault();
          event.stopPropagation();
          blurCurrentTarget(event.currentTarget);
          if (!supported) {
            return;
          }
          pttHoldActiveRef.current = true;
          onStartPtt?.(virtualMicPttKey);
        }}
        onPointerUp={releaseHold}
        onPointerCancel={releaseHold}
        onPointerLeave={releaseHold}
        style={{
          width: "44px",
          height: "44px",
          minWidth: "44px",
          minHeight: "44px",
          padding: "2px",
          borderRadius: "10px",
          border: pttActive
            ? "1px solid #16a34a"
            : "1px solid var(--amb-panel-border)",
          background: pttActive ? "#22c55e" : "#ffffff",
          color: pttActive ? "#ffffff" : "#111827",
          fontSize: "11px",
          fontWeight: 800,
          lineHeight: 1.1,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          boxShadow: "0 4px 12px var(--amb-panel-shadow)",
          cursor: supported ? "pointer" : "not-allowed",
          opacity: supported ? 1 : 0.45,
          touchAction: "none",
          userSelect: "none",
          WebkitUserSelect: "none",
        }}
      >
        <span>语音</span>
        <span style={{ fontSize: "9px", opacity: 0.8 }}>
          {selectedPttKeyMeta.shortLabel}
        </span>
      </AmbientButton>
    </div>
  );
}
