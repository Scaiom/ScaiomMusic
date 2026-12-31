import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  Crown,
  KeyRound,
  Layers,
  LogOut,
  QrCode,
  RadioTower,
  RefreshCw,
  UserRound,
} from 'lucide-react';
import {
  EASE_OUT_CUBIC,
  useAppReducedMotion,
} from '../constants/motion';
import {
  authGetStatus,
  authLogout,
  neteaseAuthGetStatus,
  neteaseAuthLogout,
} from '../services/api';
import { usePlayerStore } from '../store/playerStore';
import type { MusicPlatform, UserProfile } from '../types/music';
import { PlatformGlyph } from './PlatformBadge';
import {
  SETTINGS_TONE,
  SettingsSegmented,
  SettingsSwitch,
} from './settings/SettingsPrimitives';

const LOGOUT_CONFIRM_TIMEOUT_MS = 3500;
const KNOWN_AUTH_STORAGE_KEY = 'scaiom:known-authed-accounts-v1';

interface KnownAuthedAccount {
  nickname: string;
  uin: string;
}

interface ExpiredPlatformInfo {
  nickname: string;
  uin?: string;
  reason: 'expired' | 'guest';
  detectedAt: number;
}

function isGuestProfile(profile: UserProfile | null | undefined): boolean {
  if (!profile) return false;
  return (
    String(profile.loginType ?? '')
      .trim()
      .toLowerCase() === 'guest'
  );
}

function isAuthenticatedProfile(
  profile: UserProfile | null | undefined
): profile is UserProfile {
  if (!profile || isGuestProfile(profile)) return false;
  return Boolean(
    (profile.uin && String(profile.uin).trim()) ||
      (profile.nickname && profile.nickname.trim())
  );
}

function readKnownAuthedAccounts(): Partial<
  Record<MusicPlatform, KnownAuthedAccount>
> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(KNOWN_AUTH_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, Partial<KnownAuthedAccount>>;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: Partial<Record<MusicPlatform, KnownAuthedAccount>> = {};
    for (const p of ['qq', 'netease'] as const) {
      const entry = parsed[p];
      if (
        entry &&
        typeof entry.nickname === 'string' &&
        entry.nickname.trim()
      ) {
        out[p] = {
          nickname: entry.nickname.trim(),
          uin: typeof entry.uin === 'string' ? entry.uin.trim() : '',
        };
      }
    }
    return out;
  } catch {
    return {};
  }
}

function writeKnownAuthedAccounts(
  map: Partial<Record<MusicPlatform, KnownAuthedAccount>>
): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(KNOWN_AUTH_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore storage quota errors
  }
}

interface AccountSubCardProps {
  platform: MusicPlatform;
  profile: UserProfile | null;
  expiredInfo: ExpiredPlatformInfo | null;
  likedCount: number;
  isDefault: boolean;
  loggingOut: boolean;
  confirmingLogout: boolean;
  prefersReducedMotion: boolean;
  onLogin: () => void;
  onLogoutClick: () => void;
  onCancelLogoutConfirm: () => void;
  onDismissExpired: () => void;
}

const AccountSubCard: React.FC<AccountSubCardProps> = ({
  platform,
  profile,
  expiredInfo,
  likedCount,
  isDefault,
  loggingOut,
  confirmingLogout,
  prefersReducedMotion,
  onLogin,
  onLogoutClick,
  onCancelLogoutConfirm,
  onDismissExpired,
}) => {
  const isNetease = platform === 'netease';
  const brandName = isNetease ? '网易云音乐' : 'QQ 音乐';
  const vipLabel = isNetease ? '黑胶 VIP' : '豪华绿钻';
  const accentHex = isNetease ? '#f43f5e' : '#10b981';
  const softGlow = isNetease
    ? 'radial-gradient(circle, rgba(244, 63, 94, 0.42) 0%, rgba(251, 113, 133, 0.16) 55%, transparent 78%)'
    : 'radial-gradient(circle, rgba(16, 185, 129, 0.42) 0%, rgba(52, 211, 153, 0.16) 55%, transparent 78%)';

  const authedProfile = isAuthenticatedProfile(profile) ? profile : null;
  const isExpired = !authedProfile && Boolean(expiredInfo);

  const loginMethodLabel = !authedProfile
    ? isExpired
      ? '凭据已过期'
      : '未登录'
    : isNetease
      ? authedProfile.loginType === 'cookie'
        ? 'Cookie 授权'
        : '网易云扫码'
      : authedProfile.loginType === 'wx'
        ? '微信扫码'
        : 'QQ 扫码';

  const displayLikedCount =
    likedCount > 0
      ? likedCount
      : typeof authedProfile?.likedCount === 'number'
        ? authedProfile.likedCount
        : 0;

  const signatureOrSyncFallback = authedProfile?.signature?.trim()
    ? authedProfile.signature.trim()
    : isNetease
      ? '红心曲库与黑胶歌单实时双向同步中'
      : '绿钻曲库与我喜欢歌单实时同步中';

  return (
    <div
      className={`relative h-full overflow-hidden rounded-[20px] border bg-[var(--glass-bg)] p-5 flex flex-col justify-between gap-4 transition-colors ${
        isExpired
          ? 'border-[var(--tone-warn-border,rgba(245,158,11,0.36))]'
          : 'border-[var(--glass-border)]'
      }`}
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -right-12 -top-12 h-44 w-44 rounded-full blur-3xl opacity-30"
        style={{ background: softGlow }}
      />

      {/* Top Brand Header */}
      <div className="relative z-10 flex items-center justify-between gap-2 min-w-0">
        <div className="flex items-center gap-2 min-w-0">
          <span
            className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-xl border ${
              isNetease ? SETTINGS_TONE.err.badge : SETTINGS_TONE.ok.badge
            }`}
          >
            <PlatformGlyph platform={platform} className="w-4 h-4" />
          </span>
          <span className="text-[14.5px] font-semibold text-[var(--text-primary)] truncate">
            {brandName}
          </span>
          {isDefault && (
            <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-[var(--glass-bg-active)] border border-[var(--glass-border-strong)] text-[var(--text-secondary)] shrink-0 whitespace-nowrap">
              默认源
            </span>
          )}
        </div>

        <span
          className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10.5px] font-medium border shrink-0 whitespace-nowrap ${
            authedProfile
              ? isNetease
                ? SETTINGS_TONE.err.badge
                : SETTINGS_TONE.ok.badge
              : isExpired
                ? SETTINGS_TONE.warn.badge
                : 'bg-[var(--glass-bg)] border-[var(--glass-border)] text-[var(--text-tertiary)]'
          }`}
        >
          <span
            className="w-1.5 h-1.5 rounded-full shrink-0"
            style={{
              color: authedProfile
                ? accentHex
                : isExpired
                  ? '#f59e0b'
                  : 'var(--text-muted)',
              backgroundColor: 'currentColor',
              boxShadow:
                authedProfile || isExpired ? '0 0 6px currentColor' : undefined,
            }}
          />
          <span>{loginMethodLabel}</span>
        </span>
      </div>

      {/* Account Identity Body with fixed min-h-[78px] baseline lock */}
      <div className="relative z-10 min-h-[78px] flex items-center">
        <AnimatePresence mode="wait" initial={false}>
          {authedProfile ? (
            <motion.div
              key={`authed-${platform}-${authedProfile.uin}`}
              initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: 6 }}
              animate={prefersReducedMotion ? { opacity: 1 } : { opacity: 1, y: 0 }}
              exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: -6 }}
              transition={{
                duration: prefersReducedMotion ? 0.06 : 0.2,
                ease: EASE_OUT_CUBIC,
              }}
              className="w-full flex items-center gap-3.5 min-w-0"
            >
              <div className="relative shrink-0">
                <img
                  src={authedProfile.avatar}
                  alt={authedProfile.nickname}
                  className="w-14 h-14 rounded-full object-cover border-2 border-[var(--glass-border-strong)] shadow-md"
                />
                {authedProfile.isVip && (
                  <span
                    title={`${vipLabel} Lv.${authedProfile.vipLevel}`}
                    className="absolute -bottom-0.5 -right-0.5 w-5 h-5 rounded-full flex items-center justify-center bg-[var(--bg-elevated)] border border-amber-300/50 text-[var(--vip-gold)] shadow-sm"
                  >
                    <Crown className="w-3 h-3 fill-current" />
                  </span>
                )}
              </div>

              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex items-center gap-1.5 min-w-0">
                  <h3 className="text-[16px] font-semibold text-[var(--text-primary)] truncate min-w-0">
                    {authedProfile.nickname}
                  </h3>
                  {authedProfile.isVip ? (
                    <span className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full text-[10px] font-semibold text-[var(--vip-gold)] bg-[var(--vip-gold-soft)] border border-amber-300/35 tabular-nums shrink-0 whitespace-nowrap">
                      <Crown className="w-2.5 h-2.5 shrink-0" />
                      <span>
                        {vipLabel} Lv.{authedProfile.vipLevel || 1}
                      </span>
                    </span>
                  ) : (
                    <span className="px-2 py-0.5 rounded-full text-[10px] text-[var(--text-tertiary)] bg-[var(--glass-bg-hover)] border border-[var(--glass-border)] shrink-0 whitespace-nowrap">
                      标准账号
                    </span>
                  )}
                </div>
                <p
                  className={`text-[12px] truncate ${
                    authedProfile.signature?.trim()
                      ? 'text-[var(--text-secondary)]'
                      : 'text-[var(--text-tertiary)]'
                  }`}
                >
                  {signatureOrSyncFallback}
                </p>
                <p className="text-[11px] text-[var(--text-tertiary)] tabular-nums truncate">
                  ID: {authedProfile.uin}
                  {displayLikedCount > 0 ? ` · 红心 ${displayLikedCount} 首` : ''}
                </p>
              </div>
            </motion.div>
          ) : isExpired && expiredInfo ? (
            <motion.div
              key={`expired-${platform}-${expiredInfo.nickname}`}
              initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: 6 }}
              animate={prefersReducedMotion ? { opacity: 1 } : { opacity: 1, y: 0 }}
              exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: -6 }}
              transition={{
                duration: prefersReducedMotion ? 0.06 : 0.2,
                ease: EASE_OUT_CUBIC,
              }}
              className="w-full flex items-center gap-3.5 min-w-0"
            >
              <div
                className={`w-14 h-14 rounded-full border flex items-center justify-center shrink-0 ${SETTINGS_TONE.warn.badge}`}
              >
                <AlertTriangle className={`w-6 h-6 ${SETTINGS_TONE.warn.fg}`} />
              </div>
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex items-center gap-1.5 min-w-0">
                  <h3 className="text-[15px] font-semibold text-[var(--text-primary)] truncate min-w-0">
                    原账号「{expiredInfo.nickname}」授权已过期
                  </h3>
                </div>
                <p className="text-[12px] text-[var(--text-secondary)] truncate">
                  {expiredInfo.reason === 'guest'
                    ? '会话已降级为游客态，会员无损与私藏歌单同步暂停'
                    : '登录 Cookie 或扫码会话已失效，重新登录即可恢复'}
                </p>
                <p className={`text-[11px] truncate ${SETTINGS_TONE.warn.fg}`}>
                  {expiredInfo.uin ? `原 ID: ${expiredInfo.uin} · ` : ''}
                  本地红心与播放记录不受影响
                </p>
              </div>
            </motion.div>
          ) : (
            <motion.div
              key={`guest-${platform}`}
              initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: 6 }}
              animate={prefersReducedMotion ? { opacity: 1 } : { opacity: 1, y: 0 }}
              exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: -6 }}
              transition={{
                duration: prefersReducedMotion ? 0.06 : 0.2,
                ease: EASE_OUT_CUBIC,
              }}
              className="w-full flex items-center gap-3.5 min-w-0"
            >
              <div className="w-14 h-14 rounded-full glass-panel flex items-center justify-center text-[var(--text-tertiary)] shrink-0">
                <UserRound className="w-6 h-6" />
              </div>
              <div className="min-w-0 flex-1 space-y-1">
                <h3 className="text-[15px] font-semibold text-[var(--text-primary)] truncate">
                  尚未登录 {brandName}
                </h3>
                <p className="text-[12px] text-[var(--text-secondary)] truncate">
                  {isNetease ? '支持扫码或 Cookie 登录' : '支持 QQ 或微信扫码登录'}
                </p>
                <p className="text-[11px] text-[var(--text-tertiary)] truncate">
                  登录后自动同步会员曲库与红心收藏
                </p>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* Zero-Jitter Action Footer (popLayout single-row swap on logout confirm) */}
      <div className="relative z-10 min-h-[46px] flex items-center justify-end gap-2 pt-3 border-t border-[var(--glass-border)]">
        {authedProfile ? (
          <AnimatePresence mode="popLayout" initial={false}>
            {confirmingLogout || loggingOut ? (
              <motion.div
                key={`footer-confirm-${platform}`}
                initial={
                  prefersReducedMotion
                    ? { opacity: 0 }
                    : { opacity: 0, y: 4, scale: 0.97 }
                }
                animate={
                  prefersReducedMotion
                    ? { opacity: 1 }
                    : { opacity: 1, y: 0, scale: 1 }
                }
                exit={
                  prefersReducedMotion
                    ? { opacity: 0 }
                    : { opacity: 0, y: -4, scale: 0.97 }
                }
                transition={{
                  duration: prefersReducedMotion ? 0.05 : 0.16,
                  ease: EASE_OUT_CUBIC,
                }}
                className="flex items-center justify-end gap-2"
              >
                {!loggingOut && (
                  <button
                    type="button"
                    onClick={onCancelLogoutConfirm}
                    className="glass-button inline-flex items-center px-3 py-1.5 rounded-full text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] whitespace-nowrap"
                  >
                    取消
                  </button>
                )}
                <button
                  type="button"
                  disabled={loggingOut}
                  onClick={onLogoutClick}
                  className={`btn-press inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-semibold border whitespace-nowrap disabled:opacity-50 ${SETTINGS_TONE.err.confirm}`}
                >
                  <LogOut className="w-3.5 h-3.5 shrink-0" />
                  <span>{loggingOut ? '登出中...' : '确认退出'}</span>
                </button>
              </motion.div>
            ) : (
              <motion.div
                key={`footer-normal-${platform}`}
                initial={
                  prefersReducedMotion
                    ? { opacity: 0 }
                    : { opacity: 0, y: 4, scale: 0.97 }
                }
                animate={
                  prefersReducedMotion
                    ? { opacity: 1 }
                    : { opacity: 1, y: 0, scale: 1 }
                }
                exit={
                  prefersReducedMotion
                    ? { opacity: 0 }
                    : { opacity: 0, y: -4, scale: 0.97 }
                }
                transition={{
                  duration: prefersReducedMotion ? 0.05 : 0.16,
                  ease: EASE_OUT_CUBIC,
                }}
                className="flex items-center justify-end gap-2"
              >
                <button
                  type="button"
                  onClick={onLogin}
                  className="glass-button inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-medium whitespace-nowrap"
                >
                  <QrCode className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                  <span>{isNetease ? '切换 / Cookie' : '重新扫码'}</span>
                </button>
                <button
                  type="button"
                  onClick={onLogoutClick}
                  className={`btn-press glass-button inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-medium border whitespace-nowrap ${SETTINGS_TONE.err.outline}`}
                >
                  <LogOut className="w-3.5 h-3.5 shrink-0" />
                  <span>退出登录</span>
                </button>
              </motion.div>
            )}
          </AnimatePresence>
        ) : isExpired ? (
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onDismissExpired}
              className="glass-button inline-flex items-center px-3 py-1.5 rounded-full text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] whitespace-nowrap"
            >
              暂不恢复
            </button>
            <button
              type="button"
              onClick={onLogin}
              className="btn-press inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-full text-xs font-semibold text-white shadow-md whitespace-nowrap"
              style={{
                background: 'linear-gradient(135deg, #d97706 0%, #f59e0b 100%)',
                boxShadow: '0 8px 20px -6px rgba(245, 158, 11, 0.55)',
              }}
            >
              <KeyRound className="w-3.5 h-3.5 shrink-0" />
              <span>重新登录恢复授权</span>
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={onLogin}
            className="btn-press inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-full text-xs font-medium text-white shadow-md whitespace-nowrap"
            style={{
              background: isNetease
                ? 'linear-gradient(135deg, #e11d48 0%, #fb7185 100%)'
                : 'linear-gradient(135deg, #059669 0%, #34d399 100%)',
              boxShadow: isNetease
                ? '0 8px 20px -6px rgba(225, 29, 72, 0.55)'
                : '0 8px 20px -6px rgba(16, 185, 129, 0.55)',
            }}
          >
            {isNetease ? (
              <KeyRound className="w-3.5 h-3.5 shrink-0" />
            ) : (
              <QrCode className="w-3.5 h-3.5 shrink-0" />
            )}
            <span>{isNetease ? '扫码 / Cookie 登录' : '立即扫码登录'}</span>
          </button>
        )}
      </div>
    </div>
  );
};

/**
 * SettingsPage Dual-Platform Hub Card:
 * - Independent QQ Music & NetEase Cloud Music persistent accounts (zero cross-logout)
 * - 3.5s double-click confirm guard for logout + error feedback
 * - Quick account status refresh spin button + AnimatePresence login transitions
 * - Default Music Platform selector & "双平台同开模式" unified view switch
 */
export const DualPlatformSettingsCard: React.FC = () => {
  const prefersReducedMotion = useAppReducedMotion();

  const [loggingOutPlatform, setLoggingOutPlatform] =
    useState<MusicPlatform | null>(null);
  const [confirmLogoutPlatform, setConfirmLogoutPlatform] =
    useState<MusicPlatform | null>(null);
  const [refreshingAccounts, setRefreshingAccounts] = useState(false);
  const [refreshSpinCount, setRefreshSpinCount] = useState(0);
  const [expiredPlatforms, setExpiredPlatforms] = useState<
    Partial<Record<MusicPlatform, ExpiredPlatformInfo>>
  >({});
  const [notice, setNotice] = useState<{
    tone: 'ok' | 'warn' | 'err';
    text: string;
  } | null>(null);

  const confirmTimerRef = useRef<number | null>(null);
  const noticeTimerRef = useRef<number | null>(null);
  const knownAuthedRef = useRef<
    Partial<Record<MusicPlatform, KnownAuthedAccount>>
  >(readKnownAuthedAccounts());
  const intentionalLogoutRef = useRef<Set<MusicPlatform>>(new Set());

  const showNotice = useCallback(
    (tone: 'ok' | 'warn' | 'err', text: string) => {
      setNotice({ tone, text });
      if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current);
      noticeTimerRef.current = window.setTimeout(() => {
        setNotice(null);
      }, 4200);
    },
    []
  );

  const userProfile = usePlayerStore((s) => s.userProfile);
  const neteaseUserProfile = usePlayerStore((s) => s.neteaseUserProfile);
  const likedIds = usePlayerStore((s) => s.likedIds);
  const neteaseLikedIds = usePlayerStore((s) => s.neteaseLikedIds);
  const defaultPlatform = usePlayerStore((s) => s.defaultPlatform);
  const dualPlatformUnified = usePlayerStore((s) => s.dualPlatformUnified);

  const setUserProfile = usePlayerStore((s) => s.setUserProfile);
  const setNeteaseUserProfile = usePlayerStore((s) => s.setNeteaseUserProfile);
  const setLikedIds = usePlayerStore((s) => s.setLikedIds);
  const setNeteaseLikedIds = usePlayerStore((s) => s.setNeteaseLikedIds);
  const openLoginModal = usePlayerStore((s) => s.openLoginModal);
  const setDefaultPlatform = usePlayerStore((s) => s.setDefaultPlatform);
  const setDualPlatformUnified = usePlayerStore((s) => s.setDualPlatformUnified);

  const clearConfirmTimer = useCallback(() => {
    if (confirmTimerRef.current) {
      window.clearTimeout(confirmTimerRef.current);
      confirmTimerRef.current = null;
    }
  }, []);

  const recordKnownAuthed = useCallback(
    (platform: MusicPlatform, profile: UserProfile) => {
      intentionalLogoutRef.current.delete(platform);
      const nextMap: Partial<Record<MusicPlatform, KnownAuthedAccount>> = {
        ...knownAuthedRef.current,
        [platform]: {
          nickname: profile.nickname,
          uin: profile.uin,
        },
      };
      knownAuthedRef.current = nextMap;
      writeKnownAuthedAccounts(nextMap);
      setExpiredPlatforms((prev) => {
        if (!prev[platform]) return prev;
        const copy = { ...prev };
        delete copy[platform];
        return copy;
      });
    },
    []
  );

  const forgetKnownAuthed = useCallback((platform: MusicPlatform) => {
    const nextMap = { ...knownAuthedRef.current };
    delete nextMap[platform];
    knownAuthedRef.current = nextMap;
    writeKnownAuthedAccounts(nextMap);
    setExpiredPlatforms((prev) => {
      if (!prev[platform]) return prev;
      const copy = { ...prev };
      delete copy[platform];
      return copy;
    });
  }, []);

  // Sync known authenticated accounts & auto-clear expiration alert upon successful re-login
  useEffect(() => {
    if (isAuthenticatedProfile(userProfile)) {
      recordKnownAuthed('qq', userProfile);
    }
  }, [userProfile, recordKnownAuthed]);

  useEffect(() => {
    if (isAuthenticatedProfile(neteaseUserProfile)) {
      recordKnownAuthed('netease', neteaseUserProfile);
    }
  }, [neteaseUserProfile, recordKnownAuthed]);

  // Escape key cancels logout confirmation without layout jump
  useEffect(() => {
    if (!confirmLogoutPlatform) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        clearConfirmTimer();
        setConfirmLogoutPlatform(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [confirmLogoutPlatform, clearConfirmTimer]);

  const inspectPlatformStatuses = useCallback(
    async (options?: { silent?: boolean }) => {
      const silent = Boolean(options?.silent);
      const stateBefore = usePlayerStore.getState();
      const prevQq = stateBefore.userProfile;
      const prevNe = stateBefore.neteaseUserProfile;

      const [qqRes, neRes] = await Promise.allSettled([
        authGetStatus(),
        neteaseAuthGetStatus(),
      ]);

      const newlyExpiredLabels: string[] = [];

      const evaluatePlatform = (
        platform: MusicPlatform,
        brandLabel: string,
        res: PromiseSettledResult<UserProfile | null>,
        prevProfile: UserProfile | null,
        applyProfile: (next: UserProfile | null) => void
      ): boolean => {
        if (res.status !== 'fulfilled') {
          return isAuthenticatedProfile(prevProfile);
        }
        const incoming = res.value;
        const downgradedToGuest = isGuestProfile(incoming);
        if (isAuthenticatedProfile(incoming)) {
          applyProfile(incoming);
          recordKnownAuthed(platform, incoming);
          return true;
        }

        // Incoming is null or downgraded to 'guest'
        applyProfile(null);

        if (intentionalLogoutRef.current.has(platform)) {
          return false;
        }

        const prevKnown = isAuthenticatedProfile(prevProfile)
          ? { nickname: prevProfile.nickname, uin: prevProfile.uin }
          : knownAuthedRef.current[platform];

        if (prevKnown && prevKnown.nickname) {
          const reason: 'expired' | 'guest' = downgradedToGuest
            ? 'guest'
            : 'expired';
          setExpiredPlatforms((prev) => ({
            ...prev,
            [platform]: {
              nickname: prevKnown.nickname,
              uin: prevKnown.uin || undefined,
              reason,
              detectedAt: Date.now(),
            },
          }));
          newlyExpiredLabels.push(`${brandLabel}（${prevKnown.nickname}）`);
        }
        return false;
      };

      const qqConnected = evaluatePlatform(
        'qq',
        'QQ 音乐',
        qqRes,
        prevQq,
        setUserProfile
      );
      const neConnected = evaluatePlatform(
        'netease',
        '网易云音乐',
        neRes,
        prevNe,
        setNeteaseUserProfile
      );

      if (qqRes.status === 'rejected' && neRes.status === 'rejected') {
        if (!silent) {
          showNotice('err', '刷新账号状态失败，请检查网络连接');
        }
        return;
      }

      if (newlyExpiredLabels.length > 0) {
        showNotice(
          'warn',
          `检测到 ${newlyExpiredLabels.join('、')} 登录凭据已过期，请点击「重新登录恢复授权」`
        );
      } else if (!silent) {
        const connectedCount = (qqConnected ? 1 : 0) + (neConnected ? 1 : 0);
        showNotice(
          'ok',
          connectedCount > 0
            ? `账号状态已核验正常（当前已连接 ${connectedCount} 个音乐平台）`
            : '账号状态已刷新（当前暂无已登录平台）'
        );
      }
    },
    [recordKnownAuthed, setNeteaseUserProfile, setUserProfile, showNotice]
  );

  // Silent mount credential health check & `scaiom:auth-changed` listener
  useEffect(() => {
    void inspectPlatformStatuses({ silent: true });

    const handleAuthChanged = (evt: Event) => {
      const detail = (
        evt as CustomEvent<{
          platform?: MusicPlatform;
          profile?: UserProfile | null;
          expired?: boolean;
        }>
      ).detail;
      if (!detail?.platform) {
        void inspectPlatformStatuses({ silent: true });
        return;
      }
      const plat = detail.platform;
      const detailProfile = detail.profile;
      const detailIsGuest = isGuestProfile(detailProfile);
      if (isAuthenticatedProfile(detailProfile)) {
        recordKnownAuthed(plat, detailProfile);
      } else if (
        !intentionalLogoutRef.current.has(plat) &&
        (detail.expired || detailIsGuest)
      ) {
        const prevKnown = knownAuthedRef.current[plat];
        if (prevKnown?.nickname) {
          setExpiredPlatforms((prev) => ({
            ...prev,
            [plat]: {
              nickname: prevKnown.nickname,
              uin: prevKnown.uin || undefined,
              reason: detailIsGuest ? 'guest' : 'expired',
              detectedAt: Date.now(),
            },
          }));
        }
      }
    };

    window.addEventListener('scaiom:auth-changed', handleAuthChanged);
    return () => {
      window.removeEventListener('scaiom:auth-changed', handleAuthChanged);
      if (confirmTimerRef.current) window.clearTimeout(confirmTimerRef.current);
      if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current);
    };
  }, [inspectPlatformStatuses, recordKnownAuthed]);

  const handleLogoutClick = async (platform: MusicPlatform) => {
    if (loggingOutPlatform) return;

    if (confirmLogoutPlatform !== platform) {
      clearConfirmTimer();
      setConfirmLogoutPlatform(platform);
      confirmTimerRef.current = window.setTimeout(() => {
        setConfirmLogoutPlatform(null);
        confirmTimerRef.current = null;
      }, LOGOUT_CONFIRM_TIMEOUT_MS);
      return;
    }

    clearConfirmTimer();
    setConfirmLogoutPlatform(null);
    setLoggingOutPlatform(platform);
    intentionalLogoutRef.current.add(platform);
    forgetKnownAuthed(platform);
    try {
      if (platform === 'netease') {
        await neteaseAuthLogout();
        setNeteaseUserProfile(null);
        setNeteaseLikedIds([]);
      } else {
        await authLogout();
        setUserProfile(null);
        setLikedIds([]);
      }
      window.dispatchEvent(
        new CustomEvent('scaiom:auth-changed', {
          detail: { platform, profile: null },
        })
      );
      showNotice(
        'ok',
        `已安全退出${platform === 'netease' ? '网易云音乐' : 'QQ 音乐'}账号`
      );
    } catch (err) {
      intentionalLogoutRef.current.delete(platform);
      const msg = err instanceof Error ? err.message : String(err);
      showNotice(
        'err',
        `退出${platform === 'netease' ? '网易云音乐' : 'QQ 音乐'}失败：${msg}`
      );
    } finally {
      setLoggingOutPlatform(null);
    }
  };

  const handleRefreshAccounts = async () => {
    if (refreshingAccounts) return;
    setRefreshingAccounts(true);
    setRefreshSpinCount((c) => c + 1);
    try {
      await inspectPlatformStatuses({ silent: false });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      showNotice('err', `刷新账号状态失败：${msg}`);
    } finally {
      setRefreshingAccounts(false);
    }
  };

  const qqAuthed = isAuthenticatedProfile(userProfile);
  const neAuthed = isAuthenticatedProfile(neteaseUserProfile);
  const qqExpired = !qqAuthed && Boolean(expiredPlatforms.qq);
  const neExpired = !neAuthed && Boolean(expiredPlatforms.netease);

  return (
    <section
      aria-label="双平台账号与同开模式"
      className="glass-card rounded-[26px] p-6 sm:p-7 space-y-6"
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <span className="w-8 h-8 rounded-xl bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center">
            <Layers className="w-4 h-4" />
          </span>
          <h2 className="text-[17px] font-semibold text-[var(--text-primary)]">
            账号与音乐源
          </h2>
        </div>

        <div className="flex items-center gap-2">
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-medium bg-[var(--glass-bg)] border border-[var(--glass-border)] text-[var(--text-secondary)]">
            <span
              className="w-1.5 h-1.5 rounded-full"
              style={{
                color: qqAuthed
                  ? '#34d399'
                  : qqExpired
                    ? '#f59e0b'
                    : 'var(--text-muted)',
                backgroundColor: 'currentColor',
                boxShadow:
                  qqAuthed || qqExpired ? '0 0 6px currentColor' : undefined,
              }}
            />
            <span>QQ {qqAuthed ? '已连' : qqExpired ? '过期' : '未登'}</span>
            <span className="opacity-35 mx-0.5">/</span>
            <span
              className="w-1.5 h-1.5 rounded-full"
              style={{
                color: neAuthed
                  ? '#fb7185'
                  : neExpired
                    ? '#f59e0b'
                    : 'var(--text-muted)',
                backgroundColor: 'currentColor',
                boxShadow:
                  neAuthed || neExpired ? '0 0 6px currentColor' : undefined,
              }}
            />
            <span>网易 {neAuthed ? '已连' : neExpired ? '过期' : '未登'}</span>
          </div>

          <button
            type="button"
            disabled={refreshingAccounts}
            onClick={() => void handleRefreshAccounts()}
            title="立即刷新双平台登录与会员状态"
            aria-label="刷新双平台账号状态"
            className="glass-button inline-flex items-center justify-center h-8 w-8 rounded-full text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-50"
          >
            <motion.span
              animate={
                prefersReducedMotion
                  ? undefined
                  : { rotate: refreshSpinCount * 360 }
              }
              transition={{ duration: 0.55, ease: EASE_OUT_CUBIC }}
              className="inline-flex items-center justify-center"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 text-[var(--accent)] ${
                  refreshingAccounts ? 'animate-spin' : ''
                }`}
              />
            </motion.span>
          </button>
        </div>
      </div>

      {/* Independent Dual Account Cards */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-stretch">
        <AccountSubCard
          platform="qq"
          profile={userProfile}
          expiredInfo={expiredPlatforms.qq ?? null}
          likedCount={likedIds.length}
          isDefault={defaultPlatform === 'qq'}
          loggingOut={loggingOutPlatform === 'qq'}
          confirmingLogout={confirmLogoutPlatform === 'qq'}
          prefersReducedMotion={prefersReducedMotion}
          onLogin={() => openLoginModal('qq')}
          onLogoutClick={() => void handleLogoutClick('qq')}
          onCancelLogoutConfirm={() => {
            clearConfirmTimer();
            setConfirmLogoutPlatform(null);
          }}
          onDismissExpired={() => forgetKnownAuthed('qq')}
        />
        <AccountSubCard
          platform="netease"
          profile={neteaseUserProfile}
          expiredInfo={expiredPlatforms.netease ?? null}
          likedCount={neteaseLikedIds.length}
          isDefault={defaultPlatform === 'netease'}
          loggingOut={loggingOutPlatform === 'netease'}
          confirmingLogout={confirmLogoutPlatform === 'netease'}
          prefersReducedMotion={prefersReducedMotion}
          onLogin={() => openLoginModal('netease')}
          onLogoutClick={() => void handleLogoutClick('netease')}
          onCancelLogoutConfirm={() => {
            clearConfirmTimer();
            setConfirmLogoutPlatform(null);
          }}
          onDismissExpired={() => forgetKnownAuthed('netease')}
        />
      </div>

      {/* Animated Status / Expiration Warning / Error Notice */}
      <AnimatePresence initial={false}>
        {notice && (
          <motion.div
            key={`${notice.tone}-${notice.text}`}
            role="status"
            initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: -6 }}
            animate={prefersReducedMotion ? { opacity: 1 } : { opacity: 1, y: 0 }}
            exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: -6 }}
            transition={{
              duration: prefersReducedMotion ? 0.06 : 0.2,
              ease: EASE_OUT_CUBIC,
            }}
            className={`flex items-center gap-2 rounded-xl px-3.5 py-2.5 text-xs border ${
              notice.tone === 'ok'
                ? SETTINGS_TONE.ok.banner
                : notice.tone === 'warn'
                  ? SETTINGS_TONE.warn.banner
                  : SETTINGS_TONE.err.banner
            }`}
          >
            {notice.tone === 'ok' ? (
              <CheckCircle2
                className={`w-3.5 h-3.5 shrink-0 ${SETTINGS_TONE.ok.fg}`}
              />
            ) : notice.tone === 'warn' ? (
              <AlertTriangle
                className={`w-3.5 h-3.5 shrink-0 ${SETTINGS_TONE.warn.fg}`}
              />
            ) : (
              <AlertCircle
                className={`w-3.5 h-3.5 shrink-0 ${SETTINGS_TONE.err.fg}`}
              />
            )}
            <span className="leading-relaxed">{notice.text}</span>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Default Source & Dual-Platform Unified Mode Controls */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 pt-2 border-t border-[var(--glass-border)]">
        {/* Default Music Platform Selector */}
        <div className="lg:col-span-5 rounded-2xl bg-[var(--glass-bg)] border border-[var(--glass-border)] p-4 flex flex-col justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <RadioTower className="w-4 h-4 text-[var(--accent)] shrink-0" />
            <div>
              <p className="text-[14px] font-medium text-[var(--text-primary)]">
                默认音乐源
              </p>
              <p className="text-[11.5px] text-[var(--text-tertiary)] mt-0.5">
                启动时默认显示的平台
              </p>
            </div>
          </div>

          <SettingsSegmented
            options={[
              {
                id: 'qq' as const,
                label: 'QQ 音乐',
                leading: (
                  <span
                    className="w-1.5 h-1.5 rounded-full"
                    style={{ backgroundColor: '#10b981' }}
                  />
                ),
                activeTrailing: <Check className="w-3 h-3 text-[var(--accent)]" />,
              },
              {
                id: 'netease' as const,
                label: '网易云音乐',
                leading: (
                  <span
                    className="w-1.5 h-1.5 rounded-full"
                    style={{ backgroundColor: '#f43f5e' }}
                  />
                ),
                activeTrailing: <Check className="w-3 h-3 text-[var(--accent)]" />,
              },
            ]}
            value={defaultPlatform}
            onChange={setDefaultPlatform}
            layoutId="settings-default-platform-pill"
            ariaLabel="默认音乐源"
            columns={2}
            fullWidth
          />
        </div>

        {/* Unified Dual-Platform Mode Switch */}
        <div className="lg:col-span-7 rounded-2xl bg-[var(--glass-bg)] border border-[var(--glass-border)] p-4 flex items-center justify-between gap-4">
          <div className="space-y-1 min-w-0">
            <p className="text-[14px] font-medium text-[var(--text-primary)]">
              双平台同开
            </p>
            <p className="text-[11.5px] text-[var(--text-tertiary)] leading-relaxed">
              同屏聚合展示 QQ 音乐与网易云内容，红心按原平台同步
            </p>
          </div>

          <SettingsSwitch
            checked={dualPlatformUnified}
            onChange={setDualPlatformUnified}
            label="切换双平台同开模式"
          />
        </div>
      </div>
    </section>
  );
};

export default DualPlatformSettingsCard;
