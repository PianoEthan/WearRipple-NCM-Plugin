"use strict";

const origin = "https://music.163.com";
const cdn = /^https?:\/\/(?:m10|m701|m801)\.music\.126\.net\//;
const pageSize = 10;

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
        session
            ? action("退出登录", "account.logout")
            : action("扫码登录", "account.login")
    ], { edgeAction: action("搜索", "catalog.search", {}, ["query"]) });
}

function account(message, ...buttons) {
    return page("account", "网易云账号", [{ type: "text", text: message }, ...buttons]);
}

function scan(key, message) {
    return page("scan", "扫码登录", [
        { type: "text", text: message },
        { type: "qr", label: "网易云音乐登录二维码", value: origin + "/login?codekey=" + encodeURIComponent(key) }
    ], { poll: { params: { key } } });
}

function post(path, values, session, continuation = {}) {
    const headers = { "Content-Type": "application/x-www-form-urlencoded" };
    if (session) headers.Cookie = "MUSIC_U=" + session;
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

function loginCookie(response) {
    for (const header of response.headers?.["set-cookie"] ?? []) {
        const match = /^MUSIC_U=([^;]+)/.exec(header);
        if (match && /^[a-zA-Z0-9%._~+=/-]{1,4000}$/.test(match[1])) return match[1];
    }
    throw new Error("No sign-in cookie issued");
}

function trackId(value) {
    const id = String(value);
    if (!/^[1-9][0-9]{0,14}$/.test(id)) throw new Error("Invalid track ID");
    return id;
}

function searchPage(body, query, offset) {
    if (body.code !== 200) throw new Error("Search failed");
    const tracks = (body.result?.songs ?? []).slice(0, pageSize).map(song => ({
        id: trackId(song.id),
        title: String(song.name || "未知曲目").slice(0, 80),
        artist: (song.artists ?? []).map(artist => artist.name).filter(Boolean).join(" / ").slice(0, 160)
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

globalThis.wearRipple = ({ operation, params, session, response, continuation }) => {
    switch (operation) {
        case "ui.open":
            return home(session);
        case "account.login": {
            if (!response) return post("/api/login/qrcode/unikey", { type: 1 });
            const body = json(response);
            if (body.code !== 200) throw new Error("QR challenge unavailable");
            return scan(keyOf(body.unikey), "用手机上的网易云音乐扫码");
        }
        case "account.poll": {
            const key = keyOf(params.key);
            if (!response) return post("/api/login/qrcode/client/login", { key, type: 1 });
            switch (json(response).code) {
                case 800: return account("二维码已过期。", action("重新生成", "account.login"));
                case 801: return scan(key, "用手机上的网易云音乐扫码");
                case 802: return scan(key, "请在手机上确认登录");
                case 803: {
                    const value = loginCookie(response);
                    return { type: "session", value, page: home(value) };
                }
                default: throw new Error("QR sign-in failed");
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
            return searchPage(json(response), query, offset);
        }
        case "catalog.play":
            return { type: "play", tracks: params.tracks, index: params.index };
        case "catalog.track": {
            const track = params.tracks?.[params.index];
            if (!track) throw new Error("Track missing");
            return page("track", track.title, [
                ...(track.artist ? [{ type: "text", text: track.artist }] : []),
                { type: "offline.track", track }
            ], { edgeAction: action("播放", "catalog.play", params) });
        }
        case "media.resolve": {
            const id = trackId(params.trackId);
            if (!response) return post("/api/song/enhance/player/url/v1", {
                ids: "[" + id + "]", level: "standard", encodeType: "mp3"
            }, session);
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
            if (!response) return post("/api/song/enhance/download/url/v1", { id, level: "standard" }, session);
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
