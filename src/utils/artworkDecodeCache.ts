import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

const MAX_DECODED_DISPLAY_URLS = 384;
const IN_FLIGHT_SAFETY_TIMEOUT_MS = 12_000;

const decodedDisplayUrls = new Set<string>();
const inFlightDecodes = new Map<string, Promise<boolean>>();

export function normalizeDisplayImageUrl(url?: string | null): string {
  return typeof url === 'string' ? url.trim() : '';
}

function touchDecodedUrl(key: string): void {
  if (!key) return;
  if (decodedDisplayUrls.has(key)) {
    decodedDisplayUrls.delete(key);
  }
  decodedDisplayUrls.add(key);
  while (decodedDisplayUrls.size > MAX_DECODED_DISPLAY_URLS) {
    const oldest = decodedDisplayUrls.values().next().value;
    if (oldest === undefined) break;
    decodedDisplayUrls.delete(oldest);
  }
}

/**
 * Synchronous O(1) check whether a cover image URL has already been decoded
 * into the WebView/browser bitmap cache (true LRU touch on hit).
 */
export function isDisplayImageDecoded(url?: string | null): boolean {
  const key = normalizeDisplayImageUrl(url);
  if (!key || !decodedDisplayUrls.has(key)) return false;
  touchDecodedUrl(key);
  return true;
}

/**
 * Record an image URL as decoded (e.g. from an `<img onLoad>` callback)
 * so subsequent surfaces render it at opacity 1 on frame 0 without flicker.
 */
export function markDisplayImageDecoded(url?: string | null): void {
  const key = normalizeDisplayImageUrl(url);
  if (!key) return;
  touchDecodedUrl(key);
}

/**
 * Ensure an already-loaded `HTMLImageElement` has its decoded bitmap resident
 * in GPU texture memory via `el.decode()` before revealing it on screen.
 */
export function settleDisplayImageElement(
  el: HTMLImageElement | null,
  url?: string | null
): Promise<boolean> {
  const key = normalizeDisplayImageUrl(url);
  if (!el || !key) return Promise.resolve(false);
  if (isDisplayImageDecoded(key)) return Promise.resolve(true);

  const finalize = (): boolean => {
    const ok = el.naturalWidth > 0 || key.startsWith('data:image/');
    if (ok) {
      touchDecodedUrl(key);
    }
    return ok;
  };

  if (typeof el.decode === 'function') {
    return el
      .decode()
      .catch(() => {})
      .then(() => finalize());
  }
  return Promise.resolve(finalize());
}

export interface UseDecodedDisplayImageOptions {
  prefersReducedMotion?: boolean;
  /** Apply micro-settle `scale(1.016) -> scale(1)` on cold network reveal (default `true`) */
  enableEntryScale?: boolean;
  /** Class applied once decoded/ready (default `'opacity-100'`) */
  loadedClassName?: string;
  /** Hover transform transition duration in ms (default `500`) */
  hoverTransformDurationMs?: number;
}

export interface DecodedDisplayImageState {
  imgRef: React.RefObject<HTMLImageElement | null>;
  normalizedSrc: string;
  isLoaded: boolean;
  isError: boolean;
  isWarmCached: boolean;
  revealClassName: string;
  revealStyle: React.CSSProperties;
  handleLoad: (e: React.SyntheticEvent<HTMLImageElement>) => void;
  handleError: (e: React.SyntheticEvent<HTMLImageElement>) => void;
}

/**
 * Dual-path artwork reveal hook:
 * - Warm cache hit (`isDisplayImageDecoded(src) === true`): renders at `opacity: 1; transform: none`
 *   on frame 0 with zero entrance animation or flicker.
 * - Cold network load: waits for `el.decode()` after `onLoad` so the GPU texture is resident,
 *   then reveals along a photographic paper curve (`opacity: 0 -> 1` in 260ms + `scale(1.016) -> 1` in 500ms;
 *   140ms opacity-only when `prefersReducedMotion` is active).
 */
export function useDecodedDisplayImage(
  src?: string | null,
  options?: UseDecodedDisplayImageOptions
): DecodedDisplayImageState {
  const prefersReducedMotion = options?.prefersReducedMotion ?? false;
  const enableEntryScale = options?.enableEntryScale ?? true;
  const loadedClassName = options?.loadedClassName ?? 'opacity-100';
  const hoverTransformDurationMs = options?.hoverTransformDurationMs ?? 500;

  const normalizedSrc = normalizeDisplayImageUrl(src);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const wasWarmCachedRef = useRef<boolean>(
    isDisplayImageDecoded(normalizedSrc)
  );
  const prevSrcRef = useRef<string>(normalizedSrc);
  const latestSrcRef = useRef<string>(normalizedSrc);
  latestSrcRef.current = normalizedSrc;

  const [loadedSrc, setLoadedSrc] = useState<string>(() =>
    wasWarmCachedRef.current ? normalizedSrc : ''
  );
  const [errorSrc, setErrorSrc] = useState<string>('');

  if (prevSrcRef.current !== normalizedSrc) {
    prevSrcRef.current = normalizedSrc;
    wasWarmCachedRef.current = isDisplayImageDecoded(normalizedSrc);
  }

  const isWarmCached = wasWarmCachedRef.current;
  const isError = Boolean(normalizedSrc) && errorSrc === normalizedSrc;
  const isLoaded =
    !isError &&
    Boolean(normalizedSrc) &&
    (isWarmCached || loadedSrc === normalizedSrc);

  useLayoutEffect(() => {
    if (!normalizedSrc) return;
    if (isDisplayImageDecoded(normalizedSrc)) {
      setErrorSrc((prev) => (prev === normalizedSrc ? '' : prev));
      setLoadedSrc((prev) => (prev === normalizedSrc ? prev : normalizedSrc));
      return;
    }

    let cancelled = false;
    const el = imgRef.current;
    if (
      el &&
      el.complete &&
      (el.naturalWidth > 0 || normalizedSrc.startsWith('data:image/'))
    ) {
      void settleDisplayImageElement(el, normalizedSrc).then((ok) => {
        if (cancelled || latestSrcRef.current !== normalizedSrc) return;
        if (ok) {
          setErrorSrc((prev) => (prev === normalizedSrc ? '' : prev));
          setLoadedSrc(normalizedSrc);
        }
      });
    }

    return () => {
      cancelled = true;
    };
  }, [normalizedSrc]);

  useEffect(() => {
    const el = imgRef.current;
    if (!normalizedSrc || isLoaded || isError || !el || !el.complete) return;
    if (el.naturalWidth > 0 || normalizedSrc.startsWith('data:image/')) {
      let cancelled = false;
      void settleDisplayImageElement(el, normalizedSrc).then((ok) => {
        if (cancelled || latestSrcRef.current !== normalizedSrc) return;
        if (ok) {
          setErrorSrc((prev) => (prev === normalizedSrc ? '' : prev));
          setLoadedSrc(normalizedSrc);
        }
      });
      return () => {
        cancelled = true;
      };
    }
  }, [normalizedSrc, isLoaded, isError]);

  const handleLoad = useCallback(
    (e: React.SyntheticEvent<HTMLImageElement>) => {
      const el = e.currentTarget;
      const targetSrc = normalizedSrc;
      if (!targetSrc) return;

      const finalize = () => {
        if (latestSrcRef.current !== targetSrc) return;
        markDisplayImageDecoded(targetSrc);
        setErrorSrc((prev) => (prev === targetSrc ? '' : prev));
        setLoadedSrc(targetSrc);
      };

      if (typeof el.decode === 'function') {
        el
          .decode()
          .catch(() => {})
          .finally(finalize);
      } else {
        finalize();
      }
    },
    [normalizedSrc]
  );

  const handleError = useCallback(() => {
    if (!normalizedSrc) return;
    setErrorSrc(normalizedSrc);
  }, [normalizedSrc]);

  const revealClassName = isLoaded
    ? loadedClassName
    : prefersReducedMotion || !enableEntryScale
      ? 'opacity-0'
      : 'opacity-0 scale-[1.016]';

  const revealStyle: React.CSSProperties = isWarmCached
    ? prefersReducedMotion || hoverTransformDurationMs <= 0
      ? {}
      : {
          transition: `transform ${hoverTransformDurationMs}ms var(--ease-out)`,
        }
    : {
        transition: prefersReducedMotion
          ? 'opacity 140ms var(--ease-out)'
          : hoverTransformDurationMs > 0
            ? `opacity 260ms cubic-bezier(0.22, 1, 0.36, 1), transform ${hoverTransformDurationMs}ms var(--ease-out)`
            : 'opacity 260ms cubic-bezier(0.22, 1, 0.36, 1)',
      };

  return {
    imgRef,
    normalizedSrc,
    isLoaded,
    isError,
    isWarmCached,
    revealClassName,
    revealStyle,
    handleLoad,
    handleError,
  };
}

export interface DecodedCoverImageProps
  extends Omit<
    React.ImgHTMLAttributes<HTMLImageElement>,
    'src' | 'onLoad' | 'onError'
  > {
  src?: string | null;
  prefersReducedMotion?: boolean;
  enableEntryScale?: boolean;
  loadedClassName?: string;
  hoverTransformDurationMs?: number;
  fallback?: React.ReactNode;
  onLoad?: (e: React.SyntheticEvent<HTMLImageElement>) => void;
  onError?: (e: React.SyntheticEvent<HTMLImageElement>) => void;
}

/**
 * Shared decode-gated `<img>` primitive:
 * renders warm-cached covers on frame 0 with zero flicker, and softly develops
 * cold covers after `img.decode()` settles in GPU memory while hiding broken-image icons.
 */
export const DecodedCoverImage: React.FC<DecodedCoverImageProps> = React.memo(
  ({
    src,
    alt = '',
    loading = 'lazy',
    decoding = 'async',
    className = '',
    style,
    prefersReducedMotion = false,
    enableEntryScale = true,
    loadedClassName = 'opacity-100',
    hoverTransformDurationMs = 500,
    fallback,
    onLoad,
    onError,
    ...restProps
  }) => {
    const {
      imgRef,
      normalizedSrc,
      isError,
      revealClassName,
      revealStyle,
      handleLoad,
      handleError,
    } = useDecodedDisplayImage(src, {
      prefersReducedMotion,
      enableEntryScale,
      loadedClassName,
      hoverTransformDurationMs,
    });

    if (!normalizedSrc || isError) {
      if (fallback !== undefined) {
        return React.createElement(React.Fragment, null, fallback);
      }
      return null;
    }

    return React.createElement('img', {
      ...restProps,
      ref: imgRef,
      src: normalizedSrc,
      alt,
      loading,
      decoding,
      onLoad: (e: React.SyntheticEvent<HTMLImageElement>) => {
        handleLoad(e);
        onLoad?.(e);
      },
      onError: (e: React.SyntheticEvent<HTMLImageElement>) => {
        handleError(e);
        onError?.(e);
      },
      className: className ? `${className} ${revealClassName}` : revealClassName,
      style: style ? { ...revealStyle, ...style } : revealStyle,
    });
  }
);

DecodedCoverImage.displayName = 'DecodedCoverImage';

/**
 * Preheat a display image URL via `new Image()` + `img.decode()` so switching
 * FM tracks, focus covers, or album cards never flashes blank/gray frames.
 * Deduplicates concurrent requests and never throws.
 */
export function preheatDisplayImage(url?: string | null): Promise<boolean> {
  const key = normalizeDisplayImageUrl(url);
  if (!key) return Promise.resolve(false);
  if (isDisplayImageDecoded(key)) return Promise.resolve(true);
  if (typeof Image === 'undefined') return Promise.resolve(false);

  const existing = inFlightDecodes.get(key);
  if (existing) return existing;

  const task = new Promise<boolean>((resolve) => {
    const img = new Image();
    img.decoding = 'async';

    let settled = false;
    let safetyTimer: ReturnType<typeof setTimeout> | null = null;

    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      if (safetyTimer !== null) {
        clearTimeout(safetyTimer);
        safetyTimer = null;
      }
      img.onload = null;
      img.onerror = null;
      if (ok) {
        touchDecodedUrl(key);
      }
      resolve(ok);
    };

    safetyTimer = setTimeout(() => finish(false), IN_FLIGHT_SAFETY_TIMEOUT_MS);

    img.onload = () => {
      if (typeof img.decode === 'function') {
        img
          .decode()
          .then(() => finish(true))
          .catch(() => finish(img.naturalWidth > 0));
      } else {
        finish(img.naturalWidth > 0);
      }
    };

    img.onerror = () => finish(false);
    img.src = key;

    if (img.complete) {
      if (img.naturalWidth > 0) {
        if (typeof img.decode === 'function') {
          img
            .decode()
            .then(() => finish(true))
            .catch(() => finish(true));
        } else {
          finish(true);
        }
      }
    } else if (typeof img.decode === 'function') {
      img
        .decode()
        .then(() => finish(true))
        .catch(() => {
          // Let onload/onerror settle if decode rejects prematurely before load completes
          if (img.complete && img.naturalWidth === 0) {
            finish(false);
          }
        });
    }
  }).finally(() => {
    if (inFlightDecodes.get(key) === task) {
      inFlightDecodes.delete(key);
    }
  });

  inFlightDecodes.set(key, task);
  return task;
}

/**
 * Fire-and-forget batch preheat for adjacent covers (e.g. FM prev/next, fan covers).
 */
export function preheatDisplayImages(
  urls: ReadonlyArray<string | null | undefined>
): void {
  if (typeof Image === 'undefined') return;
  const seen = new Set<string>();
  for (const raw of urls) {
    const key = normalizeDisplayImageUrl(raw);
    if (!key || seen.has(key) || decodedDisplayUrls.has(key)) continue;
    seen.add(key);
    void preheatDisplayImage(key);
  }
}

/**
 * Wait for a display image to finish decoding up to `maxWaitMs` (default 260ms).
 * Used by decode-gated double-buffered cover crossfades so cold covers never
 * stall the UI indefinitely while warm/fast covers swap with zero blank frames.
 */
export function waitForDisplayImageReady(
  url?: string | null,
  maxWaitMs = 260
): Promise<boolean> {
  const key = normalizeDisplayImageUrl(url);
  if (!key) return Promise.resolve(false);
  if (isDisplayImageDecoded(key)) return Promise.resolve(true);

  const decodePromise = preheatDisplayImage(key);
  if (maxWaitMs <= 0) return decodePromise;

  return new Promise<boolean>((resolve) => {
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      resolve(false);
    }, maxWaitMs);

    void decodePromise.then((ok) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(ok);
    });
  });
}

export function getDisplayImageCacheSize(): number {
  return decodedDisplayUrls.size;
}

export function clearDisplayImageCache(): void {
  decodedDisplayUrls.clear();
  inFlightDecodes.clear();
}
