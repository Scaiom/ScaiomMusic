import { useSyncExternalStore } from 'react';
import {
  DEFAULT_SIDEBAR_NAV_ORDER,
  type ActivePage,
  type SidebarNavId,
} from '../types/music';

export const SIDEBAR_HIDDEN_STORAGE_KEY = 'scaiom:sidebar-hidden-navs';

const VALID_NAV_SET = new Set<SidebarNavId>(DEFAULT_SIDEBAR_NAV_ORDER);
const VALID_HIDEABLE_SET = new Set<SidebarNavId>(
  DEFAULT_SIDEBAR_NAV_ORDER.filter((id) => id !== 'home')
);

/**
 * Deduplicates `order`, drops unknown entries, and appends any missing canonical
 * `SidebarNavId`s in `DEFAULT_SIDEBAR_NAV_ORDER` sequence so corrupted storage
 * snapshots never drop visible navigation items.
 */
export function normalizeFullSidebarOrder(
  order: readonly SidebarNavId[]
): SidebarNavId[] {
  const seen = new Set<SidebarNavId>();
  const normalized: SidebarNavId[] = [];
  if (Array.isArray(order)) {
    for (const raw of order) {
      if (
        typeof raw === 'string' &&
        VALID_NAV_SET.has(raw as SidebarNavId) &&
        !seen.has(raw as SidebarNavId)
      ) {
        const id = raw as SidebarNavId;
        seen.add(id);
        normalized.push(id);
      }
    }
  }
  for (const fallback of DEFAULT_SIDEBAR_NAV_ORDER) {
    if (!seen.has(fallback)) {
      normalized.push(fallback);
    }
  }
  return normalized;
}

function normalizeHiddenSidebarNavs(raw: unknown): SidebarNavId[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<SidebarNavId>();
  const out: SidebarNavId[] = [];
  for (const item of raw) {
    if (
      typeof item === 'string' &&
      VALID_HIDEABLE_SET.has(item as SidebarNavId) &&
      !seen.has(item as SidebarNavId)
    ) {
      const id = item as SidebarNavId;
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

function readHiddenSidebarNavsFromStorage(): SidebarNavId[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(SIDEBAR_HIDDEN_STORAGE_KEY);
    if (!raw) return [];
    return normalizeHiddenSidebarNavs(JSON.parse(raw));
  } catch {
    return [];
  }
}

function writeHiddenSidebarNavsToStorage(ids: readonly SidebarNavId[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      SIDEBAR_HIDDEN_STORAGE_KEY,
      JSON.stringify(ids)
    );
  } catch {
    // ignore storage quota / privacy errors
  }
}

function isSameList(
  a: readonly SidebarNavId[],
  b: readonly SidebarNavId[]
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

let cachedHiddenNavs: SidebarNavId[] = readHiddenSidebarNavsFromStorage();
const listeners = new Set<() => void>();
let storageListenerAttached = false;

function emitChange(): void {
  for (const listener of listeners) {
    listener();
  }
}

function ensureStorageListener(): void {
  if (storageListenerAttached || typeof window === 'undefined') return;
  storageListenerAttached = true;
  window.addEventListener('storage', (e) => {
    if (e.key !== SIDEBAR_HIDDEN_STORAGE_KEY) return;
    const next = readHiddenSidebarNavsFromStorage();
    if (!isSameList(cachedHiddenNavs, next)) {
      cachedHiddenNavs = next;
      emitChange();
    }
  });
}

export function getHiddenSidebarNavs(): SidebarNavId[] {
  return cachedHiddenNavs;
}

export function subscribeHiddenSidebarNavs(listener: () => void): () => void {
  ensureStorageListener();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function setHiddenSidebarNavs(
  ids: readonly SidebarNavId[]
): SidebarNavId[] {
  const normalized = normalizeHiddenSidebarNavs(ids);
  if (isSameList(cachedHiddenNavs, normalized)) {
    return cachedHiddenNavs;
  }
  cachedHiddenNavs = normalized;
  writeHiddenSidebarNavsToStorage(normalized);
  emitChange();
  return cachedHiddenNavs;
}

export function toggleSidebarNavVisibility(id: SidebarNavId): {
  nextHidden: SidebarNavId[];
  isNowHidden: boolean;
} {
  if (id === 'home' || !VALID_HIDEABLE_SET.has(id)) {
    return { nextHidden: cachedHiddenNavs, isNowHidden: false };
  }
  const exists = cachedHiddenNavs.includes(id);
  const next = exists
    ? cachedHiddenNavs.filter((item) => item !== id)
    : [...cachedHiddenNavs, id];
  const committed = setHiddenSidebarNavs(next);
  return { nextHidden: committed, isNowHidden: !exists };
}

export function showAllHiddenSidebarNavs(): SidebarNavId[] {
  return setHiddenSidebarNavs([]);
}

/**
 * React hook subscribed to the shared `hiddenSidebarNavs` persistence store.
 * Keeps Sidebar, Settings, and CommandPalette strictly synchronized.
 */
export function useHiddenSidebarNavs(): SidebarNavId[] {
  return useSyncExternalStore(
    subscribeHiddenSidebarNavs,
    getHiddenSidebarNavs,
    getHiddenSidebarNavs
  );
}

/**
 * Filters normalized `order` down to currently visible sidebar navigation entries.
 */
export function getVisibleSidebarNavOrder(
  order: readonly SidebarNavId[],
  hiddenIds: readonly SidebarNavId[]
): SidebarNavId[] {
  const normalized = normalizeFullSidebarOrder(order);
  if (hiddenIds.length === 0) return normalized;
  const hiddenSet = new Set<SidebarNavId>(
    hiddenIds.filter((id) => VALID_HIDEABLE_SET.has(id))
  );
  if (hiddenSet.size === 0) return normalized;
  return normalized.filter((id) => !hiddenSet.has(id));
}

/**
 * Reorders `fromId` to `targetVisIdx` among visible slots ONLY while strictly
 * locking hidden items in their exact `fullOrder` indices. Prevents dragging across
 * hidden items from shifting hidden slots or scrambling restored order.
 */
export function computeReorderedFullNavOrder(
  fullOrder: readonly SidebarNavId[],
  hiddenIds: readonly SidebarNavId[],
  fromId: SidebarNavId,
  targetVisIdx: number
): SidebarNavId[] {
  const normalized = normalizeFullSidebarOrder(fullOrder);
  const hiddenSet = new Set<SidebarNavId>(
    hiddenIds.filter((id) => VALID_HIDEABLE_SET.has(id))
  );

  const visibleSlotIndices: number[] = [];
  const visibleItems: SidebarNavId[] = [];
  for (let i = 0; i < normalized.length; i++) {
    const id = normalized[i];
    if (!hiddenSet.has(id)) {
      visibleSlotIndices.push(i);
      visibleItems.push(id);
    }
  }

  const originVisIdx = visibleItems.indexOf(fromId);
  if (originVisIdx === -1 || visibleItems.length < 2) {
    return normalized;
  }

  const clampedTargetVisIdx = Math.max(
    0,
    Math.min(visibleItems.length - 1, targetVisIdx)
  );
  if (clampedTargetVisIdx === originVisIdx) {
    return normalized;
  }

  const nextVisible = [...visibleItems];
  const [moved] = nextVisible.splice(originVisIdx, 1);
  nextVisible.splice(clampedTargetVisIdx, 0, moved);

  const result = [...normalized];
  for (let i = 0; i < visibleSlotIndices.length; i++) {
    result[visibleSlotIndices[i]] = nextVisible[i];
  }
  return result;
}

/**
 * Resolves the active sidebar liquid-capsule anchor (`SidebarNavId | 'settings' | null`).
 * - Direct match when `activePage` is `'settings'` or a currently visible `SidebarNavId`.
 * - When viewing sub-detail routes (`'artist'` / `'playlist'`) or a newly hidden top-level page,
 *   walks backward through `navHistory` from `navIndex - 1` to find the nearest visible
 *   top-level host entry, falling back gracefully to `'library'` or `'home'`.
 */
export function resolveSidebarTrackAnchor(
  activePage: ActivePage,
  navHistory: readonly { readonly page: ActivePage }[],
  navIndex: number,
  visibleNavOrder: readonly SidebarNavId[]
): SidebarNavId | 'settings' | null {
  if (activePage === 'settings') return 'settings';
  if (visibleNavOrder.length === 0) return null;

  const visibleSet = new Set<SidebarNavId>(visibleNavOrder);
  if (visibleSet.has(activePage as SidebarNavId)) {
    return activePage as SidebarNavId;
  }

  const startIdx = Math.min(navIndex - 1, navHistory.length - 1);
  for (let i = startIdx; i >= 0; i--) {
    const candidatePage = navHistory[i]?.page;
    if (!candidatePage) continue;
    if (visibleSet.has(candidatePage as SidebarNavId)) {
      return candidatePage as SidebarNavId;
    }
  }

  if (
    (activePage === 'playlist' || activePage === 'artist') &&
    visibleSet.has('library')
  ) {
    return 'library';
  }
  if (visibleSet.has('home')) {
    return 'home';
  }
  return visibleNavOrder[0] ?? null;
}

/**
 * Computes the target index in full `sidebarNavOrder` when shifting `id` one visible slot
 * up or down, cleanly skipping over any hidden items in between so "上移一位 / 下移一位"
 * always produces an immediate, expected visible swap.
 */
export function computeVisibleShiftTargetIndex(
  order: readonly SidebarNavId[],
  hiddenIds: readonly SidebarNavId[],
  id: SidebarNavId,
  direction: 'up' | 'down'
): number | null {
  const normalized = normalizeFullSidebarOrder(order);
  const visible = getVisibleSidebarNavOrder(normalized, hiddenIds);
  const visIdx = visible.indexOf(id);
  if (visIdx === -1) return null;

  const neighborVisIdx = direction === 'up' ? visIdx - 1 : visIdx + 1;
  if (neighborVisIdx < 0 || neighborVisIdx >= visible.length) return null;

  const neighborId = visible[neighborVisIdx];
  const neighborStoreIdx = normalized.indexOf(neighborId);
  return neighborStoreIdx === -1 ? null : neighborStoreIdx;
}

export function canShiftVisibleSidebarNav(
  order: readonly SidebarNavId[],
  hiddenIds: readonly SidebarNavId[],
  id: SidebarNavId,
  direction: 'up' | 'down'
): boolean {
  return (
    computeVisibleShiftTargetIndex(order, hiddenIds, id, direction) !== null
  );
}
