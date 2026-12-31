import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useAppReducedMotion } from '../constants/motion';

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

function quantizeHalfPx(px: number): number {
  return Math.max(0, Math.round(px * 2) / 2);
}

function smoothstep01(t: number): number {
  const p = Math.max(0, Math.min(1, t));
  return p * p * (3 - 2 * p);
}

function buildMaskGradient(leftFadePx: number, rightFadePx: number): string {
  const left = quantizeHalfPx(leftFadePx);
  const right = quantizeHalfPx(rightFadePx);

  if (left <= 0.25 && right <= 0.25) {
    return 'none';
  }

  const stops: string[] = [];
  if (left > 0.25) {
    stops.push(
      'transparent 0px',
      `rgba(0, 0, 0, 0.34) ${(left * 0.42).toFixed(1)}px`,
      `rgba(0, 0, 0, 0.78) ${(left * 0.76).toFixed(1)}px`,
      `#000 ${left.toFixed(1)}px`
    );
  } else {
    stops.push('#000 0px');
  }

  if (right > 0.25) {
    stops.push(
      `#000 calc(100% - ${right.toFixed(1)}px)`,
      `rgba(0, 0, 0, 0.78) calc(100% - ${(right * 0.76).toFixed(1)}px)`,
      `rgba(0, 0, 0, 0.34) calc(100% - ${(right * 0.42).toFixed(1)}px)`,
      'transparent 100%'
    );
  } else {
    stops.push('#000 100%');
  }

  return `linear-gradient(to right, ${stops.join(', ')})`;
}

/**
 * Apple Music / AMLL 风格边缘羽化平滑跑马灯组件：
 * - 通过 ResizeObserver 实测容器宽度与真实内容宽度，未溢出时完全静止左对齐且零动画开销；
 * - 仅在真正溢出时激活「停顿 2.2s → 缓慢匀速左滚 → 末端停顿 → 柔顺淡出复位」循环；
 * - 溢出时容器边缘应用精致 CSS mask-image 羽化渐隐（滚入后左右双边渐隐）；
 * - 鼠标悬停 / 键盘聚焦时平滑减速暂停，避免淡出隐身，方便用户精准点击跳转；
 * - 遵循应用内「减弱界面动画」偏好设置，不受 Windows 系统精简动画误杀。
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

  const [isOverflowing, setIsOverflowing] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const reducedMotion = useAppReducedMotion();

  const overflowPxRef = useRef(0);
  const onOverflowSyncRef = useRef<(() => void) | null>(null);
  const pausedRef = useRef(false);
  const lastMaskRef = useRef<string>('');

  useEffect(() => {
    pausedRef.current = pauseOnHover && isPaused;
  }, [pauseOnHover, isPaused]);

  const measureRef = useRef<() => void>(() => {});

  // 挂载时建立 ResizeObserver + 动态字体 loadingdone + 可见性恢复监听（同坐标系测量，免疫祖先 scale 动画）
  useLayoutEffect(() => {
    const containerEl = containerRef.current;
    const trackEl = trackRef.current;
    if (!containerEl || !trackEl) return;

    let cancelled = false;

    const measure = () => {
      if (cancelled) return;
      // 统一使用不受祖先 CSS transform: scale 影响的布局像素同坐标系（clientWidth vs scrollWidth/offsetWidth）
      let padX = 0;
      if (typeof window !== 'undefined') {
        const cs = window.getComputedStyle(containerEl);
        padX =
          (Number.parseFloat(cs.paddingLeft) || 0) +
          (Number.parseFloat(cs.paddingRight) || 0);
      }
      const containerWidth = Math.max(0, containerEl.clientWidth - padX);
      if (containerWidth <= 1) {
        overflowPxRef.current = 0;
        setIsOverflowing((prev) => (prev ? false : prev));
        return;
      }
      const contentWidth = Math.max(trackEl.scrollWidth, trackEl.offsetWidth);
      const rawOverflow = contentWidth - containerWidth;
      const nextOverflow = rawOverflow > OVERFLOW_EPSILON_PX ? rawOverflow : 0;
      const nextIsOverflowing = nextOverflow > OVERFLOW_EPSILON_PX;

      const prevOverflow = overflowPxRef.current;
      overflowPxRef.current = nextOverflow;
      setIsOverflowing((prev) =>
        prev === nextIsOverflowing ? prev : nextIsOverflowing
      );

      if (Math.abs(prevOverflow - nextOverflow) > 0.25) {
        onOverflowSyncRef.current?.();
      }
    };

    measureRef.current = measure;
    measure();

    const ro = new ResizeObserver(() => {
      measure();
    });
    ro.observe(containerEl);
    ro.observe(trackEl);

    const fontSet = typeof document !== 'undefined' ? document.fonts : undefined;
    if (fontSet?.ready) {
      void fontSet.ready.then(() => {
        measure();
      });
    }
    const onFontLoadingDone = () => {
      measure();
    };
    fontSet?.addEventListener?.('loadingdone', onFontLoadingDone);
    fontSet?.addEventListener?.('loadingerror', onFontLoadingDone);

    const onVisibilityChange = () => {
      if (typeof document !== 'undefined' && !document.hidden) {
        measure();
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }

    return () => {
      cancelled = true;
      ro.disconnect();
      fontSet?.removeEventListener?.('loadingdone', onFontLoadingDone);
      fontSet?.removeEventListener?.('loadingerror', onFontLoadingDone);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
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
      onOverflowSyncRef.current = null;
      trackEl.style.transform = 'translate3d(0px, 0px, 0px)';
      trackEl.style.opacity = '1';
      applyMask(0, 0);
      return;
    }

    // 遵循应用内减弱动画偏好：静止左对齐，仅保留右侧柔和羽化提示溢出
    if (reducedMotion) {
      onOverflowSyncRef.current = null;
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
      const currentOverflow = Math.max(0, overflowPxRef.current);
      if (offset > currentOverflow) {
        offset = currentOverflow;
      }
      trackEl.style.transform = `translate3d(${(-offset).toFixed(2)}px, 0px, 0px)`;
      trackEl.style.opacity = opacity.toFixed(3);

      // 起点右侧羽化；滚入后左右双边余弦渐隐（0.9 柔和斜率 + 0.5px 量化节流）；抵达末端时右侧收拢
      const leftFade = quantizeHalfPx(Math.min(fadeWidth, offset * 0.9));
      const remaining = Math.max(0, currentOverflow - offset);
      const rightFade = quantizeHalfPx(Math.min(fadeWidth, remaining * 0.9));
      applyMask(leftFade, rightFade);
    };

    // 窗口连续拖拽 Resize 时实时平滑钳制 offset 与遮罩，绝不重启状态机或瞬移跳回起点
    onOverflowSyncRef.current = () => {
      const currentOverflow = Math.max(0, overflowPxRef.current);
      if (offset > currentOverflow) {
        offset = currentOverflow;
      } else if (phase === 'hold-end' && offset < currentOverflow - 0.5) {
        phase = 'scroll';
        phaseElapsed = 0;
      }
      paint();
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
      const currentOverflow = Math.max(0, overflowPxRef.current);
      if (offset > currentOverflow) {
        offset = currentOverflow;
      }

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
            phase = offset >= currentOverflow - 0.5 ? 'hold-end' : 'scroll';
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
          const rampPx = Math.min(14, currentOverflow * 0.2);
          const distToEdge = Math.min(
            offset,
            Math.max(0, currentOverflow - offset)
          );
          const edgeEnvelope =
            rampPx > 0.001 && distToEdge < rampPx
              ? 0.45 + 0.55 * Math.sin((distToEdge / rampPx) * (Math.PI / 2))
              : 1;
          offset += (safeSpeed * edgeEnvelope * effDt) / 1000;
          if (offset >= currentOverflow) {
            offset = currentOverflow;
            phase = 'hold-end';
            phaseElapsed = 0;
          }
        } else if (phase === 'hold-end') {
          if (offset < currentOverflow - 0.5) {
            phase = 'scroll';
            phaseElapsed = 0;
          } else {
            offset = currentOverflow;
            opacity = 1;
            phaseElapsed += effDt;
            if (phaseElapsed >= safeEndPause) {
              phase = 'fade-out';
              phaseElapsed = 0;
            }
          }
        } else if (phase === 'fade-out') {
          phaseElapsed += effDt;
          const progress = Math.min(1, phaseElapsed / safeFadeOut);
          opacity = 1 - smoothstep01(progress);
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
          opacity = smoothstep01(progress);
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
      onOverflowSyncRef.current = null;
      window.cancelAnimationFrame(rafId);
    };
  }, [
    isOverflowing,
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
