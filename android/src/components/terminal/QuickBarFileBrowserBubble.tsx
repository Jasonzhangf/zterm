import { useEffect, useRef, useState } from "react";
import { AmbientButton } from "../ambient";
import {
  FLOATING_BUBBLE_DRAG_THRESHOLD_PX,
  FLOATING_BUBBLE_MARGIN,
  FLOATING_BUBBLE_SIZE,
  blurCurrentTarget,
  clampFloatingBubblePosition,
  readStoredBubblePosition,
  writeStoredBubblePosition,
} from "./terminal-quickbar-helpers";

const FLOATING_BUBBLE_BOTTOM_PX = 72;

export interface QuickBarFileBrowserBubbleProps {
  visible: boolean;
  collapsed: boolean;
  keyboardInsetPx: number;
  fileTransferSupported: boolean;
  onOpenFileBrowser: () => void;
}

export function QuickBarFileBrowserBubble({
  visible,
  collapsed,
  keyboardInsetPx,
  fileTransferSupported,
  onOpenFileBrowser,
}: QuickBarFileBrowserBubbleProps) {
  const [floatingBubblePosition, setFloatingBubblePosition] = useState<{
    x: number | null;
    y: number | null;
  }>(() => readStoredBubblePosition());
  const floatingBubbleRef = useRef<HTMLButtonElement | null>(null);
  const suppressBubbleClickRef = useRef(false);
  const floatingBubbleDragRef = useRef({
    pointerId: -1,
    active: false,
    startX: 0,
    startY: 0,
    originX: 0,
    originY: 0,
    width: FLOATING_BUBBLE_SIZE,
    height: FLOATING_BUBBLE_SIZE,
  });
  const floatingBubbleTouchDragRef = useRef({
    active: false,
    moved: false,
    startX: 0,
    startY: 0,
    lastX: 0,
    lastY: 0,
    originX: 0,
    originY: 0,
    width: FLOATING_BUBBLE_SIZE,
    height: FLOATING_BUBBLE_SIZE,
  });

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }

    const rescueBubblePosition = () => {
      setFloatingBubblePosition((current) => {
        if (current.x === null || current.y === null) {
          return current;
        }

        const bubbleWidth =
          floatingBubbleRef.current?.offsetWidth || FLOATING_BUBBLE_SIZE;
        const bubbleHeight =
          floatingBubbleRef.current?.offsetHeight || FLOATING_BUBBLE_SIZE;
        const clamped = clampFloatingBubblePosition(
          current.x,
          current.y,
          bubbleWidth,
          bubbleHeight,
          keyboardInsetPx,
        );
        if (clamped.x === current.x && clamped.y === current.y) {
          return current;
        }
        return clamped;
      });
    };

    rescueBubblePosition();
    window.addEventListener("resize", rescueBubblePosition);
    window.visualViewport?.addEventListener("resize", rescueBubblePosition);

    return () => {
      window.removeEventListener("resize", rescueBubblePosition);
      window.visualViewport?.removeEventListener(
        "resize",
        rescueBubblePosition,
      );
    };
  }, [keyboardInsetPx]);

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }
    writeStoredBubblePosition(floatingBubblePosition);
  }, [floatingBubblePosition]);

  if (!visible) {
    return null;
  }

  return (
    <AmbientButton
      ref={floatingBubbleRef}
      data-quickbar-allow-pointer="true"
      type="button"
      tabIndex={-1}
      disabled={!fileTransferSupported}
      onFocus={(event) => event.currentTarget.blur()}
      onPointerDown={(event) => {
        if (event.pointerType === "touch") {
          return;
        }
        event.preventDefault();
        blurCurrentTarget(event.currentTarget);
        event.currentTarget.setPointerCapture(event.pointerId);
        const rect = event.currentTarget.getBoundingClientRect();
        floatingBubbleDragRef.current = {
          pointerId: event.pointerId,
          active: false,
          startX: event.clientX,
          startY: event.clientY,
          originX: rect.left,
          originY: rect.top,
          width: rect.width || FLOATING_BUBBLE_SIZE,
          height: rect.height || FLOATING_BUBBLE_SIZE,
        };
      }}
      onPointerMove={(event) => {
        if (event.pointerType === "touch") {
          return;
        }
        const drag = floatingBubbleDragRef.current;
        if (drag.pointerId !== event.pointerId) {
          return;
        }
        const deltaX = event.clientX - drag.startX;
        const deltaY = event.clientY - drag.startY;
        if (
          !drag.active &&
          Math.hypot(deltaX, deltaY) >= FLOATING_BUBBLE_DRAG_THRESHOLD_PX
        ) {
          drag.active = true;
          suppressBubbleClickRef.current = true;
        }
        if (!drag.active) {
          return;
        }
        event.preventDefault();
        setFloatingBubblePosition(
          clampFloatingBubblePosition(
            drag.originX + deltaX,
            drag.originY + deltaY,
            drag.width,
            drag.height,
            keyboardInsetPx,
          ),
        );
      }}
      onPointerUp={(event) => {
        if (event.pointerType === "touch") {
          return;
        }
        if (floatingBubbleDragRef.current.pointerId === event.pointerId) {
          if (floatingBubbleDragRef.current.active) {
            suppressBubbleClickRef.current = true;
            window.setTimeout(() => {
              suppressBubbleClickRef.current = false;
            }, 180);
          }
          floatingBubbleDragRef.current.active = false;
          floatingBubbleDragRef.current.pointerId = -1;
        }
        event.currentTarget.releasePointerCapture(event.pointerId);
      }}
      onPointerCancel={(event) => {
        if (event.pointerType === "touch") {
          return;
        }
        floatingBubbleDragRef.current.active = false;
        floatingBubbleDragRef.current.pointerId = -1;
        try {
          event.currentTarget.releasePointerCapture(event.pointerId);
        } catch (error) {
          console.warn(
            "[TerminalQuickBar] Failed to release file browser bubble pointer capture:",
            error,
          );
        }
      }}
      onClick={() => {
        if (!fileTransferSupported || suppressBubbleClickRef.current) {
          return;
        }
        onOpenFileBrowser();
      }}
      onTouchStart={(event) => {
        event.stopPropagation();
        const touch = event.touches[0];
        if (!touch) {
          return;
        }
        const rect = event.currentTarget.getBoundingClientRect();
        floatingBubbleTouchDragRef.current = {
          active: false,
          moved: false,
          startX: touch.clientX,
          startY: touch.clientY,
          lastX: touch.clientX,
          lastY: touch.clientY,
          originX: rect.left,
          originY: rect.top,
          width: rect.width || FLOATING_BUBBLE_SIZE,
          height: rect.height || FLOATING_BUBBLE_SIZE,
        };
      }}
      onTouchMove={(event) => {
        const touch = event.touches[0];
        const drag = floatingBubbleTouchDragRef.current;
        if (!touch) {
          return;
        }
        drag.lastX = touch.clientX;
        drag.lastY = touch.clientY;
        const deltaX = touch.clientX - drag.startX;
        const deltaY = touch.clientY - drag.startY;
        if (
          !drag.active &&
          Math.hypot(deltaX, deltaY) >= FLOATING_BUBBLE_DRAG_THRESHOLD_PX
        ) {
          drag.active = true;
          suppressBubbleClickRef.current = true;
        }
        if (!drag.active) {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        drag.moved = true;
        setFloatingBubblePosition(
          clampFloatingBubblePosition(
            drag.originX + deltaX,
            drag.originY + deltaY,
            drag.width,
            drag.height,
            keyboardInsetPx,
          ),
        );
      }}
      onTouchEnd={() => {
        if (floatingBubbleTouchDragRef.current.active) {
          suppressBubbleClickRef.current = true;
          window.setTimeout(() => {
            suppressBubbleClickRef.current = false;
          }, 180);
        }
        floatingBubbleTouchDragRef.current.active = false;
        floatingBubbleTouchDragRef.current.moved = false;
      }}
      onTouchCancel={() => {
        floatingBubbleTouchDragRef.current.active = false;
        floatingBubbleTouchDragRef.current.moved = false;
      }}
      style={{
        position: "fixed",
        right: collapsed
          ? `${FLOATING_BUBBLE_MARGIN}px`
          : floatingBubblePosition.x === null
            ? `${FLOATING_BUBBLE_MARGIN}px`
            : "auto",
        bottom: collapsed
          ? `calc(${FLOATING_BUBBLE_MARGIN}px + env(safe-area-inset-bottom, 0px))`
          : floatingBubblePosition.y === null
            ? `calc(${FLOATING_BUBBLE_BOTTOM_PX + Math.max(0, keyboardInsetPx)}px + env(safe-area-inset-bottom, 0px))`
            : "auto",
        left:
          collapsed || floatingBubblePosition.x === null
            ? "auto"
            : `${floatingBubblePosition.x}px`,
        top:
          collapsed || floatingBubblePosition.y === null
            ? "auto"
            : `${floatingBubblePosition.y}px`,
        zIndex: 128,
        width: `${FLOATING_BUBBLE_SIZE}px`,
        height: `${FLOATING_BUBBLE_SIZE}px`,
        borderRadius: "999px",
        border: "1px solid var(--amb-panel-border)",
        background: "var(--amb-panel-surface)",
        color: "var(--amb-panel-text)",
        fontSize: "20px",
        fontWeight: 800,
        boxShadow: "0 12px 30px var(--amb-panel-shadow)",
        transform: "none",
        touchAction: "none",
        cursor: fileTransferSupported ? "pointer" : "not-allowed",
        opacity: fileTransferSupported ? 1 : 0.58,
      }}
      aria-label="文件浏览"
      aria-disabled={!fileTransferSupported}
    >
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        width="20"
        height="20"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h5l2 2h8A1.5 1.5 0 0 1 21 8.5v8A1.5 1.5 0 0 1 19.5 18h-15A1.5 1.5 0 0 1 3 16.5z" />
      </svg>
    </AmbientButton>
  );
}
