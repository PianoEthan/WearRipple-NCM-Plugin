"use strict";

const origin = "https://music.163.com";
const cdn = /^https?:\/\/(?:[a-z0-9-]+\.)*126\.net\//;
const pageSize = 10;
const legacyCheckToken = "9ca17ae2e6ffcda170e2e6ee8af14fbabdb988f225b3868eb2c15a879b9a83d274a790ac8ff54a97b889d5d42af0feaec3b92af58cff99c470a7eafd88f75e839a9ea7c14e909da883e83fb692a3abdb6b92adee9e";
const playbackQualities = [
    ["standard", "标准"], ["higher", "较高"], ["exhigh", "极高"],
    ["lossless", "无损"], ["hires", "Hi-Res"]
];

function playbackQuality(value = "standard") {
    if (!playbackQualities.some(([level]) => level === value)) throw new Error("Invalid playback quality");
    return value;
}

function page(id, title, blocks, options = {}) {
    return { type: "page", id, title, blocks, ...options };
}

function action(label, operation, params = {}, fields = []) {
    return { type: "button", label, action: { operation, params, fields } };
}

function home(session) {
    return page("home", "网易云音乐", [
        { type: "field", id: "query", label: "歌曲或歌手" },
        { type: "offline.library" },
        action("一起听", "room.menu"),
        session
            ? action("退出登录", "account.logout")
            : action("扫码登录", "account.login")
    ], { edgeAction: action("搜索", "catalog.search", {}, ["query"]) });
}

function account(message, ...buttons) {
    return page("account", "网易云账号", [{ type: "text", text: message }, ...buttons]);
}

function scan(key, message, context) {
    return page("scan", "扫码登录", [
        { type: "text", text: message },
        { type: "qr", label: "网易云音乐登录二维码", value: origin + "/login?codekey=" + encodeURIComponent(key) }
    ], { poll: { params: { key, ...context } } });
}

function post(path, values, session, continuation = {}) {
    const headers = { "Content-Type": "application/x-www-form-urlencoded" };
    if (session) headers.Cookie = "MUSIC_U=" + credentials(session).cookies.MUSIC_U;
    return {
        type: "http",
        request: {
            method: "POST",
            url: origin + path,
            headers,
            body: Object.entries(values).map(([k, v]) =>
                encodeURIComponent(k) + "=" + encodeURIComponent(v)).join("&")
        },
        continuation
    };
}

function eapiCall(path, values, session, continuation = {}) {
    if (session) return accountRequest(path, values, session, continuation);
    return eapi(path, values, { device: newDevice(), cookies: {} }, continuation);
}

function json(response) {
    if (response.status !== 200) throw new Error("Service request failed");
    return JSON.parse(response.body);
}

function safeJson(response) {
    if (!response || response.status !== 200) return null;
    try {
        return JSON.parse(response.body);
    } catch (_) {
        return null;
    }
}

function keyOf(key) {
    if (typeof key !== "string" || !/^[a-zA-Z0-9_=-]{1,200}$/.test(key)) throw new Error("Invalid QR challenge");
    return key;
}

function trackId(value) {
    const id = String(value);
    if (!/^[1-9][0-9]{0,14}$/.test(id)) throw new Error("Invalid track ID");
    return id;
}

function artworkUrl(raw, size = 512) {
    if (typeof raw !== "string") return undefined;
    const url = raw.replace(/^http:/, "https:");
    return /^https:\/\/(?:[a-z0-9-]+\.)*126\.net\//.test(url)
        ? url.split("?", 1)[0] + `?param=${size}y${size}` : undefined;
}

function artworkOf(song) {
    return artworkUrl(song?.al?.picUrl ?? song?.album?.picUrl ?? song?.picUrl);
}

function trackOf(song) {
    const artistNames = (song.ar ?? song.artists ?? song.song?.artists ?? [])
        .map(artist => artist?.name)
        .filter(Boolean);
    return {
        id: trackId(song.id),
        title: String(song.name || "未知曲目").slice(0, 80),
        artist: artistNames.join(" / ").slice(0, 160),
        artwork: artworkOf(song) ?? artworkOf(song.song)
    };
}

function playlistCardOf(row) {
    const pid = trackId(row.id);
    const count = Math.trunc(Number(row.trackCount));
    const card = {
        id: "pl-" + pid,
        kind: "playlist",
        playlistId: pid,
        title: String(row.name || "推荐歌单").slice(0, 80),
        artwork: artworkUrl(row.picUrl ?? row.coverImgUrl)
    };
    const subtitle = String(row.copywriter || row.creator?.nickname || "").trim().slice(0, 120);
    if (subtitle) card.subtitle = subtitle;
    if (Number.isInteger(count) && count > 0) card.trackCount = count;
    return card;
}

function homeFeedResult(playlists, extra, session) {
    const info = typeof extra === "string" || extra == null ? { dailyArtwork: extra } : extra;
    const sections = [];
    if (session) {
        const cards = [{
            id: "daily",
            kind: "daily",
            title: "每日推荐",
            subtitle: "根据你的音乐口味每日更新",
            ...(info.dailyArtwork ? { artwork: info.dailyArtwork } : {}),
            ...(info.dailyCount > 0 ? { trackCount: info.dailyCount } : {}),
            action: { operation: "feed.dailyTracks", params: {} }
        }];
        if (info.likedCard) cards.push(info.likedCard);
        cards.push({
            id: "history",
            kind: "playlist",
            playlistId: "history",
            title: "历史记录",
            subtitle: "最近播放",
            ...(info.historyArtwork ? { artwork: info.historyArtwork } : {}),
            ...(info.historyCount > 0 ? { trackCount: info.historyCount } : {}),
            action: { operation: "playlist.get", params: { playlistId: "history" } }
        });
        sections.push({
            id: "shortcuts",
            title: "",
            layout: "actions",
            cards
        });
    } else {
        const hot = info.charts?.["3778678"];
        const soar = info.charts?.["19723756"];
        sections.push({
            id: "shortcuts",
            title: "",
            layout: "actions",
            cards: [
                {
                    id: "hot-chart",
                    kind: "playlist",
                    playlistId: "3778678",
                    title: hot?.title || "云音乐热歌榜",
                    subtitle: hot?.subtitle || "每日热门流行金曲排行",
                    ...(hot?.artwork ? { artwork: hot.artwork } : {}),
                    ...(hot?.trackCount > 0 ? { trackCount: hot.trackCount } : {})
                },
                {
                    id: "soar-chart",
                    kind: "playlist",
                    playlistId: "19723756",
                    title: soar?.title || "云音乐飙升榜",
                    subtitle: soar?.subtitle || "每日热度飙升榜单",
                    ...(soar?.artwork ? { artwork: soar.artwork } : {}),
                    ...(soar?.trackCount > 0 ? { trackCount: soar.trackCount } : {})
                }
            ]
        });
    }
    if (playlists.length) {
        sections.push({
            id: "playlists",
            title: "推荐歌单",
            layout: "playlists",
            cards: playlists
        });
    }
    return { type: "home", title: "网易云音乐", sections };
}

function searchTracksAndMore(body, offset, limit) {
    if (body.code !== 200) throw new Error("Search failed");
    const tracks = (body.result?.songs ?? []).slice(0, limit).map(trackOf);
    const total = Number(body.result?.songCount);
    const more = tracks.length === limit && offset < 990 && (!Number.isFinite(total) || offset + limit < total);
    return { tracks, more };
}

function normalizeSearchKey(value) {
    return String(value ?? "").normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
}

function compactSearchKey(value) {
    return normalizeSearchKey(value).replace(/[\s·•・\-_/.,!?'"()（）【】[\]]+/g, "");
}

function artistSearchItemOf(artist) {
    const aid = trackId(artist.id);
    const rawAliases = [
        artist.trans,
        ...(Array.isArray(artist.alias) ? artist.alias : []),
        ...(Array.isArray(artist.transNames) ? artist.transNames : [])
    ];
    const aliases = [...new Set(rawAliases.map(v => String(v || "").trim()).filter(Boolean))].slice(0, 4);
    const counts = [];
    if (Number(artist.albumSize) > 0) counts.push(`${Math.trunc(Number(artist.albumSize))} 专辑`);
    if (Number(artist.musicSize) > 0) counts.push(`${Math.trunc(Number(artist.musicSize))} 歌曲`);
    const detail = aliases[0]
        ? (counts.length ? `${aliases[0]} · ${counts.join(" · ")}` : aliases[0])
        : counts.join(" · ");
    const artwork = artworkUrl(artist.picUrl ?? artist.img1v1Url);
    return {
        type: "artist",
        id: aid,
        name: String(artist.name || "未知歌手").slice(0, 80),
        title: String(artist.name || "未知歌手").slice(0, 80),
        ...(detail ? { subtitle: detail.slice(0, 120) } : {}),
        ...(artwork ? { artwork } : {}),
        ...(artist.followed || Number(artist.accountId) > 0 ? { verified: true } : {}),
        _aliases: aliases
    };
}

function albumSearchItemOf(album) {
    const aid = trackId(album.id);
    const artists = (album.artists ?? (album.artist ? [album.artist] : []))
        .map(a => a?.name)
        .filter(Boolean);
    const count = Math.max(0, Math.trunc(Number(album.size) || 0));
    let year = "";
    if (Number(album.publishTime) > 0) {
        const y = new Date(Number(album.publishTime)).getUTCFullYear();
        if (y >= 1900 && y <= 2100) year = String(y);
    }
    const parts = [artists.join(" / "), year, count > 0 ? `${count} 首` : ""].filter(Boolean);
    const artwork = artworkUrl(album.picUrl ?? album.blurPicUrl);
    return {
        type: "album",
        id: aid,
        title: String(album.name || "未知专辑").slice(0, 80),
        ...(parts.length ? { subtitle: parts.join(" · ").slice(0, 160) } : {}),
        ...(artwork ? { artwork } : {}),
        ...(count > 0 ? { trackCount: count } : {})
    };
}

function playlistSearchItemOf(row) {
    const pid = trackId(row.id);
    const count = Math.max(0, Math.trunc(Number(row.trackCount) || 0));
    const creator = String(row.creator?.nickname || "").trim();
    const parts = [creator, count > 0 ? `${count} 首` : ""].filter(Boolean);
    const artwork = artworkUrl(row.coverImgUrl ?? row.picUrl);
    return {
        type: "playlist",
        id: pid,
        title: String(row.name || "歌单").slice(0, 80),
        ...(parts.length ? { subtitle: parts.join(" · ").slice(0, 160) } : {}),
        ...(artwork ? { artwork } : {}),
        ...(count > 0 ? { trackCount: count } : {})
    };
}

function trackSearchItemOf(track) {
    return {
        type: "track",
        id: track.id,
        title: track.title,
        ...(track.artist ? { subtitle: track.artist } : {}),
        ...(track.artwork ? { artwork: track.artwork } : {}),
        track
    };
}

function searchRelevanceScore(item, query, rank) {
    const qNorm = normalizeSearchKey(query);
    const qCompact = compactSearchKey(query);
    if (!qNorm) return -rank;
    const tokens = qNorm.split(" ").filter(Boolean);
    const exactTypeBoost = { artist: 60, track: 30, album: 25, playlist: 10 }[item.type] ?? 0;
    const containTypeBoost = { artist: 20, track: 15, album: 10, playlist: 5 }[item.type] ?? 0;
    const candidates = [item.title, item.name, ...(Array.isArray(item._aliases) ? item._aliases : [])]
        .map(v => normalizeSearchKey(v))
        .filter(Boolean);
    const subNorm = normalizeSearchKey(item.subtitle);
    const subCompact = compactSearchKey(item.subtitle);

    let best = 0;
    for (const c of candidates) {
        const cCompact = compactSearchKey(c);
        if (c === qNorm || (qCompact && cCompact === qCompact)) {
            best = Math.max(best, 1000 + exactTypeBoost);
        } else if (c.startsWith(qNorm) || (qCompact && cCompact.startsWith(qCompact))) {
            best = Math.max(best, 820 + containTypeBoost);
        } else if (c.includes(qNorm) || (qCompact && cCompact.includes(qCompact))) {
            best = Math.max(best, 660 + containTypeBoost);
        } else if (tokens.length > 1 && tokens.every(tok => c.includes(tok) || subNorm.includes(tok))) {
            best = Math.max(best, 520 + containTypeBoost);
        }
    }
    if (best === 0) {
        if (subNorm === qNorm || (qCompact && subCompact === qCompact)) {
            best = 440;
        } else if (subNorm.includes(qNorm) || (qCompact && subCompact.includes(qCompact))) {
            best = 320;
        } else {
            best = 120;
        }
    }
    return best - rank * 2;
}

function rankSearchItems(entries, query) {
    const ranked = entries.map((entry, idx) => ({
        entry,
        score: searchRelevanceScore(entry.item, query, entry.rank),
        idx
    }));
    ranked.sort((a, b) => (b.score - a.score) || (a.idx - b.idx));
    return ranked.map(({ entry }) => {
        const { _aliases, ...clean } = entry.item;
        return clean;
    });
}

function artistExactMatch(artist, query) {
    const qNorm = normalizeSearchKey(query);
    const qCompact = compactSearchKey(query);
    if (!qNorm) return false;
    const names = [
        artist?.name,
        artist?.trans,
        ...(Array.isArray(artist?.alias) ? artist.alias : []),
        ...(Array.isArray(artist?.transNames) ? artist.transNames : [])
    ];
    for (const raw of names) {
        const n = normalizeSearchKey(raw);
        if (!n) continue;
        if (n === qNorm || (qCompact && compactSearchKey(n) === qCompact)) return true;
    }
    return false;
}

function hasArtistArtwork(artist) {
    return Boolean(artworkUrl(artist?.picUrl)) || Number(artist?.picId) > 0;
}

function selectComplexArtists(rawArtists, query) {
    if (!Array.isArray(rawArtists) || !rawArtists.length) return [];
    const maxFans = rawArtists.reduce((best, a) => Math.max(best, Number(a?.fansSize) || 0), 0);
    const isLikelyImpostor = (a) => {
        const fans = Number(a?.fansSize) || 0;
        const hasArt = hasArtistArtwork(a);
        const musicSize = Number(a?.musicSize) || 0;
        const albumSize = Number(a?.albumSize) || 0;
        if (!hasArt && (maxFans >= 1000 || (fans < 500 && musicSize <= 20 && albumSize <= 5))) return true;
        if (maxFans >= 5000 && fans < maxFans * 0.02) return true;
        return false;
    };

    const exact = rawArtists.filter(a => artistExactMatch(a, query) && !isLikelyImpostor(a));
    if (exact.length) {
        const exactMaxFans = exact.reduce((best, a) => Math.max(best, Number(a?.fansSize) || 0), 0);
        const filteredExact = exact.filter(a => {
            const fans = Number(a?.fansSize) || 0;
            if (exactMaxFans >= 5000 && fans < exactMaxFans * 0.05) return false;
            return true;
        });
        return (filteredExact.length ? filteredExact : exact.slice(0, 1)).slice(0, 2);
    }

    return rawArtists
        .filter(a => !isLikelyImpostor(a))
        .slice(0, 2);
}

function searchScopeOf(params) {
    const scope = String(params.scope ?? "all").trim().toLowerCase();
    return ["all", "songs", "tracks", "artists", "albums", "playlists"].includes(scope) ? scope : "all";
}

function resolveSongDetailsMap(ids, session) {
    if (!ids.length || !globalThis.wrHost?.http) return new Map();
    const res = globalThis.wrHost.http(
        eapiCall("/api/v3/song/detail", { c: JSON.stringify(ids.map(id => ({ id: Number(id) }))) }, session).request
    );
    const body = safeJson(res);
    return new Map((body?.code === 200 ? (body.songs ?? []) : []).map(song => [String(song.id), song]));
}

function fastHostSearch(query, scope, offset, limit, session) {
    if (scope === "songs" || scope === "tracks") {
        const body = safeJson(globalThis.wrHost.http(post("/api/search/get", { s: query, type: 1, limit, offset }, session).request));
        if (!body || body.code !== 200) throw new Error("Search failed");
        const rawSongs = (body.result?.songs ?? []).slice(0, limit);
        const byId = resolveSongDetailsMap(rawSongs.map(s => trackId(s.id)), session);
        const tracks = rawSongs.map(s => {
            const detail = byId.get(String(s.id));
            return trackOf(detail ?? s);
        });
        const items = rankSearchItems(tracks.map((t, rank) => ({ item: trackSearchItemOf(t), rank })), query);
        const total = Number(body.result?.songCount);
        const more = tracks.length === limit && offset < 990 && (!Number.isFinite(total) || offset + limit < total);
        return { type: "search", items, tracks: items.map(i => i.track), hasMore: more };
    }
    if (scope === "artists") {
        const body = safeJson(globalThis.wrHost.http(post("/api/search/get", { s: query, type: 100, limit, offset }, session).request));
        if (!body || body.code !== 200) throw new Error("Search failed");
        const raw = (body.result?.artists ?? []).slice(0, limit);
        const ranked = rankSearchItems(raw.map((a, rank) => {
            try { return { item: artistSearchItemOf(a), rank }; } catch (_) { return null; }
        }).filter(Boolean), query);
        const total = Number(body.result?.artistCount);
        const more = raw.length === limit && offset < 990 && (!Number.isFinite(total) || offset + limit < total);
        return { type: "search", items: ranked, tracks: [], hasMore: more };
    }
    if (scope === "albums") {
        const body = safeJson(globalThis.wrHost.http(post("/api/search/get", { s: query, type: 10, limit, offset }, session).request));
        if (!body || body.code !== 200) throw new Error("Search failed");
        const raw = (body.result?.albums ?? []).slice(0, limit);
        const ranked = rankSearchItems(raw.map((a, rank) => {
            try { return { item: albumSearchItemOf(a), rank }; } catch (_) { return null; }
        }).filter(Boolean), query);
        const total = Number(body.result?.albumCount);
        const more = raw.length === limit && offset < 990 && (!Number.isFinite(total) || offset + limit < total);
        return { type: "search", items: ranked, tracks: [], hasMore: more };
    }
    if (scope === "playlists") {
        const body = safeJson(globalThis.wrHost.http(post("/api/search/get", { s: query, type: 1000, limit, offset }, session).request));
        if (!body || body.code !== 200) throw new Error("Search failed");
        const raw = (body.result?.playlists ?? []).slice(0, limit);
        const ranked = rankSearchItems(raw.map((p, rank) => {
            try { return { item: playlistSearchItemOf(p), rank }; } catch (_) { return null; }
        }).filter(Boolean), query);
        const total = Number(body.result?.playlistCount);
        const more = raw.length === limit && offset < 990 && (!Number.isFinite(total) || offset + limit < total);
        return { type: "search", items: ranked, tracks: [], hasMore: more };
    }

    // Complex ("all") search: fetch artists, albums, and songs in parallel on first page (exclude playlists).
    if (offset > 0) {
        return fastHostSearch(query, "songs", offset, limit, session);
    }
    const reqs = [
        post("/api/search/get", { s: query, type: 100, limit: 6, offset: 0 }, session).request,
        post("/api/search/get", { s: query, type: 10, limit: 6, offset: 0 }, session).request,
        post("/api/search/get", { s: query, type: 1, limit, offset: 0 }, session).request
    ];
    const [artistRes, albumRes, songRes] = hostHttpAll(reqs).map(safeJson);
    const entries = [];
    const selectedArtists = selectComplexArtists(
        artistRes?.code === 200 ? (artistRes.result?.artists ?? []) : [],
        query
    );
    for (const [rank, a] of selectedArtists.entries()) {
        try { entries.push({ item: artistSearchItemOf(a), rank }); } catch (_) {}
    }
    for (const [rank, a] of (albumRes?.code === 200 ? (albumRes.result?.albums ?? []) : []).slice(0, 6).entries()) {
        try { entries.push({ item: albumSearchItemOf(a), rank }); } catch (_) {}
    }
    const rawSongs = (songRes?.code === 200 ? (songRes.result?.songs ?? []) : []).slice(0, limit);
    const songDetails = rawSongs.length ? resolveSongDetailsMap(rawSongs.map(s => trackId(s.id)), session) : new Map();
    for (const [rank, s] of rawSongs.entries()) {
        try {
            const track = trackOf(songDetails.get(String(s.id)) ?? s);
            entries.push({ item: trackSearchItemOf(track), rank });
        } catch (_) {}
    }
    if (!entries.length && (!songRes || songRes.code !== 200) && (!artistRes || artistRes.code !== 200)) {
        throw new Error("Search failed");
    }
    const items = rankSearchItems(entries, query);
    const tracks = items.filter(i => i.type === "track" && i.track).map(i => i.track);
    const totalSongs = Number(songRes?.result?.songCount);
    const hasMore = rawSongs.length === limit && (!Number.isFinite(totalSongs) || limit < totalSongs);
    return { type: "search", items, tracks, hasMore };
}

function buildArtistDetail(aid, artistBody, albumsBody, followBody, descBody, session) {
    const art = artistBody?.artist ?? {};
    const hotSongs = [];
    for (const song of (artistBody?.hotSongs ?? []).slice(0, 50)) {
        try { hotSongs.push(trackOf(song)); } catch (_) {}
    }
    const albums = [];
    for (const row of (albumsBody?.hotAlbums ?? [])) {
        try { albums.push(albumSearchItemOf(row)); } catch (_) {}
    }
    const aliases = [...new Set([
        ...(Array.isArray(art.transNames) ? art.transNames : []),
        ...(Array.isArray(art.alias) ? art.alias : [])
    ].map(v => String(v || "").trim()).filter(Boolean))].slice(0, 4);
    const rawIntros = Array.isArray(descBody?.introduction) ? descBody.introduction : [];
    const introductions = rawIntros.slice(0, 12).map(sec => ({
        title: String(sec?.ti || "").trim().slice(0, 80),
        text: String(sec?.txt || "").trim().slice(0, 4000)
    })).filter(sec => sec.title || sec.text);
    const bio = String(descBody?.briefDesc || art.briefDesc || "").trim().slice(0, 4000);
    const remoteFollowed = Boolean(followBody?.data?.isFollow ?? art.followed);
    const cachedFollow = session ? cachedArtistFollow(session, aid) : null;
    const followed = typeof cachedFollow === "boolean" ? cachedFollow : remoteFollowed;
    let fansCount = Math.max(0, Math.trunc(Number(followBody?.data?.fansCnt ?? art.fansCount ?? 0) || 0));
    if (typeof cachedFollow === "boolean" && cachedFollow !== remoteFollowed) {
        fansCount = Math.max(0, fansCount + (cachedFollow ? 1 : -1));
    }
    return {
        type: "artist",
        id: aid,
        name: String(art.name || "未知歌手").slice(0, 80),
        aliases,
        ...(artworkUrl(art.picUrl ?? art.img1v1Url ?? art.cover)
            ? { avatar: artworkUrl(art.picUrl ?? art.img1v1Url ?? art.cover) } : {}),
        bio,
        introductions,
        fansCount,
        songCount: Math.max(0, Math.trunc(Number(art.musicSize ?? hotSongs.length) || 0)),
        albumCount: Math.max(0, Math.trunc(Number(art.albumSize ?? albums.length) || 0)),
        followed,
        canFollow: Boolean(session),
        hotSongs,
        albums,
        hasMoreAlbums: Boolean(albumsBody?.more)
    };
}

function formatCommentTime(ms) {
    const n = Number(ms);
    if (!Number.isFinite(n) || n <= 0) return "";
    const d = new Date(n);
    if (Number.isNaN(d.getTime())) return "";
    const pad = v => String(v).padStart(2, "0");
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

function commentResourceOf(params) {
    const kindRaw = String(params.targetType ?? params.contentType ?? params.kind ?? "track").trim().toLowerCase();
    const kind = kindRaw === "playlist" ? "playlist" : kindRaw === "album" ? "album" : "track";
    const id = trackId(params.targetId ?? params.contentId ?? params.playlistId ?? params.albumId ?? params.trackId ?? params.id);
    const prefix = kind === "playlist" ? "A_PL_0_" : kind === "album" ? "R_AL_3_" : "R_SO_4_";
    return { kind, id, threadId: prefix + id };
}

function commentItemOf(row) {
    const cid = String(row?.commentId ?? "");
    if (!/^[1-9][0-9]{0,18}$/.test(cid)) return null;
    const user = row.user ?? {};
    const uid = user.userId ? String(user.userId) : null;
    const avatar = artworkUrl(user.avatarUrl, 128);
    const replied = Array.isArray(row.beReplied) ? row.beReplied[0] : null;
    const timeText = String(row.timeStr || formatCommentTime(row.time) || "").trim().slice(0, 40);
    const location = String(row.ipLocation?.location || "").trim().slice(0, 40);
    const replyCount = Math.max(0, Math.trunc(Number(row.showFloorComment?.replyCount ?? row.replyCount) || 0));
    return {
        id: cid,
        content: String(row.content || "").trim().slice(0, 2000),
        timeText,
        timeMs: Math.max(0, Math.trunc(Number(row.time) || 0)),
        likeCount: Math.max(0, Math.trunc(Number(row.likedCount) || 0)),
        liked: Boolean(row.liked),
        ...(replyCount > 0 ? { replyCount } : {}),
        user: {
            ...(uid ? { id: uid } : {}),
            name: String(user.nickname || "网易云用户").slice(0, 80),
            ...(avatar ? { avatar } : {}),
            vip: Number(user.vipType) > 0
        },
        ...(location ? { location } : {}),
        ...(replied?.content ? {
            replyTo: {
                name: String(replied.user?.nickname || "网易云用户").slice(0, 80),
                content: String(replied.content || "").trim().slice(0, 500)
            }
        } : {})
    };
}

function searchPage(body, query, offset) {
    const { tracks, more } = searchTracksAndMore(body, offset, pageSize);
    const blocks = tracks.map(({ title, artist }, index) => ({
        ...action(title, "catalog.track", { tracks, index }),
        ...(artist ? { subtitle: artist } : {})
    }));
    if (!blocks.length) blocks.push({ type: "text", text: "没有找到歌曲" });
    if (offset > 0) blocks.push(action("上一页", "catalog.search", { query, offset: offset - pageSize }));
    return page("results", query, blocks, more
        ? { edgeAction: action("下一页", "catalog.search", { query, offset: offset + pageSize }) }
        : {});
}

function lyricsRequest(id) {
    return post("/api/song/lyric", { id, lv: -1, tv: -1 }, null, { lyrics: true });
}

function parseLrcTagMs(tag) {
    const match = /^\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]$/.exec(tag);
    if (!match) return null;
    const min = Number(match[1]);
    const sec = Number(match[2]);
    const frac = match[3] || "";
    const ms = frac.length === 1 ? Number(frac) * 100
        : frac.length === 2 ? Number(frac) * 10
            : frac.length === 3 ? Number(frac) : 0;
    return min * 60000 + sec * 1000 + ms;
}

function alignTranslationTimestamps(lrc, translated) {
    const lrcTags = [];
    for (const rawLine of lrc.split(/\r?\n/)) {
        const line = rawLine.trim();
        const tagRe = /^((?:\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]\s*)+)(.*)$/;
        const m = tagRe.exec(line);
        if (!m || !m[2].trim()) continue;
        for (const tag of m[1].match(/\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]/g) || []) {
            const ms = parseLrcTagMs(tag);
            if (ms != null) lrcTags.push({ ms, tag });
        }
    }
    if (!lrcTags.length) return translated;
    const exactSet = new Set(lrcTags.map(entry => entry.ms));
    return translated.split(/\r?\n/).map(rawLine => {
        const line = rawLine.trim();
        const m = /^((?:\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]\s*)+)(.*)$/.exec(line);
        if (!m || !m[2].trim()) return rawLine;
        const body = m[2];
        const tags = (m[1].match(/\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]/g) || []).map(tag => {
            const ms = parseLrcTagMs(tag);
            if (ms == null || exactSet.has(ms)) return tag;
            let best = null;
            let bestDiff = 151;
            for (const cand of lrcTags) {
                const diff = Math.abs(cand.ms - ms);
                if (diff < bestDiff) {
                    bestDiff = diff;
                    best = cand.tag;
                }
            }
            return best ?? tag;
        });
        return tags.join("") + body;
    }).join("\n");
}

function utf8ByteLength(text) {
    let bytes = 0;
    for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i);
        if (code < 0x80) bytes += 1;
        else if (code < 0x800) bytes += 2;
        else if (code >= 0xD800 && code <= 0xDBFF) {
            bytes += 4;
            i += 1;
        } else {
            bytes += 3;
        }
    }
    return bytes;
}

function lyricsResult(body) {
    const lrc = body.lrc?.lyric;
    if (body.code !== 200 || typeof lrc !== "string" || !lrc.trim()) return { type: "no_match" };
    const translated = body.tlyric?.lyric;
    const combined = typeof translated === "string" && translated.trim()
        ? lrc + "\n" + alignTranslationTimestamps(lrc, translated)
        : lrc;
    const selected = utf8ByteLength(combined) <= 24 * 1024 ? combined
        : utf8ByteLength(lrc) <= 24 * 1024 ? lrc : "";
    return selected ? { type: "lyrics", lrc: selected } : { type: "no_match" };
}

function matchKey(text) {
    return String(text ?? "").normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
}

function cleanLyricsArtist(text) {
    const trimmed = String(text ?? "").trim();
    if (!trimmed) return "";
    const normalized = matchKey(trimmed);
    if (normalized === "unknown" || normalized === "unknown artist" || normalized === "<unknown>" || trimmed === "未知歌手") {
        return "";
    }
    return trimmed;
}

function songArtistsOf(song) {
    return (song?.ar ?? song?.artists ?? song?.song?.artists ?? [])
        .map(item => String(item?.name ?? "").trim())
        .filter(Boolean);
}

function songAlbumName(song) {
    return String(song?.al?.name ?? song?.album?.name ?? song?.song?.album?.name ?? "").trim();
}

function songDurationMs(song) {
    const raw = Number(song?.dt ?? song?.duration ?? song?.song?.duration ?? 0);
    return Number.isFinite(raw) && raw > 0 ? Math.trunc(raw) : 0;
}

function baseTitleKey(text) {
    return matchKey(String(text ?? "").replace(/[\(\（\[【][^\)\）\]】]*[\)\）\]】]/g, " "));
}

function splitArtistTokens(text) {
    return String(text ?? "")
        .split(/(?:\s*[,/&;、，；×+]\s*|\s+(?:feat\.?|ft\.?|with|and)\s+)/i)
        .map(part => matchKey(part))
        .filter(Boolean);
}

function artistsOverlapScore(songArtists, queryArtist) {
    const cleanQuery = cleanLyricsArtist(queryArtist);
    if (!cleanQuery) return 0;
    const songJoined = matchKey(songArtists.join(" / "));
    const queryJoined = matchKey(cleanQuery);
    if (songJoined && songJoined === queryJoined) return 80;
    const songTokens = songArtists.flatMap(splitArtistTokens);
    const queryTokens = splitArtistTokens(cleanQuery);
    if (!songTokens.length || !queryTokens.length) return 0;
    const songSet = new Set(songTokens);
    const querySet = new Set(queryTokens);
    if (queryTokens.every(token => songSet.has(token))) {
        return songSet.size === querySet.size ? 75 : 55;
    }
    if (songTokens.every(token => querySet.has(token))) return 50;
    const songCompact = songTokens.map(compactSearchKey);
    const queryCompact = queryTokens.map(compactSearchKey);
    if (queryCompact.every(q => songCompact.some(s => s && (s === q || (q.length >= 4 && s.includes(q)))))) {
        return 45;
    }
    return 0;
}

function hasCoverOrVariantTag(songName, queryTitle) {
    const variants = [/原唱/i, /cover/i, /翻唱/i, /伴奏/i, /instrumental/i, /karaoke/i, /ktv/i, /dj/i, /remix/i];
    const songText = matchKey(songName);
    const queryText = matchKey(queryTitle);
    return variants.some(re => re.test(songText) && !re.test(queryText));
}

function pickAutoMatchedSong(songs, criteria) {
    const title = String(criteria.title ?? "").trim();
    const artist = cleanLyricsArtist(criteria.artist);
    const album = matchKey(criteria.album ?? "");
    const durationMs = Number(criteria.durationMs) > 0 ? Number(criteria.durationMs) : 0;
    if (!title) return null;

    const queryTitleExact = matchKey(title);
    const queryTitleCompact = compactSearchKey(title);
    const queryTitleBase = baseTitleKey(title);

    let best = null;
    for (let rank = 0; rank < songs.length; rank++) {
        const song = songs[rank];
        const name = String(song?.name ?? "").trim();
        if (!name) continue;
        const nameExact = matchKey(name);
        const nameCompact = compactSearchKey(name);
        const nameBase = baseTitleKey(name);
        const isCoverOrVariant = hasCoverOrVariantTag(name, title);

        let titleScore = 0;
        if (nameExact === queryTitleExact) titleScore = 100;
        else if (queryTitleCompact && nameCompact === queryTitleCompact) titleScore = 90;
        else if (queryTitleBase && nameBase === queryTitleBase && !isCoverOrVariant) titleScore = 70;
        if (titleScore === 0) continue;

        const artists = songArtistsOf(song);
        const artistScore = artist ? artistsOverlapScore(artists, artist) : 0;
        if (artist && artistScore === 0) continue;

        const songDur = songDurationMs(song);
        let durationScore = 0;
        if (durationMs > 0 && songDur > 0) {
            const diff = Math.abs(songDur - durationMs);
            if (diff <= 2500) durationScore = 50;
            else if (diff <= 6000) durationScore = 30;
            else if (diff <= 12000) durationScore = 10;
            else if (diff > 45000) continue;
            else if (diff > 20000) durationScore = -40;
        }
        if (!artist && (titleScore < 90 || (durationMs > 0 && (!songDur || Math.abs(songDur - durationMs) > 10000)))) {
            continue;
        }

        const songAlbum = matchKey(songAlbumName(song));
        const albumScore = album && songAlbum && songAlbum === album ? 35 : 0;
        const cleanBonus = isCoverOrVariant ? -100 : (/\blive\b|现场/i.test(name) && !/\blive\b|现场/i.test(title) ? -25 : 15);
        const score = titleScore + artistScore + durationScore + albumScore + cleanBonus - rank * 0.5;
        if (!best || score > best.score) {
            best = { song, score };
        }
    }
    return best?.song ?? null;
}

function buildLyricsCandidates(songs, criteria) {
    const title = String(criteria.title ?? criteria.query ?? "").trim();
    const artist = cleanLyricsArtist(criteria.artist ?? "");
    const album = matchKey(criteria.album ?? "");
    const durationMs = Number(criteria.durationMs) > 0 ? Number(criteria.durationMs) : 0;

    const scored = songs.map((song, rank) => {
        const name = String(song?.name ?? "").trim();
        const artists = songArtistsOf(song);
        const songAlbum = songAlbumName(song);
        const songDur = songDurationMs(song);

        let score = 0;
        if (title) {
            const nameExact = matchKey(name);
            const qExact = matchKey(title);
            if (nameExact === qExact) score += 100;
            else if (compactSearchKey(name) === compactSearchKey(title)) score += 85;
            else if (baseTitleKey(name) === baseTitleKey(title)) score += 65;
            else if (nameExact.includes(qExact) || qExact.includes(nameExact)) score += 30;
        }
        if (artist) {
            score += artistsOverlapScore(artists, artist);
        }
        if (album && songAlbum && matchKey(songAlbum) === album) score += 25;
        if (durationMs > 0 && songDur > 0) {
            const diff = Math.abs(songDur - durationMs);
            if (diff <= 3000) score += 35;
            else if (diff <= 8000) score += 15;
        }
        if (hasCoverOrVariantTag(name, title)) score -= 30;
        if ((/\blive\b|现场/i.test(name) || /\blive\b|现场/i.test(songAlbum)) && !/\blive\b|现场/i.test(title)) {
            score -= 15;
        }
        score -= rank * 0.5;
        return { song, artists, songAlbum, songDur, score };
    });

    scored.sort((a, b) => b.score - a.score);
    const candidates = [];
    for (const entry of scored.slice(0, 15)) {
        let cid;
        try {
            cid = trackId(entry.song?.id);
        } catch (_) {
            continue;
        }
        const candTitle = String(entry.song?.name || "未知曲目").trim().slice(0, 160);
        const candArtist = entry.artists.join(" / ").slice(0, 160);
        const durSec = entry.songDur > 0 ? Math.round(entry.songDur / 1000) : 0;
        const durText = durSec > 0
            ? String(Math.floor(durSec / 60)).padStart(2, "0") + ":" + String(durSec % 60).padStart(2, "0")
            : "";
        const subtitle = [entry.songAlbum, durText].filter(Boolean).join(" / ").slice(0, 120);
        candidates.push({
            id: cid,
            title: candTitle,
            artist: candArtist,
            ...(entry.songAlbum ? { album: entry.songAlbum.slice(0, 160) } : {}),
            ...(entry.songDur > 0 ? { durationMs: entry.songDur } : {}),
            format: "lrc",
            ...(subtitle ? { subtitle } : {})
        });
    }
    return { type: "lyrics.candidates", candidates };
}

const roomApi = "/api/listen/together";
const invitePrefix = "https://st.music.163.com/listen-together/share?";

function roomIdOf(value) {
    if (typeof value !== "string" || !/^[a-zA-Z0-9_+=:/.-]{1,150}$/.test(value)) throw new Error("Invalid room ID");
    return value;
}

function invitation(value) {
    const raw = String(value ?? "").trim().replace("/listen-together/share/?", "/listen-together/share?");
    const extracted = raw.match(/https:\/\/st\.music\.163\.com\/listen-together\/share\?[^\s"'<>]+/)?.[0] ?? raw;
    if (!extracted.startsWith(invitePrefix)) throw new Error("Use a direct NetEase invitation link");
    const query = Object.fromEntries(extracted.slice(invitePrefix.length).split("&").map(part => {
        const delimiter = part.indexOf("=");
        return [part.slice(0, delimiter), decodeURIComponent(part.slice(delimiter + 1))];
    }));
    return { roomId: roomIdOf(query.roomId), inviterId: trackId(query.inviterId) };
}

function detectRoomMode(info, fallbackMode = "duo") {
    if (fallbackMode === "multi") return "multi";
    if (!info || typeof info !== "object") return "duo";
    const rawType = String(info.roomType ?? info.type ?? "").toUpperCase();
    const users = Array.isArray(info.roomUsers) ? info.roomUsers : [];
    if (
        info.isMulti === true ||
        info.multi === true ||
        Number(info.roomType) === 2 ||
        rawType.includes("MULTI") ||
        rawType.includes("SALON") ||
        rawType.includes("PARTY") ||
        Number(info.maxUserCount ?? info.maxUsers ?? 0) > 2 ||
        users.length > 2
    ) {
        return "multi";
    }
    return "duo";
}

function roomShareCopy(mode, inviteUrl) {
    const prefix = mode === "multi"
        ? "大家围坐听歌，快来加入吧！"
        : "我的耳机分你一半，快来和我一起听歌吧！";
    return `${prefix} ${inviteUrl}`;
}

function roomDescription(info, fallbackMode = "duo") {
    const users = (info.roomUsers ?? []).filter(user => user.userId).slice(0, 16);
    const mode = detectRoomMode(info, fallbackMode);
    return {
        id: roomIdOf(info.roomId),
        mode,
        members: users.map(user => String(user.nickname || "网易云用户").slice(0, 80)),
        memberProfiles: users.map(user => {
            const avatar = artworkUrl(user.avatarUrl, 128);
            return {
                id: String(user.userId),
                name: String(user.nickname || "网易云用户").slice(0, 80),
                ...(avatar ? { avatar } : {})
            };
        }),
        creator: info.creatorId ? trackId(info.creatorId) : null
    };
}

function roomView(room, tracks = [], playback = null, session = null) {
    const mode = room.mode === "multi" || room.members?.length > 2 ? "multi" : "duo";
    const result = { type: "room", id: room.id, title: "网易云一起听", mode, members: room.members, tracks };
    if (room.memberProfiles) result.memberProfiles = room.memberProfiles;
    const uid = session ? cachedUserId(session) : null;
    if (room.creator && uid && room.creator === uid) result.isHost = true;
    if (playback) {
        result.playback = playback;
        if (room.creator) {
            result.inviteUrl = invitePrefix + "roomId=" + encodeURIComponent(room.id) +
                "&inviterId=" + room.creator + "&songId=" + playback.trackId;
            result.inviteText = roomShareCopy(mode, result.inviteUrl);
        }
    }
    return result;
}

function roomMenu(session) {
    if (!session) return page("roomMenu", "一起听", [
        { type: "text", text: "登录后可以创建房间，或通过邀请链接加入。" },
        action("扫码登录", "account.login")
    ]);
    return page("roomMenu", "一起听", [
        { type: "text", text: "基于当前曲目发起，或粘贴邀请链接加入。" },
        action("继续已有房间", "room.resume"),
        { type: "field", id: "invite", label: "网易云邀请链接" }
    ], { edgeAction: action("加入", "room.join", {}, ["invite"]) });
}

function roomStatus(session) {
    return accountRequest(roomApi + "/status/get", {}, session, { step: "status" });
}

function userCacheKey(session) {
    const token = session ? credentials(session).cookies.MUSIC_U : "";
    if (!token) return null;
    const hash = globalThis.wrHost?.crypto?.md5 ? globalThis.wrHost.crypto.md5(token) : token.slice(-32);
    return "uid:" + hash;
}

function cachedUserId(session) {
    const cache = globalThis.wrHost?.cache;
    const key = cache ? userCacheKey(session) : null;
    if (!key) return null;
    const value = cache.get(key);
    return typeof value === "string" && /^[1-9][0-9]{0,14}$/.test(value) ? value : null;
}

function cacheUserId(session, userId) {
    const cache = globalThis.wrHost?.cache;
    const key = cache ? userCacheKey(session) : null;
    if (key && userId) cache.set(key, String(userId), 30 * 60 * 1000);
}

function recentHistoryKey(session) {
    const base = userCacheKey(session);
    return base ? "recent:" + base : null;
}

function cachedRecentTracks(session) {
    const cache = globalThis.wrHost?.cache;
    const key = cache ? recentHistoryKey(session) : null;
    if (!key) return [];
    const list = cache.get(key);
    return Array.isArray(list) ? list : [];
}

function recordLocalRecentTrack(session, entry) {
    const cache = globalThis.wrHost?.cache;
    const key = cache ? recentHistoryKey(session) : null;
    if (!key || !entry?.id) return;
    const current = cachedRecentTracks(session).filter(item => item && item.id !== entry.id);
    current.unshift(entry);
    cache.set(key, current.slice(0, 30), 6 * 60 * 60 * 1000);
}

function mergeRecentWithHistory(localTracks, remoteTracks) {
    if (!localTracks.length) return remoteTracks;
    const seen = new Set();
    const merged = [];
    for (const item of [...localTracks, ...remoteTracks]) {
        if (!item?.id || seen.has(item.id)) continue;
        seen.add(item.id);
        merged.push(item);
    }
    return merged;
}

function dailyCacheKey(session) {
    const u = userCacheKey(session);
    return u ? "daily:" + u : null;
}

function cachedDailyInfo(session) {
    const cache = globalThis.wrHost?.cache;
    const key = cache ? dailyCacheKey(session) : null;
    const value = key ? cache.get(key) : null;
    return value && typeof value === "object" ? value : null;
}

function cacheDailyInfo(session, artwork, count) {
    const cache = globalThis.wrHost?.cache;
    const key = cache ? dailyCacheKey(session) : null;
    if (!key) return;
    const prev = cachedDailyInfo(session) || {};
    cache.set(key, {
        artwork: artwork || prev.artwork || null,
        count: Number(count) > 0 ? Math.trunc(Number(count)) : (prev.count || 0)
    }, 30 * 60 * 1000);
}

function likedTrackCacheKey(session, id) {
    const u = userCacheKey(session);
    return u ? `liked:${u}:${id}` : null;
}

function cachedLikedTrack(session, id) {
    const cache = globalThis.wrHost?.cache;
    const key = cache ? likedTrackCacheKey(session, id) : null;
    if (!key) return null;
    const value = cache.get(key);
    return typeof value === "boolean" ? value : null;
}

function cacheLikedTrack(session, id, liked) {
    const cache = globalThis.wrHost?.cache;
    const key = cache ? likedTrackCacheKey(session, id) : null;
    if (key) cache.set(key, Boolean(liked), 60 * 1000);
}

function artistFollowCacheKey(session, aid) {
    const u = userCacheKey(session);
    return u ? `artistFollow:${u}:${aid}` : null;
}

function cachedArtistFollow(session, aid) {
    const cache = globalThis.wrHost?.cache;
    const key = cache ? artistFollowCacheKey(session, aid) : null;
    if (!key) return null;
    const value = cache.get(key);
    return typeof value === "boolean" ? value : null;
}

function cacheArtistFollow(session, aid, followed) {
    const cache = globalThis.wrHost?.cache;
    const key = cache ? artistFollowCacheKey(session, aid) : null;
    if (key) cache.set(key, Boolean(followed), 60 * 1000);
}

function collectionSaveCacheKey(session, kind, id) {
    const u = userCacheKey(session);
    return u ? `colSave:${u}:${kind}:${id}` : null;
}

function cachedCollectionSave(session, kind, id) {
    const cache = globalThis.wrHost?.cache;
    const key = cache ? collectionSaveCacheKey(session, kind, id) : null;
    if (!key) return null;
    const value = cache.get(key);
    return typeof value === "boolean" ? value : null;
}

function cacheCollectionSave(session, kind, id, saved) {
    const cache = globalThis.wrHost?.cache;
    const key = cache ? collectionSaveCacheKey(session, kind, id) : null;
    if (key) cache.set(key, Boolean(saved), 60 * 1000);
}

function trackShareUrl(id) {
    return origin + "/song?id=" + trackId(id);
}

function trackShareCopy(id, title, artist) {
    const url = trackShareUrl(id);
    const cleanTitle = String(title || "").trim().slice(0, 80);
    const cleanArtist = String(artist || "").trim().slice(0, 160);
    if (cleanTitle && cleanArtist) {
        return `分享 ${cleanArtist} 的单曲《${cleanTitle}》 ${url} (来自@网易云音乐)`;
    }
    if (cleanTitle) {
        return `分享单曲《${cleanTitle}》 ${url} (来自@网易云音乐)`;
    }
    return url;
}

function position(value) {
    const ms = Number(value);
    return Number.isFinite(ms) ? Math.min(86400000, Math.max(0, Math.trunc(ms))) : 0;
}

function playbackOf(command) {
    if (!command?.targetSongId || !/^[1-9][0-9]{0,14}$/.test(String(command.targetSongId))) return null;
    const status = String(command.playStatus ?? "").toUpperCase();
    return {
        trackId: trackId(command.targetSongId),
        positionMs: position(command.progress),
        playing: status === "PLAY" || status === "PLAYING" ||
            (!status && ["PLAY", "NEXT", "PREV", "GOTO", "PROGRESS"].includes(String(command.commandType).toUpperCase())),
        revision: Math.max(0, Math.trunc(Number(command.serverSeq) || 0))
    };
}

const maxRoomTracks = 200;

function roomTrackWindow(ids, anchorId) {
    if (ids.length <= maxRoomTracks) return ids;
    const pos = anchorId ? ids.indexOf(anchorId) : -1;
    const start = pos >= maxRoomTracks
        ? Math.min(ids.length - maxRoomTracks, Math.max(0, pos - Math.floor(maxRoomTracks / 2)))
        : 0;
    const windowed = ids.slice(start, start + maxRoomTracks);
    if (anchorId && !windowed.includes(anchorId)) windowed.unshift(anchorId);
    return windowed;
}

function seedPlaylistRequest(room, userId, params) {
    const allIds = [...new Set(params.tracks.map(track => trackId(track.id)))];
    const selectedId = trackId(params.tracks[params.index].id);
    const ids = roomTrackWindow(allIds, selectedId);
    const byId = new Map(params.tracks.map(track => [trackId(track.id), track]));
    const tracks = ids.map(id => byId.get(id)).filter(Boolean).map(track => ({
        id: trackId(track.id),
        title: String(track.title || "未知曲目").slice(0, 80),
        artist: String(track.artist || "").slice(0, 160),
        ...(track.artwork ? { artwork: track.artwork } : {})
    }));
    const seedLocal = params.local
        ? { trackId: selectedId, positionMs: position(params.local.positionMs), playing: params.local.playing !== false }
        : null;
    const playlistParam = {
        commandType: "REPLACE", version: [{ userId, version: 1 }],
        anchorSongId: "", anchorPosition: -1, randomList: ids, displayList: ids
    };
    return {
        playlistParam,
        continuation: {
            step: "seedQueue",
            room: { ...room, creator: room.creator || userId },
            tracks,
            selectedId,
            seedLocal
        }
    };
}

function reportCommand(roomId, targetId, actionName, local, session, next) {
    const commandMap = { play: "PLAY", pause: "PAUSE", select: "GOTO", progress: "PROGRESS" };
    const commandType = commandMap[actionName];
    if (!commandType) throw new Error("Unknown room action");
    const sameTrack = !local?.trackId || trackId(local.trackId) === targetId;
    const commandInfo = {
        commandType,
        targetSongId: targetId,
        formerSongId: local?.trackId ? trackId(local.trackId) : "-1",
        progress: local && sameTrack ? position(local.positionMs) : 0,
        playStatus: actionName === "pause" || ((actionName === "progress" || actionName === "select") && local?.playing === false)
            ? "PAUSE" : "PLAY",
        clientSeq: Date.now()
    };
    return accountRequest(roomApi + "/play/command/report", { roomId, commandInfo: JSON.stringify(commandInfo) },
        session, next);
}

function roomStep(operation, params, session, response, state) {
    if (operation === "room.menu") return roomMenu(session);
    if (!session) throw new Error("Sign-in required");
    if (!response) switch (operation) {
        case "room.create": {
            if (!Array.isArray(params.tracks) || !params.tracks[params.index]) throw new Error("Choose a track first");
            const multi = params.mode === "multi" || params.multi === true || Number(params.roomType) === 2;
            const createArgs = multi
                ? { refer: "songplay_more", roomType: 2, multi: true }
                : { refer: "songplay_more" };
            return accountRequest(roomApi + "/room/create", createArgs, session, {
                step: "create",
                mode: multi ? "multi" : "duo"
            });
        }
        case "room.join":
            return accountRequest(roomApi + "/room/check", { roomId: invitation(params.invite).roomId }, session, { step: "joinCheck" });
        case "room.sync":
            if (params.local?.trackId && !params.local.previousTrackId) {
                return accountRequest(roomApi + "/heartbeat", {
                    roomId: roomIdOf(params.roomId), songId: Number(trackId(params.local.trackId)),
                    playStatus: params.local.playing ? "PLAY" : "PAUSE", progress: position(params.local.positionMs)
                }, session, { step: "heartbeat" });
            }
            return roomStatus(session);
        case "room.playlists": {
            const userId = cachedUserId(session);
            if (userId) {
                return accountRequest("/api/user/playlist", { uid: userId, offset: 0, limit: 30 },
                    session, { step: "userPlaylists" });
            }
            return accountRequest("/api/w/nuser/account/get", {}, session, { step: "playlistAccount" });
        }
        case "room.queueNext": {
            roomIdOf(params.roomId);
            trackId(params.trackId);
            const userId = cachedUserId(session);
            if (userId) {
                return accountRequest(roomApi + "/sync/playlist/get", { roomId: roomIdOf(params.roomId) },
                    session, { step: "queueLoad", userId });
            }
            return accountRequest("/api/w/nuser/account/get", {}, session, { step: "queueAccount" });
        }
        case "room.resume":
            return roomStatus(session);
        case "room.control":
            return reportCommand(roomIdOf(params.roomId), trackId(params.trackId), params.action, params.local,
                session, { step: "command" });
        case "room.leave":
            return accountRequest(roomApi + "/end/v2", { roomId: roomIdOf(params.roomId) }, session, { step: "leave" });
        default:
            throw new Error("Unsupported room operation");
    }
    const body = json(response);
    if (body.code !== 200) {
        if (state.step === "heartbeat") return roomStatus(session);
        if (body.code === 301 && operation === "room.sync") return { type: "room.closed", reason: `sync_301_${state.step}` };
        throw new Error("Room service rejected the request");
    }
    if (["seedQueue", "seedCommand", "command", "advance", "leave", "heartbeat", "queueDone"].includes(state.step) &&
        (body.data?.success === false || body.data?.result === false)) {
        throw new Error("Room service rejected the action");
    }
    switch (state.step) {
        case "create": {
            const room = roomDescription(body.data?.roomInfo, state.mode);
            const cachedUid = globalThis.wrHost?.http ? cachedUserId(session) : null;
            if (cachedUid) {
                const req = seedPlaylistRequest(room, cachedUid, params);
                return accountRequest(roomApi + "/sync/list/command/report", {
                    roomId: room.id, playlistParam: JSON.stringify(req.playlistParam)
                }, session, req.continuation);
            }
            return accountRequest("/api/w/nuser/account/get", {}, session, { step: "seedAccount", room });
        }
        case "seedAccount": {
            const userId = trackId(body.profile?.userId ?? body.account?.id);
            cacheUserId(session, userId);
            const req = seedPlaylistRequest(state.room, userId, params);
            return accountRequest(roomApi + "/sync/list/command/report", {
                roomId: state.room.id, playlistParam: JSON.stringify(req.playlistParam)
            }, session, req.continuation);
        }
        case "playlistAccount": {
            const userId = trackId(body.profile?.userId ?? body.account?.id);
            cacheUserId(session, userId);
            return accountRequest("/api/user/playlist", { uid: userId, offset: 0, limit: 30 },
                session, { step: "userPlaylists" });
        }
        case "userPlaylists": {
            const rows = (body.playlist ?? []).slice(0, 20);
            const daily = cachedDailyInfo(session);
            const items = [
                {
                    id: "daily",
                    kind: "daily",
                    title: "每日推荐",
                    subtitle: "根据你的音乐口味每日更新",
                    trackCount: daily?.count || 0,
                    ...(daily?.artwork ? { artwork: daily.artwork } : {})
                },
                ...rows.map(row => {
                    const count = Math.max(0, Math.trunc(Number(row.trackCount) || 0));
                    const artwork = artworkUrl(row.coverImgUrl ?? row.picUrl, 256);
                    return {
                        id: trackId(row.id),
                        kind: "playlist",
                        playlistId: trackId(row.id),
                        title: String(row.name || "歌单").slice(0, 80),
                        subtitle: `${count} 首`,
                        trackCount: count,
                        ...(artwork ? { artwork } : {})
                    };
                })
            ];
            return { type: "playlists", items };
        }
        case "queueAccount": {
            const userId = trackId(body.profile?.userId ?? body.account?.id);
            cacheUserId(session, userId);
            return accountRequest(roomApi + "/sync/playlist/get", { roomId: roomIdOf(params.roomId) },
                session, { step: "queueLoad", userId });
        }
        case "queueLoad": {
            const targetId = trackId(params.trackId);
            const playlist = body.data?.playlist;
            const playback = playbackOf(body.data?.playCommand);
            const anchorId = playback?.trackId ?? "";
            const toIds = raw => {
                const arr = Array.isArray(raw) ? raw : raw?.result ?? [];
                return [...new Set(arr.map(value => roomTrackId(value)).filter(Boolean))];
            };
            const insertAfterAnchor = ids => {
                const filtered = ids.filter(id => id !== targetId);
                const idx = anchorId ? filtered.indexOf(anchorId) : -1;
                if (idx >= 0) filtered.splice(idx + 1, 0, targetId);
                else filtered.unshift(targetId);
                return filtered;
            };
            const displayList = insertAfterAnchor(toIds(playlist?.displayList));
            const randomBase = toIds(playlist?.randomList);
            const randomList = randomBase.length ? insertAfterAnchor(randomBase) : displayList;
            const rawVersions = Array.isArray(playlist?.version) ? playlist.version : [];
            const nextVersion = rawVersions.some(v => String(v?.userId) === state.userId)
                ? rawVersions.map(v => String(v?.userId) === state.userId
                    ? { userId: state.userId, version: (Math.trunc(Number(v.version)) || 0) + 1 }
                    : v)
                : [...rawVersions, { userId: state.userId, version: 1 }];
            const playlistParam = {
                commandType: "REPLACE",
                version: nextVersion,
                anchorSongId: anchorId,
                anchorPosition: anchorId ? displayList.indexOf(anchorId) : -1,
                randomList,
                displayList
            };
            return accountRequest(roomApi + "/sync/list/command/report", {
                roomId: roomIdOf(params.roomId),
                playlistParam: JSON.stringify(playlistParam)
            }, session, { step: "queueDone" });
        }
        case "queueDone":
            return { type: "queued", trackId: trackId(params.trackId) };
        case "seedQueue": {
            const selectedId = state.selectedId ?? trackId(params.tracks[params.index].id);
            return reportCommand(state.room.id, selectedId, "select", state.seedLocal ?? null,
                session, {
                    step: "seedCommand",
                    room: state.room,
                    tracks: state.tracks ?? [],
                    selectedId,
                    seedLocal: state.seedLocal ?? null
                });
        }
        case "seedCommand": {
            const initialPos = position(state.seedLocal?.positionMs);
            const initialPlaying = state.seedLocal?.playing !== false;
            if (!globalThis.wrHost?.http) {
                return roomView(
                    state.room,
                    state.tracks ?? [],
                    { trackId: state.selectedId, positionMs: initialPos, playing: initialPlaying, revision: 0 },
                    session
                );
            }
            if (initialPos > 0) {
                safeJson(globalThis.wrHost.http(reportCommand(
                    state.room.id,
                    state.selectedId,
                    "progress",
                    { trackId: state.selectedId, positionMs: initialPos, playing: initialPlaying },
                    session,
                    {}
                ).request));
            }
            safeJson(globalThis.wrHost.http(accountRequest(roomApi + "/heartbeat", {
                roomId: state.room.id,
                songId: Number(state.selectedId),
                playStatus: initialPlaying ? "PLAY" : "PAUSE",
                progress: initialPos
            }, session).request));
            const syncRes = safeJson(globalThis.wrHost.http(
                accountRequest(roomApi + "/sync/playlist/get", { roomId: state.room.id }, session).request
            ));
            const remotePlayback = syncRes?.code === 200 ? playbackOf(syncRes.data?.playCommand) : null;
            const playback = remotePlayback
                ? {
                    ...remotePlayback,
                    ...(initialPos > 0 && remotePlayback.positionMs === 0 ? { positionMs: initialPos } : {})
                }
                : {
                    trackId: state.selectedId,
                    positionMs: initialPos,
                    playing: initialPlaying,
                    revision: 0
                };
            return roomView(state.room, state.tracks, playback, session);
        }
        case "joinCheck":
            if (body.data?.joinable !== true) throw new Error("Room is not open");
            return accountRequest(roomApi + "/play/invitation/accept", { ...invitation(params.invite), refer: "inbox_invite" },
                session, { step: "join" });
        case "join": {
            const room = roomDescription(body.data?.roomInfo);
            if (room.id !== invitation(params.invite).roomId) throw new Error("Unexpected room");
            if (globalThis.wrHost?.http) {
                return accountRequest(roomApi + "/sync/playlist/get", { roomId: room.id }, session, { step: "playlist", room });
            }
            return roomView(room);
        }
        case "command":
        case "heartbeat":
            return roomStatus(session);
        case "status": {
            const info = body.data?.roomInfo;
            const active = body.data?.inRoom !== false && info?.roomId;
            if (!active) return operation === "room.resume"
                ? page("noRoom", "一起听", [{ type: "text", text: "没有正在进行的房间。" }])
                : { type: "room.closed", reason: body.data?.inRoom === false ? "status_not_in_room" : "status_no_room" };
            const room = roomDescription(info);
            if (params.roomId && room.id !== params.roomId) return { type: "room.closed", reason: "room_mismatch" };
            if (room.creator && globalThis.wrHost?.http && !cachedUserId(session)) {
                const acct = safeJson(globalThis.wrHost.http(accountRequest("/api/w/nuser/account/get", {}, session).request));
                const uid = acct?.profile?.userId ?? acct?.account?.id;
                if (uid) cacheUserId(session, trackId(uid));
            }
            if (operation === "room.resume" && !globalThis.wrHost?.http) return roomView(room);
            return accountRequest(roomApi + "/sync/playlist/get", { roomId: room.id }, session, { step: "playlist", room });
        }
        case "playlist": {
            const playback = playbackOf(body.data?.playCommand);
            const playlist = body.data?.playlist;
            const random = /RANDOM|SHUFFLE/i.test(String(playlist?.playMode ?? ""));
            const queue = playlist?.[random ? "randomList" : "displayList"];
            const list = Array.isArray(queue) ? queue : queue?.result ?? [];
            const ids = [...new Set(list.map(value => roomTrackId(value)).filter(Boolean))];
            if (playback && !ids.includes(playback.trackId)) ids.unshift(playback.trackId);
            if (!ids.length) return roomView(state.room, [], playback, session);
            const visible = roomTrackWindow(ids, playback?.trackId ?? null);
            const local = params.local;
            if (operation === "room.sync" && playback?.playing && local?.playing &&
                local.previousTrackId === playback.trackId && ids.includes(local.trackId)) {
                return reportCommand(state.room.id, trackId(local.trackId), "select", { trackId: playback.trackId },
                    session, { step: "advance", room: state.room, ids: visible, playback: {
                        trackId: local.trackId, playing: true, positionMs: 0, revision: playback.revision
                    } });
            }
            return roomTracks(state.room, visible, playback, params.knownTracks, session);
        }
        case "advance":
            return roomTracks(state.room, state.ids, state.playback, params.knownTracks, session);
        case "details": {
            const knownById = new Map((params.knownTracks ?? []).map(track => [track.id, track]));
            const byId = new Map((body.songs ?? []).map(song => [String(song.id), song]));
            const tracks = state.ids.map(id => {
                if (byId.has(id)) {
                    const song = byId.get(id);
                    return {
                        id, title: String(song?.name || "曲目 " + id).slice(0, 80),
                        artist: (song?.ar ?? []).map(artist => artist.name).filter(Boolean).join(" / ").slice(0, 160),
                        artwork: artworkOf(song)
                    };
                }
                return knownById.get(id) ?? { id, title: "曲目 " + id, artist: "" };
            });
            return roomView(state.room, tracks, state.playback, session);
        }
        case "leave":
            return { type: "room.closed" };
        default:
            throw new Error("Invalid room continuation");
    }
}

// MeiloX accepts both scalar IDs and the wrapped IDs used by the room API.
function roomTrackId(value, depth = 0) {
    if (depth > 5) return null;
    if (value && typeof value === "object") {
        return roomTrackId(value.id ?? value.value ?? value.songId, depth + 1);
    }
    const id = String(value ?? "");
    return /^[1-9][0-9]{0,14}$/.test(id) ? id : null;
}

function roomTracks(room, ids, playback, known, session) {
    const byId = new Map((known ?? []).map(track => [track.id, track]));
    if (ids.every(id => byId.has(id))) return roomView(room, ids.map(id => byId.get(id)), playback, session);
    const missingIds = ids.filter(id => !byId.has(id));
    if (missingIds.length <= 100 || !globalThis.wrHost?.http) {
        return accountRequest("/api/v3/song/detail", { c: JSON.stringify(missingIds.map(id => ({ id }))) }, session,
            { step: "details", room, ids, playback });
    }
    const reqs = [];
    for (let i = 0; i < missingIds.length; i += 100) {
        reqs.push(accountRequest("/api/v3/song/detail",
            { c: JSON.stringify(missingIds.slice(i, i + 100).map(id => ({ id }))) }, session).request);
    }
    const fetchedById = new Map();
    for (const res of hostHttpAll(reqs)) {
        const parsed = safeJson(res);
        for (const song of (parsed?.songs ?? [])) fetchedById.set(String(song.id), song);
    }
    const tracks = ids.map(id => {
        if (byId.has(id)) return byId.get(id);
        const song = fetchedById.get(id);
        return {
            id, title: String(song?.name || "曲目 " + id).slice(0, 80),
            artist: (song?.ar ?? []).map(artist => artist.name).filter(Boolean).join(" / ").slice(0, 160),
            artwork: artworkOf(song)
        };
    });
    return roomView(room, tracks, playback, session);
}

function hostHttpAll(reqs) {
    if (!reqs.length) return [];
    return typeof globalThis.wrHost.httpAll === "function"
        ? globalThis.wrHost.httpAll(reqs)
        : reqs.map(req => globalThis.wrHost.http(req));
}

function applyPlaylistDetail(card, detailBody) {
    const pl = detailBody?.code === 200 ? detailBody.playlist : null;
    if (!pl) return card;
    const updated = { ...card };
    const name = String(pl.name || "").trim().slice(0, 80);
    if (name) updated.title = name;
    const art = artworkUrl(pl.coverImgUrl ?? pl.picUrl);
    if (art) updated.artwork = art;
    const sub = String(pl.creator?.nickname || card.subtitle || "").trim().slice(0, 120);
    if (sub) updated.subtitle = sub;
    const count = Math.trunc(Number(pl.trackCount ?? pl.trackIds?.length));
    if (Number.isInteger(count) && count > 0) updated.trackCount = count;
    return updated;
}

function buildLikedCard(playlistBody, uid) {
    const rows = playlistBody?.code === 200 ? (playlistBody.playlist ?? []) : [];
    const liked = rows.find(row => row?.specialType === 5)
        ?? rows.find(row => !uid || String(row?.creator?.userId ?? row?.userId) === String(uid))
        ?? rows[0];
    if (!liked?.id) return null;
    const pid = trackId(liked.id);
    const count = Math.trunc(Number(liked.trackCount));
    const art = artworkUrl(liked.coverImgUrl ?? liked.picUrl);
    return {
        id: "liked",
        kind: "playlist",
        playlistId: pid,
        title: String(liked.name || "我喜欢的音乐").slice(0, 80),
        subtitle: "我喜欢的音乐",
        ...(art ? { artwork: art } : {}),
        ...(Number.isInteger(count) && count > 0 ? { trackCount: count } : {}),
        action: { operation: "playlist.get", params: { playlistId: pid } }
    };
}

function fastHomeFeed(session) {
    if (!session) {
        const res = globalThis.wrHost.http(
            eapi("/api/personalized/playlist", { limit: 6, total: true, n: 1000 },
                { device: newDevice(), cookies: {} }).request
        );
        const plBody = safeJson(res);
        const plRows = plBody?.code === 200 ? (plBody.recommend ?? plBody.result ?? []) : [];
        let playlists = [];
        for (const row of plRows.slice(0, 6)) {
            try { playlists.push(playlistCardOf(row)); } catch (_) {}
        }
        const chartIds = ["3778678", "19723756"];
        const allIds = [...playlists.map(p => p.playlistId), ...chartIds];
        const detailReplies = hostHttpAll(allIds.map(id =>
            eapiCall("/api/v6/playlist/detail", { id, n: 0, s: 0 }, null).request
        ));
        playlists = playlists.map((card, i) => applyPlaylistDetail(card, safeJson(detailReplies[i])));
        const charts = {};
        chartIds.forEach((cid, idx) => {
            const detail = safeJson(detailReplies[playlists.length + idx]);
            charts[cid] = applyPlaylistDetail({ playlistId: cid }, detail);
        });
        return homeFeedResult(playlists, { charts }, session);
    }

    const uid = cachedUserId(session);
    const round1Reqs = [
        accountRequest("/api/v1/discovery/recommend/resource", {}, session).request,
        accountRequest("/api/v3/discovery/recommend/songs", {}, session).request,
        accountRequest("/api/play-record/song/list", { limit: 20 }, session).request,
        uid
            ? accountRequest("/api/user/playlist", { uid, offset: 0, limit: 10 }, session).request
            : accountRequest("/api/w/nuser/account/get", {}, session).request
    ];
    const r1 = hostHttpAll(round1Reqs);

    const plBody = safeJson(r1[0]);
    const plRows = plBody?.code === 200 ? (plBody.recommend ?? plBody.result ?? []) : [];
    let playlists = [];
    for (const row of plRows.slice(0, 6)) {
        try { playlists.push(playlistCardOf(row)); } catch (_) {}
    }

    const dailyBody = safeJson(r1[1]);
    const dailyRows = dailyBody?.code === 200 ? (dailyBody.data?.dailySongs ?? dailyBody.recommend ?? []) : [];
    let dailyArtwork;
    for (const row of dailyRows) {
        const art = artworkOf(row);
        if (art) { dailyArtwork = art; break; }
    }
    const dailyCount = dailyRows.length;
    cacheDailyInfo(session, dailyArtwork, dailyCount);

    const recentBody = safeJson(r1[2]);
    const recentRows = recentBody?.code === 200 ? (recentBody.data?.list ?? recentBody.list ?? []) : [];
    const localRecent = cachedRecentTracks(session);
    let historyArtwork = localRecent.find(t => t?.artwork)?.artwork;
    if (!historyArtwork) {
        for (const row of recentRows) {
            const art = artworkOf(row?.data ?? row?.song ?? row);
            if (art) { historyArtwork = art; break; }
        }
    }
    const remoteIds = new Set();
    for (const row of recentRows) {
        const rawSong = row?.data ?? row?.song ?? row;
        if (rawSong?.id) remoteIds.add(String(rawSong.id));
    }
    const extraLocalCount = localRecent.filter(t => t?.id && !remoteIds.has(String(t.id))).length;
    const historyCount = Math.max(recentRows.length, Math.trunc(Number(recentBody?.data?.total) || 0)) + extraLocalCount;

    let resolvedUid = uid;
    let likedCard = null;
    const fourthBody = safeJson(r1[3]);
    if (uid) {
        likedCard = buildLikedCard(fourthBody, uid);
    } else if (fourthBody?.code === 200) {
        try {
            resolvedUid = trackId(fourthBody.profile?.userId ?? fourthBody.account?.id);
            cacheUserId(session, resolvedUid);
        } catch (_) {
            resolvedUid = null;
        }
    }

    const round2Reqs = playlists.map(card =>
        eapiCall("/api/v6/playlist/detail", { id: card.playlistId, n: 0, s: 0 }, session).request
    );
    const needLikedFetch = !uid && resolvedUid;
    if (needLikedFetch) {
        round2Reqs.push(accountRequest("/api/user/playlist", { uid: resolvedUid, offset: 0, limit: 10 }, session).request);
    }
    if (round2Reqs.length) {
        const r2 = hostHttpAll(round2Reqs);
        playlists = playlists.map((card, i) => applyPlaylistDetail(card, safeJson(r2[i])));
        if (needLikedFetch) {
            likedCard = buildLikedCard(safeJson(r2[playlists.length]), resolvedUid);
        }
    }

    return homeFeedResult(playlists, {
        dailyArtwork,
        dailyCount,
        likedCard,
        historyArtwork,
        historyCount
    }, session);
}

function fastRoomPlaylists(session) {
    let uid = cachedUserId(session);
    if (!uid) {
        const acctBody = json(globalThis.wrHost.http(accountRequest("/api/w/nuser/account/get", {}, session).request));
        uid = trackId(acctBody.profile?.userId ?? acctBody.account?.id);
        cacheUserId(session, uid);
    }
    const cachedDaily = cachedDailyInfo(session);
    const reqs = [accountRequest("/api/user/playlist", { uid, offset: 0, limit: 30 }, session).request];
    if (!cachedDaily?.artwork) {
        reqs.push(accountRequest("/api/v3/discovery/recommend/songs", {}, session).request);
    }
    const replies = hostHttpAll(reqs);
    const plBody = json(replies[0]);
    if (plBody.code !== 200) throw new Error("Playlists unavailable");
    let dailyArtwork = cachedDaily?.artwork || null;
    let dailyCount = cachedDaily?.count || 0;
    if (replies[1]) {
        const dailyBody = safeJson(replies[1]);
        const dailyRows = dailyBody?.code === 200 ? (dailyBody.data?.dailySongs ?? dailyBody.recommend ?? []) : [];
        dailyCount = dailyRows.length;
        for (const row of dailyRows) {
            const art = artworkOf(row);
            if (art) { dailyArtwork = art; break; }
        }
        cacheDailyInfo(session, dailyArtwork, dailyCount);
    }
    const rows = (plBody.playlist ?? []).slice(0, 20);
    const items = [
        {
            id: "daily",
            kind: "daily",
            title: "每日推荐",
            subtitle: "根据你的音乐口味每日更新",
            trackCount: dailyCount,
            ...(dailyArtwork ? { artwork: dailyArtwork } : {})
        },
        ...rows.map(row => {
            const count = Math.max(0, Math.trunc(Number(row.trackCount) || 0));
            const artwork = artworkUrl(row.coverImgUrl ?? row.picUrl, 256);
            return {
                id: trackId(row.id),
                kind: "playlist",
                playlistId: trackId(row.id),
                title: String(row.name || "歌单").slice(0, 80),
                subtitle: `${count} 首`,
                trackCount: count,
                ...(artwork ? { artwork } : {})
            };
        })
    ];
    return { type: "playlists", items };
}

function dispatchOperation({ operation, params, session, response, continuation }) {
    if (operation.startsWith("room.")) return roomStep(operation, params, session, response, continuation);
    switch (operation) {
        case "ui.open":
            return home(session);
        case "account.get": {
            if (!session) return { type: "account", signedIn: false, name: "未登录", subtitle: "点击下方按钮扫码登录" };
            if (!response) return accountRequest("/api/w/nuser/account/get", {}, session, { step: "accountGet" });
            const body = safeJson(response);
            const profile = body?.profile ?? body?.data?.profile ?? {};
            const acct = body?.account ?? body?.data?.account ?? {};
            const uid = profile.userId ?? acct.id;
            if (body?.code !== 200 || !uid) {
                return { type: "account", signedIn: false, name: "登录已过期", subtitle: "请重新扫码登录" };
            }
            cacheUserId(session, uid);
            const name = String(profile.nickname || acct.userName || "网易云用户").slice(0, 80);
            const signature = String(profile.signature || "").trim();
            return {
                type: "account",
                signedIn: true,
                name,
                subtitle: (signature || ("UID " + uid)).slice(0, 120),
                avatar: artworkUrl(profile.avatarUrl, 256)
            };
        }
        case "feed.home": {
            if (!response) {
                return session
                    ? accountRequest("/api/v1/discovery/recommend/resource", {}, session, { step: "homePlaylists" })
                    : eapi("/api/personalized/playlist", { limit: 6, total: true, n: 1000 },
                        { device: newDevice(), cookies: {} }, { step: "homePlaylists" });
            }
            if (continuation?.step === "homePlaylists") {
                const body = safeJson(response);
                const rows = body?.code === 200 ? (body.recommend ?? body.result ?? []) : [];
                const playlists = [];
                for (const row of rows.slice(0, 6)) {
                    try {
                        playlists.push(playlistCardOf(row));
                    } catch (_) {
                    }
                }
                if (session) {
                    return accountRequest("/api/v3/discovery/recommend/songs", {}, session, {
                        step: "homeDaily",
                        playlists
                    });
                }
                return homeFeedResult(playlists, undefined, session);
            }
            if (continuation?.step === "homeDaily") {
                const body = safeJson(response);
                const rows = body?.code === 200 ? (body.data?.dailySongs ?? body.recommend ?? []) : [];
                let dailyArtwork;
                for (const row of rows) {
                    const art = artworkOf(row);
                    if (art) {
                        dailyArtwork = art;
                        break;
                    }
                }
                const playlists = continuation.playlists ?? [];
                const radarIndex = playlists.findIndex(pl =>
                    pl.playlistId === "3136952023" ||
                    pl.title === "私人雷达" ||
                    String(pl.subtitle || "").includes("私人雷达")
                );
                if (session && radarIndex >= 0) {
                    return eapiCall("/api/v6/playlist/detail", {
                        id: playlists[radarIndex].playlistId,
                        n: 0,
                        s: 0
                    }, session, {
                        step: "homeRadar",
                        playlists,
                        dailyArtwork,
                        radarIndex
                    });
                }
                return homeFeedResult(playlists, dailyArtwork, session);
            }
            if (continuation?.step === "homeRadar") {
                const body = safeJson(response);
                const pl = body?.code === 200 ? body.playlist : null;
                const playlists = (continuation.playlists ?? []).slice();
                const idx = continuation.radarIndex;
                if (pl && Number.isInteger(idx) && idx >= 0 && idx < playlists.length) {
                    const current = playlists[idx];
                    const updated = { ...current };
                    const name = String(pl.name || "").trim().slice(0, 80);
                    if (name) updated.title = name;
                    const art = artworkUrl(pl.coverImgUrl ?? pl.picUrl);
                    if (art) updated.artwork = art;
                    const sub = String(pl.creator?.nickname || current.subtitle || "").trim().slice(0, 120);
                    if (sub) updated.subtitle = sub;
                    const count = Math.trunc(Number(pl.trackCount ?? pl.trackIds?.length));
                    if (Number.isInteger(count) && count > 0) updated.trackCount = count;
                    playlists[idx] = updated;
                }
                return homeFeedResult(playlists, continuation.dailyArtwork, session);
            }
            throw new Error("Invalid home feed continuation");
        }
        case "feed.dailyTracks": {
            if (!session) throw new Error("Sign-in required");
            if (!response) return accountRequest("/api/v3/discovery/recommend/songs", {}, session, { step: "dailySongs" });
            const body = json(response);
            if (body.code !== 200) throw new Error("Daily tracks unavailable");
            const rows = (body.data?.dailySongs ?? body.recommend ?? []).slice(0, 100);
            const tracks = [];
            for (const row of rows) {
                try {
                    tracks.push(trackOf(row));
                } catch (_) {
                }
            }
            cacheDailyInfo(session, tracks[0]?.artwork, tracks.length);
            return {
                type: "playlist",
                id: "daily",
                title: "每日推荐",
                subtitle: "根据你的音乐口味每日更新",
                artwork: tracks[0]?.artwork,
                saved: false,
                canSave: false,
                canComment: false,
                tracks
            };
        }
        case "playlist.get": {
            const rawPid = String(params.playlistId ?? params.id ?? "").trim();
            const offset = Math.max(0, Math.trunc(Number(params.offset ?? 0) || 0));
            const pageLimit = 100;
            if (rawPid === "history") {
                if (!session) throw new Error("Sign-in required");
                if (!response) return accountRequest("/api/play-record/song/list", { limit: 100 }, session, { step: "recentSongs" });
                const body = json(response);
                if (body.code !== 200) throw new Error("Recent songs unavailable");
                const rows = body.data?.list ?? body.list ?? [];
                const allRemoteTracks = [];
                for (const row of rows) {
                    try {
                        allRemoteTracks.push(trackOf(row?.data ?? row?.song ?? row));
                    } catch (_) {
                    }
                }
                const localRecent = cachedRecentTracks(session);
                const mergedAll = mergeRecentWithHistory(localRecent, allRemoteTracks);
                const tracks = mergedAll.slice(offset, offset + pageLimit);
                const firstArtwork = mergedAll[0]?.artwork ?? (rows[0] ? artworkOf(rows[0]?.data ?? rows[0]?.song ?? rows[0]) : undefined);
                const remoteIds = new Set(allRemoteTracks.map(t => t.id));
                const extraLocalCount = localRecent.filter(t => t?.id && !remoteIds.has(t.id)).length;
                const totalCount = Math.max(mergedAll.length, Math.trunc(Number(body.data?.total) || 0) + extraLocalCount);
                return {
                    type: "playlist",
                    id: "history",
                    title: "历史记录",
                    subtitle: "最近播放",
                    artwork: firstArtwork,
                    trackCount: totalCount,
                    saved: false,
                    canSave: false,
                    canComment: false,
                    tracks,
                    hasMore: offset + tracks.length < mergedAll.length
                };
            }
            const pid = trackId(rawPid);
            if (!response) {
                return eapiCall("/api/v6/playlist/detail", { id: pid, n: offset === 0 ? pageLimit : 1, s: 0 }, session, {
                    step: "playlistDetail",
                    pid,
                    offset
                });
            }
            if (continuation?.step === "playlistTracks") {
                const body = json(response);
                if (body.code !== 200) throw new Error("Playlist tracks unavailable");
                const byId = new Map((body.songs ?? []).map(song => [String(song.id), song]));
                const tracks = continuation.ids
                    .map(id => byId.get(id))
                    .filter(Boolean)
                    .map(trackOf);
                return {
                    type: "playlist",
                    id: continuation.meta.id,
                    resourceId: continuation.meta.id,
                    resourceKind: "playlist",
                    title: continuation.meta.title,
                    ...(continuation.meta.subtitle ? { subtitle: continuation.meta.subtitle } : {}),
                    artwork: continuation.meta.artwork ?? tracks[0]?.artwork,
                    ...(continuation.meta.trackCount > 0 ? { trackCount: continuation.meta.trackCount } : {}),
                    saved: Boolean(continuation.meta.saved),
                    canSave: Boolean(continuation.meta.canSave),
                    canComment: true,
                    commentCount: Math.max(0, Number(continuation.meta.commentCount) || 0),
                    tracks,
                    hasMore: Boolean(continuation.hasMore)
                };
            }
            const body = json(response);
            const pl = body.playlist;
            if (body.code !== 200 || !pl) throw new Error("Playlist unavailable");
            const title = String(pl.name || "歌单").slice(0, 80);
            const subtitle = String(pl.creator?.nickname || pl.description || "").trim().slice(0, 120) || undefined;
            const artwork = artworkUrl(pl.coverImgUrl ?? pl.picUrl);
            const uid = session ? cachedUserId(session) : null;
            const creatorId = pl.creator?.userId ? String(pl.creator.userId) : (pl.userId ? String(pl.userId) : null);
            const isOwn = Boolean((uid && creatorId === uid) || Number(pl.specialType) === 5);
            const cachedSaved = session ? cachedCollectionSave(session, "playlist", pid) : null;
            const saved = typeof cachedSaved === "boolean" ? cachedSaved : Boolean(pl.subscribed);
            const canSave = Boolean(session) && !isOwn;
            const commentCount = Math.max(0, Math.trunc(Number(pl.commentCount) || 0));
            const allIds = (pl.trackIds ?? []).map(entry => {
                try {
                    return trackId(entry?.id ?? entry);
                } catch (_) {
                    return null;
                }
            }).filter(Boolean);
            const totalCount = Math.max(allIds.length, Math.trunc(Number(pl.trackCount) || 0));
            const directTracks = offset === 0 ? (pl.tracks ?? []).slice(0, pageLimit).map(trackOf) : [];
            const needMoreDirect = offset === 0 && directTracks.length > 0 && directTracks.length < Math.min(pageLimit, allIds.length);
            if (offset === 0 && !needMoreDirect && (directTracks.length > 0 || allIds.length === 0)) {
                return {
                    type: "playlist",
                    id: pid,
                    resourceId: pid,
                    resourceKind: "playlist",
                    title,
                    ...(subtitle ? { subtitle } : {}),
                    artwork: artwork ?? directTracks[0]?.artwork,
                    ...(totalCount > 0 ? { trackCount: totalCount } : {}),
                    saved,
                    canSave,
                    canComment: true,
                    commentCount,
                    tracks: directTracks,
                    hasMore: allIds.length > directTracks.length
                };
            }
            const ids = allIds.slice(offset, offset + pageLimit);
            if (!ids.length) {
                return {
                    type: "playlist",
                    id: pid,
                    resourceId: pid,
                    resourceKind: "playlist",
                    title,
                    ...(subtitle ? { subtitle } : {}),
                    artwork,
                    ...(totalCount > 0 ? { trackCount: totalCount } : {}),
                    saved,
                    canSave,
                    canComment: true,
                    commentCount,
                    tracks: [],
                    hasMore: false
                };
            }
            return eapiCall("/api/v3/song/detail", { c: JSON.stringify(ids.map(id => ({ id: Number(id) }))) }, session, {
                step: "playlistTracks",
                ids,
                hasMore: offset + ids.length < allIds.length,
                meta: { id: pid, title, subtitle, artwork, trackCount: totalCount, saved, canSave, commentCount }
            });
        }
        case "account.login": {
            if (!response) {
                const device = newDevice();
                return eapi("/api/login/qrcode/unikey", { type: 3 }, { device, cookies: {} }, { device });
            }
            const body = json(response);
            if (Number(body.code) !== 200) throw new Error("QR challenge unavailable");
            const context = scanContext(continuation.device, responseCookies(response, body));
            return scan(keyOf(body.unikey ?? body.data?.unikey), "用网易云音乐扫码", context);
        }
        case "account.poll": {
            const key = keyOf(params.key);
            const context = scanContext(params.device, params.cookies);
            if (!response) return eapi("/api/login/qrcode/client/login", { key, type: 3 }, context);
            const body = json(response);
            const cookies = responseCookies(response, body, context.cookies);
            const next = scanContext(context.device, cookies);
            switch (Number(body.code)) {
                case 800: return account("二维码已过期", action("重新生成", "account.login"));
                case 801: return scan(key, "用网易云音乐扫码", next);
                case 802: return scan(key, "在手机上确认登录", next);
                case 803: {
                    const token = cookies.MUSIC_U;
                    if (!token) return account("登录未完成，请重试", action("重新登录", "account.login"));
                    const value = JSON.stringify({ device: context.device, cookies });
                    return { type: "session", value, page: home(value) };
                }
                default: {
                    const code = Number(body.code);
                    const message = Number.isInteger(code) && code > 0 && code < 100000000
                        ? "网易云登录失败（" + code + "）" : "暂时无法登录，请重试";
                    return account(message, action("重新登录", "account.login"));
                }
            }
        }
        case "account.logout":
            return { type: "session", value: null, page: home(null) };
        case "catalog.search": {
            const query = String(params.query ?? "").trim().slice(0, 80);
            const hasScope = params.scope != null;
            const hostSearch = params.limit != null || params.format === "search" || hasScope;
            if (!query) {
                return hostSearch
                    ? { type: "search", items: [], tracks: [], hasMore: false }
                    : page("results", "搜索", [{ type: "text", text: "请输入歌曲或歌手名。" }]);
            }
            const offset = Number(params.offset ?? 0);
            if (!Number.isInteger(offset) || offset < 0 || offset > 990) throw new Error("Invalid page");
            const scope = searchScopeOf(params);
            const limit = hostSearch
                ? Math.min(50, Math.max(1, Math.trunc(Number(params.limit) || pageSize)))
                : pageSize;
            if (hostSearch && globalThis.wrHost?.http) {
                return fastHostSearch(query, scope, offset, limit, session);
            }
            const searchType = { songs: 1, tracks: 1, albums: 10, artists: 100, playlists: 1000 }[scope] ?? 1;
            if (!response) return post("/api/search/get", { s: query, type: searchType, limit, offset }, session);
            const body = json(response);
            if (continuation?.step === "searchDetails") {
                if (body.code !== 200) throw new Error("Song details unavailable");
                const byId = new Map((body.songs ?? []).map(song => [String(song.id), song]));
                const ids = continuation.ids ?? [];
                const names = continuation.names ?? [];
                const songs = ids.map((id, i) => byId.get(id) ?? { id, name: names[i] ?? "未知曲目", artists: [] });
                const merged = { code: 200, result: { songs, songCount: continuation.songCount } };
                if (hostSearch) {
                    const { tracks, more } = searchTracksAndMore(merged, offset, limit);
                    const items = rankSearchItems(tracks.map((t, rank) => ({ item: trackSearchItemOf(t), rank })), query);
                    return { type: "search", items, tracks: items.map(i => i.track), hasMore: more };
                }
                return searchPage(merged, query, offset);
            }
            if (body.code !== 200) throw new Error("Search failed");
            if (hostSearch && searchType !== 1) {
                if (searchType === 100) {
                    const raw = (body.result?.artists ?? []).slice(0, limit);
                    const items = rankSearchItems(raw.map((a, rank) => {
                        try { return { item: artistSearchItemOf(a), rank }; } catch (_) { return null; }
                    }).filter(Boolean), query);
                    const total = Number(body.result?.artistCount);
                    return { type: "search", items, tracks: [], hasMore: raw.length === limit && (!Number.isFinite(total) || offset + limit < total) };
                }
                if (searchType === 10) {
                    const raw = (body.result?.albums ?? []).slice(0, limit);
                    const items = rankSearchItems(raw.map((a, rank) => {
                        try { return { item: albumSearchItemOf(a), rank }; } catch (_) { return null; }
                    }).filter(Boolean), query);
                    const total = Number(body.result?.albumCount);
                    return { type: "search", items, tracks: [], hasMore: raw.length === limit && (!Number.isFinite(total) || offset + limit < total) };
                }
                if (searchType === 1000) {
                    const raw = (body.result?.playlists ?? []).slice(0, limit);
                    const items = rankSearchItems(raw.map((p, rank) => {
                        try { return { item: playlistSearchItemOf(p), rank }; } catch (_) { return null; }
                    }).filter(Boolean), query);
                    const total = Number(body.result?.playlistCount);
                    return { type: "search", items, tracks: [], hasMore: raw.length === limit && (!Number.isFinite(total) || offset + limit < total) };
                }
            }
            const songs = (body.result?.songs ?? []).slice(0, limit);
            if (!songs.length) {
                return hostSearch
                    ? { type: "search", items: [], tracks: [], hasMore: false }
                    : searchPage(body, query, offset);
            }
            const ids = songs.map(song => trackId(song.id));
            return eapiCall("/api/v3/song/detail", {
                c: JSON.stringify(ids.map(id => ({ id: Number(id) })))
            }, session, {
                step: "searchDetails",
                songCount: body.result.songCount,
                ids,
                names: songs.map(song => String(song.name || "").slice(0, 40))
            });
        }
        case "catalog.album": {
            const aid = trackId(params.albumId ?? params.id);
            let body;
            let dynamic = null;
            if (!response && globalThis.wrHost?.http) {
                const [albumRes, dynamicRes] = hostHttpAll([
                    eapiCall("/api/v1/album/" + aid, {}, session).request,
                    eapiCall("/api/album/detail/dynamic", { id: aid }, session).request
                ]).map(safeJson);
                body = albumRes;
                dynamic = dynamicRes?.code === 200 ? dynamicRes : null;
            } else {
                if (!response) return eapiCall("/api/v1/album/" + aid, {}, session, { step: "albumDetail", aid });
                body = json(response);
            }
            const album = body?.album;
            if (!body || body.code !== 200 || !album) throw new Error("Album unavailable");
            const tracks = [];
            for (const song of (body.songs ?? [])) {
                try { tracks.push(trackOf(song)); } catch (_) {}
            }
            const artists = (album.artists ?? (album.artist ? [album.artist] : []))
                .map(a => a?.name)
                .filter(Boolean)
                .join(" / ");
            const artwork = artworkUrl(album.picUrl ?? album.blurPicUrl);
            const year = Number(album.publishTime) > 0
                ? String(new Date(Number(album.publishTime)).getUTCFullYear()) : "";
            const subtitle = [artists, year].filter(Boolean).join(" · ").slice(0, 160);
            const cachedAlbumSaved = session ? cachedCollectionSave(session, "album", aid) : null;
            const saved = typeof cachedAlbumSaved === "boolean"
                ? cachedAlbumSaved
                : Boolean(dynamic?.isSub ?? dynamic?.subscribed ?? album.info?.liked);
            const commentCount = Math.max(
                0,
                Math.trunc(Number(dynamic?.commentCount ?? album.info?.commentCount) || 0)
            );
            return {
                type: "playlist",
                id: "album-" + aid,
                resourceId: aid,
                resourceKind: "album",
                title: String(album.name || "未知专辑").slice(0, 80),
                ...(subtitle ? { subtitle } : {}),
                ...(artwork ? { artwork } : {}),
                trackCount: tracks.length,
                saved,
                canSave: Boolean(session),
                canComment: true,
                commentCount,
                tracks,
                hasMore: false
            };
        }
        case "catalog.collectionSave": {
            if (!session) throw new Error("Sign-in required");
            const kindRaw = String(params.kind ?? params.type ?? "playlist").trim().toLowerCase();
            const kind = kindRaw === "album" ? "album" : "playlist";
            const rawId = String(params.id ?? params.playlistId ?? params.albumId ?? "").trim().replace(/^album-/, "");
            const targetId = trackId(rawId);
            const saved = params.saved !== false;
            const isAcceptedSaveCode = code => {
                const n = Number(code);
                return (n >= 200 && n < 300) || (saved && n === 501);
            };
            if (!response && globalThis.wrHost?.http && kind === "playlist") {
                const weapiRes = safeJson(globalThis.wrHost.http(
                    weapiAccountRequest(
                        saved ? "/api/playlist/subscribe" : "/api/playlist/unsubscribe",
                        { id: targetId },
                        session
                    ).request
                ));
                if (weapiRes && isAcceptedSaveCode(weapiRes.code)) {
                    cacheCollectionSave(session, kind, targetId, saved);
                    return { type: "collectionSave", kind, id: targetId, saved };
                }
                const eapiRes = safeJson(globalThis.wrHost.http(
                    accountRequest(
                        saved ? "/api/playlist/subscribe" : "/api/playlist/unsubscribe",
                        { id: Number(targetId), checkToken: legacyCheckToken },
                        session,
                        {},
                        { "X-antiCheatToken": legacyCheckToken }
                    ).request
                ));
                if (eapiRes && isAcceptedSaveCode(eapiRes.code)) {
                    cacheCollectionSave(session, kind, targetId, saved);
                    return { type: "collectionSave", kind, id: targetId, saved };
                }
                const errCode = weapiRes?.code ?? eapiRes?.code ?? "unknown";
                throw new Error("Playlist save failed (" + errCode + ")");
            }
            if (!response) {
                if (kind === "album") {
                    return weapiAccountRequest(
                        saved ? "/api/album/sub" : "/api/album/unsub",
                        { id: targetId },
                        session,
                        { step: "collectionSave", kind, id: targetId, saved }
                    );
                }
                return weapiAccountRequest(
                    saved ? "/api/playlist/subscribe" : "/api/playlist/unsubscribe",
                    { id: targetId },
                    session,
                    { step: "collectionSave", kind, id: targetId, saved }
                );
            }
            const body = json(response);
            if (!isAcceptedSaveCode(body.code)) throw new Error("Collection save failed (" + body.code + ")");
            cacheCollectionSave(session, kind, targetId, saved);
            return { type: "collectionSave", kind, id: targetId, saved };
        }
        case "catalog.artist": {
            const aid = trackId(params.artistId ?? params.id);
            const tab = String(params.tab ?? "overview").toLowerCase();
            const offset = Math.max(0, Math.trunc(Number(params.offset ?? 0) || 0));
            const albumLimit = 20;
            if (tab === "albums") {
                if (!response) {
                    return eapiCall("/api/artist/albums/" + aid, { limit: albumLimit, offset, total: true },
                        session, { step: "artistAlbums" });
                }
                const body = json(response);
                if (body.code !== 200) throw new Error("Artist albums unavailable");
                const albums = [];
                for (const row of (body.hotAlbums ?? [])) {
                    try { albums.push(albumSearchItemOf(row)); } catch (_) {}
                }
                return { type: "artistAlbums", albums, hasMore: Boolean(body.more) };
            }
            if (!response && globalThis.wrHost?.http) {
                const [artistRes, albumsRes, followRes, descRes] = hostHttpAll([
                    eapiCall("/api/v1/artist/" + aid, {}, session).request,
                    eapiCall("/api/artist/albums/" + aid, { limit: albumLimit, offset: 0, total: true }, session).request,
                    eapiCall("/api/artist/follow/count/get", { id: aid }, session).request,
                    eapiCall("/api/artist/desc", { id: aid }, session).request
                ]).map(safeJson);
                if (!artistRes || artistRes.code !== 200 || !artistRes.artist) throw new Error("Artist unavailable");
                return buildArtistDetail(aid, artistRes, albumsRes, followRes, descRes, session);
            }
            if (!response) return eapiCall("/api/v1/artist/" + aid, {}, session, { step: "artistHead", aid });
            const body = json(response);
            if (body.code !== 200 || !body.artist) throw new Error("Artist unavailable");
            return buildArtistDetail(aid, body, null, null, null, session);
        }
        case "catalog.artistFollow": {
            if (!session) throw new Error("Sign-in required");
            const aid = trackId(params.artistId ?? params.id);
            const follow = params.follow !== false;
            if (!response) {
                return weapiAccountRequest(follow ? "/api/artist/sub" : "/api/artist/unsub", {
                    artistId: aid,
                    artistIds: JSON.stringify([aid])
                }, session, { step: "artistFollow", aid, follow });
            }
            const body = json(response);
            if (Number(body.code) < 200 || Number(body.code) >= 300) throw new Error("Artist follow failed");
            cacheArtistFollow(session, aid, follow);
            return { type: "artistFollow", id: aid, followed: follow };
        }
        case "catalog.comments": {
            const { kind, id, threadId } = commentResourceOf(params);
            const parentCommentId = params.parentCommentId ? String(params.parentCommentId).trim() : "";
            if (parentCommentId && !/^[1-9][0-9]{0,18}$/.test(parentCommentId)) throw new Error("Invalid comment ID");
            const offset = Math.max(0, Math.trunc(Number(params.offset ?? 0) || 0));
            const limit = Math.min(30, Math.max(1, Math.trunc(Number(params.limit ?? 20) || 20)));
            const beforeTime = Math.max(0, Math.trunc(Number(params.beforeTime ?? 0) || 0));
            if (parentCommentId) {
                if (!response) {
                    return eapiCall("/api/resource/comment/floor/get", {
                        parentCommentId,
                        threadId,
                        limit,
                        time: beforeTime > 0 ? beforeTime : -1
                    }, session, { step: "commentFloor", kind, id, threadId, parentCommentId, limit });
                }
                const body = json(response);
                if (body.code !== 200) throw new Error("Comment replies unavailable");
                const data = body.data ?? {};
                const comments = (data.comments ?? []).map(commentItemOf).filter(Boolean);
                const total = Math.max(comments.length, Math.trunc(Number(data.totalCount) || 0));
                const hasMore = Boolean(data.hasMore);
                return {
                    type: "comments",
                    trackId: id,
                    targetType: kind,
                    total,
                    hot: [],
                    comments,
                    hasMore,
                    canComment: Boolean(session)
                };
            }
            if (!response) {
                return eapiCall("/api/v1/resource/comments/" + threadId, {
                    rid: threadId,
                    limit,
                    offset,
                    beforeTime
                }, session, { step: "comments", kind, id, threadId, offset, limit });
            }
            const body = json(response);
            if (body.code !== 200) throw new Error("Comments unavailable");
            const hot = offset === 0
                ? (body.hotComments ?? []).map(commentItemOf).filter(Boolean)
                : [];
            const comments = (body.comments ?? []).map(commentItemOf).filter(Boolean);
            const total = Math.max(comments.length, Math.trunc(Number(body.total) || 0));
            const hasMore = Boolean(body.more) || (comments.length > 0 && offset + comments.length < total);
            return {
                type: "comments",
                trackId: id,
                targetType: kind,
                total,
                hot,
                comments,
                hasMore,
                canComment: Boolean(session)
            };
        }
        case "catalog.commentSend": {
            if (!session) throw new Error("Sign-in required");
            const { kind, id, threadId } = commentResourceOf(params);
            const content = String(params.content ?? "").trim().slice(0, 500);
            if (!content) throw new Error("Comment content required");
            const commentId = params.commentId ? String(params.commentId).trim() : "";
            if (commentId && !/^[1-9][0-9]{0,18}$/.test(commentId)) throw new Error("Invalid comment ID");
            if (!response) {
                return commentId
                    ? accountRequest("/api/resource/comments/reply", {
                        threadId,
                        commentId,
                        content
                    }, session, { step: "commentSend", kind, id, threadId, content, commentId })
                    : accountRequest("/api/resource/comments/add", {
                        threadId,
                        content
                    }, session, { step: "commentSend", kind, id, threadId, content });
            }
            const body = json(response);
            if (body.code !== 200) throw new Error("Failed to send comment");
            const comment = (body.comment ? commentItemOf(body.comment) : null) ?? {
                id: String(Date.now()),
                content,
                timeText: "刚刚",
                timeMs: Date.now(),
                likeCount: 0,
                liked: false,
                user: { name: "我", vip: false }
            };
            return { type: "commentSent", comment };
        }
        case "catalog.commentLike": {
            if (!session) throw new Error("Sign-in required");
            const { kind, id, threadId } = commentResourceOf(params);
            const cid = String(params.commentId ?? "").trim();
            if (!/^[1-9][0-9]{0,18}$/.test(cid)) throw new Error("Invalid comment ID");
            const like = params.like !== false;
            if (!response) {
                return accountRequest(like ? "/api/v1/comment/like" : "/api/v1/comment/unlike", {
                    threadId,
                    commentId: cid
                }, session, { step: "commentLike", kind, id, cid, like });
            }
            const body = json(response);
            if (body.code !== 200) throw new Error("Comment like failed");
            return { type: "commentLiked", id: cid, liked: like };
        }
        case "catalog.play":
            return { type: "play", tracks: params.tracks, index: params.index };
        case "catalog.trackLiked": {
            const id = trackId(params.trackId ?? params.id ?? params.track?.id);
            const shareUrl = trackShareUrl(id);
            const shareText = trackShareCopy(
                id,
                params.title ?? params.track?.title,
                params.artist ?? params.track?.artist
            );
            if (!session) {
                return { type: "trackLiked", id, liked: false, canLike: false, shareUrl, shareText };
            }
            const cached = cachedLikedTrack(session, id);
            if (!response) {
                return accountRequest("/api/song/like/check", {
                    trackIds: JSON.stringify([Number(id)])
                }, session, { step: "trackLiked", id });
            }
            const body = safeJson(response);
            if (!body || body.code !== 200 || !Array.isArray(body.ids)) {
                if (body?.code === 301) {
                    return { type: "trackLiked", id, liked: false, canLike: false, shareUrl, shareText };
                }
                throw new Error("Track like status unavailable");
            }
            const remoteLiked = body.ids.some(item => String(item) === id);
            const liked = typeof cached === "boolean" ? cached : remoteLiked;
            return { type: "trackLiked", id, liked, canLike: true, shareUrl, shareText };
        }
        case "catalog.trackLike": {
            if (!session) throw new Error("Sign-in required");
            const id = trackId(params.trackId ?? params.id);
            const liked = params.liked !== false && params.like !== false;
            if (!response) {
                return accountRequest("/api/radio/like", {
                    trackId: id,
                    like: liked,
                    alg: "itembased",
                    time: "3"
                }, session, { step: "trackLike", id, liked });
            }
            const body = json(response);
            if (body.code !== 200) throw new Error("Track like failed");
            cacheLikedTrack(session, id, liked);
            return { type: "trackLiked", id, liked, canLike: true };
        }
        case "catalog.trackShare": {
            const id = trackId(params.trackId ?? params.id ?? params.track?.id);
            const title = params.title ?? params.track?.title ?? "";
            const artist = params.artist ?? params.track?.artist ?? "";
            return {
                type: "trackShare",
                id,
                shareUrl: trackShareUrl(id),
                shareText: trackShareCopy(id, title, artist)
            };
        }
        case "catalog.trackDetail": {
            const id = trackId(params.trackId ?? params.id ?? params.track?.id);
            let body;
            let albumBody = null;
            if (!response && globalThis.wrHost?.http) {
                body = safeJson(globalThis.wrHost.http(
                    eapiCall("/api/v3/song/detail", { c: JSON.stringify([{ id: Number(id) }]) }, session).request
                ));
                const song0 = body?.code === 200
                    ? (body.songs ?? []).find(s => String(s.id) === id) ?? body.songs?.[0]
                    : null;
                const alId = song0?.al?.id ?? song0?.album?.id;
                if (alId && /^[1-9][0-9]{0,14}$/.test(String(alId))) {
                    albumBody = safeJson(globalThis.wrHost.http(
                        eapiCall("/api/v1/album/" + String(alId), {}, session).request
                    ));
                }
            } else {
                if (!response) {
                    return eapiCall("/api/v3/song/detail", { c: JSON.stringify([{ id: Number(id) }]) }, session, {
                        step: "trackDetail",
                        id
                    });
                }
                body = json(response);
            }
            if (!body || body.code !== 200) throw new Error("Track detail unavailable");
            const song = (body.songs ?? []).find(s => String(s.id) === id) ?? body.songs?.[0];
            if (!song) throw new Error("Track not found");
            const artists = (song.ar ?? song.artists ?? []).map(a => a?.name).filter(Boolean).join(" / ").slice(0, 160);
            const albumObj = albumBody?.code === 200 && albumBody.album ? albumBody.album : (song.al ?? song.album ?? {});
            const albumName = String(albumObj?.name ?? song.al?.name ?? song.album?.name ?? "").trim().slice(0, 120);
            const albumArtists = (albumObj?.artists ?? (albumObj?.artist ? [albumObj.artist] : []))
                .map(a => a?.name).filter(Boolean).join(" / ").slice(0, 160);
            const trackNumber = Math.max(0, Math.trunc(Number(song.no) || 0));
            const discMatch = String(song.cd ?? "").trim().match(/^(\d+)/);
            const discNumber = discMatch ? Math.max(0, Math.trunc(Number(discMatch[1]) || 0)) : 0;
            const trackTotal = Math.max(0, Math.trunc(Number(albumObj?.size ?? albumBody?.songs?.length) || 0));
            const rawPub = Number(albumObj?.publishTime ?? song.publishTime ?? 0);
            let year = "";
            if (rawPub > 0) {
                const y = new Date(rawPub).getUTCFullYear();
                if (y >= 1900 && y <= 2100) year = String(y);
            }
            const artwork = artworkOf(song) ?? artworkUrl(albumObj?.picUrl ?? albumObj?.blurPicUrl);
            return {
                type: "trackDetail",
                id,
                title: String(song.name || "未知曲目").slice(0, 120),
                artist: artists,
                ...(albumName ? { album: albumName } : {}),
                ...(albumArtists ? { albumArtist: albumArtists } : {}),
                ...(artwork ? { artwork } : {}),
                ...(trackNumber > 0 ? { trackNumber } : {}),
                ...(trackTotal > 0 ? { trackTotal } : {}),
                ...(discNumber > 0 ? { discNumber } : {}),
                ...(year ? { year } : {})
            };
        }
        case "library.savedAlbums": {
            if (!session) throw new Error("Sign-in required");
            const offset = Math.max(0, Math.trunc(Number(params.offset ?? 0) || 0));
            const limit = Math.min(50, Math.max(1, Math.trunc(Number(params.limit ?? 30) || 30)));
            if (!response) {
                return weapiAccountRequest("/api/album/sublist", {
                    offset,
                    limit,
                    total: true
                }, session, { step: "savedAlbums", offset, limit });
            }
            const body = json(response);
            if (body.code !== 200) throw new Error("Saved albums unavailable");
            const albums = [];
            for (const row of (body.data ?? [])) {
                try { albums.push(albumSearchItemOf(row)); } catch (_) {}
            }
            const total = Math.max(albums.length, Math.trunc(Number(body.count) || 0));
            const hasMore = Boolean(body.hasMore) || (albums.length === limit && offset + albums.length < total);
            return {
                type: "savedAlbums",
                albums,
                total,
                hasMore
            };
        }
        case "catalog.track": {
            const track = params.tracks?.[params.index];
            if (!track) throw new Error("Track missing");
            return page("track", track.title, [
                ...(track.artist ? [{ type: "text", text: track.artist }] : []),
                ...(session ? [action("发起一起听", "room.create", params)] : []),
                { type: "offline.track", track }
            ], { edgeAction: action("播放", "catalog.play", params) });
        }
        case "player.menu": {
            const track = params.track;
            if (!track || trackId(track.id) !== trackId(params.trackId)) throw new Error("Track missing");
            const level = playbackQuality(params.options?.level);
            return page("playerMenu", "网易云音乐", [
                { type: "offline.track", track },
                {
                    ...action("音质：" + playbackQualities.find(([key]) => key === level)[1],
                        "player.quality", { trackId: track.id }),
                    icon: "quality:" + level
                }
            ]);
        }
        case "player.quality": {
            trackId(params.trackId);
            const current = playbackQuality(params.options?.level);
            return page("playbackQuality", "播放音质", [
                { type: "text", text: "选择后从原进度继续播放，可用音质取决于账号和曲目。" },
                ...playbackQualities.map(([level, label]) => ({
                    ...action(label, "player.configure", { level }),
                    ...(level === current ? { subtitle: "已选择" } : {})
                }))
            ]);
        }
        case "player.configure":
            return { type: "playback.options", options: { level: playbackQuality(params.level) } };
        case "media.resolve": {
            const id = trackId(params.trackId);
            if (!response) {
                const request = accountRequest("/api/song/enhance/player/url/v1", {
                    ids: "[" + id + "]", level: playbackQuality(params.options?.level), encodeType: "flac"
                }, session);
                // MeiloX uses this desktop UA for web QR sessions. An iPhone UA with
                // our PC EAPI envelope is rejected with -460, even when MUSIC_U is valid.
                request.request.headers["User-Agent"] = "Mozilla/5.0 (Windows NT 10.0; WOW64) AppleWebKit/537.36 (KHTML, like Gecko) Safari/537.36 Chrome/91.0.4472.164 NeteaseMusicDesktop/3.0.18.203152";
                return request;
            }
            const body = json(response);
            const item = body.data?.find(row => String(row.id) === id);
            if (body.code !== 200 || item?.code !== 200 || item.freeTrialInfo || !cdn.test(item.url ?? "")) {
                throw new Error("Track is unavailable for full playback");
            }
            return { type: "stream", url: item.url.replace(/^http:/, "https:") };
        }
        case "media.reportPlay": {
            const id = trackId(params.trackId ?? params.id);
            const title = String(params.title || "").trim().slice(0, 80);
            const artist = String(params.artist || "").trim().slice(0, 160);
            const artwork = artworkUrl(params.artwork);
            if (!response && session && title) {
                recordLocalRecentTrack(session, {
                    id,
                    title,
                    artist,
                    ...(artwork ? { artwork } : {})
                });
            }
            if (!session) return { type: "reported", synced: false };
            if (!response) {
                const durationSec = Math.max(
                    15,
                    Math.min(7200, Math.round((Number(params.durationMs) || Number(params.playedMs) || 60000) / 1000))
                );
                return accountRequest("/api/feedback/weblog", {
                    logs: JSON.stringify([{
                        action: "play",
                        json: {
                            download: 0,
                            end: "playend",
                            id: Number(id),
                            sourceId: "",
                            time: durationSec,
                            type: "song",
                            wifi: 1,
                            source: "list",
                            mainsite: 1,
                            content: ""
                        }
                    }])
                }, session, { step: "reportPlay", id });
            }
            const body = safeJson(response);
            return { type: "reported", id, synced: body?.code === 200 };
        }
        case "media.download": {
            if (!session) return { type: "unavailable" };
            const id = trackId(params.trackId);
            if (!response) return accountRequest("/api/song/enhance/download/url/v1", {
                id: Number(id), level: playbackQuality(params.options?.level), immerseType: "c51"
            }, session);
            const body = json(response);
            const item = body.data;
            if (body.code !== 200 || item?.code !== 200 || String(item.id) !== id ||
                item.freeTrialInfo || !cdn.test(item.url ?? "")) return { type: "unavailable" };
            return { type: "download", url: item.url.replace(/^http:/, "https:") };
        }
        case "lyrics.get":
            return response ? lyricsResult(json(response)) : lyricsRequest(trackId(params.trackId ?? params.id));
        case "lyrics.search":
        case "lyrics.match": {
            const isManualSearch = operation === "lyrics.search" || params.manual === true;
            const title = String(params.title ?? "").trim();
            const artist = cleanLyricsArtist(params.artist ?? "");
            const rawQuery = String(params.query ?? "").trim();
            const searchQuery = isManualSearch
                ? (rawQuery || [title, artist].filter(Boolean).join(" ")).trim()
                : [title, artist].filter(Boolean).join(" ").trim();
            if (isManualSearch) {
                if (!searchQuery) return { type: "lyrics.candidates", candidates: [] };
                if (!response) return post("/api/search/get", { s: searchQuery.slice(0, 80), type: 1, limit: 20, offset: 0 }, session);
                const body = json(response);
                if (body.code !== 200) return { type: "lyrics.candidates", candidates: [] };
                return buildLyricsCandidates(body.result?.songs ?? [], {
                    query: rawQuery,
                    title,
                    artist,
                    album: params.album,
                    durationMs: params.durationMs
                });
            }
            if (!title) return { type: "no_match" };
            if (!response) return post("/api/search/get", { s: searchQuery.slice(0, 80), type: 1, limit: 20, offset: 0 }, session);
            const body = json(response);
            if (continuation?.lyrics) return lyricsResult(body);
            if (body.code !== 200) return { type: "no_match" };
            const matchedSong = pickAutoMatchedSong(body.result?.songs ?? [], {
                title,
                artist,
                album: params.album,
                durationMs: params.durationMs
            });
            if (!matchedSong) return { type: "no_match" };
            return lyricsRequest(trackId(matchedSong.id));
        }
        default:
            throw new Error("Unsupported operation");
    }
}

globalThis.wearRipple = input => {
    if (globalThis.wrHost?.http && !input?.response && !input?.continuation) {
        if (input.operation === "feed.home") {
            return fastHomeFeed(input.session);
        }
        if (input.operation === "room.playlists") {
            if (!input.session) throw new Error("Sign-in required");
            return fastRoomPlaylists(input.session);
        }
        let current = input;
        for (let step = 0; step < 8; step++) {
            const out = dispatchOperation(current);
            if (!out || out.type !== "http") return out;
            const res = globalThis.wrHost.http(out.request);
            current = {
                operation: input.operation,
                params: input.params,
                session: input.session,
                response: res,
                continuation: out.continuation
            };
        }
        throw new Error("Plugin request limit reached");
    }
    return dispatchOperation(input);
};
