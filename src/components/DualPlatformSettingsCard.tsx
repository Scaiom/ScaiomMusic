import React, { useState } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import {
  Check,
  Crown,
  KeyRound,
  Layers,
  LogOut,
  QrCode,
  RadioTower,
  UserRound,
} from 'lucide-react';
import {
  getPillTransition,
  getToggleSpringTransition,
} from '../constants/motion';
import { authLogout, neteaseAuthLogout } from '../services/api';
import { usePlayerStore } from '../store/playerStore';
import type { MusicPlatform, UserProfile } from '../types/music';
import { PlatformGlyph } from './PlatformBadge';

function DualGlassSwitch({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
}) {
  const prefersReducedMotion = useReducedMotion();
  const toggleTransition = getToggleSpringTransition(prefersReducedMotion);

  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={`btn-press relative inline-flex h-7 w-12 shrink-0 items-center rounded-full border transition-[background-color,border-color,box-shadow] duration-200 ease-lyric ${
        checked
          ? 'bg-[var(--accent)] border-[var(--accent)] shadow-[0_0_16px_var(--accent-glow)]'
          : 'bg-[var(--glass-bg-hover)] border-[var(--glass-border-strong)]'
      }`}
    >
      <motion.span
        initial={false}
        animate={{ x: checked ? 23 : 3 }}
        transition={toggleTransition}
        className="pointer-events-none inline-block h-5 w-5 rounded-full bg-white shadow-md"
      />
    </button>
  );
}

interface AccountSubCardProps {
  platform: MusicPlatform;
  profile: UserProfile | null;
  likedCount: number;
  isDefault: boolean;
  loggingOut: boolean;
  onLogin: () => void;
  onLogout: () => void;
}

const AccountSubCard: React.FC<AccountSubCardProps> = ({
  platform,
  profile,
  likedCount,
  isDefault,
  loggingOut,
  onLogin,
  onLogout,
}) => {
  const isNetease = platform === 'netease';
  const brandName = isNetease ? '网易云音乐' : 'QQ 音乐';
  const vipLabel = isNetease ? '黑胶 VIP' : '豪华绿钻';
  const accentHex = isNetease ? '#f43f5e' : '#10b981';
  const softGlow = isNetease
    ? 'radial-gradient(circle, rgba(244, 63, 94, 0.42) 0%, rgba(251, 113, 133, 0.16) 55%, transparent 78%)'
    : 'radial-gradient(circle, rgba(16, 185, 129, 0.42) 0%, rgba(52, 211, 153, 0.16) 55%, transparent 78%)';

  const loginMethodLabel = !profile
    ? '未登录'
    : isNetease
      ? profile.loginType === 'cookie'
        ? 'Cookie 授权'
        : '网易云扫码'
      : profile.loginType === 'wx'
        ? '微信扫码'
        : 'QQ 扫码';

  const displayLikedCount =
    likedCount > 0
      ? likedCount
      : typeof profile?.likedCount === 'number'
        ? profile.likedCount
        : 0;

  return (
    <div className="relative overflow-hidden rounded-[22px] border border-[var(--glass-border)] bg-[var(--glass-bg)] p-5 flex flex-col justify-between gap-4">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -right-12 -top-12 h-44 w-44 rounded-full blur-3xl opacity-30"
        style={{ background: softGlow }}
      />

      {/* Top Brand Header */}
      <div className="relative z-10 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span
            className="flex h-7 w-7 items-center justify-center rounded-xl border"
            style={{
              background: isNetease
                ? 'rgba(244, 63, 94, 0.14)'
                : 'rgba(16, 185, 129, 0.14)',
              borderColor: isNetease
                ? 'rgba(251, 113, 133, 0.34)'
                : 'rgba(52, 211, 153, 0.34)',
              color: isNetease ? '#fb7185' : '#34d399',
            }}
          >
            <PlatformGlyph platform={platform} className="w-4 h-4" />
          </span>
          <span className="text-[14.5px] font-semibold text-[var(--text-primary)]">
            {brandName}
          </span>
          {isDefault && (
            <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-[var(--glass-bg-active)] border border-[var(--glass-border-strong)] text-[var(--text-secondary)]">
              默认源
            </span>
          )}
        </div>

        <span
          className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10.5px] font-medium border"
          style={
            profile
              ? {
                  background: isNetease
                    ? 'rgba(244, 63, 94, 0.12)'
                    : 'rgba(16, 185, 129, 0.12)',
                  borderColor: isNetease
                    ? 'rgba(251, 113, 133, 0.3)'
                    : 'rgba(52, 211, 153, 0.3)',
                  color: isNetease ? '#fda4af' : '#6ee7b7',
                }
              : {
                  background: 'var(--glass-bg)',
                  borderColor: 'var(--glass-border)',
                  color: 'var(--text-tertiary)',
                }
          }
        >
          <span
            className="w-1.5 h-1.5 rounded-full"
            style={{
              backgroundColor: profile ? accentHex : 'var(--text-muted)',
            }}
          />
          <span>{profile ? loginMethodLabel : '未登录'}</span>
        </span>
      </div>

      {/* Account Identity Body */}
      {profile ? (
        <div className="relative z-10 flex items-center gap-3.5 min-w-0">
          <div className="relative shrink-0">
            <img
              src={profile.avatar}
              alt={profile.nickname}
              className="w-14 h-14 rounded-full object-cover border-2 border-[var(--glass-border-strong)] shadow-md"
            />
            {profile.isVip && (
              <span
                title={`${vipLabel} Lv.${profile.vipLevel}`}
                className="absolute -bottom-0.5 -right-0.5 w-5 h-5 rounded-full flex items-center justify-center bg-[var(--bg-elevated)] border border-amber-300/50 text-[var(--vip-gold)] shadow-sm"
              >
                <Crown className="w-3 h-3 fill-current" />
              </span>
            )}
          </div>

          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <h3 className="text-[16px] font-semibold text-[var(--text-primary)] truncate">
                {profile.nickname}
              </h3>
              {profile.isVip ? (
                <span className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full text-[10px] font-semibold text-[var(--vip-gold)] bg-[var(--vip-gold-soft)] border border-amber-300/35 tabular-nums">
                  <Crown className="w-2.5 h-2.5" />
                  <span>
                    {vipLabel} Lv.{profile.vipLevel || 1}
                  </span>
                </span>
              ) : (
                <span className="px-2 py-0.5 rounded-full text-[10px] text-[var(--text-tertiary)] bg-[var(--glass-bg-hover)] border border-[var(--glass-border)]">
                  标准账号
                </span>
              )}
            </div>
            <p className="text-[12px] text-[var(--text-secondary)] truncate">
              {profile.signature ||
                (isNetease
                  ? '已连接网易云曲库与黑胶无损流'
                  : '已连接 QQ 音乐官方曲库与无损权益')}
            </p>
            <p className="text-[11px] text-[var(--text-tertiary)] tabular-nums">
              ID: {profile.uin}
              {displayLikedCount > 0 ? ` · 红心 ${displayLikedCount} 首` : ''}
            </p>
          </div>
        </div>
      ) : (
        <div className="relative z-10 flex items-center gap-3.5 min-w-0">
          <div className="w-14 h-14 rounded-full glass-panel flex items-center justify-center text-[var(--text-tertiary)] shrink-0">
            <UserRound className="w-6 h-6" />
          </div>
          <div className="min-w-0 space-y-1">
            <h3 className="text-[15px] font-semibold text-[var(--text-primary)]">
              尚未登录 {brandName}
            </h3>
            <p className="text-[12px] text-[var(--text-secondary)] leading-relaxed">
              {isNetease
                ? '支持网易云 App 扫码或粘贴 MUSIC_U Cookie 登录，与 QQ 账号独立常驻'
                : '支持 QQ / 微信官方扫码登录，同步绿钻无损与歌单，与网易云互不顶号'}
            </p>
          </div>
        </div>
      )}

      {/* Action Footer */}
      <div className="relative z-10 flex flex-wrap items-center justify-end gap-2 pt-3 border-t border-[var(--glass-border)]">
        {profile ? (
          <>
            <button
              type="button"
              onClick={onLogin}
              className="glass-button inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-medium"
            >
              <QrCode className="w-3.5 h-3.5 text-[var(--accent)]" />
              <span>{isNetease ? '切换 / Cookie' : '重新扫码'}</span>
            </button>
            <button
              type="button"
              disabled={loggingOut}
              onClick={onLogout}
              className="glass-button inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-medium text-[var(--heart-red)] border-rose-400/30 hover:border-rose-400/55 disabled:opacity-50"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>{loggingOut ? '登出中...' : '退出登录'}</span>
            </button>
          </>
        ) : (
          <button
            type="button"
            onClick={onLogin}
            className="btn-press inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-full text-xs font-medium text-white shadow-md"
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
              <KeyRound className="w-3.5 h-3.5" />
            ) : (
              <QrCode className="w-3.5 h-3.5" />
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
 * - Default Music Platform selector
 * - "双平台同开模式" unified view switch (`dualPlatformUnified`)
 */
export const DualPlatformSettingsCard: React.FC = () => {
  const prefersReducedMotion = useReducedMotion();
  const pillTransition = getPillTransition(prefersReducedMotion);

  const [loggingOutPlatform, setLoggingOutPlatform] =
    useState<MusicPlatform | null>(null);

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

  const handleLogout = async (platform: MusicPlatform) => {
    setLoggingOutPlatform(platform);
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
    } finally {
      setLoggingOutPlatform(null);
    }
  };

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
          <div>
            <h2 className="text-[17px] font-semibold text-[var(--text-primary)]">
              双平台账号与音源模式
            </h2>
            <p className="text-xs text-[var(--text-tertiary)]">
              QQ 音乐与网易云音乐双账号独立常驻互不顶号，支持双源混播与同屏融合浏览
            </p>
          </div>
        </div>

        <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-medium bg-[var(--glass-bg)] border border-[var(--glass-border)] text-[var(--text-secondary)]">
          <span
            className="w-1.5 h-1.5 rounded-full"
            style={{
              backgroundColor: userProfile ? '#34d399' : 'var(--text-muted)',
            }}
          />
          <span>QQ {userProfile ? '已连' : '未登'}</span>
          <span className="opacity-35 mx-0.5">/</span>
          <span
            className="w-1.5 h-1.5 rounded-full"
            style={{
              backgroundColor: neteaseUserProfile
                ? '#fb7185'
                : 'var(--text-muted)',
            }}
          />
          <span>网易 {neteaseUserProfile ? '已连' : '未登'}</span>
        </div>
      </div>

      {/* Independent Dual Account Cards */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <AccountSubCard
          platform="qq"
          profile={userProfile}
          likedCount={likedIds.length}
          isDefault={defaultPlatform === 'qq'}
          loggingOut={loggingOutPlatform === 'qq'}
          onLogin={() => openLoginModal('qq')}
          onLogout={() => void handleLogout('qq')}
        />
        <AccountSubCard
          platform="netease"
          profile={neteaseUserProfile}
          likedCount={neteaseLikedIds.length}
          isDefault={defaultPlatform === 'netease'}
          loggingOut={loggingOutPlatform === 'netease'}
          onLogin={() => openLoginModal('netease')}
          onLogout={() => void handleLogout('netease')}
        />
      </div>

      {/* Default Source & Dual-Platform Unified Mode Controls */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 pt-2 border-t border-[var(--glass-border)]">
        {/* Default Music Platform Selector */}
        <div className="lg:col-span-5 rounded-2xl bg-[var(--glass-bg)] border border-[var(--glass-border)] p-4 flex flex-col justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <RadioTower className="w-4 h-4 text-[var(--accent)] mt-0.5 shrink-0" />
            <div>
              <p className="text-[14px] font-medium text-[var(--text-primary)]">
                默认音乐源
              </p>
              <p className="text-[11.5px] text-[var(--text-tertiary)] mt-0.5 leading-relaxed">
                启动时默认进入的曲库平台，随时可在左下角圆形切源按钮一键切换
              </p>
            </div>
          </div>

          <div
            role="radiogroup"
            aria-label="默认音乐源"
            className="grid grid-cols-2 gap-1.5 p-1 rounded-full bg-[var(--glass-bg)] border border-[var(--glass-border)]"
          >
            {(
              [
                { id: 'qq', label: 'QQ 音乐', dot: '#34d399' },
                { id: 'netease', label: '网易云音乐', dot: '#fb7185' },
              ] as const
            ).map((opt) => {
              const active = defaultPlatform === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => setDefaultPlatform(opt.id)}
                  className={`btn-press relative py-1.5 px-3 rounded-full text-xs font-medium inline-flex items-center justify-center gap-1.5 transition-colors ${
                    active
                      ? 'text-[var(--text-primary)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {active && (
                    <motion.span
                      layoutId="settings-default-platform-pill"
                      aria-hidden="true"
                      transition={pillTransition}
                      className="pointer-events-none absolute inset-0 rounded-full bg-[var(--glass-bg-active)] border border-[var(--glass-border-strong)] shadow-[var(--glass-highlight)]"
                      style={{ borderRadius: 9999 }}
                    />
                  )}
                  <span
                    className="relative z-10 w-1.5 h-1.5 rounded-full"
                    style={{ backgroundColor: opt.dot }}
                  />
                  <span className="relative z-10">{opt.label}</span>
                  {active && (
                    <Check className="relative z-10 w-3 h-3 text-[var(--accent)]" />
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* Unified Dual-Platform Mode Switch */}
        <div className="lg:col-span-7 rounded-2xl bg-[var(--glass-bg)] border border-[var(--glass-border)] p-4 flex items-center justify-between gap-4">
          <div className="space-y-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-[14px] font-medium text-[var(--text-primary)]">
                双平台同开模式
              </p>
              <span
                className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                  dualPlatformUnified
                    ? 'bg-[var(--accent-soft)] border-[var(--accent-glow)] text-[var(--accent)]'
                    : 'bg-[var(--glass-bg-hover)] border-[var(--glass-border)] text-[var(--text-tertiary)]'
                }`}
              >
                {dualPlatformUnified ? '已开启融合视图' : '默认单平台纯净视图'}
              </span>
            </div>
            <p className="text-[12px] text-[var(--text-secondary)] leading-relaxed">
              开启后，首页、发现广场、私人音乐库与我喜欢将同屏清晰分组呈现 QQ 音乐与网易云双平台内容，并在顶部提供「全部 | QQ | 网易云」快筛胶囊与极轻来源微标；给歌曲点红心仍严格回写原属平台，绝不串台。
            </p>
          </div>

          <DualGlassSwitch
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
