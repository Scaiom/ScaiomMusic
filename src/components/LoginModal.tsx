import React, { useCallback, useEffect, useRef, useState } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import {
  AlertCircle,
  CheckCircle2,
  KeyRound,
  Loader2,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Sparkles,
  X,
} from 'lucide-react';
import { getPillTransition } from '../constants/motion';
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

export const LoginModal: React.FC = () => {
  const prefersReducedMotion = useReducedMotion();
  const pillTransition = getPillTransition(prefersReducedMotion);

  const loginModalOpen = usePlayerStore((s) => s.loginModalOpen);
  const loginModalPlatform = usePlayerStore((s) => s.loginModalPlatform);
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

  // NetEase MUSIC_U Cookie quick login state
  const [cookieInput, setCookieInput] = useState<string>('');
  const [cookieSubmitting, setCookieSubmitting] = useState<boolean>(false);
  const [cookieError, setCookieError] = useState<string | null>(null);
  const [cookieSuccess, setCookieSuccess] = useState<boolean>(false);

  const pollTimerRef = useRef<number | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const sessionSeqRef = useRef<number>(0);

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const syncPlatformLibrary = useCallback(
    async (platform: MusicPlatform) => {
      setSyncingLibrary(true);
      try {
        const lib = await catalogGetLibrary({ platform, force: true });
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
        setSyncingLibrary(false);
      }
    },
    [setLikedIds, setNeteaseLikedIds]
  );

  const fetchQqQr = useCallback(
    async (type: QqSubMode) => {
      stopPolling();
      const seq = ++sessionSeqRef.current;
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
            ? '打开手机 QQ 扫一扫，同步您的绿钻与歌单'
            : '打开手机微信扫一扫，同步您的曲库与喜欢'
        );

        pollTimerRef.current = window.setInterval(async () => {
          if (seq !== sessionSeqRef.current) return;
          try {
            const poll = await authPollQr(type, res.token);
            if (seq !== sessionSeqRef.current) return;

            setStatus(poll.status);
            if (poll.message) setMessage(poll.message);

            if (poll.status === 'confirmed') {
              stopPolling();
              if (poll.profile) {
                setUserProfile(poll.profile);
                window.dispatchEvent(
                  new CustomEvent('scaiom:auth-changed', {
                    detail: { platform: 'qq', profile: poll.profile },
                  })
                );
              }
              await syncPlatformLibrary('qq');
              if (seq !== sessionSeqRef.current) return;
              closeTimerRef.current = window.setTimeout(() => {
                if (seq !== sessionSeqRef.current) return;
                setLoginModalOpen(false);
              }, 850);
            } else if (
              poll.status === 'expired' ||
              poll.status === 'refused' ||
              poll.status === 'error'
            ) {
              stopPolling();
            }
          } catch {
            if (seq !== sessionSeqRef.current) return;
            setStatus('error');
            setMessage('网络波动，请点击刷新重试');
            stopPolling();
          }
        }, 2000);
      } catch (err) {
        if (seq !== sessionSeqRef.current) return;
        setLoadingQr(false);
        setStatus('error');
        setMessage(
          err instanceof Error && err.message
            ? `获取二维码失败：${err.message}`
            : '暂时无法获取登录二维码，请稍后重试'
        );
      }
    },
    [setLoginModalOpen, setUserProfile, stopPolling, syncPlatformLibrary]
  );

  const fetchNeteaseQr = useCallback(async () => {
    stopPolling();
    const seq = ++sessionSeqRef.current;
    setLoadingQr(true);
    setStatus('waiting');
    setMessage('正在生成网易云音乐安全登录二维码...');

    try {
      const res = await neteaseAuthGetQr();
      if (seq !== sessionSeqRef.current) return;

      setQrImage(normalizeQrSrc(res.qrImage));
      setLoadingQr(false);
      setStatus('waiting');
      setMessage('打开手机网易云音乐 App 扫一扫，与 QQ 账号独立常驻');

      pollTimerRef.current = window.setInterval(async () => {
        if (seq !== sessionSeqRef.current) return;
        try {
          const poll = await neteaseAuthPollQr(res.token);
          if (seq !== sessionSeqRef.current) return;

          setStatus(poll.status);
          if (poll.message) setMessage(poll.message);

          if (poll.status === 'confirmed') {
            stopPolling();
            if (poll.profile) {
              setNeteaseUserProfile(poll.profile);
              window.dispatchEvent(
                new CustomEvent('scaiom:auth-changed', {
                  detail: { platform: 'netease', profile: poll.profile },
                })
              );
            }
            await syncPlatformLibrary('netease');
            if (seq !== sessionSeqRef.current) return;
            closeTimerRef.current = window.setTimeout(() => {
              if (seq !== sessionSeqRef.current) return;
              setLoginModalOpen(false);
            }, 850);
          } else if (
            poll.status === 'expired' ||
            poll.status === 'refused' ||
            poll.status === 'error'
          ) {
            stopPolling();
          }
        } catch {
          if (seq !== sessionSeqRef.current) return;
          setStatus('error');
          setMessage('网络波动，请点击刷新重试');
          stopPolling();
        }
      }, 2000);
    } catch (err) {
      if (seq !== sessionSeqRef.current) return;
      setLoadingQr(false);
      setStatus('error');
      setMessage(
        err instanceof Error && err.message
          ? `获取网易云二维码失败：${err.message}`
          : '暂时无法获取网易云二维码，可切换粘贴 MUSIC_U Cookie 登录'
      );
    }
  }, [setLoginModalOpen, setNeteaseUserProfile, stopPolling, syncPlatformLibrary]);

  // Trigger appropriate QR session when modal opens or tab changes
  useEffect(() => {
    if (!loginModalOpen) {
      sessionSeqRef.current += 1;
      stopPolling();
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
      stopPolling();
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

  // Escape key closes modal
  useEffect(() => {
    if (!loginModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setLoginModalOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [loginModalOpen, setLoginModalOpen]);

  const handleCookieSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = cookieInput.trim();
    if (!cleaned) {
      setCookieError('请先粘贴包含 MUSIC_U 的网易云 Cookie');
      return;
    }
    stopPolling();
    const seq = ++sessionSeqRef.current;
    setCookieSubmitting(true);
    setCookieError(null);
    setCookieSuccess(false);
    try {
      const profile = await neteaseAuthLoginCookie(cleaned);
      if (seq !== sessionSeqRef.current) return;
      setNeteaseUserProfile(profile);
      setCookieSuccess(true);
      setCookieInput('');
      window.dispatchEvent(
        new CustomEvent('scaiom:auth-changed', {
          detail: { platform: 'netease', profile },
        })
      );
      await syncPlatformLibrary('netease');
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

  if (!loginModalOpen) return null;

  const isNeteaseTab = loginModalPlatform === 'netease';
  const currentTabProfile = isNeteaseTab ? neteaseUserProfile : userProfile;
  const isExpiredOrError =
    status === 'expired' || status === 'refused' || status === 'error';

  const handleManualRefresh = () => {
    if (isNeteaseTab) {
      void fetchNeteaseQr();
    } else {
      void fetchQqQr(qqMode);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="login-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-6 select-none"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          setLoginModalOpen(false);
        }
      }}
      style={{
        background: 'rgba(6, 9, 16, 0.56)',
        backdropFilter: 'blur(16px) saturate(140%)',
        WebkitBackdropFilter: 'blur(16px) saturate(140%)',
      }}
    >
      <div
        className="popover-enter relative w-full max-w-[432px] overflow-hidden rounded-[28px] p-6"
        style={{
          background: 'var(--glass-bg-strong)',
          border: '1px solid var(--glass-border-strong)',
          backdropFilter: 'blur(40px) saturate(180%)',
          WebkitBackdropFilter: 'blur(40px) saturate(180%)',
          boxShadow:
            'var(--glass-highlight), 0 28px 72px rgba(4, 7, 16, 0.55)',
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
          className="btn-press absolute right-4 top-4 flex h-8 w-8 items-center justify-center rounded-full text-[var(--text-tertiary)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]"
        >
          <X className="h-4 w-4" strokeWidth={2} />
        </button>

        {/* Header */}
        <div className="flex flex-col items-center text-center">
          <div
            className="mb-3 flex h-11 w-11 items-center justify-center rounded-2xl border border-[var(--glass-border-strong)]"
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
            双平台账号登录
          </h2>
          <p className="mt-1 text-[12px] text-[var(--text-secondary)]">
            QQ 音乐与网易云音乐独立常驻，互不顶号
          </p>
        </div>

        {/* Top-Level Platform Switcher: QQ 音乐 | 网易云音乐 */}
        <div
          role="tablist"
          aria-label="选择登录平台"
          className="relative mt-4 grid grid-cols-2 gap-1 rounded-2xl p-1"
          style={{
            background: 'var(--glass-bg)',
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
                className="btn-press relative z-10 flex items-center justify-center gap-1.5 rounded-xl py-2 text-[13px] font-medium transition-colors"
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
                    className="pointer-events-none absolute inset-0 rounded-xl bg-[var(--glass-bg-active)] border border-[var(--glass-border-strong)] shadow-[var(--glass-highlight)]"
                    style={{ borderRadius: 12 }}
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
          <div className="mt-3 flex items-center justify-center gap-2 rounded-xl border border-[var(--glass-border)] bg-[var(--glass-bg)] px-3 py-1.5 text-[11.5px] text-[var(--text-secondary)]">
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

        {/* Sub-Mode Switcher */}
        {!isNeteaseTab ? (
          <div
            role="tablist"
            aria-label="QQ 音乐登录方式"
            className="mt-3.5 grid grid-cols-2 gap-1 rounded-xl p-1"
            style={{
              background: 'var(--glass-bg)',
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
                  className="btn-press relative rounded-lg py-1.5 text-[12px] font-medium flex items-center justify-center gap-1.5"
                  style={{
                    color: active
                      ? 'var(--text-primary)'
                      : 'var(--text-secondary)',
                  }}
                >
                  {active && (
                    <motion.span
                      layoutId="login-qq-submode"
                      aria-hidden="true"
                      transition={pillTransition}
                      className="pointer-events-none absolute inset-0 rounded-lg bg-[var(--glass-bg-active)] border border-[var(--glass-border-strong)]"
                      style={{ borderRadius: 8 }}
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
            className="mt-3.5 grid grid-cols-2 gap-1 rounded-xl p-1"
            style={{
              background: 'var(--glass-bg)',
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
                  className="btn-press relative rounded-lg py-1.5 text-[12px] font-medium flex items-center justify-center gap-1.5"
                  style={{
                    color: active
                      ? 'var(--text-primary)'
                      : 'var(--text-secondary)',
                  }}
                >
                  {active && (
                    <motion.span
                      layoutId="login-netease-submode"
                      aria-hidden="true"
                      transition={pillTransition}
                      className="pointer-events-none absolute inset-0 rounded-lg bg-[var(--glass-bg-active)] border border-[var(--glass-border-strong)]"
                      style={{ borderRadius: 8 }}
                    />
                  )}
                  <Icon className="relative z-10 h-3.5 w-3.5 opacity-80" />
                  <span className="relative z-10">{opt.label}</span>
                </button>
              );
            })}
          </div>
        )}

        {/* Body: QR Stage or NetEase Cookie Form */}
        {isNeteaseTab && neteaseMode === 'cookie' ? (
          <form onSubmit={handleCookieSubmit} className="mt-4 space-y-3.5">
            <div className="space-y-1.5">
              <label
                htmlFor="netease-cookie-input"
                className="block text-[12px] font-medium text-[var(--text-secondary)]"
              >
                粘贴网易云 Cookie（支持完整 Cookie 或单独 <code className="font-mono text-[11px] text-[var(--text-primary)]">MUSIC_U=...</code>）
              </label>
              <textarea
                id="netease-cookie-input"
                rows={4}
                value={cookieInput}
                onChange={(e) => {
                  setCookieInput(e.target.value);
                  if (cookieError) setCookieError(null);
                }}
                placeholder="例如：MUSIC_U=00C98A...; __csrf=..."
                className="w-full resize-none rounded-2xl border border-[var(--glass-border-strong)] bg-[var(--glass-bg)] p-3 text-[12.5px] font-mono leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:border-rose-400/55 focus:bg-[var(--glass-bg-hover)] focus:outline-none select-text"
              />
            </div>

            {cookieError && (
              <div className="flex items-start gap-2 rounded-xl border border-rose-400/35 bg-rose-500/10 px-3 py-2 text-[12px] text-rose-300">
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{cookieError}</span>
              </div>
            )}

            {cookieSuccess && (
              <div className="flex items-center gap-2 rounded-xl border border-emerald-400/35 bg-emerald-500/10 px-3 py-2 text-[12px] text-emerald-300">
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
              disabled={cookieSubmitting || !cookieInput.trim()}
              className="btn-press flex w-full items-center justify-center gap-2 rounded-2xl py-2.5 text-[13px] font-semibold text-white shadow-lg disabled:opacity-45"
              style={{
                background: 'linear-gradient(135deg, #e11d48 0%, #fb7185 100%)',
                boxShadow: '0 10px 26px -6px rgba(225, 29, 72, 0.55)',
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
              在浏览器登录 music.163.com，打开开发者工具 → Application → Cookies 复制 MUSIC_U 值粘贴即可
            </p>
          </form>
        ) : (
          <div className="mt-4 flex flex-col items-center">
            <div
              className="relative flex h-[204px] w-[204px] items-center justify-center overflow-hidden rounded-[22px] p-3"
              style={{
                background: 'rgba(255, 255, 255, 0.96)',
                border: '1px solid rgba(255, 255, 255, 0.72)',
                boxShadow:
                  '0 14px 36px -10px rgba(0, 0, 0, 0.35), 0 0 0 4px rgba(255,255,255,0.08)',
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
                  className="h-full w-full rounded-xl object-contain"
                />
              ) : (
                <div className="text-[12px] text-slate-500">暂无二维码</div>
              )}

              {/* Scanned awaiting phone confirmation overlay */}
              {status === 'scanned' && (
                <div
                  className="popover-enter absolute inset-0 flex flex-col items-center justify-center gap-2 bg-slate-950/[0.78] px-4 text-center backdrop-blur-md"
                  style={{ transformOrigin: 'center center' }}
                >
                  <div className="flex h-11 w-11 items-center justify-center rounded-full bg-sky-400/20 text-sky-300">
                    <Smartphone className="h-5 w-5" strokeWidth={1.9} />
                  </div>
                  <p className="text-[13px] font-medium text-white">已扫描成功</p>
                  <p className="text-[11px] text-white/70">
                    请在手机端点击确认登录
                  </p>
                </div>
              )}

              {/* Confirmed success overlay */}
              {status === 'confirmed' && (
                <div
                  className="popover-enter absolute inset-0 flex flex-col items-center justify-center gap-2 bg-slate-950/[0.82] px-4 text-center backdrop-blur-md"
                  style={{ transformOrigin: 'center center' }}
                >
                  <div className="flex h-12 w-12 items-center justify-center rounded-full bg-emerald-400/20 text-emerald-300">
                    <CheckCircle2 className="h-6 w-6" strokeWidth={2} />
                  </div>
                  <p className="text-[13.5px] font-semibold text-white">
                    登录成功
                  </p>
                  <p className="text-[11px] text-white/75">
                    {syncingLibrary ? '正在同步歌单与我喜欢...' : '曲库已同步完成'}
                  </p>
                </div>
              )}

              {/* Expired / Refused / Error overlay */}
              {isExpiredOrError && !loadingQr && (
                <div
                  className="popover-enter absolute inset-0 flex flex-col items-center justify-center gap-3 bg-slate-950/80 px-4 text-center backdrop-blur-md"
                  style={{ transformOrigin: 'center center' }}
                >
                  <p className="text-[12.5px] font-medium text-white/90">
                    {status === 'expired'
                      ? '二维码已过期'
                      : status === 'refused'
                        ? '已取消登录授权'
                        : '连接超时或出错'}
                  </p>
                  <button
                    type="button"
                    onClick={handleManualRefresh}
                    className="btn-press inline-flex items-center gap-1.5 rounded-full bg-white/[0.92] px-4 py-1.5 text-[12px] font-semibold text-slate-900 hover:bg-white"
                  >
                    <RefreshCw className="h-3.5 w-3.5" strokeWidth={2.1} />
                    <span>刷新二维码</span>
                  </button>
                </div>
              )}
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
                onClick={handleManualRefresh}
                className="btn-press mt-2 inline-flex items-center gap-1 rounded-full px-3 py-1 text-[11.5px] text-[var(--text-tertiary)] hover:bg-[var(--glass-bg)] hover:text-[var(--text-primary)]"
              >
                <RefreshCw className="h-3 w-3" />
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
              ? '官方直连鉴权，双平台凭据分文件加密保存于本机目录'
              : '浏览器预览模式：支持自动演示双平台扫码、Cookie 登录与曲库同步'}
          </span>
        </div>
      </div>
    </div>
  );
};

export default LoginModal;
