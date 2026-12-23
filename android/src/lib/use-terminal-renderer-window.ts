// @policy-table
import { useCallback, useRef, useState, type RefObject } from "react";
import {
  clearTerminalViewportLayoutDriftRuntime,
  createTerminalFollowScrollState,
  consumeIgnoredProgrammaticScrollRuntime,
  isTerminalFollowScrollReading,
  type TerminalFollowScrollEffect,
  type TerminalFollowScrollState,
  type TerminalFollowScrollTransition,
} from "./terminal-follow-scroll-runtime";

export function useTerminalRendererWindow(options: {
  initialRenderBottomIndex: number;
  containerRef: RefObject<HTMLDivElement | null>;
  emitViewportDemandRef: RefObject<(
    mode: "follow" | "reading",
    renderBottomIndex: number,
  ) => void>;
  flushPendingFollowScrollSyncRef: RefObject<() => boolean>;
}) {
  const followScrollStateRef = useRef<TerminalFollowScrollState>(createTerminalFollowScrollState());
  const followScrollSyncTimerRef = useRef<number | null>(null);
  const recentViewportLayoutChangeTimerRef = useRef<number | null>(null);
  const [renderBottomIndex, setRenderBottomIndex] = useState(options.initialRenderBottomIndex);
  const [readingMode, setReadingMode] = useState(false);
  const resetToFollow = useCallback((nextRenderBottomIndex: number) => {
    followScrollStateRef.current = createTerminalFollowScrollState({
      lastSettledScrollTop: followScrollStateRef.current.lastSettledScrollTop,
      hasSettledFollowFrame: followScrollStateRef.current.hasSettledFollowFrame,
    });
    setReadingMode(false);
    setRenderBottomIndex(nextRenderBottomIndex);
  }, []);

  const applyTransition = useCallback((transition: TerminalFollowScrollTransition) => {
    followScrollStateRef.current = transition.state;
    transition.effects.forEach((effect: TerminalFollowScrollEffect) => {
return (effect.type === "schedule-follow-flush") ? (() => {
return (followScrollSyncTimerRef.current !== null) ? (() => { return; })() : (() => {
followScrollSyncTimerRef.current = window.setTimeout(() => {
          followScrollSyncTimerRef.current = null;
          options.flushPendingFollowScrollSyncRef.current();
        }, 0);
return;
})();
})() : (effect.type === "cancel-follow-flush") ? (() => {
        ((followScrollSyncTimerRef.current !== null) ? (() => {
          window.clearTimeout(followScrollSyncTimerRef.current);
          followScrollSyncTimerRef.current = null;
        })() : undefined);
        return;
      })() : (effect.type === "set-scroll-top") ? (() => {
        const host = options.containerRef.current;
        ((host && Math.abs(host.scrollTop - effect.scrollTop) > 1) ? (() => { host.scrollTop = effect.scrollTop; })() : undefined);
        return;
      })() : (effect.type === "set-mode") ? (() => {
        setReadingMode(effect.mode === "reading");
        return;
      })() : (effect.type === "set-render-bottom-index") ? (() => {
        setRenderBottomIndex(effect.renderBottomIndex);
        return;
      })() : (effect.type === "emit-viewport-demand") ? (() => {
        options.emitViewportDemandRef.current(effect.mode, effect.renderBottomIndex);
        return;
      })() : (() => {
((effect.type === "mark-layout-settling") ? (() => {
        ((recentViewportLayoutChangeTimerRef.current !== null) ? (() => {
          window.clearTimeout(recentViewportLayoutChangeTimerRef.current);
        })() : undefined);
        recentViewportLayoutChangeTimerRef.current = window.setTimeout(() => {
          recentViewportLayoutChangeTimerRef.current = null;
          followScrollStateRef.current = clearTerminalViewportLayoutDriftRuntime(
            followScrollStateRef.current,
          ).state;
        }, 0);
      })() : undefined);
})();
});
  }, [
    options.containerRef,
    options.emitViewportDemandRef,
    options.flushPendingFollowScrollSyncRef,
  ]);

  const readFollowScrollState = useCallback(() => followScrollStateRef.current, []);
  const isReading = useCallback(
    () => isTerminalFollowScrollReading(followScrollStateRef.current),
    [],
  );
  const consumeIgnoredProgrammaticScroll = useCallback((scrollTop: number) => {
    const consumed = consumeIgnoredProgrammaticScrollRuntime(
      followScrollStateRef.current,
      scrollTop,
    );
    ((consumed.consumed) ? (() => {
      followScrollStateRef.current = consumed.state;
    })() : undefined);
    return consumed.consumed;
  }, []);

  return {
    renderBottom: renderBottomIndex,
    reading: readingMode,
    setRenderBottom: setRenderBottomIndex,
    resetToFollow,
    applyTransition,
    readFollowScrollState,
    isReading,
    consumeIgnoredProgrammaticScroll,
  };
}
