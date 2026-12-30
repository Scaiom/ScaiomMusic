import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';

export interface TextMarqueeProps {
  children: React.ReactNode;
  /** 内容逻辑标识，变化时立刻复位到起点并重新进入停顿阶段 */
  resetKey?: string | number;
  /** 外层可视窗口容器 className */
  className?: string;
  /** 内层滚动轨道 className */
  trackClassName?: string;
  /** 起点停顿时长（ms），默认 2200ms */
  pauseMs?: number;
  /** 滚至末尾后的停顿时长（ms），默认 1100ms */
  endPauseMs?: number;
  /** 匀速滚动速度（px/s），默认 28px/s */
  speedPxPerSec?: number;
  /** 淡出复位时长（ms），默认 420ms */
  fadeOutMs?: number;
  /** 复位后淡入时长（ms），默认 360ms */
  fadeInMs?: number;
  /** 左右边缘羽化渐隐宽度（px），默认 18px */
  fadeWidth?: number;
  /** 鼠标悬停或键盘聚焦时平滑暂停滚动，默认 true */
  pauseOnHover?: boolean;
}

type MarqueePhase = 'hold-start' | 'scroll' | 'hold-end' | 'fade-out' | 'fade-in';

const OVERFLOW_EPSILON_PX = 1.5;

function buildMaskGradient(leftFadePx: number, rightFadePx: number): string {
  const left = Math.max(0, Math.round(leftFadePx * 10) / 10);
  const right = Math.max(0, Math.round(rightFadePx * 10) / 10);

  if (left <= 0.1 && right <= 0.1) {
    return 'none';
  }

  const stops: string[] = [];
  if (left > 0.1) {
    stops.push(`transparent 0px`, `#000 ${left}px`);
  } else {
    stops.push(`#000 0px`);
  }

  if (right > 0.1) {
    stops.push(`#000 calc(100% - ${right}px)`, `transparent 100%`);
  } else {
    stops.push(`#000 100%`);
  }

  return `linear-gradient(to right, ${stops.join(', ')})`;
}

/**
 * Apple Music / AMLL 风格边缘羽化平滑跑马灯组件：
 * - 通过 ResizeObserver 实测容器宽度与真实内容宽度，未溢出时完全静止左对齐且零动画开销；
 * - 仅在真正溢出时激活「停顿 2.2s → 缓慢匀速左滚 → 末端停顿 → 柔顺淡出复位」循环；
 * - 溢出时容器边缘应用精致 CSS mask-image 羽化渐隐（滚入后左右双边渐隐）；
 * - 鼠标悬停 / 键盘聚焦时平滑减速暂停，避免淡出隐身，方便用户精准点击跳转；
 * - 完整尊重系统 prefers-reduced-motion 偏好。
 */
export const TextMarquee: React.FC<TextMarqueeProps> = ({
  children,
  resetKey,
  className = '',
  trackClassName = '',
  pauseMs = 2200,
  endPauseMs = 1100,
  speedPxPerSec = 28,
  fadeOutMs = 420,
  fadeInMs = 360,
  fadeWidth = 18,
  pauseOnHover = true,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);

  const [overflowPx, setOverflowPx] = useState(0);
  const [isPaused, setIsPaused] = useState(false);
  const [reducedMotion, setReducedMotion] = useState<boolean>(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return false;
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  });

  const pausedRef = useRef(false);
  const lastMaskRef = useRef<string>('');

  const isOverflowing = overflowPx > OVERFLOW_EPSILON_PX;

  useEffect(() => {
    pausedRef.current = pauseOnHover && isPaused;
  }, [pauseOnHover, isPaused]);

  // 监听 prefers-reduced-motion 系统偏好变化
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mql = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = (event: MediaQueryListEvent) => {
      setReducedMotion(event.matches);
    };
    setReducedMotion(mql.matches);
    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', onChange);
      return () => mql.removeEventListener('change', onChange);
    }
    mql.addListener(onChange);
    return () => mql.removeListener(onChange);
  }, []);

  const measureRef = useRef<() => void>(() => {});

  // 挂载时建立一次 ResizeObserver 持续追踪容器与内容宽度（避免父级重渲染反复重建）
  useLayoutEffect(() => {
    const containerEl = containerRef.current;
    const trackEl = trackRef.current;
    if (!containerEl || !trackEl) return;

    let cancelled = false;

    const measure = () => {
      if (cancelled) return;
      const containerWidth = containerEl.getBoundingClientRect().width;
      const contentWidth = Math.max(
        trackEl.scrollWidth,
        trackEl.getBoundingClientRect().width
      );
      const rawOverflow = contentWidth - containerWidth;
      const nextOverflow = rawOverflow > OVERFLOW_EPSILON_PX ? rawOverflow : 0;

      setOverflowPx((prev) =>
        Math.abs(prev - nextOverflow) > 0.5 ? nextOverflow : prev
      );
    };

    measureRef.current = measure;
    measure();

    const ro = new ResizeObserver(() => {
      measure();
    });
    ro.observe(containerEl);
    ro.observe(trackEl);

    if (typeof document !== 'undefined' && document.fonts?.ready) {
      void document.fonts.ready.then(() => {
        measure();
      });
    }

    return () => {
      cancelled = true;
      ro.disconnect();
    };
  }, []);

  // 文本或标识变化时立刻同步复测一次
  useLayoutEffect(() => {
    measureRef.current();
  }, [resetKey, children]);

  // 核心 rAF 驱动的平滑跑马灯状态机与边缘羽化 mask-image 控制
  useEffect(() => {
    const containerEl = containerRef.current;
    const trackEl = trackRef.current;
    if (!containerEl || !trackEl) return;

    const applyMask = (leftPx: number, rightPx: number) => {
      const nextMask = buildMaskGradient(leftPx, rightPx);
      if (lastMaskRef.current === nextMask) return;
      lastMaskRef.current = nextMask;
      containerEl.style.maskImage = nextMask;
      containerEl.style.webkitMaskImage = nextMask;
    };

    // 未溢出：彻底静止左对齐、无羽化裁切、零动画开销
    if (!isOverflowing) {
      trackEl.style.transform = 'translate3d(0px, 0px, 0px)';
      trackEl.style.opacity = '1';
      applyMask(0, 0);
      return;
    }

    // 尊重 prefers-reduced-motion：静止左对齐，仅保留右侧柔和羽化提示溢出
    if (reducedMotion) {
      trackEl.style.transform = 'translate3d(0px, 0px, 0px)';
      trackEl.style.opacity = '1';
      applyMask(0, fadeWidth);
      return;
    }

    let rafId = 0;
    let lastTimestamp = 0;
    let phase: MarqueePhase = 'hold-start';
    let phaseElapsed = 0;
    let offset = 0;
    let opacity = 1;
    let velocityFactor = pausedRef.current ? 0 : 1;

    const safeSpeed = Math.max(8, speedPxPerSec);
    const safeFadeOut = Math.max(120, fadeOutMs);
    const safeFadeIn = Math.max(120, fadeInMs);
    const safePause = Math.max(0, pauseMs);
    const safeEndPause = Math.max(0, endPauseMs);

    const paint = () => {
      trackEl.style.transform = `translate3d(${(-offset).toFixed(2)}px, 0px, 0px)`;
      trackEl.style.opacity = opacity.toFixed(3);

      // 起点右侧羽化；滚入后左右双边羽化；抵达末端时右侧柔顺收拢
      const leftFade = Math.min(fadeWidth, offset * 1.4);
      const remaining = Math.max(0, overflowPx - offset);
      const rightFade = Math.min(fadeWidth, remaining * 1.4);
      applyMask(leftFade, rightFade);
    };

    paint();

    const tick = (now: number) => {
      if (lastTimestamp === 0) {
        lastTimestamp = now;
        rafId = window.requestAnimationFrame(tick);
        return;
      }

      // 防止切后台或掉帧导致大幅瞬移
      const rawDt = now - lastTimestamp;
      lastTimestamp = now;
      const dt = document.hidden ? 0 : Math.min(rawDt, 50);

      // 鼠标悬停/聚焦时平滑减速至 0，移出后平滑恢复至 1
      const targetFactor = pausedRef.current ? 0 : 1;
      const rampDuration = targetFactor === 0 ? 150 : 180;
      if (velocityFactor !== targetFactor && dt > 0) {
        const step = dt / rampDuration;
        if (targetFactor === 0) {
          velocityFactor = Math.max(0, velocityFactor - step);
        } else {
          velocityFactor = Math.min(1, velocityFactor + step);
        }
      }

      // 若用户悬停时正处于淡出或淡入过程，立刻平滑拉回完全可见，便于点击
      if (pausedRef.current && (phase === 'fade-out' || phase === 'fade-in')) {
        opacity = Math.min(1, opacity + dt / 140);
        if (opacity >= 0.999) {
          opacity = 1;
          if (phase === 'fade-in') {
            offset = 0;
            phase = 'hold-start';
          } else {
            phase = offset >= overflowPx - 0.5 ? 'hold-end' : 'scroll';
          }
          phaseElapsed = 0;
        }
        paint();
        rafId = window.requestAnimationFrame(tick);
        return;
      }

      const effDt = dt * velocityFactor;

      if (effDt > 0) {
        if (phase === 'hold-start') {
          offset = 0;
          opacity = 1;
          phaseElapsed += effDt;
          if (phaseElapsed >= safePause) {
            phase = 'scroll';
            phaseElapsed = 0;
          }
        } else if (phase === 'scroll') {
          opacity = 1;
          offset += (safeSpeed * effDt) / 1000;
          if (offset >= overflowPx) {
            offset = overflowPx;
            phase = 'hold-end';
            phaseElapsed = 0;
          }
        } else if (phase === 'hold-end') {
          offset = overflowPx;
          opacity = 1;
          phaseElapsed += effDt;
          if (phaseElapsed >= safeEndPause) {
            phase = 'fade-out';
            phaseElapsed = 0;
          }
        } else if (phase === 'fade-out') {
          phaseElapsed += effDt;
          const progress = Math.min(1, phaseElapsed / safeFadeOut);
          opacity = 1 - progress;
          if (progress >= 1) {
            offset = 0;
            opacity = 0;
            phase = 'fade-in';
            phaseElapsed = 0;
          }
        } else if (phase === 'fade-in') {
          offset = 0;
          phaseElapsed += effDt;
          const progress = Math.min(1, phaseElapsed / safeFadeIn);
          opacity = progress;
          if (progress >= 1) {
            opacity = 1;
            phase = 'hold-start';
            phaseElapsed = 0;
          }
        }
      }

      paint();
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [
    isOverflowing,
    overflowPx,
    reducedMotion,
    resetKey,
    pauseMs,
    endPauseMs,
    speedPxPerSec,
    fadeOutMs,
    fadeInMs,
    fadeWidth,
  ]);

  return (
    <div
      ref={containerRef}
      data-marquee-overflow={isOverflowing ? 'true' : 'false'}
      data-marquee-paused={pauseOnHover && isPaused ? 'true' : 'false'}
      onMouseEnter={pauseOnHover ? () => setIsPaused(true) : undefined}
      onMouseLeave={pauseOnHover ? () => setIsPaused(false) : undefined}
      onFocus={pauseOnHover ? () => setIsPaused(true) : undefined}
      onBlur={pauseOnHover ? () => setIsPaused(false) : undefined}
      className={`relative flex items-center min-w-0 max-w-full overflow-hidden py-[2px] -my-[2px] ${className}`}
    >
      <div
        ref={trackRef}
        className={`inline-flex items-center w-max whitespace-nowrap shrink-0 will-change-transform ${trackClassName}`}
      >
        {children}
      </div>
    </div>
  );
};

export default TextMarquee;
