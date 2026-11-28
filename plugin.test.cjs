const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { test } = require("node:test");
const vm = require("node:vm");

const manifest = JSON.parse(readFileSync("manifest.json"));
const { createDecipheriv, createCipheriv, createHash } = require("node:crypto");
const source = new vm.Script(require("./build.cjs").script());
const device = { id: "A".repeat(52), buildver: "1795774027" };
const ticket = JSON.stringify({ device, cookies: { MUSIC_U: "ticket", __csrf: "fake_csrf", NMTID: "fake_nmtid" } });
const pollParams = { key: "test-key", device, cookies: {} };

// Independent native-crypto decoder checks what the service actually receives.
function payload(request) {
    const params = new URLSearchParams(request.body).get("params");
    if (!params) return Object.fromEntries(new URLSearchParams(request.body));
    const decipher = createDecipheriv("aes-128-ecb", Buffer.from("e82ckenh8dichen8"), null);
    const plain = Buffer.concat([decipher.update(Buffer.from(params, "hex")), decipher.final()]).toString();
    const [path, json, digest] = plain.split("-36cd479b6b5-");
    assert.equal(new URL(request.url).pathname, path.replace(/^\/api\//, "/eapi/"));
    assert.equal(digest, createHash("md5").update("nobody" + path + "use" + json + "md5forencrypt").digest("hex"));
    const cipher = createCipheriv("aes-128-ecb", Buffer.from("e82ckenh8dichen8"), null);
    const expected = Buffer.concat([cipher.update(plain), cipher.final()]).toString("hex").toUpperCase();
    assert.equal(params, expected);
    const body = JSON.parse(json);
    assert.equal(body.e_r, false);
    assert.deepEqual(Object.fromEntries(request.headers.Cookie.split("; ").map(pair => {
        const at = pair.indexOf("=");
        return [decodeURIComponent(pair.slice(0, at)), decodeURIComponent(pair.slice(at + 1))];
    })), body.header);
    return body;
}

function run(operation, params = {}, { session, body, headers = {}, continuation } = {}) {
    assert.ok(manifest.operations.includes(operation));
    const sandbox = vm.createContext({});
    source.runInContext(sandbox);
    const response = body && { status: 200, body: JSON.stringify(body), headers };
    return JSON.parse(JSON.stringify(sandbox.wearRipple({ operation, params, session, response, continuation })));
}

test("QR challenge polls until a session is issued; the cookie stays out of the page", () => {
    const initial = run("account.login");
    assert.equal(payload(initial.request).type, 3);
    const challenge = run("account.login", {}, { body: { code: 200, unikey: "test=key" },
        continuation: initial.continuation });
    assert.equal(challenge.poll.params.key, "test=key");
    assert.equal(challenge.blocks[1].value, "https://music.163.com/login?codekey=test%3Dkey");
    assert.ok(run("account.poll", challenge.poll.params, { body: { code: 802 } }).poll);
    assert.equal(run("account.poll", challenge.poll.params, { body: { code: 800 } }).poll, undefined);
    const result = run("account.poll", challenge.poll.params, {
        body: { code: 803 },
        headers: { "set-cookie": ["OTHER=ignored", "MUSIC_U=opaque_ticket; Path=/; Secure"] }
    });
    assert.equal(result.type, "session");
    assert.equal(JSON.parse(result.value).cookies.MUSIC_U, "opaque_ticket");
    assert.ok(!JSON.stringify(result.page).includes("opaque_ticket"));
    assert.equal(run("account.logout").value, null);
    const missing = run("account.poll", challenge.poll.params, { body: { code: 803 } });
    assert.equal(missing.type, "page");
    assert.equal(missing.blocks[0].text, "登录未完成，请重试");
    assert.equal(missing.blocks[1].action.operation, "account.login");
});

test("confirmed QR login accepts inline cookie formats without exposing the credential", () => {
    const cookies = [
        { cookieSet: ["OTHER=ignored; Path=/", "MUSIC_U=inline_ticket; Path=/; HttpOnly"] },
        { cookie: "__csrf=test_csrf; MUSIC_U=inline_ticket; OTHER=ignored" },
        { cookie: ["__csrf=test_csrf", "MUSIC_U=inline_ticket; Path=/"] }
    ];
    for (const cookie of cookies) {
        const result = run("account.poll", pollParams, { body: { code: 803, ...cookie } });
        assert.equal(result.type, "session");
        assert.equal(JSON.parse(result.value).cookies.MUSIC_U, "inline_ticket");
        assert.ok(!JSON.stringify(result.page).includes("inline_ticket"));
        assert.ok(result.page.blocks.some(block => block.action?.operation === "account.logout"));
    }
});

test("QR login reports service refusal and never saves a missing or unsafe credential", () => {
    for (const cookie of ["MUSIC_U=", "MUSIC_U=bad\r\nInjected: yes", "OTHER=not_a_credential"]) {
        const result = run("account.poll", pollParams, { body: { code: 803, cookie } });
        assert.equal(result.type, "page");
        assert.equal(result.value, undefined);
        assert.equal(result.blocks[1].action.operation, "account.login");
    }
    const refused = run("account.poll", pollParams, { body: { code: 8821, message: "untrusted server text" } });
    assert.equal(refused.blocks[0].text, "网易云登录失败（8821）");
    assert.ok(!JSON.stringify(refused).includes("untrusted server text"));
    const scanned = run("account.poll", pollParams, { body: { code: "802" } });
    assert.ok(scanned.poll);
});

test("search builds a playable queue and sends authentication only to NetEase", () => {
    const request = run("catalog.search", { query: "测试" }, { session: ticket }).request;
    assert.equal(new URL(request.url).hostname, "music.163.com");
    assert.equal(request.headers.Cookie, "MUSIC_U=ticket");
    assert.equal(new URLSearchParams(request.body).get("s"), "测试");
    const details = run("catalog.search", { query: "测试" }, { body: {
        code: 200, result: { songs: [{ id: 101, name: "曲甲", artists: [{ name: "乐队" }] },
            { id: 102, name: "曲乙", artists: [] }] }
    } });
    assert.equal(new URL(details.request.url).pathname, "/eapi/v3/song/detail");
    assert.deepEqual(JSON.parse(payload(details.request).c), [{ id: 101 }, { id: 102 }]);
    const page = run("catalog.search", { query: "测试" }, { continuation: details.continuation, body: {
        code: 200, songs: [{ id: 101, name: "曲甲", ar: [{ name: "乐队" }], al: { picUrl: "http://p2.music.126.net/cover.jpg" } },
            { id: 102, name: "曲乙", ar: [], al: { picUrl: "https://p1.music.126.net/other.jpg" } }]
    } });
    const { operation, params } = page.blocks[1].action;
    const track = run(operation, params);
    assert.equal(track.blocks.find(block => block.type === "offline.track").track.id, "102");
    const play = run(track.edgeAction.action.operation, track.edgeAction.action.params);
    assert.deepEqual(play.tracks.map(track => track.id), ["101", "102"]);
    assert.equal(play.index, 1);
    assert.equal(play.tracks[0].artwork, "https://p2.music.126.net/cover.jpg?param=512y512");
    assert.equal(play.tracks[1].artwork, "https://p1.music.126.net/other.jpg?param=512y512");
});

test("offline download is separate from streaming, requires authenticated provider approval", () => {
    const params = { trackId: "101" };
    assert.ok(run("ui.open").blocks.some(block => block.type === "offline.library"));
    assert.equal(run("media.download", params).type, "unavailable");
    const request = run("media.download", params, { session: ticket }).request;
    assert.equal(new URL(request.url).pathname, "/eapi/song/enhance/download/url/v1");
    const download = payload(request);
    assert.equal(download.id, 101);
    assert.equal(download.immerseType, "c51");
    assert.equal(download.level, "standard");
    assert.equal(download.encodeType, undefined);
    assert.equal(download.header.MUSIC_U, "ticket");
    const finish = (data, code = 200) => run("media.download", params, { session: ticket, body: { code, data } });
    const allowed = { id: 101, code: 200, url: "https://m10.music.126.net/authorized.mp3" };
    assert.equal(finish(allowed).type, "download");
    assert.equal(finish(null, 301).type, "unavailable");
    assert.equal(finish({ ...allowed, code: 404 }).type, "unavailable");
    assert.equal(finish({ ...allowed, id: 102 }).type, "unavailable");
    assert.equal(finish({ ...allowed, freeTrialInfo: {} }).type, "unavailable");
});

test("resolve rejects previews and unknown hosts; no account data travels with the stream", () => {
    const valid = { id: 101, code: 200, url: "http://m701.music.126.net/track.mp3", freeTrialInfo: null };
    const finish = row => run("media.resolve", { trackId: "101" }, { body: { code: 200, data: [row] }, session: ticket });
    assert.deepEqual(finish(valid), { type: "stream", url: "https://m701.music.126.net/track.mp3" });
    assert.throws(() => finish({ ...valid, code: 404 }));
    assert.throws(() => finish({ ...valid, freeTrialInfo: { start: 0, end: 30 } }));
    assert.throws(() => finish({ ...valid, url: "https://not-allowed.test/track.mp3" }));
});

test("local lyrics require an unambiguous exact title and artist; provider tracks use their ID", () => {
    const params = { title: " Song ", artist: "Ａrtist" };
    const correct = { id: 244, name: "Song", artists: [{ name: "Artist" }] };
    const cover = { id: 245, name: "Song", artists: [{ name: "Cover singer" }] };
    const results = songs => run("lyrics.match", params, { body: { code: 200, result: { songs } } });
    assert.equal(results([cover]).type, "no_match");
    assert.equal(results([correct, { ...correct, id: 246 }]).type, "no_match");
    const next = results([correct, cover]);
    assert.equal(new URLSearchParams(next.request.body).get("id"), "244");
    assert.equal(run("lyrics.get", { trackId: "244" }).request.url, next.request.url);
    const body = { code: 200, lrc: { lyric: "[00:01.00]lyrics" }, tlyric: { lyric: "[00:01.00]译文" } };
    const result = run("lyrics.match", params, { body, continuation: next.continuation });
    assert.equal(result.lrc, "[00:01.00]lyrics\n[00:01.00]译文");
});

test("create room seeds the provider queue and selected song within four HTTP requests", () => {
    const params = { tracks: [{ id: "101", title: "曲一" }, { id: "102", title: "曲二" }], index: 1 };
    const info = { roomId: "room:123", creatorId: 99, roomUsers: [{ userId: 99, nickname: "开房人" }] };
    const request = (last, body) => run("room.create", params, {
        session: ticket, body, continuation: last?.continuation
    });
    let step = request();
    assert.equal(new URL(step.request.url).pathname, "/eapi/listen/together/room/create");
    step = request(step, { code: 200, data: { roomInfo: info } });
    assert.equal(new URL(step.request.url).pathname, "/eapi/w/nuser/account/get");
    step = request(step, { code: 200, profile: { userId: 99 } });
    const queue = JSON.parse(payload(step.request).playlistParam);
    assert.deepEqual(queue.displayList, ["101", "102"]);
    step = request(step, { code: 200 });
    const command = JSON.parse(payload(step.request).commandInfo);
    assert.equal(command.commandType, "GOTO");
    assert.equal(command.targetSongId, "102");
    const room = request(step, { code: 200 });
    assert.equal(room.type, "room");
    assert.deepEqual(room.members, ["开房人"]);
});

test("joining uses a direct invite; room synchronization uses heartbeat and authoritative playback", () => {
    const info = { roomId: "room:123", creatorId: 99, roomUsers: [{ userId: 99, nickname: "开房人" }] };
    const invite = { invite: "https://st.music.163.com/listen-together/share?roomId=room%3A123&inviterId=99&songId=101" };
    assert.throws(() => run("room.join", { invite: "https://other.com/" }, { session: ticket }));
    const check = run("room.join", invite, { session: ticket });
    assert.match(check.request.url, /\/room\/check$/);
    const join = run("room.join", invite, { session: ticket, body: { code: 200, data: { joinable: true } },
        continuation: check.continuation });
    assert.equal(payload(join.request).inviterId, "99");
    const joined = run("room.join", invite, { session: ticket, body: {
        code: 200, data: { roomInfo: info }
    }, continuation: join.continuation });
    assert.equal(joined.id, "room:123");

    const params = { roomId: "room:123", local: { trackId: "101", positionMs: 5000, playing: true },
        knownTracks: [{ id: "101", title: "曲一", artist: "歌手" }] };
    const sync = (last, body) => run("room.sync", params, { session: ticket, body, continuation: last?.continuation });
    const heartbeat = sync();
    assert.match(heartbeat.request.url, /\/heartbeat$/);
    const status = sync(heartbeat, { code: 200 });
    const playlist = sync(status, { code: 200, data: { inRoom: true, roomInfo: info } });
    const view = sync(playlist, { code: 200, data: {
        playlist: { displayList: { result: ["101"] } },
        playCommand: { targetSongId: 101, progress: 6000, playStatus: "PAUSE", serverSeq: 4 }
    } });
    assert.deepEqual(view.playback, { trackId: "101", positionMs: 6000, playing: false, revision: 4 });
    assert.equal(view.inviteUrl, invite.invite);
    const control = run("room.control", { ...params, action: "pause", trackId: "101" }, { session: ticket });
    const command = JSON.parse(payload(control.request).commandInfo);
    assert.equal(command.commandType, "PAUSE");
    assert.equal(command.progress, 5000);
    const leave = run("room.leave", params, { session: ticket });
    assert.equal(run("room.leave", params, { session: ticket, body: { code: 200 },
        continuation: leave.continuation }).type, "room.closed");
});

test("room queues retain wrapped track IDs and follow the provider's shuffle order", () => {
    const params = { roomId: "room:123", knownTracks: [
        { id: "101", title: "曲一" }, { id: "102", title: "曲二" }, { id: "103", title: "曲三" }
    ] };
    const room = { id: params.roomId, members: [], creator: "99" };
    const finish = playlist => run("room.sync", params, { session: ticket, continuation: { step: "playlist", room },
        body: { code: 200, data: { playlist } } });
    const ordered = finish({ playMode: "SEQUENCE", displayList: { result: [
        { id: 101 }, { value: "102" }, { songId: { id: 103 } }, { id: 101 }, { id: "invalid" }
    ] } });
    assert.equal(ordered.type, "room");
    assert.deepEqual(ordered.tracks.map(track => track.id), ["101", "102", "103"]);
    for (const playMode of ["RANDOM", "SHUFFLE"]) {
        const shuffled = finish({ playMode, displayList: { result: [101, 102, 103] },
            randomList: { result: [{ value: 103 }, 101, { songId: 102 }] } });
        assert.deepEqual(shuffled.tracks.map(track => track.id), ["103", "101", "102"]);
    }
});

test("EAPI QR login keeps its device and anonymous cookies through polling and saves the confirmed session", () => {
    const initial = run("account.login");
    const create = payload(initial.request);
    assert.equal(new URL(initial.request.url).hostname, "interfacepc.music.163.com");
    assert.equal(create.type, 3);
    for (const key of ["osver", "deviceId", "os", "appver", "versioncode", "mobilename", "buildver", "resolution", "__csrf", "channel", "requestId"]) {
        assert.ok(Object.hasOwn(create.header, key), key);
    }
    assert.match(create.header.deviceId, /^[A-F0-9]{52}$/);
    const challenge = run("account.login", {}, { continuation: initial.continuation,
        body: { code: 200, data: { unikey: "fake-key" } },
        headers: { "set-cookie": ["NMTID=guest_nmtid; Path=/", "__csrf=guest_csrf; HttpOnly"] } });
    const waitingRequest = run("account.poll", challenge.poll.params);
    const waiting = payload(waitingRequest.request);
    assert.equal(waiting.type, 3);
    assert.equal(waiting.header.deviceId, create.header.deviceId);
    assert.equal(waiting.header.NMTID, "guest_nmtid");
    assert.equal(waiting.header.__csrf, "guest_csrf");
    const scanned = run("account.poll", challenge.poll.params, { body: { code: 802 },
        headers: { "set-cookie": ["NMTID=next_nmtid; Path=/", "MUSIC_A=not_for_the_page; HttpOnly"] } });
    assert.ok(!JSON.stringify(scanned).includes("not_for_the_page"));
    assert.equal(payload(run("account.poll", scanned.poll.params).request).header.NMTID, "next_nmtid");
    const confirmed = run("account.poll", scanned.poll.params, { body: {
        code: 803, cookie: "MUSIC_U=confirmed_ticket; __csrf=confirmed_csrf; NMTID=confirmed_nmtid"
    } });
    const saved = JSON.parse(confirmed.value);
    assert.equal(saved.device.id, create.header.deviceId);
    assert.equal(saved.cookies.MUSIC_U, "confirmed_ticket");
    assert.ok(!JSON.stringify(confirmed.page).includes("confirmed_ticket"));
    const authenticated = payload(run("room.resume", {}, { session: confirmed.value }).request);
    assert.equal(authenticated.header.deviceId, create.header.deviceId);
    assert.equal(authenticated.header.__csrf, "confirmed_csrf");
    assert.equal(authenticated.header.MUSIC_U, "confirmed_ticket");
});

test("room mutation failures do not pretend a command or leave succeeded", () => {
    for (const step of ["command", "seedQueue", "seedCommand", "advance", "heartbeat", "leave"]) {
        for (const data of [{ success: false }, { result: false }]) {
            const operation = step === "leave" ? "room.leave" : "room.sync";
            assert.throws(() => run(operation, { roomId: "room:123" }, {
                session: ticket, continuation: { step }, body: { code: 200, data }
            }), /Room service rejected the action/);
        }
    }
});

test("official trailing-slash invitations and existing roomInfo without an inRoom flag work", () => {
    const params = { invite: "https://st.music.163.com/listen-together/share/?songId=101&roomId=room%3A123&inviterId=99" };
    const check = run("room.join", params, { session: ticket });
    assert.equal(payload(check.request).roomId, "room:123");
    const room = run("room.resume", {}, { session: ticket, continuation: { step: "status" },
        body: { code: 200, data: { roomInfo: { roomId: "room:123", creatorId: 99, roomUsers: [] } } } });
    assert.equal(room.type, "room");
    assert.equal(room.id, "room:123");
});


test("stream resolution carries the complete signed-in EAPI context and accepts approved VIP audio", () => {
    const initial = run("media.resolve", { trackId: "101" }, { session: ticket });
    assert.equal(new URL(initial.request.url).pathname, "/eapi/song/enhance/player/url/v1");
    assert.match(initial.request.headers["User-Agent"], /NeteaseMusicDesktop\/3\.0\.18\.203152$/);
    assert.ok(!initial.request.headers["User-Agent"].includes("iPhone"));
    const request = payload(initial.request);
    assert.equal(request.ids, "[101]");
    assert.equal(request.level, "standard");
    assert.equal(request.encodeType, "flac");
    assert.equal(request.header.deviceId, device.id);
    assert.equal(request.header.MUSIC_U, "ticket");
    assert.equal(request.header.__csrf, "fake_csrf");
    assert.equal(request.header.NMTID, "fake_nmtid");
    const allowed = run("media.resolve", { trackId: "101" }, { session: ticket, body: {
        code: 200, data: [{ id: 101, code: 200, fee: 1, url: "https://m801.music.126.net/vip.flac", freeTrialInfo: null }]
    } });
    assert.deepEqual(allowed, { type: "stream", url: "https://m801.music.126.net/vip.flac" });
    assert.throws(() => run("media.resolve", { trackId: "101" }, { session: ticket, body: {
        code: 200, data: [{ id: 101, code: -110, fee: 1, url: null }]
    } }));
});

test("room song details retain album artwork without granting other image origins", () => {
    const finish = url => run("room.sync", { roomId: "room:123" }, { session: ticket,
        continuation: { step: "details", room: { id: "room:123", members: [] }, ids: ["101"] },
        body: { code: 200, songs: [{ id: 101, name: "Song", al: { picUrl: url } }] }
    });
    assert.equal(finish("http://p3.music.126.net/album.jpg").tracks[0].artwork,
        "https://p3.music.126.net/album.jpg?param=512y512");
    assert.equal(finish("https://other.example.com/album.jpg").tracks[0].artwork, undefined);
});


test("player menu declares native download and quality actions for the current track", () => {
    const track = { id: "123", title: "Song", artist: "Artist" };
    const menu = run("player.menu", { trackId: "123", track, options: { level: "lossless" } });
    assert.equal(menu.blocks[0].type, "offline.track");
    assert.deepEqual(menu.blocks[0].track, track);
    assert.equal(menu.blocks[1].icon, "quality");
    assert.equal(menu.blocks[1].action.operation, "player.quality");
    assert.equal(menu.blocks[1].label, "音质：无损");
    const cached = run("player.menu", { trackId: "123", track, cached: true });
    assert.equal(cached.blocks.length, 1);
    assert.throws(() => run("player.menu", { trackId: "456", track }));
});

test("quality selection produces public preferences and authenticates requests at that quality", () => {
    const page = run("player.quality", { trackId: "123", options: { level: "lossless" } });
    const selected = page.blocks.find(block => block.action?.params.level === "lossless");
    assert.equal(selected.subtitle, "已选择");
    const config = run(selected.action.operation, selected.action.params);
    assert.deepEqual(config, { type: "playback.options", options: { level: "lossless" } });
    const options = config.options;
    for (const operation of ["media.resolve", "media.download"]) {
        const request = run(operation, { trackId: "123", options }, { session: ticket });
        assert.equal(payload(request.request).level, "lossless");
    }
    assert.throws(() => run("player.configure", { level: "bogus" }));
});
