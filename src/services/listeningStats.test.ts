import type { CloudArchiveSnapshot, Song } from '../types/music';
import {
  ListeningStatsService,
  createEmptyDeviceBucket,
  mergeListeningArchive,
  migrateLegacyV1ToV2,
  type ListeningArchivePayloadV2,
} from './listeningStats.ts';

interface StrictAssert {
  equal<T>(actual: unknown, expected: T, message?: string): void;
  deepStrictEqual<T>(actual: unknown, expected: T, message?: string): void;
  ok(value: unknown, message?: string): void;
}

async function loadNodeStrictAssert(): Promise<StrictAssert> {
  const specifier: string = 'node:assert/strict';
  const mod = (await import(specifier)) as { default: StrictAssert };
  return mod.default;
}

function makeSong(overrides: Partial<Song> & { id: number; mid: string; title: string }): Song {
  const artistName = overrides.artistText ?? '测试歌手';
  return {
    id: overrides.id,
    mid: overrides.mid,
    platform: overrides.platform ?? 'qq',
    title: overrides.title,
    artists: overrides.artists ?? [{ id: overrides.id * 10, mid: `art-${overrides.id}`, name: artistName }],
    artistText: artistName,
    album: overrides.album ?? {
      id: overrides.id * 100,
      mid: `alb-${overrides.id}`,
      name: '测试专辑',
      coverUrl: `https://example.com/${overrides.mid}.jpg`,
    },
    coverUrl: overrides.coverUrl ?? `https://example.com/${overrides.mid}.jpg`,
    durationMs: overrides.durationMs ?? 210_000,
  };
}

function makeOfficialSnapshot(
  fetchedAt: number,
  neteaseTopSong?: Song,
  neteasePlayCount = 42
): CloudArchiveSnapshot {
  const song =
    neteaseTopSong ??
    makeSong({
      id: 88001,
      mid: 'ne_88001',
      platform: 'netease',
      title: '夜空中最亮的星',
      artistText: '逃跑计划',
    });

  return {
    fetchedAt,
    netease: {
      loggedIn: true,
      userId: '39821045',
      nickname: '云村旅人',
      avatar: '',
      level: 9,
      listenSongs: 3200,
      createDays: 1800,
      createTimeMs: 1_500_000_000_000,
      weekRecords: [{ playCount: 8, score: 100, song }],
      allRecords: [{ playCount: neteasePlayCount, score: 100, song }],
      recentSongs: [{ playTimeMs: fetchedAt - 1000, song }],
      recordsPrivate: false,
      note: null,
    },
    qq: {
      loggedIn: true,
      uin: '10086',
      nickname: 'Scaiom',
      avatar: '',
      isVip: true,
      vipLevel: 8,
      musicLevel: 12,
      vipScore: 28000,
      likedCount: 240,
      createdPlaylistCount: 6,
      favPlaylistCount: 18,
      signature: '流光逐字',
      geneTags: ['深夜流光', 'Synth-Pop'],
      reportHighlights: [{ title: '年度氛围', value: '深夜漫游', subtitle: null }],
      note: null,
    },
  };
}

export async function runListeningStatsTests(): Promise<{ passed: number }> {
  const assert: StrictAssert = await loadNodeStrictAssert();
  let passed = 0;
  const test = (name: string, fn: () => void) => {
    fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  };

  console.log('Running listeningStats v2 CRDT & 2026 report tests...');

  // 1. v1 -> v2 lossless migration
  test('migrates legacy v1 stats into local device bucket with zero data loss', () => {
    const songA = makeSong({
      id: 1001,
      mid: '001CruelSummer',
      platform: 'qq',
      title: 'Cruel Summer',
      artistText: 'Taylor Swift',
    });
    const ts2026 = new Date(2026, 4, 18, 22, 30, 0).getTime();

    const legacyV1 = {
      version: 1,
      todayKey: '2026-05-18',
      todayListenMs: 180_000,
      todayPlayCount: 2,
      todaySongKeys: ['mid:001CruelSummer'],
      totalListenMs: 540_000,
      totalPlayCount: 6,
      songs: {
        'mid:001CruelSummer': {
          key: 'mid:001CruelSummer',
          id: 1001,
          mid: '001CruelSummer',
          title: 'Cruel Summer',
          artistText: 'Taylor Swift',
          albumName: 'Lover',
          coverUrl: songA.coverUrl,
          durationMs: 178_000,
          playCount: 6,
          totalListenMs: 540_000,
          lastPlayedAt: ts2026,
          songSnapshot: songA,
        },
      },
      artists: {
        'mid:art-1001': {
          key: 'mid:art-1001',
          id: 10010,
          mid: 'art-1001',
          name: 'Taylor Swift',
          playCount: 6,
          totalListenMs: 540_000,
          lastPlayedAt: ts2026,
        },
      },
    };

    const migrated = migrateLegacyV1ToV2(legacyV1, 'dev-desktop', '主力台式机');
    assert.equal(migrated.version, 2);
    const bucket = migrated.devices['dev-desktop'];
    assert.ok(bucket);
    assert.equal(bucket.deviceName, '主力台式机');
    assert.equal(bucket.totalListenMs, 540_000);
    assert.equal(bucket.totalPlayCount, 6);
    assert.equal(bucket.songs['mid:001CruelSummer']?.playCount, 6);
    assert.equal(bucket.daily['2026-05-18']?.listenMs, 180_000);
    assert.equal(bucket.daily['2026-05-18']?.playCount, 2);
    assert.equal(bucket.monthly['2026-05']?.listenMs, 540_000);
    assert.equal(bucket.yearlySongs['2026']?.['mid:001CruelSummer']?.playCount, 6);
    assert.equal(bucket.platformMs.qq, 540_000);

    // Service initialized from legacy v1 preserves everything seamlessly
    const svc = new ListeningStatsService({
      deviceId: 'dev-desktop',
      deviceName: '主力台式机',
      persist: false,
      initialRaw: legacyV1,
    });
    const snap = svc.getSnapshot();
    assert.equal(snap.totalListenMs, 540_000);
    assert.equal(snap.totalPlayCount, 6);
    assert.equal(snap.topSongs[0]?.title, 'Cruel Summer');
    assert.equal(svc.getYearlyReport(2026).totalListenMs, 540_000);
  });

  // 2. 2026 monthly, 24h hourly, platform & persona accounting
  test('records 2026 monthly, 24h hourly, platform, activeDays and persona accurately', () => {
    const svc = new ListeningStatsService({
      deviceId: 'dev-main',
      deviceName: 'Windows 台式机',
      persist: false,
    });

    const neteaseSong = makeSong({
      id: 5001,
      mid: 'ne_5001',
      platform: 'netease',
      title: '晴天',
      artistText: '周杰伦',
    });
    const qqSong = makeSong({
      id: 2001,
      mid: 'qq_2001',
      platform: 'qq',
      title: 'Cruel Summer',
      artistText: 'Taylor Swift',
    });

    // March 2026, 01:15 AM (late night) -> 30s on NetEase across 2 ticks + 2 plays
    const marDate = new Date(2026, 2, 10, 1, 15, 0);
    svc.recordListeningTime(neteaseSong, 15_000, marDate);
    svc.recordListeningTime(neteaseSong, 15_000, marDate);
    svc.recordSongPlay(neteaseSong, marDate);
    svc.recordSongPlay(neteaseSong, marDate);

    // November 2026, 22:40 PM -> 10s on QQ + 1 play
    const novDate = new Date(2026, 10, 5, 22, 40, 0);
    svc.recordListeningTime(qqSong, 10_000, novDate);
    svc.recordSongPlay(qqSong, novDate);

    const report = svc.getYearlyReport(2026);
    assert.equal(report.year, 2026);
    assert.equal(report.totalListenMs, 40_000);
    assert.equal(report.totalPlayCount, 3);
    assert.equal(report.uniqueSongCount, 2);
    assert.equal(report.activeDays, 2);
    assert.equal(report.monthlyMs[2], 30_000); // March (index 2)
    assert.equal(report.monthlyPlays[2], 2);
    assert.equal(report.monthlyMs[10], 10_000); // November (index 10)
    assert.equal(report.monthlyPlays[10], 1);
    assert.equal(report.peakMonthIndex, 2);
    assert.equal(report.hourlyMs[1], 30_000);
    assert.equal(report.hourlyMs[22], 10_000);
    assert.equal(report.peakHour, 1);
    assert.equal(report.personaTitle, '零点星海漫游者');
    assert.equal(report.platformMs.netease, 30_000);
    assert.equal(report.platformMs.qq, 10_000);
    assert.equal(report.platformMs.local, 0);
    assert.equal(report.topSongs[0]?.title, '晴天');
    assert.equal(report.topSongs[0]?.playCount, 2);
    assert.equal(report.topArtists[0]?.name, '周杰伦');
  });

  // 3. Multi-device CRDT merge: commutative, idempotent, preserves both devices
  test('multi-device CRDT merge is strictly commutative and idempotent', () => {
    const song1 = makeSong({ id: 1, mid: 'm1', title: 'Song One', artistText: 'Artist A' });
    const song2 = makeSong({ id: 2, mid: 'm2', platform: 'netease', title: 'Song Two', artistText: 'Artist B' });

    const svcA = new ListeningStatsService({ deviceId: 'dev-a', deviceName: '家里台式机', persist: false });
    const svcB = new ListeningStatsService({ deviceId: 'dev-b', deviceName: '随身笔记本', persist: false });

    const t1 = new Date(2026, 6, 1, 20, 0, 0);
    const t2 = new Date(2026, 6, 2, 23, 0, 0);

    svcA.recordListeningTime(song1, 12_000, t1);
    svcA.recordSongPlay(song1, t1);

    svcB.recordListeningTime(song1, 8_000, t2);
    svcB.recordSongPlay(song1, t2);
    svcB.recordListeningTime(song2, 15_000, t2);
    svcB.recordSongPlay(song2, t2);

    const payloadA = svcA.exportArchivePayload();
    const payloadB = svcB.exportArchivePayload();

    const mergeAB = mergeListeningArchive(payloadA, payloadB);
    const mergeBA = mergeListeningArchive(payloadB, payloadA);

    assert.equal(mergeAB.changed, true);
    assert.equal(mergeBA.changed, true);
    assert.deepStrictEqual(
      mergeAB.merged,
      mergeBA.merged,
      'CRDT merge(A, B) must equal merge(B, A)'
    );
    assert.deepStrictEqual(Object.keys(mergeAB.merged.devices), ['dev-a', 'dev-b']);

    // Idempotency: merging B again or merging with itself yields changed=false
    const mergeAgain = mergeListeningArchive(mergeAB.merged, payloadB);
    assert.equal(mergeAgain.changed, false);
    assert.deepStrictEqual(mergeAgain.merged, mergeAB.merged);

    const mergeSelf = mergeListeningArchive(mergeAB.merged, mergeAB.merged);
    assert.equal(mergeSelf.changed, false);

    // Aggregated report across both devices sums counts cleanly
    const imported = svcA.mergeRemotePayload(payloadB);
    assert.equal(imported.changed, true);
    assert.equal(imported.deviceCount, 2);
    assert.equal(imported.totalSongs, 2);

    const combinedReport = svcA.getYearlyReport(2026);
    assert.equal(combinedReport.deviceCount, 2);
    assert.equal(combinedReport.totalListenMs, 35_000);
    assert.equal(combinedReport.totalPlayCount, 3);
    assert.equal(combinedReport.activeDays, 2);
    assert.equal(combinedReport.topSongs[0]?.title, 'Song One');
    assert.equal(combinedReport.topSongs[0]?.playCount, 2);
  });

  // 4. Same-device restore from older backup never loses counts (monotonic max)
  test('same-device restore from older backup preserves larger counts and recovers missing records', () => {
    const songCurrent = makeSong({ id: 10, mid: 'm10', title: 'First Love', artistText: '宇多田光' });
    const songOldOnly = makeSong({ id: 11, mid: 'm11', title: 'Lemon', artistText: '米津玄师' });

    const currentSvc = new ListeningStatsService({
      deviceId: 'dev-same',
      deviceName: '最新设备名',
      persist: false,
    });
    const d1 = new Date(2026, 3, 12, 21, 0, 0);
    for (let i = 0; i < 5; i++) {
      currentSvc.recordListeningTime(songCurrent, 10_000, d1);
      currentSvc.recordSongPlay(songCurrent, d1);
    }

    // Build an older backup for the exact same deviceId with smaller counts on songCurrent,
    // plus an older track songOldOnly on an earlier day.
    const backupSvc = new ListeningStatsService({
      deviceId: 'dev-same',
      deviceName: '旧设备名',
      persist: false,
    });
    const d0 = new Date(2026, 0, 8, 9, 0, 0);
    backupSvc.recordListeningTime(songCurrent, 10_000, d1);
    backupSvc.recordSongPlay(songCurrent, d1);
    backupSvc.recordListeningTime(songOldOnly, 12_000, d0);
    backupSvc.recordSongPlay(songOldOnly, d0);

    const backupPayload = backupSvc.exportArchivePayload();
    // Force older backup timestamp to be earlier
    backupPayload.devices['dev-same'].updatedAt =
      currentSvc.exportArchivePayload().devices['dev-same'].updatedAt - 10_000;

    const { merged, changed } = mergeListeningArchive(
      currentSvc.exportArchivePayload(),
      backupPayload
    );
    assert.equal(changed, true);

    const mergedBucket = merged.devices['dev-same'];
    assert.equal(mergedBucket.deviceName, '最新设备名');
    assert.equal(mergedBucket.songs['mid:m10']?.playCount, 5, 'must not roll back playCount');
    assert.equal(mergedBucket.songs['mid:m10']?.totalListenMs, 50_000, 'must not roll back listenMs');
    assert.equal(mergedBucket.songs['mid:m11']?.playCount, 1, 'recovers missing track from backup');
    assert.equal(mergedBucket.daily['2026-01-08']?.playCount, 1, 'recovers missing day from backup');
    assert.equal(mergedBucket.daily['2026-04-12']?.playCount, 5, 'keeps larger current day count');
  });

  // 5. Official snapshot retains fresher fetchedAt & combinedTopSongs fuses NetEase real playCount
  test('officialSnapshot retains newer fetchedAt and combinedTopSongs fuses official NetEase playCount', () => {
    const sharedNeteaseSong = makeSong({
      id: 7777,
      mid: 'ne_7777',
      platform: 'netease',
      title: '红豆',
      artistText: '王菲',
    });

    const olderOfficial = makeOfficialSnapshot(1_700_000_001_000, sharedNeteaseSong, 30);
    const newerOfficial = makeOfficialSnapshot(1_700_000_009_000, sharedNeteaseSong, 88);

    const baseA: ListeningArchivePayloadV2 = {
      version: 2,
      updatedAt: 1000,
      devices: { 'dev-1': createEmptyDeviceBucket('dev-1', '设备1', 1000) },
      officialSnapshot: olderOfficial,
    };
    const baseB: ListeningArchivePayloadV2 = {
      version: 2,
      updatedAt: 2000,
      devices: { 'dev-1': createEmptyDeviceBucket('dev-1', '设备1', 2000) },
      officialSnapshot: newerOfficial,
    };

    const m1 = mergeListeningArchive(baseA, baseB);
    const m2 = mergeListeningArchive(baseB, baseA);
    assert.equal(m1.merged.officialSnapshot?.fetchedAt, 1_700_000_009_000);
    assert.equal(m2.merged.officialSnapshot?.fetchedAt, 1_700_000_009_000);
    assert.equal(m1.merged.officialSnapshot?.netease.allRecords[0]?.playCount, 88);

    // Verify combinedTopSongs merges local (3 plays) + official NetEase (88 plays) -> 88 plays with source='combined'
    const svc = new ListeningStatsService({
      deviceId: 'dev-1',
      deviceName: '设备1',
      persist: false,
    });
    const d = new Date(2026, 7, 15, 20, 0, 0);
    for (let i = 0; i < 3; i++) {
      svc.recordListeningTime(sharedNeteaseSong, 15_000, d);
      svc.recordSongPlay(sharedNeteaseSong, d);
    }
    svc.updateOfficialSnapshot(newerOfficial);

    const report = svc.getYearlyReport(2026);
    assert.equal(report.topSongs[0]?.playCount, 3);
    assert.equal(report.combinedTopSongs[0]?.title, '红豆');
    assert.equal(report.combinedTopSongs[0]?.playCount, 88);
    assert.equal(report.combinedTopSongs[0]?.localPlayCount, 3);
    assert.equal(report.combinedTopSongs[0]?.officialPlayCount, 88);
    assert.equal(report.combinedTopSongs[0]?.source, 'combined');
  });

  // 6. Malformed remote payloads are ignored safely
  test('ignores null and malformed remote payloads safely', () => {
    const svc = new ListeningStatsService({
      deviceId: 'dev-safe',
      deviceName: '安全测试',
      persist: false,
    });
    const resNull = svc.mergeRemotePayload(null);
    assert.equal(resNull.changed, false);
    const resEmpty = svc.mergeRemotePayload({});
    assert.equal(resEmpty.changed, false);
    const resPrim = svc.mergeRemotePayload('corrupted');
    assert.equal(resPrim.changed, false);
  });

  // 7. Device naming + JSON export/import roundtrip
  test('supports device renaming and JSON export/import archive roundtrip', () => {
    const src = new ListeningStatsService({
      deviceId: 'dev-laptop',
      deviceName: '旧名称',
      persist: false,
    });
    src.setDeviceName('随身轻薄本');
    assert.deepStrictEqual(src.getDeviceInfo(), {
      deviceId: 'dev-laptop',
      deviceName: '随身轻薄本',
    });

    const song = makeSong({
      id: 3003,
      mid: 'm3003',
      platform: 'qq',
      title: '夜曲',
      artistText: '周杰伦',
    });
    const d = new Date(2026, 9, 20, 23, 10, 0);
    src.recordListeningTime(song, 12_000, d);
    src.recordSongPlay(song, d);

    const exportedJson = src.exportArchiveJson();
    const dst = new ListeningStatsService({
      deviceId: 'dev-home',
      deviceName: '书房台式机',
      persist: false,
    });
    const imported = dst.importArchiveJson(exportedJson);
    assert.equal(imported.changed, true);
    assert.equal(imported.deviceCount, 2);
    assert.equal(imported.totalSongs, 1);
    assert.equal(dst.getSnapshot().totalListenMs, 12_000);
    assert.equal(dst.getSnapshot().localDeviceName, '书房台式机');
  });

  // 8. Official NetEase records with playCount === 0 & score > 0 must never fabricate playCount
  test('never fabricates playCount for NetEase official songs or artists when playCount is 0', () => {
    const scoreOnlySongA = makeSong({
      id: 91001,
      mid: 'ne_91001',
      platform: 'netease',
      title: '无计次热度歌A',
      artistText: '热榜歌手甲',
    });
    const scoreOnlySongB = makeSong({
      id: 91002,
      mid: 'ne_91002',
      platform: 'netease',
      title: '无计次热度歌B',
      artistText: '热榜歌手乙',
    });

    const cloudZeroCount: CloudArchiveSnapshot = {
      ...makeOfficialSnapshot(1_760_000_000_000, scoreOnlySongA, 0),
      netease: {
        ...makeOfficialSnapshot(1_760_000_000_000, scoreOnlySongA, 0).netease,
        weekRecords: [{ playCount: 0, score: 80, song: scoreOnlySongB }],
        allRecords: [
          { playCount: 0, score: 95, song: scoreOnlySongA },
          { playCount: 0, score: 68, song: scoreOnlySongB },
        ],
      },
    };

    const svc = new ListeningStatsService({
      deviceId: 'dev-zero',
      deviceName: '零臆造测试',
      persist: false,
    });
    let emitCount = 0;
    svc.subscribe(() => {
      emitCount += 1;
    });
    svc.updateOfficialSnapshot(cloudZeroCount);
    // Repeated identical snapshot update should be a no-op (no redundant emit)
    svc.updateOfficialSnapshot(cloudZeroCount);
    assert.equal(emitCount, 1, 'identical officialSnapshot must not re-emit');

    const report = svc.getYearlyReport(2026);
    assert.equal(report.combinedTopSongs[0]?.title, '无计次热度歌A');
    assert.equal(report.combinedTopSongs[0]?.playCount, 0, 'song playCount stays 0');
    assert.equal(report.combinedTopSongs[0]?.officialPlayCount, 0);
    assert.equal(report.combinedTopSongs[0]?.officialScore, 95);

    assert.equal(report.topArtists[0]?.name, '热榜歌手甲');
    assert.equal(report.topArtists[0]?.playCount, 0, 'artist playCount stays 0');
    assert.equal(report.topArtists[0]?.officialScore, 95);
    assert.equal(report.topArtists[1]?.name, '热榜歌手乙');
    assert.equal(report.topArtists[1]?.playCount, 0, 'second artist playCount stays 0');
    assert.equal(report.topArtists[1]?.officialScore, 68);
  });

  // 9. Cross-year hourlyMs & platformMs isolation (no 2025 leaking into 2026) + CRDT merge commutativity
  test('isolates yearlyHourlyMs and yearlyPlatformMs across years without cross-year distortion', () => {
    const svc = new ListeningStatsService({
      deviceId: 'dev-cross-year',
      deviceName: '跨年隔离设备',
      persist: false,
    });
    const qqSong2025 = makeSong({
      id: 4101,
      mid: 'qq_4101',
      platform: 'qq',
      title: '2025 旧歌',
      artistText: '歌手甲',
    });
    const neteaseSong2026 = makeSong({
      id: 4202,
      mid: 'ne_4202',
      platform: 'netease',
      title: '2026 新歌',
      artistText: '歌手乙',
    });

    // 2025-12-30 09:00 on QQ: 15s
    const d2025 = new Date(2025, 11, 30, 9, 0, 0);
    svc.recordListeningTime(qqSong2025, 15_000, d2025);
    svc.recordSongPlay(qqSong2025, d2025);

    // 2026-01-02 23:00 on NetEase: 12s
    const d2026 = new Date(2026, 0, 2, 23, 0, 0);
    svc.recordListeningTime(neteaseSong2026, 12_000, d2026);
    svc.recordSongPlay(neteaseSong2026, d2026);

    const r2025 = svc.getYearlyReport(2025);
    assert.equal(r2025.hourlyMs[9], 15_000);
    assert.equal(r2025.hourlyMs[23], 0, '2026 hour must not leak into 2025');
    assert.equal(r2025.peakHour, 9);
    assert.equal(r2025.platformMs.qq, 15_000);
    assert.equal(r2025.platformMs.netease, 0, '2026 NetEase ms must not leak into 2025');

    const r2026 = svc.getYearlyReport(2026);
    assert.equal(r2026.hourlyMs[23], 12_000);
    assert.equal(r2026.hourlyMs[9], 0, '2025 hour must not leak into 2026');
    assert.equal(r2026.peakHour, 23);
    assert.equal(r2026.platformMs.netease, 12_000);
    assert.equal(r2026.platformMs.qq, 0, '2025 QQ ms must not leak into 2026');

    // Empty year 2027 must report all zeroes
    const r2027 = svc.getYearlyReport(2027);
    assert.equal(r2027.totalListenMs, 0);
    assert.equal(r2027.peakHour, -1);
    assert.equal(r2027.platformMs.qq, 0);
    assert.equal(r2027.platformMs.netease, 0);

    // Same-device CRDT merge preserves per-year maps commutatively
    const svcPeer = new ListeningStatsService({
      deviceId: 'dev-cross-year',
      deviceName: '跨年隔离设备',
      persist: false,
    });
    const d2026Extra = new Date(2026, 2, 15, 14, 0, 0);
    svcPeer.recordListeningTime(qqSong2025, 10_000, d2026Extra);
    const pA = svc.exportArchivePayload();
    const pB = svcPeer.exportArchivePayload();
    const mAB = mergeListeningArchive(pA, pB);
    const mBA = mergeListeningArchive(pB, pA);
    assert.deepStrictEqual(mAB.merged, mBA.merged);
    assert.equal(mAB.merged.devices['dev-cross-year']?.yearlyHourlyMs?.['2026']?.[14], 10_000);
    assert.equal(mAB.merged.devices['dev-cross-year']?.yearlyHourlyMs?.['2026']?.[23], 12_000);
    assert.equal(mAB.merged.devices['dev-cross-year']?.yearlyPlatformMs?.['2026']?.qq, 10_000);
    assert.equal(mAB.merged.devices['dev-cross-year']?.yearlyPlatformMs?.['2026']?.netease, 12_000);
  });

  // 10. getHeatmapData aggregates multi-device daily listening & 4-tier levels + playable previews
  test('getHeatmapData fuses multi-device daily buckets, computes 4 intensity levels and song previews', () => {
    const svcA = new ListeningStatsService({ deviceId: 'dev-hm-a', deviceName: '设备A', persist: false });
    const svcB = new ListeningStatsService({ deviceId: 'dev-hm-b', deviceName: '设备B', persist: false });
    const s1 = makeSong({ id: 601, mid: 'm601', title: '稻香', artistText: '周杰伦' });
    const s2 = makeSong({ id: 602, mid: 'm602', platform: 'netease', title: '起风了', artistText: '买辣椒也用券' });

    const anchor = new Date(2026, 11, 20, 12, 0, 0); // 2026-12-20
    const dayMinus2 = new Date(2026, 11, 18, 20, 0, 0);
    const dayMinus1 = new Date(2026, 11, 19, 21, 0, 0);

    // 2026-12-18: 5s (low)
    svcA.recordListeningTime(s1, 5_000, dayMinus2);
    svcA.recordSongPlay(s1, dayMinus2);

    // 2026-12-19: 15s + 15s = 30s across 2 devices (max -> level 4)
    svcA.recordListeningTime(s1, 15_000, dayMinus1);
    svcA.recordSongPlay(s1, dayMinus1);
    svcB.recordListeningTime(s2, 15_000, dayMinus1);
    svcB.recordSongPlay(s2, dayMinus1);

    // 2026-12-20: 15s (50% -> level 2)
    svcA.recordListeningTime(s2, 15_000, anchor);
    svcA.recordSongPlay(s2, anchor);

    svcA.mergeRemotePayload(svcB.exportArchivePayload());

    const hm = svcA.getHeatmapData(7, anchor);
    assert.equal(hm.length, 7);
    assert.equal(hm[0]?.dateKey, '2026-12-14');
    assert.equal(hm[6]?.dateKey, '2026-12-20');
    assert.equal(hm[0]?.level, 0);

    const d18 = hm.find((x) => x.dateKey === '2026-12-18');
    const d19 = hm.find((x) => x.dateKey === '2026-12-19');
    const d20 = hm.find((x) => x.dateKey === '2026-12-20');
    assert.equal(d18?.level, 1);
    assert.equal(d19?.listenMs, 30_000);
    assert.equal(d19?.playCount, 2);
    assert.equal(d19?.uniqueSongCount, 2);
    assert.equal(d19?.songs.length, 2);
    assert.equal(d19?.level, 4);
    assert.equal(d20?.level, 2);
  });

  // 11. getStreakStats calculates current streak, yesterday grace window & cross-month longest streak
  test('getStreakStats computes active streak, yesterday grace window, break reset and longest streak', () => {
    const svc = new ListeningStatsService({ deviceId: 'dev-streak', deviceName: '打卡设备', persist: false });
    const s = makeSong({ id: 701, mid: 'm701', title: '晴天', artistText: '周杰伦' });

    // Historical 5-day streak across Jan -> Feb 2026 (Jan 29, 30, 31, Feb 1, 2)
    for (const [m, d] of [
      [0, 29],
      [0, 30],
      [0, 31],
      [1, 1],
      [1, 2],
    ]) {
      const dt = new Date(2026, m, d, 20, 0, 0);
      svc.recordListeningTime(s, 10_000, dt);
      svc.recordSongPlay(s, dt);
    }

    // Recent 3-day streak ending Dec 29, 2026 (Dec 27, 28, 29)
    for (const day of [27, 28, 29]) {
      const dt = new Date(2026, 11, day, 21, 0, 0);
      svc.recordListeningTime(s, 8_000, dt);
      svc.recordSongPlay(s, dt);
    }

    // Checking on Dec 30 before listening today -> grace keeps 3-day streak, listenedToday=false
    const stGrace = svc.getStreakStats(new Date(2026, 11, 30, 10, 0, 0));
    assert.equal(stGrace.currentStreakDays, 3);
    assert.equal(stGrace.longestStreakDays, 5);
    assert.equal(stGrace.totalActiveDays, 8);
    assert.equal(stGrace.listenedToday, false);
    assert.equal(stGrace.lastActiveDateKey, '2026-12-29');

    // Checking on Dec 31 without listening on Dec 30 -> streak broken (0), longest still 5
    const stBroken = svc.getStreakStats(new Date(2026, 11, 31, 10, 0, 0));
    assert.equal(stBroken.currentStreakDays, 0);
    assert.equal(stBroken.longestStreakDays, 5);

    // Record on Dec 30 -> checking on Dec 30 yields 4 days and listenedToday=true
    svc.recordListeningTime(s, 10_000, new Date(2026, 11, 30, 11, 0, 0));
    const stToday = svc.getStreakStats(new Date(2026, 11, 30, 12, 0, 0));
    assert.equal(stToday.currentStreakDays, 4);
    assert.equal(stToday.listenedToday, true);
    assert.equal(stToday.lastActiveDateKey, '2026-12-30');
  });

  // 12. getMonthlyReport computes daily series, peak day, top songs & MoM change
  test('getMonthlyReport computes monthly totals, peak day, top songs and MoM growth', () => {
    const svc = new ListeningStatsService({ deviceId: 'dev-month', deviceName: '月报设备', persist: false });
    const sA = makeSong({ id: 801, mid: 'm801', title: '夜曲', artistText: '周杰伦' });
    const sB = makeSong({ id: 802, mid: 'm802', title: '七里香', artistText: '周杰伦' });

    // Previous month (2026-11): 10s
    svc.recordListeningTime(sA, 10_000, new Date(2026, 10, 12, 20, 0, 0));
    svc.recordSongPlay(sA, new Date(2026, 10, 12, 20, 0, 0));

    // Target month (2026-12): Dec 5 -> 5s (sA), Dec 12 -> 15s (sA + sB) => total 20s (+100% MoM)
    svc.recordListeningTime(sA, 5_000, new Date(2026, 11, 5, 18, 0, 0));
    svc.recordSongPlay(sA, new Date(2026, 11, 5, 18, 0, 0));

    svc.recordListeningTime(sA, 10_000, new Date(2026, 11, 12, 22, 0, 0));
    svc.recordSongPlay(sA, new Date(2026, 11, 12, 22, 0, 0));
    svc.recordListeningTime(sB, 5_000, new Date(2026, 11, 12, 22, 5, 0));
    svc.recordSongPlay(sB, new Date(2026, 11, 12, 22, 5, 0));

    const monthly = svc.getMonthlyReport('2026-12');
    assert.equal(monthly.ym, '2026-12');
    assert.equal(monthly.daysInMonth, 31);
    assert.equal(monthly.dailySeries.length, 31);
    assert.equal(monthly.totalListenMs, 20_000);
    assert.equal(monthly.totalPlayCount, 3);
    assert.equal(monthly.activeDays, 2);
    assert.equal(monthly.uniqueSongCount, 2);
    assert.equal(monthly.peakDayKey, '2026-12-12');
    assert.equal(monthly.peakDayListenMs, 15_000);
    assert.equal(monthly.prevMonthListenMs, 10_000);
    assert.equal(monthly.momChangePct, 100);
    assert.equal(monthly.topSongs[0]?.title, '夜曲');
  });

  // 13. getDeviceBreakdown & removeDeviceBucket (protects local bucket, removes retired remote bucket)
  test('getDeviceBreakdown ranks devices with local first and removeDeviceBucket protects local bucket', () => {
    const localSvc = new ListeningStatsService({ deviceId: 'dev-local', deviceName: '主力机', persist: false });
    const oldLaptop = new ListeningStatsService({ deviceId: 'dev-old', deviceName: '退役轻薄本', persist: false });
    const s = makeSong({ id: 901, mid: 'm901', title: '花海', artistText: '周杰伦' });

    localSvc.recordListeningTime(s, 15_000, new Date(2026, 11, 28, 20, 0, 0));
    localSvc.recordSongPlay(s, new Date(2026, 11, 28, 20, 0, 0));

    oldLaptop.recordListeningTime(s, 5_000, new Date(2026, 8, 1, 14, 0, 0));
    oldLaptop.recordSongPlay(s, new Date(2026, 8, 1, 14, 0, 0));

    localSvc.mergeRemotePayload(oldLaptop.exportArchivePayload());

    const breakdown = localSvc.getDeviceBreakdown();
    assert.equal(breakdown.length, 2);
    assert.equal(breakdown[0]?.deviceId, 'dev-local');
    assert.equal(breakdown[0]?.isLocal, true);
    assert.equal(breakdown[0]?.sharePct, 75);
    assert.equal(breakdown[1]?.deviceId, 'dev-old');
    assert.equal(breakdown[1]?.isLocal, false);
    assert.equal(breakdown[1]?.sharePct, 25);

    // Local device bucket cannot be removed
    assert.equal(localSvc.removeDeviceBucket('dev-local'), false);
    assert.equal(localSvc.removeDeviceBucket('dev-nonexistent'), false);

    // Stale remote device bucket can be cleaned safely
    assert.equal(localSvc.removeDeviceBucket('dev-old'), true);
    const afterCleanup = localSvc.getDeviceBreakdown();
    assert.equal(afterCleanup.length, 1);
    assert.equal(afterCleanup[0]?.deviceId, 'dev-local');
    assert.equal(localSvc.getSnapshot().deviceCount, 1);
  });

  // 14. Cross-midnight & cross-year slice splitting + >=3s ongoing songKeys attribution
  test('splits cross-midnight/cross-year listening intervals accurately and attributes ongoing songKeys after >=3s', () => {
    const svc = new ListeningStatsService({
      deviceId: 'dev-midnight',
      deviceName: '跨夜测试设备',
      persist: false,
    });
    const nightSong = makeSong({
      id: 9501,
      mid: 'ne_9501',
      platform: 'netease',
      title: '跨年夜曲',
      artistText: '午夜旅人',
    });

    // Started at 2025-12-31 23:58:00 with verified play count
    svc.recordSongPlay(nightSong, new Date(2025, 11, 31, 23, 58, 0));

    // Tick crossing New Year midnight: 2025-12-31 23:59:52 -> 2026-01-01 00:00:04 (12,000ms total: 8s in 2025 + 4s in 2026)
    svc.recordListeningTime(nightSong, 12_000, new Date(2026, 0, 1, 0, 0, 4));

    const r2025 = svc.getYearlyReport(2025);
    const r2026 = svc.getYearlyReport(2026);
    assert.equal(r2025.totalListenMs, 8_000, '8s before midnight attributed to 2025');
    assert.equal(r2025.hourlyMs[23], 8_000);
    assert.equal(r2025.platformMs.netease, 8_000);
    assert.equal(r2026.totalListenMs, 4_000, '4s after midnight attributed to 2026');
    assert.equal(r2026.hourlyMs[0], 4_000);
    assert.equal(r2026.platformMs.netease, 4_000);

    // New day 2026-01-01 accumulated 4,000ms (>=3,000ms), so songKeys must automatically include nightSong
    const hm = svc.getHeatmapData(2, new Date(2026, 0, 1, 12, 0, 0));
    const jan1 = hm.find((d) => d.dateKey === '2026-01-01');
    assert.equal(jan1?.listenMs, 4_000);
    assert.equal(jan1?.uniqueSongCount, 1);
    assert.equal(jan1?.songs[0]?.title, '跨年夜曲');
  });

  // 15. Single-loop auto replay counting + playbackRate & seek/backlog duration guard
  test('credits single-loop replay cycles automatically and guards against seek/backlog inflation', () => {
    const svc = new ListeningStatsService({
      deviceId: 'dev-loop',
      deviceName: '单曲循环测试',
      persist: false,
    });
    const loopSong = makeSong({
      id: 9601,
      mid: 'qq_9601',
      platform: 'qq',
      title: '循环旋律',
      artistText: '测试歌者',
      durationMs: 40_000, // 1x threshold: round(40_000 * 0.85) = 34_000ms; 2x threshold: round(20_000 * 0.85) = 17_000ms
    });

    let t = new Date(2026, 5, 10, 21, 5, 0).getTime();
    svc.recordSongPlay(loopSong, t);
    assert.equal(svc.getSnapshot().totalPlayCount, 1);

    // Seek jump tick must not inflate listenMs or loop cycle
    t += 5_000;
    svc.recordListeningTime(loopSong, 5_000, t, {
      seeked: true,
      mediaDeltaMs: 35_000,
    });
    assert.equal(svc.getYearlyReport(2026).totalListenMs, 0);

    // Timer backlog spike (deltaMs=12s, but actual media only moved 1s at 1x) -> clamped to 1,250ms
    t += 12_000;
    svc.recordListeningTime(loopSong, 12_000, t, {
      mediaDeltaMs: 1_000,
      playbackRate: 1.0,
    });
    assert.equal(svc.getYearlyReport(2026).totalListenMs, 1_250);

    // Accumulate 17,000ms physical listening at 2.0x speed -> crosses 2x loop cycle (17,000ms) -> auto-credits 2nd play
    t += 9_000;
    svc.recordListeningTime(loopSong, 9_000, t, {
      mediaDeltaMs: 18_000,
      playbackRate: 2.0,
    });
    assert.equal(svc.getYearlyReport(2026).totalPlayCount, 1);

    t += 8_000;
    svc.recordListeningTime(loopSong, 8_000, t, {
      mediaDeltaMs: 16_000,
      playbackRate: 2.0,
    });
    assert.equal(
      svc.getYearlyReport(2026).totalPlayCount,
      2,
      'single-loop cycle automatically increments playCount'
    );
  });

  // 16. Revision-keyed derived report caching returns O(1) reference hits and invalidates cleanly on mutation
  test('caches derived reports by dataRevision with O(1) reference equality and invalidates on updates', () => {
    const svc = new ListeningStatsService({
      deviceId: 'dev-cache',
      deviceName: '缓存设备',
      persist: false,
    });
    const s = makeSong({ id: 9701, mid: 'm9701', title: '流光缓存', artistText: '歌手C' });
    const anchor = new Date(2026, 8, 15, 19, 30, 0);

    svc.recordListeningTime(s, 10_000, anchor);
    svc.recordSongPlay(s, anchor);

    const repA = svc.getYearlyReport(2026);
    const repB = svc.getYearlyReport(2026);
    const hmA = svc.getHeatmapData(84, anchor);
    const hmB = svc.getHeatmapData(84, anchor);
    const stA = svc.getStreakStats(anchor);
    const stB = svc.getStreakStats(anchor);
    const moA = svc.getMonthlyReport('2026-09');
    const moB = svc.getMonthlyReport('2026-09');
    const dvA = svc.getDeviceBreakdown();
    const dvB = svc.getDeviceBreakdown();

    assert.equal(repA, repB, 'getYearlyReport hits O(1) cache on same revision');
    assert.equal(hmA, hmB, 'getHeatmapData hits O(1) cache on same revision');
    assert.equal(stA, stB, 'getStreakStats hits O(1) cache on same revision');
    assert.equal(moA, moB, 'getMonthlyReport hits O(1) cache on same revision');
    assert.equal(dvA, dvB, 'getDeviceBreakdown hits O(1) cache on same revision');

    // Mutation bumps revision and invalidates derived caches immediately
    svc.recordListeningTime(s, 5_000, new Date(2026, 8, 15, 19, 31, 0));
    const repC = svc.getYearlyReport(2026);
    assert.ok(repC !== repA);
    assert.equal(repC.totalListenMs, 15_000);
  });

  console.log(`All ${passed} listeningStats tests passed!`);
  return { passed };
}

// Auto-execute when invoked directly via `node src/services/listeningStats.test.ts`
const isBrowser = typeof window !== 'undefined';
if (!isBrowser) {
  await runListeningStatsTests();
}
