"use strict";

const origin = "https://music.163.com";
const cdn = /^https?:\/\/(?:m10|m701|m801)\.music\.126\.net\//;
const pageSize = 10;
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

function json(response) {
    if (response.status !== 200) throw new Error("Service request failed");
    return JSON.parse(response.body);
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

function artworkOf(song) {
    const value = song?.al?.picUrl ?? song?.album?.picUrl;
    if (typeof value !== "string") return undefined;
    const url = value.replace(/^http:/, "https:");
    return /^https:\/\/p[1-4]\.music\.126\.net\//.test(url)
        ? url.split("?", 1)[0] + "?param=512y512" : undefined;
}

function searchPage(body, query, offset) {
    if (body.code !== 200) throw new Error("Search failed");
    const tracks = (body.result?.songs ?? []).slice(0, pageSize).map(song => ({
        id: trackId(song.id),
        title: String(song.name || "未知曲目").slice(0, 80),
        artist: (song.artists ?? song.ar ?? []).map(artist => artist.name).filter(Boolean).join(" / ").slice(0, 160),
        artwork: artworkOf(song)
    }));
    const blocks = tracks.map(({ title, artist }, index) => ({
        ...action(title, "catalog.track", { tracks, index }),
        ...(artist ? { subtitle: artist } : {})
    }));
    if (!blocks.length) blocks.push({ type: "text", text: "没有找到歌曲" });
    if (offset > 0) blocks.push(action("上一页", "catalog.search", { query, offset: offset - pageSize }));
    const more = tracks.length === pageSize && offset < 990 && offset + pageSize < Number(body.result?.songCount);
    return page("results", query, blocks, more
        ? { edgeAction: action("下一页", "catalog.search", { query, offset: offset + pageSize }) }
        : {});
}

function lyricsRequest(id) {
    return post("/api/song/lyric", { id, lv: -1, tv: -1 }, null, { lyrics: true });
}

function lyricsResult(body) {
    const lrc = body.lrc?.lyric;
    if (body.code !== 200 || typeof lrc !== "string" || !lrc.trim()) return { type: "no_match" };
    const translated = body.tlyric?.lyric;
    return { type: "lyrics", lrc: typeof translated === "string" && translated.trim()
        ? lrc + "\n" + translated : lrc };
}

function matchKey(text) {
    return String(text).normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
}

const roomApi = "/api/listen/together";
const invitePrefix = "https://st.music.163.com/listen-together/share?";

function roomIdOf(value) {
    if (typeof value !== "string" || !/^[a-zA-Z0-9_+=:/.-]{1,150}$/.test(value)) throw new Error("Invalid room ID");
    return value;
}

function invitation(value) {
    const link = String(value ?? "").trim().replace("/listen-together/share/?", "/listen-together/share?");
    if (!link.startsWith(invitePrefix)) throw new Error("Use a direct NetEase invitation link");
    const query = Object.fromEntries(link.slice(invitePrefix.length).split("&").map(part => {
        const delimiter = part.indexOf("=");
        return [part.slice(0, delimiter), decodeURIComponent(part.slice(delimiter + 1))];
    }));
    return { roomId: roomIdOf(query.roomId), inviterId: trackId(query.inviterId) };
}

function roomDescription(info) {
    return {
        id: roomIdOf(info.roomId),
        members: (info.roomUsers ?? []).filter(user => user.userId)
            .slice(0, 16).map(user => String(user.nickname || "网易云用户").slice(0, 80)),
        creator: info.creatorId ? trackId(info.creatorId) : null
    };
}

function roomView(room, tracks = [], playback = null) {
    const result = { type: "room", id: room.id, title: "网易云一起听", members: room.members, tracks };
    if (playback) {
        result.playback = playback;
        if (room.creator) result.inviteUrl = invitePrefix + "roomId=" + encodeURIComponent(room.id) +
            "&inviterId=" + room.creator + "&songId=" + playback.trackId;
    }
    return result;
}

function roomMenu(session) {
    if (!session) return page("roomMenu", "一起听", [
        { type: "text", text: "登录后可以创建房间，或通过邀请链接加入。" },
        action("扫码登录", "account.login")
    ]);
    return page("roomMenu", "一起听", [
        { type: "text", text: "发起一起听时，先搜索并打开一首歌。" },
        action("继续已有房间", "room.resume"),
        { type: "field", id: "invite", label: "网易云邀请链接" }
    ], { edgeAction: action("加入", "room.join", {}, ["invite"]) });
}

function roomStatus(session) {
    return accountRequest(roomApi + "/status/get", {}, session, { step: "status" });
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
            (!status && ["PLAY", "NEXT", "PREV", "GOTO"].includes(String(command.commandType).toUpperCase())),
        revision: Math.max(0, Math.trunc(Number(command.serverSeq) || 0))
    };
}

function reportCommand(roomId, targetId, action, local, session, next) {
    if (!["play", "pause", "select"].includes(action)) throw new Error("Unknown room action");
    const commandInfo = {
        commandType: action === "select" ? "GOTO" : action.toUpperCase(),
        targetSongId: targetId,
        formerSongId: local?.trackId ? trackId(local.trackId) : "-1",
        progress: action === "select" || local?.trackId !== targetId ? 0 : position(local.positionMs),
        playStatus: action === "pause" ? "PAUSE" : "PLAY",
        clientSeq: Date.now()
    };
    return accountRequest(roomApi + "/play/command/report", { roomId, commandInfo: JSON.stringify(commandInfo) },
        session, next);
}

function roomStep(operation, params, session, response, state) {
    if (operation === "room.menu") return roomMenu(session);
    if (!session) throw new Error("Sign-in required");
    if (!response) switch (operation) {
        case "room.create":
            if (!Array.isArray(params.tracks) || !params.tracks[params.index]) throw new Error("Choose a track first");
            return accountRequest(roomApi + "/room/create", { refer: "songplay_more" }, session, { step: "create" });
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
        if (body.code === 301 && operation === "room.sync") return { type: "room.closed" };
        if (state.step === "heartbeat") return roomStatus(session);
        throw new Error("Room service rejected the request");
    }
    if (["seedQueue", "seedCommand", "command", "advance", "leave", "heartbeat"].includes(state.step) &&
        (body.data?.success === false || body.data?.result === false)) {
        throw new Error("Room service rejected the action");
    }
    switch (state.step) {
        case "create": {
            const room = roomDescription(body.data?.roomInfo);
            return accountRequest("/api/w/nuser/account/get", {}, session, { step: "seedAccount", room });
        }
        case "seedAccount": {
            const userId = trackId(body.profile?.userId ?? body.account?.id);
            const ids = [...new Set(params.tracks.map(track => trackId(track.id)))].slice(0, 10);
            const playlistParam = {
                commandType: "REPLACE", version: [{ userId, version: 1 }],
                anchorSongId: "", anchorPosition: -1, randomList: ids, displayList: ids
            };
            return accountRequest(roomApi + "/sync/list/command/report", {
                roomId: state.room.id, playlistParam: JSON.stringify(playlistParam)
            }, session, { step: "seedQueue", room: state.room });
        }
        case "seedQueue":
            return reportCommand(state.room.id, trackId(params.tracks[params.index].id), "select", null,
                session, { step: "seedCommand", room: state.room });
        case "seedCommand":
            return roomView(state.room);
        case "joinCheck":
            if (body.data?.joinable !== true) throw new Error("Room is not open");
            return accountRequest(roomApi + "/play/invitation/accept", { ...invitation(params.invite), refer: "inbox_invite" },
                session, { step: "join" });
        case "join":
            {
                const room = roomDescription(body.data?.roomInfo);
                if (room.id !== invitation(params.invite).roomId) throw new Error("Unexpected room");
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
                : { type: "room.closed" };
            const room = roomDescription(info);
            if (params.roomId && room.id !== params.roomId) return { type: "room.closed" };
            if (operation === "room.resume") return roomView(room);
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
            if (!ids.length) return roomView(state.room);
            const start = playback ? Math.max(0, ids.indexOf(playback.trackId) - 4) : 0;
            const visible = ids.slice(start, start + 10);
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
            const byId = new Map((body.songs ?? []).map(song => [String(song.id), song]));
            const tracks = state.ids.map(id => {
                const song = byId.get(id);
                return {
                    id, title: String(song?.name || "曲目 " + id).slice(0, 80),
                    artist: (song?.ar ?? []).map(artist => artist.name).filter(Boolean).join(" / ").slice(0, 160),
                    artwork: artworkOf(song)
                };
            });
            return roomView(state.room, tracks, state.playback);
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
    if (ids.every(id => byId.has(id))) return roomView(room, ids.map(id => byId.get(id)), playback);
    return accountRequest("/api/v3/song/detail", { c: JSON.stringify(ids.map(id => ({ id }))) }, session,
        { step: "details", room, ids, playback });
}

globalThis.wearRipple = ({ operation, params, session, response, continuation }) => {
    if (operation.startsWith("room.")) return roomStep(operation, params, session, response, continuation);
    switch (operation) {
        case "ui.open":
            return home(session);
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
            if (!query) return page("results", "搜索", [{ type: "text", text: "请输入歌曲或歌手名。" }]);
            const offset = Number(params.offset ?? 0);
            if (!Number.isInteger(offset) || offset < 0 || offset > 990) throw new Error("Invalid page");
            if (!response) return post("/api/search/get", { s: query, type: 1, limit: pageSize, offset }, session);
            const body = json(response);
            if (continuation?.step === "searchDetails") {
                if (body.code !== 200) throw new Error("Song details unavailable");
                const byId = new Map((body.songs ?? []).map(song => [String(song.id), song]));
                const songs = continuation.songs.map(song => byId.get(String(song.id)) ?? song);
                return searchPage({ code: 200, result: { songs, songCount: continuation.songCount } }, query, offset);
            }
            if (body.code !== 200) throw new Error("Search failed");
            const songs = (body.result?.songs ?? []).slice(0, pageSize);
            if (!songs.length) return searchPage(body, query, offset);
            return accountRequest("/api/v3/song/detail", {
                c: JSON.stringify(songs.map(song => ({ id: Number(trackId(song.id)) })))
            }, session, { step: "searchDetails", songCount: body.result.songCount,
                songs: songs.map(song => ({ id: song.id, name: song.name, artists: song.artists })) });
        }
        case "catalog.play":
            return { type: "play", tracks: params.tracks, index: params.index };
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
                ...(!params.cached ? [{
                    ...action("音质：" + playbackQualities.find(([key]) => key === level)[1],
                        "player.quality", { trackId: track.id }),
                    icon: "quality"
                }] : [])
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
            return response ? lyricsResult(json(response)) : lyricsRequest(trackId(params.trackId));
        case "lyrics.match": {
            const title = String(params.title ?? "").trim();
            const artist = String(params.artist ?? "").trim();
            if (!title || !artist) return { type: "no_match" };
            if (!response) return post("/api/search/get", { s: title + " " + artist, type: 1, limit: 10, offset: 0 });
            const body = json(response);
            if (continuation?.lyrics) return lyricsResult(body);
            const matches = (body.result?.songs ?? []).filter(song =>
                matchKey(song.name) === matchKey(title) &&
                matchKey((song.artists ?? []).map(item => item.name).join(" / ")) === matchKey(artist));
            if (body.code !== 200 || matches.length !== 1) return { type: "no_match" };
            return lyricsRequest(trackId(matches[0].id));
        }
        default:
            throw new Error("Unsupported operation");
    }
};
