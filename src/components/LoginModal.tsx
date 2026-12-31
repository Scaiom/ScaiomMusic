import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  AlertCircle,
  CheckCircle2,
  ClipboardPaste,
  Clock3,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import {
  EASE_OUT_CUBIC,
  getPillTransition,
  useAppReducedMotion,
} from '../constants/motion';
import {
  authGetQr,
  authPollQr,
  catalogGetLibrary,
  isTauriRuntime,
  neteaseAuthGetQr,
  neteaseAuthLoginCookie,
  neteaseAuthPollQr,
} from '../services/api';
import { usePlayerStore } from '../store/playerStore';
import type { MusicPlatform, QrPollStatus } from '../types/music';
import { PlatformGlyph } from './PlatformBadge';

type QqSubMode = 'qq' | 'wx';
type NeteaseSubMode = 'qr' | 'cookie';

function normalizeQrSrc(raw: string): string {
  if (!raw) return '';
  if (
    raw.startsWith('data:') ||
    raw.startsWith('http://') ||
    raw.startsWith('https://')
  ) {
    return raw;
  }
  return `data:image/png;base64,${raw}`;
}

interface ParsedNeteaseCookie {
  status: 'empty' | 'valid' | 'invalid';
  normalizedCookie: string;
  musicUToken: string;
  csrfToken: string;
  extraPairsCount: number;
  fixLabel: string | null;
  hint: string;
}

function maskSecretToken(token: string, head = 6, tail = 4): string {
  const clean = token.trim();
  if (!clean) return '';
  if (clean.length <= head + tail + 2) {
    const h = Math.max(1, Math.min(2, clean.length - 1));
    return `${clean.slice(0, h)}${'•'.repeat(Math.max(4, clean.length - h))}`;
  }
  return `${clean.slice(0, head)}••••••••${clean.slice(-tail)}`;
}

/**
 * Lossless NetEase Cookie parser & normalizer:
 * 1) Standard Cookie header (`Cookie: MUSIC_U=...; __csrf=...`)
 * 2) Browser DevTools Application table rows (`MUSIC_U\t<value>\t.music.163.com...`)
 * 3) JSON array/object export (`[{"name":"MUSIC_U","value":"..."}]`)
 * 4) Bare `MUSIC_U` token value (`>= 40` hex/base64-safe chars -> auto-prefixes `MUSIC_U=`)
 */
function parseNeteaseCookieInput(rawInput: string): ParsedNeteaseCookie {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return {
      status: 'empty',
      normalizedCookie: '',
      musicUToken: '',
      csrfToken: '',
      extraPairsCount: 0,
      fixLabel: null,
      hint: '',
    };
  }

  let candidate = trimmed.replace(/^cookie\s*:\s*/i, '').trim();
  if (
    ((candidate.startsWith('"') && candidate.endsWith('"')) ||
      (candidate.startsWith("'") && candidate.endsWith("'"))) &&
    candidate.length > 2
  ) {
    candidate = candidate.slice(1, -1).trim();
  }

  // Case 1: Bare MUSIC_U token value (>= 40 chars without '=', ';', whitespace)
  if (/^[A-Za-z0-9%+/=_-]{40,}$/.test(candidate) && !candidate.includes('MUSIC_U')) {
    return {
      status: 'valid',
      normalizedCookie: `MUSIC_U=${candidate}`,
      musicUToken: candidate,
      csrfToken: '',
      extraPairsCount: 0,
      fixLabel: '已自动补齐 MUSIC_U=',
      hint: '已识别有效 MUSIC_U 令牌',
    };
  }

  const pairs = new Map<string, string>();
  let fixLabel: string | null = /^cookie\s*:/i.test(trimmed)
    ? '已剥离 Cookie: 请求头前缀'
    : null;

  // Case 2: JSON export format from cookie manager extensions
  if (candidate.startsWith('[') || candidate.startsWith('{')) {
    try {
      const parsed = JSON.parse(candidate) as unknown;
      if (Array.isArray(parsed)) {
        for (const row of parsed) {
          if (
            row &&
            typeof row === 'object' &&
            typeof (row as { name?: unknown }).name === 'string' &&
            typeof (row as { value?: unknown }).value === 'string'
          ) {
            const k = (row as { name: string }).name.trim();
            const v = (row as { value: string }).value.trim();
            if (k && v) pairs.set(k, v);
          }
        }
      } else if (parsed && typeof parsed === 'object') {
        for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
          if (typeof v === 'string' && k.trim() && v.trim()) {
            pairs.set(k.trim(), v.trim());
          }
        }
      }
      if (pairs.size > 0) {
        fixLabel = '已从 JSON 导出自动提取';
      }
    } catch {
      // Fall through to text parsers
    }
  }

  // Case 3: Browser DevTools Application table tab-separated rows
  if (pairs.size === 0 && candidate.includes('\t')) {
    const lines = candidate.split(/\r?\n/);
    for (const line of lines) {
      const cols = line.split('\t').map((c) => c.trim());
      if (
        cols.length >= 2 &&
        /^[A-Za-z0-9_.-]+$/.test(cols[0]) &&
        cols[1].length > 0 &&
        cols[0].toLowerCase() !== 'name'
      ) {
        pairs.set(cols[0], cols[1]);
      }
    }
    if (pairs.size > 0) {
      fixLabel = '已清洗 DevTools 表格行格式';
    }
  }

  // Case 4: Standard semicolon / newline key=value pairs
  if (pairs.size === 0) {
    const segments = candidate.split(/[;\r\n]+/);
    for (const seg of segments) {
      const cleanSeg = seg.trim().replace(/^cookie\s*:\s*/i, '');
      if (!cleanSeg) continue;
      const eqIdx = cleanSeg.indexOf('=');
      if (eqIdx <= 0) continue;
      const key = cleanSeg.slice(0, eqIdx).trim();
      const val = cleanSeg
        .slice(eqIdx + 1)
        .trim()
        .replace(/^["']|["']$/g, '');
      if (/^[A-Za-z0-9_.-]+$/.test(key) && val) {
        pairs.set(key, val);
      }
    }
  }

  // Fallback for space-aligned DevTools table rows (`MUSIC_U   00C98A...   .music.163.com`)
  if (!pairs.has('MUSIC_U')) {
    const spaceRowMatch = candidate.match(
      /(?:^|[\r\n])\s*MUSIC_U(?:\s*=\s*|\s+)([A-Za-z0-9%+/=_-]{24,})(?=\s|;|$)/i
    );
    if (spaceRowMatch?.[1]) {
      pairs.set('MUSIC_U', spaceRowMatch[1].trim());
      if (!fixLabel) fixLabel = '已清洗表格文本格式';
    }
  }

  // Case-insensitive lookup for MUSIC_U and __csrf
  let musicUToken = '';
  let csrfToken = '';
  const orderedEntries: Array<[string, string]> = [];
  for (const [k, v] of pairs.entries()) {
    if (k.toUpperCase() === 'MUSIC_U') {
      musicUToken = v;
      orderedEntries.unshift(['MUSIC_U', v]);
    } else {
      if (k === '__csrf') csrfToken = v;
      orderedEntries.push([k, v]);
    }
  }

  if (!musicUToken) {
    const looksLikeShortBare =
      /^[A-Za-z0-9%_-]+$/.test(candidate) && candidate.length < 40;
    return {
      status: 'invalid',
      normalizedCookie: '',
      musicUToken: '',
      csrfToken: '',
      extraPairsCount: 0,
      fixLabel: null,
      hint: looksLikeShortBare
        ? `未检测到 MUSIC_U= 前缀，且纯令牌仅 ${candidate.length} 位（完整 MUSIC_U 通常 >= 40 位）`
        : '未检测到有效的 MUSIC_U 字段，请确认复制了包含 MUSIC_U 的网易云 Cookie',
    };
  }

  if (musicUToken.length < 24) {
    return {
      status: 'invalid',
      normalizedCookie: '',
      musicUToken,
      csrfToken,
      extraPairsCount: 0,
      fixLabel: null,
      hint: `MUSIC_U 令牌仅 ${musicUToken.length} 位（疑似复制截断），请粘贴完整令牌值`,
    };
  }

  const normalizedCookie = orderedEntries
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
  const extraPairsCount = Math.max(
    0,
    orderedEntries.length - 1 - (csrfToken ? 1 : 0)
  );

  return {
    status: 'valid',
    normalizedCookie,
    musicUToken,
    csrfToken,
    extraPairsCount,
    fixLabel,
    hint: '已识别有效 MUSIC_U 令牌',
  };
}

function buildMaskedCookieDisplay(
  rawInput: string,
  parsed: ParsedNeteaseCookie
): string {
  const trimmed = rawInput.trim();
  if (!trimmed) return '';
  if (parsed.status === 'valid' && parsed.musicUToken) {
    const parts = [`MUSIC_U=${maskSecretToken(parsed.musicUToken, 6, 4)}`];
    if (parsed.csrfToken) {
      parts.push(`__csrf=${maskSecretToken(parsed.csrfToken, 4, 3)}`);
    }
    if (parsed.extraPairsCount > 0) {
      parts.push(`/* 另含 ${parsed.extraPairsCount} 项会话字段已保护 */`);
    }
    return parts.join('; ');
  }
  // Mask any long token-like sequence even when invalid/incomplete
  return trimmed.replace(/[A-Za-z0-9%+/=_-]{10,}/g, (match) =>
    maskSecretToken(match, 3, 2)
  );
}

export const LoginModal: React.FC = () => {
  const prefersReducedMotion = useAppReducedMotion();
  const pillTransition = getPillTransition(prefersReducedMotion);

  const loginModalOpen = usePlayerStore((s) => s.loginModalOpen);
  const loginModalPlatform = usePlayerStore((s) => s.loginModalPlatform);
  const themeMode = usePlayerStore((s) => s.themeMode);
  const setLoginModalOpen = usePlayerStore((s) => s.setLoginModalOpen);
  const setLoginModalPlatform = usePlayerStore((s) => s.setLoginModalPlatform);
  const userProfile = usePlayerStore((s) => s.userProfile);
  const neteaseUserProfile = usePlayerStore((s) => s.neteaseUserProfile);
  const setUserProfile = usePlayerStore((s) => s.setUserProfile);
  const setNeteaseUserProfile = usePlayerStore((s) => s.setNeteaseUserProfile);
  const setLikedIds = usePlayerStore((s) => s.setLikedIds);
  const setNeteaseLikedIds = usePlayerStore((s) => s.setNeteaseLikedIds);

  const [qqMode, setQqMode] = useState<QqSubMode>('qq');
  const [neteaseMode, setNeteaseMode] = useState<NeteaseSubMode>('qr');
  const [qrImage, setQrImage] = useState<string>('');
  const [status, setStatus] = useState<QrPollStatus>('waiting');
  const [message, setMessage] = useState<string>('正在获取安全登录二维码...');
  const [loadingQr, setLoadingQr] = useState<boolean>(false);
  const [syncingLibrary, setSyncingLibrary] = useState<boolean>(false);

  // NetEase MUSIC_U Cookie quick login state (masked by default for screen/recording privacy)
  const [cookieInput, setCookieInput] = useState<string>('');
  const [cookieRevealed, setCookieRevealed] = useState<boolean>(false);
  const [cookieSubmitting, setCookieSubmitting] = useState<boolean>(false);
  const [cookieError, setCookieError] = useState<string | null>(null);
  const [cookieSuccess, setCookieSuccess] = useState<boolean>(false);
  const [refreshSpinning, setRefreshSpinning] = useState<boolean>(false);

  const pollTimerRef = useRef<number | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const refreshSpinTimerRef = useRef<number | null>(null);
  const lastRefreshAtRef = useRef<number>(0);
  const sessionSeqRef = useRef<number>(0);
  const pollInFlightRef = useRef<boolean>(false);
  const confirmedSeqRef = useRef<number>(0);
  const transientErrorCountRef = useRef<number>(0);
  const cookieTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const backdropPointerDownOnSelfRef = useRef<boolean>(false);

  const parsedCookie = useMemo(
    () => parseNeteaseCookieInput(cookieInput),
    [cookieInput]
  );
  const maskedCookiePreview = useMemo(
    () => buildMaskedCookieDisplay(cookieInput, parsedCookie),
    [cookieInput, parsedCookie]
  );

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    pollInFlightRef.current = false;
  }, []);

  useEffect(() => {
    return () => {
      if (refreshSpinTimerRef.current !== null) {
        window.clearTimeout(refreshSpinTimerRef.current);
        refreshSpinTimerRef.current = null;
      }
    };
  }, []);

  const syncPlatformLibrary = useCallback(
    async (platform: MusicPlatform, expectedSeq: number) => {
      if (expectedSeq !== sessionSeqRef.current) return;
      setSyncingLibrary(true);
      try {
        const lib = await catalogGetLibrary({ platform, force: true });
        if (expectedSeq !== sessionSeqRef.current) return;
        if (lib.likedSongs && lib.likedSongs.length > 0) {
          const ids = lib.likedSongs.map((song) => song.id);
          if (platform === 'netease') {
            setNeteaseLikedIds(ids);
          } else {
            setLikedIds(ids);
          }
        }
        window.dispatchEvent(
          new CustomEvent('scaiom:library-synced', {
            detail: { platform, library: lib },
          })
        );
      } catch {
        // Non-fatal: user is already logged in
      } finally {
        if (expectedSeq === sessionSeqRef.current) {
          setSyncingLibrary(false);
        }
      }
    },
    [setLikedIds, setNeteaseLikedIds]
  );

  const startSerialQrPolling = useCallback(
    (
      seq: number,
      platform: MusicPlatform,
      pollOnce: () => Promise<{
        status: QrPollStatus;
        message?: string;
        profile?: typeof userProfile;
      }>,
      applyProfile: (profile: NonNullable<typeof userProfile>) => void
    ) => {
      const scheduleNext = (delayMs: number) => {
        if (
          seq !== sessionSeqRef.current ||
          confirmedSeqRef.current === seq
        ) {
          return;
        }
        if (pollTimerRef.current !== null) {
          window.clearTimeout(pollTimerRef.current);
        }
        pollTimerRef.current = window.setTimeout(() => {
          pollTimerRef.current = null;
          void runSinglePoll();
        }, delayMs);
      };

      const runSinglePoll = async () => {
        if (
          seq !== sessionSeqRef.current ||
          confirmedSeqRef.current === seq ||
          pollInFlightRef.current
        ) {
          return;
        }
        pollInFlightRef.current = true;
        try {
          const poll = await pollOnce();
          if (
            seq !== sessionSeqRef.current ||
            confirmedSeqRef.current === seq
          ) {
            return;
          }
          transientErrorCountRef.current = 0;

          if (poll.status === 'confirmed') {
            confirmedSeqRef.current = seq;
            stopPolling();
            setStatus('confirmed');
            if (poll.message) setMessage(poll.message);
            if (poll.profile) {
              applyProfile(poll.profile);
              window.dispatchEvent(
                new CustomEvent('scaiom:auth-changed', {
                  detail: { platform, profile: poll.profile },
                })
              );
            }
            await syncPlatformLibrary(platform, seq);
            if (seq !== sessionSeqRef.current) return;
            closeTimerRef.current = window.setTimeout(() => {
              if (seq !== sessionSeqRef.current) return;
              setLoginModalOpen(false);
            }, 850);
            return;
          }

          setStatus(poll.status);
          if (poll.message) setMessage(poll.message);

          if (poll.status === 'waiting' || poll.status === 'scanned') {
            scheduleNext(2000);
          } else {
            stopPolling();
          }
        } catch {
          if (
            seq !== sessionSeqRef.current ||
            confirmedSeqRef.current === seq
          ) {
            return;
          }
          transientErrorCountRef.current += 1;
          if (transientErrorCountRef.current <= 2) {
            scheduleNext(2000 + transientErrorCountRef.current * 600);
          } else {
            setStatus('error');
            setMessage('网络连续波动，请点击刷新重试');
            stopPolling();
          }
        } finally {
          if (seq === sessionSeqRef.current) {
            pollInFlightRef.current = false;
          }
        }
      };

      scheduleNext(2000);
    },
    [setLoginModalOpen, stopPolling, syncPlatformLibrary]
  );

  const fetchQqQr = useCallback(
    async (type: QqSubMode) => {
      stopPolling();
      const seq = ++sessionSeqRef.current;
      confirmedSeqRef.current = 0;
      transientErrorCountRef.current = 0;
      setQrImage('');
      setSyncingLibrary(false);
      setLoadingQr(true);
      setStatus('waiting');
      setMessage(
        type === 'qq'
          ? '正在生成 QQ 安全登录二维码...'
          : '正在生成微信安全登录二维码...'
      );

      try {
        const res = await authGetQr(type);
        if (seq !== sessionSeqRef.current) return;

        setQrImage(normalizeQrSrc(res.qrImage));
        setLoadingQr(false);
        setStatus('waiting');
        setMessage(
          type === 'qq'
            ? '打开手机 QQ 扫一扫'
            : '打开手机微信扫一扫'
        );

        startSerialQrPolling(
          seq,
          'qq',
          () => authPollQr(type, res.token),
          setUserProfile
        );
      } catch (err) {
        if (seq !== sessionSeqRef.current) return;
        setQrImage('');
        setLoadingQr(false);
        setStatus('error');
        setMessage(
          err instanceof Error && err.message
            ? `获取二维码失败：${err.message}`
            : '暂时无法获取登录二维码，请稍后重试'
        );
      }
    },
    [setUserProfile, startSerialQrPolling, stopPolling]
  );

  const fetchNeteaseQr = useCallback(async () => {
    stopPolling();
    const seq = ++sessionSeqRef.current;
    confirmedSeqRef.current = 0;
    transientErrorCountRef.current = 0;
    setQrImage('');
    setSyncingLibrary(false);
    setLoadingQr(true);
    setStatus('waiting');
    setMessage('正在生成网易云音乐安全登录二维码...');

    try {
      const res = await neteaseAuthGetQr();
      if (seq !== sessionSeqRef.current) return;

      setQrImage(normalizeQrSrc(res.qrImage));
      setLoadingQr(false);
      setStatus('waiting');
      setMessage('打开网易云音乐 App 扫一扫');

      startSerialQrPolling(
        seq,
        'netease',
        () => neteaseAuthPollQr(res.token),
        setNeteaseUserProfile
      );
    } catch (err) {
      if (seq !== sessionSeqRef.current) return;
      setQrImage('');
      setLoadingQr(false);
      setStatus('error');
      setMessage(
        err instanceof Error && err.message
          ? `获取网易云二维码失败：${err.message}`
          : '暂时无法获取网易云二维码，可切换粘贴 MUSIC_U Cookie 登录'
      );
    }
  }, [setNeteaseUserProfile, startSerialQrPolling, stopPolling]);

  // Trigger appropriate QR session when modal opens or tab changes
  useEffect(() => {
    if (!loginModalOpen) {
      sessionSeqRef.current += 1;
      confirmedSeqRef.current = 0;
      stopPolling();
      setQrImage('');
      setLoadingQr(false);
      setSyncingLibrary(false);
      setCookieRevealed(false);
      setCookieSubmitting(false);
      setCookieError(null);
      setCookieSuccess(false);
      return;
    }

    setCookieSubmitting(false);
    setCookieError(null);
    setCookieSuccess(false);

    if (loginModalPlatform === 'qq') {
      void fetchQqQr(qqMode);
    } else if (neteaseMode === 'qr') {
      void fetchNeteaseQr();
    } else {
      sessionSeqRef.current += 1;
      confirmedSeqRef.current = 0;
      stopPolling();
      setQrImage('');
      setLoadingQr(false);
      setSyncingLibrary(false);
    }

    return () => {
      sessionSeqRef.current += 1;
      stopPolling();
    };
  }, [
    loginModalOpen,
    loginModalPlatform,
    qqMode,
    neteaseMode,
    fetchQqQr,
    fetchNeteaseQr,
    stopPolling,
  ]);

  // Capture Escape key so closing LoginModal never dismisses LyricsStage behind it
  useEffect(() => {
    if (!loginModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setLoginModalOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [loginModalOpen, setLoginModalOpen]);

  const handleCookiePasteClipboard = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (!text || !text.trim()) {
        setCookieError('剪贴板当前为空，请先复制包含 MUSIC_U 的 Cookie');
        return;
      }
      setCookieInput(text.trim());
      setCookieRevealed(false);
      setCookieError(null);
    } catch {
      setCookieError('无法直接读取剪贴板，请点击下方输入框按 Ctrl+V 粘贴');
      cookieTextareaRef.current?.focus();
    }
  };

  const handleCookieSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (parsedCookie.status === 'empty') {
      setCookieError('请先粘贴包含 MUSIC_U 的网易云 Cookie');
      return;
    }
    if (parsedCookie.status !== 'valid' || !parsedCookie.normalizedCookie) {
      setCookieError(
        parsedCookie.hint || '未检测到有效的 MUSIC_U 令牌，请检查格式'
      );
      return;
    }
    stopPolling();
    const seq = ++sessionSeqRef.current;
    setCookieSubmitting(true);
    setCookieError(null);
    setCookieSuccess(false);
    try {
      const profile = await neteaseAuthLoginCookie(
        parsedCookie.normalizedCookie
      );
      if (seq !== sessionSeqRef.current) return;
      setNeteaseUserProfile(profile);
      setCookieSuccess(true);
      setCookieInput('');
      setCookieRevealed(false);
      window.dispatchEvent(
        new CustomEvent('scaiom:auth-changed', {
          detail: { platform: 'netease', profile },
        })
      );
      await syncPlatformLibrary('netease', seq);
      if (seq !== sessionSeqRef.current) return;
      closeTimerRef.current = window.setTimeout(() => {
        if (seq !== sessionSeqRef.current) return;
        setLoginModalOpen(false);
      }, 850);
    } catch (err) {
      if (seq !== sessionSeqRef.current) return;
      setCookieError(
        err instanceof Error && err.message
          ? err.message
          : 'Cookie 验证失败，请确认包含有效的 MUSIC_U 字段'
      );
    } finally {
      if (seq === sessionSeqRef.current) {
        setCookieSubmitting(false);
      }
    }
  };

  const isNeteaseTab = loginModalPlatform === 'netease';
  const currentTabProfile = isNeteaseTab ? neteaseUserProfile : userProfile;
  const isExpiredOrError =
    status === 'expired' || status === 'refused' || status === 'error';
  const isRefreshLocked =
    loadingQr || status === 'confirmed' || syncingLibrary;
  const qrOverlayState: 'none' | 'scanned' | 'confirmed' | 'error' =
    status === 'scanned'
      ? 'scanned'
      : status === 'confirmed'
        ? 'confirmed'
        : isExpiredOrError && !loadingQr
          ? 'error'
          : 'none';

  const platformAuraColor = isNeteaseTab
    ? '#fb7185'
    : qqMode === 'wx'
      ? '#4ade80'
      : '#60a5fa';
  const qrAuraColor =
    status === 'confirmed'
      ? '#34d399'
      : status === 'scanned'
        ? '#38bdf8'
        : platformAuraColor;

  const handleManualRefresh = useCallback(() => {
    if (loadingQr || status === 'confirmed' || syncingLibrary) return;
    const now = Date.now();
    if (now - lastRefreshAtRef.current < 600) return;
    lastRefreshAtRef.current = now;

    setRefreshSpinning(true);
    if (refreshSpinTimerRef.current !== null) {
      window.clearTimeout(refreshSpinTimerRef.current);
    }
    refreshSpinTimerRef.current = window.setTimeout(() => {
      refreshSpinTimerRef.current = null;
      setRefreshSpinning(false);
    }, 520);

    if (isNeteaseTab) {
      void fetchNeteaseQr();
    } else {
      void fetchQqQr(qqMode);
    }
  }, [
    fetchNeteaseQr,
    fetchQqQr,
    isNeteaseTab,
    loadingQr,
    qqMode,
    status,
    syncingLibrary,
  ]);

  return (
    <AnimatePresence>
      {loginModalOpen && (
        <motion.div
          key="login-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="login-modal-title"
          initial={{ opacity: 0 }}
          animate={{
            opacity: 1,
            transition: {
              duration: prefersReducedMotion ? 0.08 : 0.18,
              ease: EASE_OUT_CUBIC,
            },
          }}
          exit={{
            opacity: 0,
            transition: {
              duration: prefersReducedMotion ? 0.06 : 0.13,
              ease: EASE_OUT_CUBIC,
            },
          }}
          className="fixed inset-0 z-[90] flex items-center justify-center p-6 select-none"
          onMouseDown={(e) => {
            backdropPointerDownOnSelfRef.current = e.target === e.currentTarget;
          }}
          onClick={(e) => {
            if (
              backdropPointerDownOnSelfRef.current &&
              e.target === e.currentTarget
            ) {
              setLoginModalOpen(false);
            }
            backdropPointerDownOnSelfRef.current = false;
          }}
          style={{
            background:
              themeMode === 'light'
                ? 'var(--backdrop-scrim, radial-gradient(ellipse 68% 58% at 50% 45%, rgba(26, 38, 66, 0.16) 0%, rgba(16, 25, 48, 0.32) 100%))'
                : 'var(--backdrop-scrim, radial-gradient(ellipse 68% 58% at 50% 45%, rgba(8, 12, 24, 0.40) 0%, rgba(3, 6, 14, 0.68) 100%))',
            backdropFilter: 'blur(14px) saturate(150%)',
            WebkitBackdropFilter: 'blur(14px) saturate(150%)',
          }}
        >
          <motion.div
            key="login-modal-panel"
            initial={
              prefersReducedMotion
                ? { opacity: 0 }
                : { opacity: 0, scale: 0.96, y: 8 }
            }
            animate={
              prefersReducedMotion
                ? { opacity: 1, transition: { duration: 0.08 } }
                : {
                    opacity: 1,
                    scale: 1,
                    y: 0,
                    transition: { duration: 0.21, ease: EASE_OUT_CUBIC },
                  }
            }
            exit={
              prefersReducedMotion
                ? { opacity: 0, transition: { duration: 0.06 } }
                : {
                    opacity: 0,
                    scale: 0.975,
                    y: 4,
                    transition: { duration: 0.135, ease: EASE_OUT_CUBIC },
                  }
            }
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            className="relative w-full max-w-[432px] overflow-hidden rounded-[26px] p-6"
            style={{
              background:
                themeMode === 'light'
                  ? 'var(--glass-modal-bg, linear-gradient(160deg, rgba(253, 254, 255, 0.85) 0%, rgba(244, 247, 254, 0.83) 100%))'
                  : 'var(--glass-modal-bg, linear-gradient(160deg, rgba(22, 27, 44, 0.82) 0%, rgba(14, 18, 30, 0.86) 100%))',
              border: '1px solid var(--glass-border-strong)',
              backdropFilter: 'blur(40px) saturate(195%)',
              WebkitBackdropFilter: 'blur(40px) saturate(195%)',
              boxShadow:
                'var(--glass-highlight), var(--glass-shadow-float, var(--glass-shadow))',
              transformOrigin: 'center center',
            }}
          >
        {/* Subtle ambient corner glow inside modal */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -right-14 -top-14 h-48 w-48 rounded-full opacity-35 blur-3xl"
          style={{
            background: isNeteaseTab
              ? 'radial-gradient(circle, rgba(244, 63, 94, 0.58), transparent 70%)'
              : qqMode === 'wx'
                ? 'radial-gradient(circle, rgba(74, 222, 128, 0.55), transparent 70%)'
                : 'radial-gradient(circle, rgba(52, 211, 153, 0.5), transparent 70%)',
            transition: 'opacity 320ms var(--ease-out)',
          }}
        />

        {/* Close Button */}
        <button
          type="button"
          onClick={() => setLoginModalOpen(false)}
          aria-label="关闭登录弹窗"
          className="btn-press btn-press-icon absolute right-4 top-4 flex h-8 w-8 items-center justify-center rounded-full text-[var(--text-tertiary)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]"
        >
          <X className="h-4 w-4" strokeWidth={2} />
        </button>

        {/* Header */}
        <div className="flex flex-col items-center text-center">
          <div
            className="mb-3 flex h-11 w-11 items-center justify-center rounded-[14px] border border-[var(--glass-border-strong)]"
            style={{
              background:
                'linear-gradient(135deg, var(--accent-soft) 0%, rgba(255,255,255,0.12) 100%)',
              boxShadow: 'var(--glass-highlight)',
            }}
          >
            <Sparkles
              className="h-5 w-5 text-[var(--text-primary)]"
              strokeWidth={1.85}
            />
          </div>
          <h2
            id="login-modal-title"
            className="text-[18px] font-semibold tracking-[-0.015em] text-[var(--text-primary)]"
          >
            账号登录
          </h2>
        </div>

        {/* Top-Level Platform Switcher: QQ 音乐 | 网易云音乐 */}
        <div
          role="tablist"
          aria-label="选择登录平台"
          className="relative mt-4 grid grid-cols-2 gap-1 rounded-[14px] p-1"
          style={{
            background: 'var(--glass-bg-inset, var(--glass-bg))',
            border: '1px solid var(--glass-border)',
          }}
        >
          {(
            [
              {
                id: 'qq' as const,
                label: 'QQ 音乐',
                dot: '#34d399',
                logged: Boolean(userProfile),
              },
              {
                id: 'netease' as const,
                label: '网易云音乐',
                dot: '#fb7185',
                logged: Boolean(neteaseUserProfile),
              },
            ] as const
          ).map((tab) => {
            const active = loginModalPlatform === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setLoginModalPlatform(tab.id)}
                className="btn-press relative z-10 flex items-center justify-center gap-1.5 rounded-[10px] py-2 text-[13px] font-medium"
                style={{
                  color: active
                    ? 'var(--text-primary)'
                    : 'var(--text-secondary)',
                }}
              >
                {active && (
                  <motion.span
                    layoutId="login-platform-tab"
                    aria-hidden="true"
                    transition={pillTransition}
                    className="pointer-events-none absolute inset-0 rounded-[10px] bg-[var(--glass-bg-active)] border border-[var(--glass-border-strong)]"
                    style={{
                      borderRadius: 10,
                      boxShadow: 'var(--glass-highlight)',
                    }}
                  />
                )}
                <span
                  className="relative z-10 flex items-center justify-center"
                  style={{ color: tab.dot }}
                >
                  <PlatformGlyph platform={tab.id} className="w-3.5 h-3.5" />
                </span>
                <span className="relative z-10">{tab.label}</span>
                {tab.logged && (
                  <span
                    title="已登录"
                    className="relative z-10 h-1.5 w-1.5 rounded-full"
                    style={{ backgroundColor: tab.dot }}
                  />
                )}
              </button>
            );
          })}
        </div>

        {/* Active Account Reminder Pill when already logged in on this platform */}
        {currentTabProfile && (
          <div
            className="mt-3 flex items-center justify-center gap-2 rounded-[12px] border border-[var(--glass-border)] px-3 py-1.5 text-[11.5px] text-[var(--text-secondary)]"
            style={{ background: 'var(--glass-bg-inset, var(--glass-bg))' }}
          >
            <img
              src={currentTabProfile.avatar}
              alt={currentTabProfile.nickname}
              className="h-4 w-4 rounded-full object-cover"
            />
            <span className="truncate">
              当前已登录{' '}
              <strong className="font-semibold text-[var(--text-primary)]">
                {currentTabProfile.nickname}
              </strong>
              ，重新授权将切换该平台账号
            </span>
          </div>
        )}

        {/* Sub-Mode Switcher (demoted centered lightweight pill for clear visual hierarchy) */}
        <div className="mt-3 flex justify-center">
          {!isNeteaseTab ? (
            <div
              role="tablist"
              aria-label="QQ 音乐登录方式"
              className="inline-flex items-center gap-0.5 rounded-full p-0.5"
              style={{
                background: 'var(--glass-bg-inset, var(--glass-bg))',
                border: '1px solid var(--glass-border)',
              }}
            >
              {(
                [
                  { id: 'qq' as const, label: 'QQ 扫码', dot: '#60a5fa' },
                  { id: 'wx' as const, label: '微信扫码', dot: '#4ade80' },
                ] as const
              ).map((opt) => {
                const active = qqMode === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setQqMode(opt.id)}
                    className="btn-press relative rounded-full px-3.5 py-1 text-[11.5px] font-medium flex items-center justify-center gap-1.5"
                    style={{
                      color: active
                        ? 'var(--text-primary)'
                        : 'var(--text-tertiary)',
                    }}
                  >
                    {active && (
                      <motion.span
                        layoutId="login-qq-submode"
                        aria-hidden="true"
                        transition={pillTransition}
                        className="pointer-events-none absolute inset-0 rounded-full bg-[var(--glass-bg-active)] border border-[var(--glass-border-strong)]"
                        style={{ borderRadius: 9999 }}
                      />
                    )}
                    <span
                      className="relative z-10 h-1.5 w-1.5 rounded-full"
                      style={{
                        background: opt.dot,
                        opacity: active ? 1 : 0.45,
                      }}
                    />
                    <span className="relative z-10">{opt.label}</span>
                  </button>
                );
              })}
            </div>
          ) : (
            <div
              role="tablist"
              aria-label="网易云音乐登录方式"
              className="inline-flex items-center gap-0.5 rounded-full p-0.5"
              style={{
                background: 'var(--glass-bg-inset, var(--glass-bg))',
                border: '1px solid var(--glass-border)',
              }}
            >
              {(
                [
                  { id: 'qr' as const, label: '网易云 App 扫码', icon: QrCode },
                  {
                    id: 'cookie' as const,
                    label: 'MUSIC_U Cookie',
                    icon: KeyRound,
                  },
                ] as const
              ).map((opt) => {
                const active = neteaseMode === opt.id;
                const Icon = opt.icon;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setNeteaseMode(opt.id)}
                    className="btn-press relative rounded-full px-3.5 py-1 text-[11.5px] font-medium flex items-center justify-center gap-1.5"
                    style={{
                      color: active
                        ? 'var(--text-primary)'
                        : 'var(--text-tertiary)',
                    }}
                  >
                    {active && (
                      <motion.span
                        layoutId="login-netease-submode"
                        aria-hidden="true"
                        transition={pillTransition}
                        className="pointer-events-none absolute inset-0 rounded-full bg-[var(--glass-bg-active)] border border-[var(--glass-border-strong)]"
                        style={{ borderRadius: 9999 }}
                      />
                    )}
                    <Icon className="relative z-10 h-3 w-3 opacity-80" />
                    <span className="relative z-10">{opt.label}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Body: QR Stage or NetEase Cookie Form */}
        {isNeteaseTab && neteaseMode === 'cookie' ? (
          <form onSubmit={handleCookieSubmit} className="mt-4 space-y-3">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="netease-cookie-input"
                  className="text-[12px] font-medium text-[var(--text-secondary)]"
                >
                  网易云 Cookie 凭据（支持完整串 / DevTools 行 / 裸{' '}
                  <code className="font-mono text-[11px] text-[var(--text-primary)]">
                    MUSIC_U
                  </code>
                  ）
                </label>

                {/* Compact Frosted Privacy & Paste Toolbar */}
                <div
                  className="inline-flex shrink-0 items-center gap-0.5 rounded-full border border-[var(--glass-border)] p-0.5"
                  style={{
                    background: 'var(--glass-bg-inset, var(--glass-bg))',
                  }}
                >
                  <button
                    type="button"
                    onClick={() => void handleCookiePasteClipboard()}
                    title="从剪贴板一键粘贴"
                    className="btn-press inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    <ClipboardPaste className="h-3 w-3" strokeWidth={1.85} />
                    <span>粘贴</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setCookieRevealed((prev) => !prev)}
                    disabled={!cookieInput.trim()}
                    title={
                      cookieRevealed
                        ? '切换为隐私掩码脱敏显示'
                        : '临时显示完整明文并编辑'
                    }
                    className="btn-press inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-38"
                  >
                    {cookieRevealed ? (
                      <>
                        <EyeOff className="h-3 w-3" strokeWidth={1.85} />
                        <span>掩码</span>
                      </>
                    ) : (
                      <>
                        <Eye className="h-3 w-3" strokeWidth={1.85} />
                        <span>明文</span>
                      </>
                    )}
                  </button>
                  {cookieInput.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setCookieInput('');
                        setCookieRevealed(false);
                        setCookieError(null);
                        cookieTextareaRef.current?.focus();
                      }}
                      title="清空输入"
                      aria-label="清空 Cookie 输入"
                      className="btn-press inline-flex items-center justify-center rounded-full px-1.5 py-0.5 text-[11px] text-[var(--text-tertiary)] hover:bg-[var(--glass-bg-hover)] hover:text-rose-400"
                    >
                      <Trash2 className="h-3 w-3" strokeWidth={1.85} />
                    </button>
                  )}
                </div>
              </div>

              <textarea
                ref={cookieTextareaRef}
                id="netease-cookie-input"
                rows={4}
                readOnly={!cookieRevealed && cookieInput.trim().length > 0}
                value={
                  !cookieRevealed && cookieInput.trim().length > 0
                    ? maskedCookiePreview
                    : cookieInput
                }
                onPaste={(e) => {
                  if (!cookieRevealed && cookieInput.trim().length > 0) {
                    e.preventDefault();
                    const pasted = e.clipboardData.getData('text');
                    if (pasted) {
                      setCookieInput(pasted);
                      if (cookieError) setCookieError(null);
                    }
                  }
                }}
                onKeyDown={(e) => {
                  if (
                    !cookieRevealed &&
                    cookieInput.trim().length > 0 &&
                    (e.key === 'Backspace' || e.key === 'Delete')
                  ) {
                    e.preventDefault();
                    setCookieInput('');
                    if (cookieError) setCookieError(null);
                  }
                }}
                onChange={(e) => {
                  setCookieInput(e.target.value);
                  if (cookieError) setCookieError(null);
                }}
                placeholder="粘贴 MUSIC_U=00C98A...、DevTools 表格行或完整纯令牌值"
                className="w-full resize-none rounded-[14px] border border-[var(--glass-border-strong)] p-3 text-[12.5px] font-mono leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:border-rose-400/55 focus:bg-[var(--glass-bg-hover)] focus:outline-none select-text"
                style={{ background: 'var(--glass-bg-inset, var(--glass-bg))' }}
              />

              {/* Local Pre-Validation & Mask Status Pill */}
              {parsedCookie.status === 'valid' && (
                <div className="flex items-center justify-between gap-2 rounded-[11px] border border-emerald-400/30 bg-emerald-500/10 px-2.5 py-1.5 text-[11.5px] text-emerald-600 dark:text-emerald-300">
                  <span className="inline-flex min-w-0 items-center gap-1.5">
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">
                      已识别有效 MUSIC_U 令牌（
                      {cookieRevealed ? '明文编辑中' : '掩码保护中'}）
                    </span>
                  </span>
                  {parsedCookie.fixLabel && (
                    <span className="shrink-0 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10.5px] font-medium">
                      {parsedCookie.fixLabel}
                    </span>
                  )}
                </div>
              )}

              {parsedCookie.status === 'invalid' && (
                <div className="flex items-start gap-2 rounded-[11px] border border-amber-400/35 bg-amber-500/10 px-2.5 py-1.5 text-[11.5px] text-amber-600 dark:text-amber-300">
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{parsedCookie.hint}</span>
                </div>
              )}
            </div>

            {cookieError && (
              <div className="flex items-start gap-2 rounded-[12px] border border-rose-400/35 bg-rose-500/10 px-3 py-2 text-[12px] text-rose-500 dark:text-rose-300">
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{cookieError}</span>
              </div>
            )}

            {cookieSuccess && (
              <div className="flex items-center gap-2 rounded-[12px] border border-emerald-400/35 bg-emerald-500/10 px-3 py-2 text-[12px] text-emerald-600 dark:text-emerald-300">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                <span>
                  {syncingLibrary
                    ? '验证成功，正在同步网易云曲库与红心...'
                    : '网易云登录成功！'}
                </span>
              </div>
            )}

            <button
              type="submit"
              disabled={cookieSubmitting || parsedCookie.status !== 'valid'}
              className="btn-press flex w-full items-center justify-center gap-2 rounded-[14px] py-2.5 text-[13px] font-semibold text-white shadow-lg disabled:opacity-45"
              style={{
                background: 'linear-gradient(135deg, #e11d48 0%, #fb7185 100%)',
                boxShadow: '0 10px 26px -6px rgba(225, 29, 72, 0.45)',
              }}
            >
              {cookieSubmitting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>正在验证并同步曲库...</span>
                </>
              ) : (
                <>
                  <KeyRound className="h-4 w-4" />
                  <span>立即登录网易云音乐</span>
                </>
              )}
            </button>

            <p className="text-center text-[11px] leading-relaxed text-[var(--text-tertiary)]">
              在浏览器登录 music.163.com，打开开发者工具 → Application → Cookies 复制 MUSIC_U 值或整行粘贴即可
            </p>
          </form>
        ) : (
          <div className="mt-4 flex flex-col items-center">
            <div className="relative flex items-center justify-center">
              {/* Pure GPU (transform + opacity) Platform & Status Breathing Aura */}
              <motion.div
                aria-hidden="true"
                initial={false}
                animate={
                  prefersReducedMotion
                    ? {
                        scale: 1,
                        opacity:
                          status === 'confirmed'
                            ? 0.38
                            : status === 'scanned'
                              ? 0.34
                              : isExpiredOrError && !loadingQr
                                ? 0.08
                                : 0.22,
                      }
                    : status === 'confirmed'
                      ? { scale: 1.03, opacity: 0.42 }
                      : status === 'scanned'
                        ? {
                            scale: [0.99, 1.05, 0.99],
                            opacity: [0.26, 0.44, 0.26],
                          }
                        : isExpiredOrError && !loadingQr
                          ? { scale: 0.96, opacity: 0.08 }
                          : {
                              scale: [0.96, 1.04, 0.96],
                              opacity: [0.16, 0.34, 0.16],
                            }
                }
                transition={
                  prefersReducedMotion
                    ? { duration: 0.16 }
                    : status === 'confirmed' || (isExpiredOrError && !loadingQr)
                      ? { duration: 0.28, ease: EASE_OUT_CUBIC }
                      : status === 'scanned'
                        ? {
                            duration: 2.2,
                            repeat: Infinity,
                            ease: 'easeInOut',
                          }
                        : {
                            duration: 3.4,
                            repeat: Infinity,
                            ease: 'easeInOut',
                          }
                }
                className="pointer-events-none absolute -inset-3.5 rounded-[32px] blur-2xl"
                style={{
                  background: `radial-gradient(circle, ${qrAuraColor} 0%, transparent 72%)`,
                  willChange: 'transform, opacity',
                }}
              />

              {/* Outer Concentric Frosted Recessed Tray */}
              <div
                className="relative z-10 rounded-[24px] border border-[var(--glass-border-strong)] bg-[var(--glass-bg-inset,var(--glass-bg))] p-3"
                style={{
                  boxShadow:
                    themeMode === 'light'
                      ? 'inset 0 1px 2px rgba(22, 33, 58, 0.09), inset 0 -1px 0 rgba(255, 255, 255, 0.88), var(--glass-shadow-sm)'
                      : 'inset 0 1px 2px rgba(0, 0, 0, 0.18), inset 0 -1px 0 rgba(255, 255, 255, 0.08), var(--glass-shadow-sm)',
                }}
              >
                {/* Inner Concentric Soft-White Eye-Comfort QR Core */}
                <div
                  className="relative flex h-[188px] w-[188px] items-center justify-center overflow-hidden rounded-[14px] p-2.5"
                  style={{
                    background: themeMode === 'light' ? '#ffffff' : '#f5f7fc',
                    boxShadow:
                      themeMode === 'light'
                        ? 'inset 0 0 0 1px rgba(15, 23, 42, 0.07)'
                        : 'inset 0 0 0 1px rgba(15, 23, 42, 0.08)',
                  }}
                >
                  {loadingQr ? (
                    <div className="flex flex-col items-center gap-2 text-slate-500">
                      <Loader2
                        className="h-7 w-7 animate-spin text-slate-600"
                        strokeWidth={1.8}
                      />
                      <span className="text-[11.5px]">生成二维码中</span>
                    </div>
                  ) : qrImage ? (
                    <img
                      src={qrImage}
                      alt={
                        isNeteaseTab
                          ? '网易云音乐扫码登录二维码'
                          : qqMode === 'qq'
                            ? 'QQ 扫码登录二维码'
                            : '微信扫码登录二维码'
                      }
                      className="h-full w-full rounded-[8px] object-contain"
                    />
                  ) : (
                    <div className="text-[12px] text-slate-500">暂无二维码</div>
                  )}

                  {/* Interruptible QR status overlays with opacity + subtle blur bridge */}
                  <AnimatePresence mode="wait">
                    {qrOverlayState === 'scanned' && (
                      <motion.div
                        key="qr-scanned"
                        initial={
                          prefersReducedMotion
                            ? { opacity: 0 }
                            : { opacity: 0, scale: 0.97, filter: 'blur(2px)' }
                        }
                        animate={{ opacity: 1, scale: 1, filter: 'blur(0px)' }}
                        exit={
                          prefersReducedMotion
                            ? { opacity: 0 }
                            : { opacity: 0, scale: 0.98, filter: 'blur(2px)' }
                        }
                        transition={{ duration: 0.16, ease: EASE_OUT_CUBIC }}
                        className="absolute inset-0 flex flex-col items-center justify-center gap-2 rounded-[14px] bg-slate-950/[0.78] px-4 text-center backdrop-blur-md"
                        style={{ transformOrigin: 'center center' }}
                      >
                        <div className="flex h-11 w-11 items-center justify-center rounded-full bg-sky-400/20 text-sky-300">
                          <Smartphone className="h-5 w-5" strokeWidth={1.9} />
                        </div>
                        <p className="text-[13px] font-medium text-white">
                          已扫描成功
                        </p>
                        <p className="text-[11px] text-white/70">
                          请在手机端点击确认登录
                        </p>
                      </motion.div>
                    )}

                    {qrOverlayState === 'confirmed' && (
                      <motion.div
                        key="qr-confirmed"
                        initial={
                          prefersReducedMotion
                            ? { opacity: 0 }
                            : { opacity: 0, scale: 0.97, filter: 'blur(2px)' }
                        }
                        animate={{ opacity: 1, scale: 1, filter: 'blur(0px)' }}
                        exit={
                          prefersReducedMotion
                            ? { opacity: 0 }
                            : { opacity: 0, scale: 0.98, filter: 'blur(2px)' }
                        }
                        transition={{ duration: 0.16, ease: EASE_OUT_CUBIC }}
                        className="absolute inset-0 flex flex-col items-center justify-center gap-2 rounded-[14px] bg-slate-950/[0.82] px-4 text-center backdrop-blur-md"
                        style={{ transformOrigin: 'center center' }}
                      >
                        <div className="flex h-12 w-12 items-center justify-center rounded-full bg-emerald-400/20 text-emerald-300">
                          <CheckCircle2 className="h-6 w-6" strokeWidth={2} />
                        </div>
                        <p className="text-[13.5px] font-semibold text-white">
                          登录成功
                        </p>
                        <p className="text-[11px] text-white/75">
                          {syncingLibrary
                            ? '正在同步歌单与我喜欢...'
                            : '曲库已同步完成'}
                        </p>
                      </motion.div>
                    )}

                    {qrOverlayState === 'error' && (
                      <motion.div
                        key="qr-error"
                        initial={
                          prefersReducedMotion
                            ? { opacity: 0 }
                            : { opacity: 0, scale: 0.97, filter: 'blur(2px)' }
                        }
                        animate={{ opacity: 1, scale: 1, filter: 'blur(0px)' }}
                        exit={
                          prefersReducedMotion
                            ? { opacity: 0 }
                            : { opacity: 0, scale: 0.98, filter: 'blur(2px)' }
                        }
                        transition={{ duration: 0.16, ease: EASE_OUT_CUBIC }}
                        className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 rounded-[14px] bg-slate-950/[0.84] px-3.5 text-center backdrop-blur-md"
                        style={{ transformOrigin: 'center center' }}
                      >
                        <div
                          className={`flex h-10 w-10 items-center justify-center rounded-full ${
                            status === 'expired'
                              ? 'bg-amber-400/20 text-amber-300 ring-1 ring-amber-300/25'
                              : 'bg-rose-400/20 text-rose-300 ring-1 ring-rose-300/25'
                          }`}
                        >
                          {status === 'expired' ? (
                            <Clock3 className="h-5 w-5" strokeWidth={1.9} />
                          ) : status === 'refused' ? (
                            <XCircle className="h-5 w-5" strokeWidth={1.9} />
                          ) : (
                            <AlertCircle className="h-5 w-5" strokeWidth={1.9} />
                          )}
                        </div>
                        <div className="space-y-0.5">
                          <p className="text-[12.5px] font-semibold text-white">
                            {status === 'expired'
                              ? '二维码已过期'
                              : status === 'refused'
                                ? '已取消登录授权'
                                : '二维码获取或连接异常'}
                          </p>
                          <p className="text-[10.5px] leading-snug text-white/68">
                            {status === 'expired'
                              ? '安全有效期已过，请刷新重扫'
                              : status === 'refused'
                                ? '手机端已拒绝本次授权请求'
                                : isNeteaseTab
                                  ? '可刷新重试或改用 Cookie 登录'
                                  : '网络或接口波动，请刷新重试'}
                          </p>
                        </div>
                        <button
                          type="button"
                          disabled={isRefreshLocked}
                          onClick={handleManualRefresh}
                          className="btn-press mt-0.5 inline-flex items-center gap-1.5 rounded-full bg-white/[0.94] px-3.5 py-1.5 text-[11.5px] font-semibold text-slate-900 hover:bg-white disabled:opacity-50"
                        >
                          <RefreshCw
                            className={`h-3.5 w-3.5 ${
                              loadingQr || refreshSpinning ? 'animate-spin' : ''
                            }`}
                            strokeWidth={2.1}
                          />
                          <span>刷新二维码</span>
                        </button>
                        {isNeteaseTab && status === 'error' && (
                          <button
                            type="button"
                            onClick={() => setNeteaseMode('cookie')}
                            className="btn-press inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[10.5px] font-medium text-rose-200/90 hover:bg-white/10 hover:text-white"
                          >
                            <KeyRound className="h-3 w-3" strokeWidth={1.9} />
                            <span>切换 Cookie 登录</span>
                          </button>
                        )}
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>
              </div>
            </div>

            {/* Live Status Caption */}
            <div className="mt-3.5 flex items-center justify-center gap-1.5 text-center text-[12px] text-[var(--text-secondary)]">
              {status === 'waiting' && !loadingQr && (
                <span
                  aria-hidden="true"
                  className="inline-block h-1.5 w-1.5 rounded-full animate-interlude-dot"
                  style={{
                    background: isNeteaseTab
                      ? '#fb7185'
                      : qqMode === 'wx'
                        ? '#4ade80'
                        : '#60a5fa',
                  }}
                />
              )}
              <span>{message}</span>
            </div>

            {!isExpiredOrError && !loadingQr && status === 'waiting' && (
              <button
                type="button"
                disabled={isRefreshLocked}
                onClick={handleManualRefresh}
                className="btn-press mt-2 inline-flex items-center gap-1 rounded-full px-3 py-1 text-[11.5px] text-[var(--text-tertiary)] hover:bg-[var(--glass-bg)] hover:text-[var(--text-primary)] disabled:opacity-45"
              >
                <RefreshCw
                  className={`h-3 w-3 ${
                    loadingQr || refreshSpinning ? 'animate-spin' : ''
                  }`}
                />
                <span>手动刷新二维码</span>
              </button>
            )}
          </div>
        )}

        {/* Footer compliance reassurance */}
        <div className="mt-5 flex items-center justify-center gap-1.5 border-t border-[var(--glass-border)] pt-3.5 text-[11px] text-[var(--text-tertiary)]">
          <ShieldCheck className="h-3.5 w-3.5 shrink-0 opacity-80" />
          <span>
            {isTauriRuntime()
              ? '凭据仅加密保存于本机'
              : '浏览器预览模式'}
          </span>
        </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};

export default LoginModal;
