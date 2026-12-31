import type {
  AlbumSummary,
  ArtistRef,
  MusicPlatform,
  Song,
} from '../types/music.ts';
import {
  buildArtistMatchProfile,
  evaluateTitleArtistDualHit,
  findAlbumRepresentativeSong,
  findArtistRepresentativeSong,
  isSongPerformedByArtist,
  rankAggregatedArtists,
  rankAggregatedResults,
  rankSinglePlatformArtists,
  resolveTopMatchCandidate,
} from './searchRanking.ts';

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(`[FAIL] ${message}`);
  }
}

function assertEqual<T>(actual: T, expected: T, message?: string): void {
  if (actual !== expected) {
    throw new Error(
      `[FAIL] ${message ? `${message}: ` : ''}expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`
    );
  }
}

function makeArtist(
  overrides: Partial<ArtistRef> & Pick<ArtistRef, 'id' | 'mid' | 'name'>
): ArtistRef {
  return {
    avatar: `https://example.com/avatar/${overrides.mid}.jpg`,
    platform: 'qq',
    ...overrides,
  };
}

function makeSong(
  overrides: Partial<Song> &
    Pick<Song, 'id' | 'mid' | 'title'> & {
      artist?: ArtistRef;
      albumName?: string;
    }
): Song {
  const platform: MusicPlatform = overrides.platform ?? 'qq';
  const artist =
    overrides.artist ??
    makeArtist({
      id: 4558,
      mid: platform === 'qq' ? '0025NhlN2yWrP4' : '6452',
      name: '周杰伦',
      platform,
    });
  const albumName = overrides.albumName ?? '精选专辑';
  return {
    id: overrides.id,
    mid: overrides.mid,
    platform,
    title: overrides.title,
    subtitle: overrides.subtitle,
    artists: overrides.artists ?? [artist],
    artistText: overrides.artistText ?? artist.name,
    album: overrides.album ?? {
      id: overrides.id * 10,
      mid: `alb-${overrides.mid}`,
      name: albumName,
      platform,
    },
    coverUrl:
      overrides.coverUrl ?? `https://example.com/cover/${overrides.mid}.jpg`,
    durationMs: overrides.durationMs ?? 240_000,
    hasSq: overrides.hasSq ?? true,
    hasHiRes: overrides.hasHiRes,
    isVip: overrides.isVip,
  };
}

function makeAlbum(
  overrides: Partial<AlbumSummary> &
    Pick<AlbumSummary, 'id' | 'mid' | 'title' | 'artistName'>
): AlbumSummary {
  return {
    platform: 'qq',
    coverUrl: `https://example.com/alb/${overrides.mid}.jpg`,
    ...overrides,
  };
}

export function runSearchRankingTests(): { passed: number } {
  let passed = 0;
  const test = (name: string, fn: () => void) => {
    fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  };

  console.log('Running searchRanking unit tests...');

  test('搜 "JAY" 双平台聚合：周杰伦双平台稳居前二，Top Match 命中周杰伦且配其本人代表作（绝不张冠李戴）', () => {
    const qqJayChou = makeArtist({
      id: 4558,
      mid: '0025NhlN2yWrP4',
      name: '周杰伦 (Jay Chou)',
      aliases: ['Jay Chou'],
      songCount: 688,
      albumCount: 46,
      platform: 'qq',
    });
    const neJayChou = makeArtist({
      id: 6452,
      mid: '6452',
      name: '周杰伦',
      aliases: ['Jay Chou', '周董'],
      songCount: 532,
      albumCount: 39,
      platform: 'netease',
    });

    const qqArtists: ArtistRef[] = [
      makeArtist({ id: 901, mid: 'qq-jay-1', name: 'JAY', songCount: 6, albumCount: 1, platform: 'qq' }),
      makeArtist({ id: 902, mid: 'qq-jay-2', name: 'Jay', songCount: 3, albumCount: 1, platform: 'qq' }),
      makeArtist({ id: 903, mid: 'qq-jay-rock', name: 'Jay Rock', songCount: 110, albumCount: 9, platform: 'qq' }),
      qqJayChou,
    ];
    const neArtists: ArtistRef[] = [
      makeArtist({ id: 801, mid: '801', name: 'Jay', songCount: 4, albumCount: 1, platform: 'netease' }),
      makeArtist({ id: 802, mid: '802', name: 'JAY', songCount: 2, albumCount: 0, platform: 'netease' }),
      makeArtist({ id: 803, mid: '803', name: 'Jay Sean', songCount: 140, albumCount: 12, platform: 'netease' }),
      neJayChou,
    ];

    const qqSongs: Song[] = [
      makeSong({ id: 1, mid: 'qq-s1', title: '摇滚圣徒', artist: qqJayChou, platform: 'qq', albumName: '2026新单' }),
      makeSong({ id: 2, mid: 'qq-s2', title: '晴天', artist: qqJayChou, platform: 'qq', albumName: '叶惠美' }),
      makeSong({ id: 3, mid: 'qq-s3', title: '七里香', artist: qqJayChou, platform: 'qq', albumName: '七里香' }),
      makeSong({ id: 4, mid: 'qq-s4', title: '稻香', artist: qqJayChou, platform: 'qq', albumName: '魔杰座' }),
      makeSong({ id: 5, mid: 'qq-s5', title: '夜曲', artist: qqJayChou, platform: 'qq', albumName: '十一月的萧邦' }),
      makeSong({ id: 6, mid: 'qq-s6', title: '告白气球', artist: qqJayChou, platform: 'qq', albumName: '周杰伦的床边故事' }),
    ];
    const neSongs: Song[] = [
      makeSong({ id: 101, mid: '101', title: '晴天', artist: neJayChou, platform: 'netease', albumName: '叶惠美' }),
      makeSong({ id: 102, mid: '102', title: '七里香', artist: neJayChou, platform: 'netease', albumName: '七里香' }),
      makeSong({ id: 103, mid: '103', title: '花海', artist: neJayChou, platform: 'netease', albumName: '魔杰座' }),
      makeSong({ id: 104, mid: '104', title: '兰亭序', artist: neJayChou, platform: 'netease', albumName: '魔杰座' }),
      makeSong({ id: 105, mid: '105', title: '一路向北', artist: neJayChou, platform: 'netease', albumName: 'J III' }),
    ];

    // Even when 周杰伦's debut album "Jay" is returned in albums, Top Match must still be Artist 周杰伦!
    const qqAlbums: AlbumSummary[] = [
      makeAlbum({ id: 500, mid: 'alb-jay-2000', title: 'Jay', artistName: '周杰伦', platform: 'qq' }),
    ];

    const ranked = rankAggregatedResults({
      qqSongs,
      neSongs,
      qqPlaylists: [],
      nePlaylists: [],
      qqAlbums,
      neAlbums: [],
      qqArtists,
      neArtists,
      keyword: 'JAY',
    });

    const rankedArtists = ranked.artists ?? [];
    assert(rankedArtists.length >= 2, 'should return ranked artists');
    assert(
      rankedArtists[0].name.includes('周杰伦') &&
        rankedArtists[1].name.includes('周杰伦'),
      `expected top 2 artists to be 周杰伦 (QQ & Netease), got: ${rankedArtists
        .slice(0, 4)
        .map((a) => `${a.platform}:${a.name}`)
        .join(', ')}`
    );
    assert(
      rankedArtists[0].platform !== rankedArtists[1].platform,
      'top 2 should include both QQ and Netease 周杰伦'
    );

    const topMatch = resolveTopMatchCandidate({
      keyword: 'JAY',
      songs: ranked.songs,
      artists: rankedArtists,
      albums: ranked.albums,
      qqSongs,
      neSongs,
    });

    assert(topMatch !== null, 'topMatch should exist for JAY');
    assert(topMatch.kind === 'artist', `expected artist topMatch, got ${topMatch.kind}`);
    assert(
      topMatch.artist.name.includes('周杰伦'),
      `expected 周杰伦 as topMatch artist, got ${topMatch.artist.name}`
    );
    assert(
      topMatch.representativeSong !== null,
      '周杰伦 should have a verified representativeSong'
    );
    assert(
      isSongPerformedByArtist(topMatch.representativeSong, topMatch.artist),
      'representativeSong must strictly belong to 周杰伦'
    );
  });

  test('搜 "JAY" 单平台模式（仅网易云 & 即使 API 未返回 aliases）仍精准把周杰伦排第一', () => {
    const neJayNoAliases = makeArtist({
      id: 6452,
      mid: '6452',
      name: '周杰伦',
      platform: 'netease',
    });
    const obscureJay = makeArtist({
      id: 801,
      mid: '801',
      name: 'JAY',
      songCount: 4,
      platform: 'netease',
    });
    const neSongs: Song[] = [
      makeSong({ id: 201, mid: '201', title: '晴天', artist: neJayNoAliases, platform: 'netease' }),
      makeSong({ id: 202, mid: '202', title: '七里香', artist: neJayNoAliases, platform: 'netease' }),
      makeSong({ id: 203, mid: '203', title: '青花瓷', artist: neJayNoAliases, platform: 'netease' }),
      makeSong({ id: 204, mid: '204', title: '夜曲', artist: neJayNoAliases, platform: 'netease' }),
    ];

    const rankedArtists = rankSinglePlatformArtists(
      [obscureJay, neJayNoAliases],
      neSongs,
      'JAY',
      'netease'
    );
    assertEqual(rankedArtists[0].name, '周杰伦');

    const topMatch = resolveTopMatchCandidate({
      keyword: 'JAY',
      songs: neSongs,
      artists: rankedArtists,
      albums: [],
    });
    assert(topMatch !== null && topMatch.kind === 'artist', 'expected artist topMatch');
    assertEqual(topMatch.artist.name, '周杰伦');
    assertEqual(topMatch.representativeSong?.title, '晴天');
  });

  test('搜 "Eason" 精准命中陈奕迅；搜未入表英文别名 "Hins" 自动凭借括号别名词 + 曲库共识命中张敬轩', () => {
    const eason = makeArtist({
      id: 2116,
      mid: '2116',
      name: '陈奕迅',
      aliases: ['Eason Chan'],
      songCount: 620,
      albumCount: 55,
      platform: 'netease',
    });
    const randomEason = makeArtist({
      id: 9912,
      mid: '9912',
      name: 'Eason',
      songCount: 2,
      platform: 'netease',
    });
    const easonSongs: Song[] = [
      makeSong({ id: 301, mid: '301', title: '十年', artist: eason, platform: 'netease' }),
      makeSong({ id: 302, mid: '302', title: '浮夸', artist: eason, platform: 'netease' }),
      makeSong({ id: 303, mid: '303', title: '富士山下', artist: eason, platform: 'netease' }),
      makeSong({ id: 304, mid: '304', title: 'K歌之王', artist: eason, platform: 'netease' }),
    ];

    const easonRanked = rankSinglePlatformArtists(
      [randomEason, eason],
      easonSongs,
      'Eason',
      'netease'
    );
    assertEqual(easonRanked[0].name, '陈奕迅');
    const easonTop = resolveTopMatchCandidate({
      keyword: 'Eason',
      songs: easonSongs,
      artists: easonRanked,
      albums: [],
    });
    assert(easonTop !== null && easonTop.kind === 'artist', 'expected artist topMatch for Eason');
    assertEqual(easonTop.artist.name, '陈奕迅');
    assertEqual(easonTop.representativeSong?.title, '十年');

    // Generic test for an artist NOT in the built-in fallback dictionary ("Hins" -> 张敬轩 (Hins Cheung))
    const hinsCheung = makeArtist({
      id: 7777,
      mid: '003hins',
      name: '张敬轩 (Hins Cheung)',
      songCount: 310,
      albumCount: 24,
      platform: 'qq',
    });
    const obscureHins = makeArtist({
      id: 7778,
      mid: '009hins',
      name: 'Hins',
      songCount: 1,
      platform: 'qq',
    });
    const hinsSongs: Song[] = [
      makeSong({ id: 401, mid: 'q401', title: '断点', artist: hinsCheung, platform: 'qq' }),
      makeSong({ id: 402, mid: 'q402', title: '春秋', artist: hinsCheung, platform: 'qq' }),
      makeSong({ id: 403, mid: 'q403', title: '樱花树下', artist: hinsCheung, platform: 'qq' }),
      makeSong({ id: 404, mid: 'q404', title: '酷爱', artist: hinsCheung, platform: 'qq' }),
    ];
    const hinsRanked = rankSinglePlatformArtists(
      [obscureHins, hinsCheung],
      hinsSongs,
      'Hins',
      'qq'
    );
    assertEqual(hinsRanked[0].name, '张敬轩 (Hins Cheung)');
    const hinsTop = resolveTopMatchCandidate({
      keyword: 'Hins',
      songs: hinsSongs,
      artists: hinsRanked,
      albums: [],
    });
    assert(hinsTop !== null && hinsTop.kind === 'artist', 'expected artist topMatch for Hins');
    assertEqual(hinsTop.artist.name, '张敬轩 (Hins Cheung)');
    assertEqual(hinsTop.representativeSong?.title, '断点');
  });

  test('搜 "周杰伦 晴天" 与 "Jay 晴天" 时 Top Match 均命中单曲《晴天》，且搜 "Jay Chou" 不会误判为双命中', () => {
    const jay = makeArtist({
      id: 6452,
      mid: '6452',
      name: '周杰伦',
      aliases: ['Jay Chou'],
      songCount: 532,
      platform: 'netease',
    });
    const songs: Song[] = [
      makeSong({ id: 1, mid: 's1', title: '晴天', artist: jay, platform: 'netease', albumName: '叶惠美' }),
      makeSong({ id: 2, mid: 's2', title: '晴天 (伴奏)', artist: jay, platform: 'netease' }),
      makeSong({ id: 3, mid: 's3', title: '七里香', artist: jay, platform: 'netease' }),
    ];

    for (const query of ['周杰伦 晴天', 'Jay 晴天']) {
      const top = resolveTopMatchCandidate({
        keyword: query,
        songs,
        artists: [jay],
        albums: [],
      });
      assert(top !== null, `topMatch should exist for "${query}"`);
      assert(top.kind === 'song', `expected song topMatch for "${query}", got ${top.kind}`);
      assertEqual(top.song.title, '晴天');
    }

    // Searching full artist alias "Jay Chou" should NOT trigger title+artist dualHit on a song titled "Jay"
    const dualCheck = evaluateTitleArtistDualHit(
      'Jay',
      ['周杰伦'],
      '周杰伦',
      'jay chou',
      'jaychou',
      [jay]
    );
    assertEqual(dualCheck.dualHit, false, '"Jay Chou" must not misclassify as dualHit');
  });

  test('搜独立单曲名 "起风了" 时 Top Match 命中单曲（即使存在 0 曲冷门同名歌手也不误判）', () => {
    const singer = makeArtist({
      id: 3001,
      mid: '3001',
      name: '买辣椒也用券',
      platform: 'netease',
    });
    const namesakeArtist = makeArtist({
      id: 9999,
      mid: '9999',
      name: '起风了',
      songCount: 0,
      platform: 'netease',
    });
    const songs: Song[] = [
      makeSong({ id: 501, mid: '501', title: '起风了', artist: singer, platform: 'netease' }),
      makeSong({
        id: 502,
        mid: '502',
        title: '起风了 (Live)',
        artist: makeArtist({ id: 3002, mid: '3002', name: '吴青峰', platform: 'netease' }),
        platform: 'netease',
      }),
      makeSong({
        id: 503,
        mid: '503',
        title: '起风了 (钢琴版)',
        artist: makeArtist({ id: 3003, mid: '3003', name: '纯音', platform: 'netease' }),
        platform: 'netease',
      }),
    ];

    const top = resolveTopMatchCandidate({
      keyword: '起风了',
      songs,
      artists: [namesakeArtist, singer],
      albums: [],
    });
    assert(top !== null && top.kind === 'song', 'expected song topMatch for 起风了');
    assertEqual(top.song.title, '起风了');
    assertEqual(top.song.artistText, '买辣椒也用券');
  });

  test('冷门同名歌手无匹配单曲时 representativeSong 严格为 null，绝不盗用 eligibleSongs[0]', () => {
    const obscureJay = makeArtist({
      id: 9991,
      mid: 'qq-obscure-jay',
      name: 'JAY',
      songCount: 1,
      platform: 'qq',
    });
    const jayChou = makeArtist({
      id: 4558,
      mid: '0025NhlN2yWrP4',
      name: '周杰伦 (Jay Chou)',
      aliases: ['Jay Chou'],
      platform: 'qq',
    });
    const jayChouSongs: Song[] = [
      makeSong({ id: 601, mid: 'q601', title: '摇滚圣徒', artist: jayChou, platform: 'qq' }),
      makeSong({ id: 602, mid: 'q602', title: '晴天', artist: jayChou, platform: 'qq' }),
    ];

    const rep = findArtistRepresentativeSong(obscureJay, jayChouSongs);
    assertEqual(rep, null, 'obscure JAY must NEVER steal 周杰伦 songs');

    const indieArtist = makeArtist({
      id: 7001,
      mid: 'indie-solstice',
      name: 'Solstice99',
      platform: 'qq',
    });
    const unrelatedSongs: Song[] = [
      makeSong({ id: 610, mid: 'q610', title: '摇滚圣徒', artist: jayChou, platform: 'qq' }),
    ];
    const top = resolveTopMatchCandidate({
      keyword: 'Solstice99',
      songs: unrelatedSongs,
      artists: [indieArtist],
      albums: [],
    });
    assert(top !== null && top.kind === 'artist', 'expected fallback artist topMatch');
    assertEqual(top.artist.name, 'Solstice99');
    assertEqual(
      top.representativeSong,
      null,
      'fallback artist Top Match with 0 matching songs must have representativeSong === null'
    );

    const album = makeAlbum({
      id: 888,
      mid: 'alb-empty',
      title: '不存在的专辑',
      artistName: 'Solstice99',
      platform: 'qq',
    });
    assertEqual(findAlbumRepresentativeSong(album, unrelatedSongs), null);
  });

  test('搜专辑名 "叶惠美" 时 Top Match 命中专辑且严格校验所属专辑代表作', () => {
    const jay = makeArtist({
      id: 4558,
      mid: '0025NhlN2yWrP4',
      name: '周杰伦 (Jay Chou)',
      platform: 'qq',
    });
    const alb = makeAlbum({
      id: 18905,
      mid: 'alb-yhm',
      title: '叶惠美',
      artistName: '周杰伦',
      platform: 'qq',
    });
    const songs: Song[] = [
      makeSong({ id: 701, mid: 'q701', title: '以父之名', artist: jay, platform: 'qq', albumName: '叶惠美' }),
      makeSong({ id: 702, mid: 'q702', title: '晴天', artist: jay, platform: 'qq', albumName: '叶惠美' }),
    ];
    const top = resolveTopMatchCandidate({
      keyword: '叶惠美',
      songs,
      artists: [jay],
      albums: [alb],
    });
    assert(top !== null && top.kind === 'album', 'expected album topMatch for 叶惠美');
    assertEqual(top.album.title, '叶惠美');
    assertEqual(top.representativeSong?.title, '以父之名');
  });

  test('当歌手搜索首页漏掉单曲池主导歌手时，自动从同平台单曲池补齐并置顶', () => {
    const qqJayChou = makeArtist({
      id: 4558,
      mid: '0025NhlN2yWrP4',
      name: '周杰伦',
      platform: 'qq',
    });
    const obscureJay = makeArtist({
      id: 901,
      mid: 'qq-jay-1',
      name: 'JAY',
      platform: 'qq',
    });
    const qqSongs: Song[] = [
      makeSong({ id: 1, mid: 's1', title: '晴天', artist: qqJayChou, platform: 'qq' }),
      makeSong({ id: 2, mid: 's2', title: '七里香', artist: qqJayChou, platform: 'qq' }),
      makeSong({ id: 3, mid: 's3', title: '稻香', artist: qqJayChou, platform: 'qq' }),
    ];

    const ranked = rankAggregatedArtists([obscureJay], [], 'JAY', { qqSongs });
    assertEqual(ranked[0].name, '周杰伦');
    assertEqual(ranked[0].mid, '0025NhlN2yWrP4');
  });

  test('双语混合艺名（如 "G.E.M. 邓紫棋"）精准拆解别名与严格身份键', () => {
    const profile = buildArtistMatchProfile({
      name: 'G.E.M. 邓紫棋',
      aliases: ['Gloria Tang'],
    });
    assert(profile.strictIdentityKeys.has('邓紫棋'), 'should contain CJK identity key');
    assert(profile.compactAliases.includes('gem'), 'should extract G.E.M. compact alias');
    assert(profile.compactAliases.includes('gloriatang'), 'should extract Gloria Tang alias');
  });

  console.log(`All ${passed} searchRanking tests passed!`);
  return { passed };
}

runSearchRankingTests();
