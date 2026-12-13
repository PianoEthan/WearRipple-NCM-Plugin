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
    const form = new URLSearchParams(request.body);
    const params = form.get("params");
    if (!params) return Object.fromEntries(form);
    if (form.get("encSecKey")) {
        return { params, encSecKey: form.get("encSecKey") };
    }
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

test("local lyrics match handles multi-release disambiguation, artist separators, and candidate search", () => {
    const params = { title: " Song ", artist: "Ａrtist" };
    const correct = { id: 244, name: "Song", duration: 240000, album: { name: "First Album" }, artists: [{ name: "Artist" }] };
    const altRelease = { id: 246, name: "Song", duration: 190000, album: { name: "Live" }, artists: [{ name: "Artist" }] };
    const cover = { id: 245, name: "Song (原唱 Artist)", duration: 240000, artists: [{ name: "Cover singer" }] };
    const results = (songs, extra = {}) => run("lyrics.match", { ...params, ...extra }, { body: { code: 200, result: { songs } } });

    assert.equal(results([cover]).type, "no_match");
    // Multi-release disambiguation picks closest duration/album instead of failing with no_match
    const pickedByDuration = results([altRelease, correct], { durationMs: 240500, album: "First Album" });
    assert.equal(pickedByDuration.type, "http");
    assert.equal(new URLSearchParams(pickedByDuration.request.body).get("id"), "244");

    // Multiple artist separators and primary-artist matching
    const collab = { id: 247, name: "Duet", duration: 210000, ar: [{ name: "Singer A" }, { name: "Singer B" }] };
    const commaArtists = run("lyrics.match", { title: "Duet", artist: "Singer A, Singer B" }, {
        body: { code: 200, result: { songs: [collab] } }
    });
    assert.equal(new URLSearchParams(commaArtists.request.body).get("id"), "247");

    const next = results([correct, cover]);
    assert.equal(new URLSearchParams(next.request.body).get("id"), "244");
    assert.equal(run("lyrics.get", { trackId: "244" }).request.url, next.request.url);
    const body = { code: 200, lrc: { lyric: "[00:01.00]lyrics" }, tlyric: { lyric: "[00:01.00]译文" } };
    const result = run("lyrics.match", params, { body, continuation: next.continuation });
    assert.equal(result.lrc, "[00:01.00]lyrics\n[00:01.00]译文");
    const drifted = run("lyrics.match", params, {
        body: { code: 200, lrc: { lyric: "[00:12.340]Hello" }, tlyric: { lyric: "[00:12.380]你好" } },
        continuation: next.continuation
    });
    assert.equal(drifted.lrc, "[00:12.340]Hello\n[00:12.340]你好");

    // Manual candidate search returns structured lyrics.candidates list
    const searchStep = run("lyrics.search", { query: "Song Artist", title: "Song", artist: "Artist", manual: true });
    assert.equal(searchStep.type, "http");
    const candidateRes = run("lyrics.search", { query: "Song Artist", title: "Song", artist: "Artist", manual: true }, {
        body: { code: 200, result: { songs: [cover, altRelease, correct] } }
    });
    assert.equal(candidateRes.type, "lyrics.candidates");
    assert.equal(candidateRes.candidates.length, 3);
    assert.equal(candidateRes.candidates[0].id, "244");
    assert.equal(candidateRes.candidates[0].format, "lrc");
    assert.equal(candidateRes.candidates[0].album, "First Album");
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
    assert.equal(room.mode, "duo");
    assert.ok(room.inviteText.startsWith("我的耳机分你一半，快来和我一起听歌吧！ " + room.inviteUrl));
    assert.deepEqual(room.members, ["开房人"]);

    const multiStart = run("room.create", {
        mode: "multi",
        tracks: [{ id: "101", title: "曲一" }],
        index: 0
    }, { session: ticket });
    assert.equal(payload(multiStart.request).roomType, 2);
    assert.equal(payload(multiStart.request).multi, true);
    const multiAccount = run("room.create", {
        mode: "multi",
        tracks: [{ id: "101", title: "曲一" }],
        index: 0
    }, { session: ticket, continuation: multiStart.continuation, body: { code: 200, data: { roomInfo: { ...info, roomType: 2, isMulti: true } } } });
    const multiQueue = run("room.create", {
        mode: "multi",
        tracks: [{ id: "101", title: "曲一" }],
        index: 0
    }, { session: ticket, continuation: multiAccount.continuation, body: { code: 200, profile: { userId: 99 } } });
    const multiCmd = run("room.create", {
        mode: "multi",
        tracks: [{ id: "101", title: "曲一" }],
        index: 0
    }, { session: ticket, continuation: multiQueue.continuation, body: { code: 200 } });
    const multiRoom = run("room.create", {
        mode: "multi",
        tracks: [{ id: "101", title: "曲一" }],
        index: 0
    }, { session: ticket, continuation: multiCmd.continuation, body: { code: 200 } });
    assert.equal(multiRoom.mode, "multi");
    assert.ok(multiRoom.inviteText.startsWith("大家围坐听歌，快来加入吧！ " + multiRoom.inviteUrl));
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
    const checkWithCopy = run("room.join", { invite: "我的耳机分你一半，快来和我一起听歌吧！ " + invite.invite }, { session: ticket });
    assert.match(checkWithCopy.request.url, /\/room\/check$/);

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
    const largeIds = Array.from({ length: 25 }, (_, i) => String(200 + i));
    const largeKnown = largeIds.map((id, i) => ({ id, title: `曲${i}` }));
    const largeRoom = run("room.sync", { roomId: "room:123", knownTracks: largeKnown }, {
        session: ticket,
        continuation: { step: "playlist", room },
        body: {
            code: 200,
            data: {
                playlist: { playMode: "SEQUENCE", displayList: largeIds },
                playCommand: { targetSongId: Number(largeIds[12]), progress: 1000, playStatus: "PLAY", serverSeq: 9 }
            }
        }
    });
    assert.deepEqual(largeRoom.tracks.map(track => track.id), largeIds);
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

test("heartbeat failure including 301 falls back to room status instead of closing the room", () => {
    const sync = run("room.sync", {
        roomId: "room:123",
        local: { trackId: "101", positionMs: 5000, playing: true }
    }, { session: ticket });
    assert.equal(sync.continuation.step, "heartbeat");
    const fallback = run("room.sync", { roomId: "room:123" }, {
        session: ticket,
        continuation: sync.continuation,
        body: { code: 301, message: "heartbeat rejected" }
    });
    assert.equal(fallback.continuation.step, "status");
    assert.equal(new URL(fallback.request.url).pathname, "/eapi/listen/together/status/get");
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
    const m7Resolved = run("media.resolve", { trackId: "28364361" }, { body: {
        code: 200, data: [{ id: 28364361, code: 200, fee: 8, url: "http://m7.music.126.net/track.mp3", freeTrialInfo: null }]
    } });
    assert.deepEqual(m7Resolved, { type: "stream", url: "https://m7.music.126.net/track.mp3" });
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
    assert.equal(menu.blocks[1].icon, "quality:lossless");
    assert.equal(menu.blocks[1].action.operation, "player.quality");
    assert.equal(menu.blocks[1].label, "音质：无损");
    const cached = run("player.menu", { trackId: "123", track, cached: true });
    assert.equal(cached.blocks.length, 2);
    assert.equal(cached.blocks[0].type, "offline.track");
    assert.equal(cached.blocks[1].icon, "quality:standard");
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

test("0.6.0 manifest exposes icons and host-native feed/playlist/account/search/lyrics contracts", () => {
    assert.equal(manifest.version, "0.6.0");
    assert.ok(manifest.operations.includes("lyrics.search"));
    assert.equal(manifest.menuIcon, "menu-icon.svg");
    assert.equal(manifest.icon, "icon.svg");

    assert.deepEqual(run("account.get").signedIn, false);
    const acctReq = run("account.get", {}, { session: ticket });
    assert.equal(new URL(acctReq.request.url).pathname, "/eapi/w/nuser/account/get");
    const acct = run("account.get", {}, {
        session: ticket,
        body: { code: 200, profile: { userId: 7, nickname: "云村用户", signature: "热爱音乐", avatarUrl: "http://p1.music.126.net/a.jpg" } }
    });
    assert.deepEqual(acct, {
        type: "account",
        signedIn: true,
        name: "云村用户",
        subtitle: "热爱音乐",
        avatar: "https://p1.music.126.net/a.jpg?param=256y256"
    });

    const home1 = run("feed.home", {}, { session: ticket });
    assert.equal(new URL(home1.request.url).pathname, "/eapi/v1/discovery/recommend/resource");
    const home2 = run("feed.home", {}, {
        session: ticket,
        continuation: home1.continuation,
        body: {
            code: 200,
            recommend: [
                { id: 3136952023, name: "私人雷达", picUrl: "http://p2.music.126.net/generic-radar.jpg", trackCount: 50, copywriter: "云音乐私人雷达" },
                { id: 1001, name: "私人歌单", picUrl: "http://p2.music.126.net/pl.jpg", trackCount: 25, copywriter: "每日优选" }
            ]
        }
    });
    assert.equal(new URL(home2.request.url).pathname, "/eapi/v3/discovery/recommend/songs");
    const home3 = run("feed.home", {}, {
        session: ticket,
        continuation: home2.continuation,
        body: {
            code: 200,
            data: { dailySongs: [{ id: 801, name: "日推一", ar: [{ name: "歌手B" }], al: { picUrl: "http://p4.music.126.net/daily.jpg" } }] }
        }
    });
    assert.equal(new URL(home3.request.url).pathname, "/eapi/v6/playlist/detail");
    const homeFeed = run("feed.home", {}, {
        session: ticket,
        continuation: home3.continuation,
        body: {
            code: 200,
            playlist: {
                id: 3136952023,
                name: "今天从《残酷な天使のテーゼ》听起",
                coverImgUrl: "http://p2.music.126.net/real-radar.jpg",
                creator: { nickname: "云音乐私人雷达" },
                trackCount: 35
            }
        }
    });
    assert.equal(homeFeed.type, "home");
    assert.equal(homeFeed.sections.length, 2);
    assert.equal(homeFeed.sections[0].cards[0].kind, "daily");
    assert.equal(homeFeed.sections[0].cards[0].artwork, "https://p4.music.126.net/daily.jpg?param=512y512");
    assert.equal(homeFeed.sections[1].cards[0].playlistId, "3136952023");
    assert.equal(homeFeed.sections[1].cards[0].title, "今天从《残酷な天使のテーゼ》听起");
    assert.equal(homeFeed.sections[1].cards[0].artwork, "https://p2.music.126.net/real-radar.jpg?param=512y512");
    assert.equal(homeFeed.sections[1].cards[0].trackCount, 35);
    assert.equal(homeFeed.sections[1].cards[1].playlistId, "1001");
    assert.equal(homeFeed.sections[1].cards[1].artwork, "https://p2.music.126.net/pl.jpg?param=512y512");

    const dailyReq = run("feed.dailyTracks", {}, { session: ticket });
    assert.equal(new URL(dailyReq.request.url).pathname, "/eapi/v3/discovery/recommend/songs");
    const dailyRes = run("feed.dailyTracks", {}, {
        session: ticket,
        continuation: dailyReq.continuation,
        body: { code: 200, data: { dailySongs: [{ id: 801, name: "日推一", ar: [{ name: "歌手B" }], al: { picUrl: "http://p4.music.126.net/d.jpg" } }] } }
    });
    assert.equal(dailyRes.type, "playlist");
    assert.equal(dailyRes.tracks[0].artwork, "https://p4.music.126.net/d.jpg?param=512y512");

    const plReq = run("playlist.get", { playlistId: "1001" });
    assert.equal(new URL(plReq.request.url).pathname, "/eapi/v6/playlist/detail");
    assert.equal(payload(plReq.request).n, 100);
    const plRes = run("playlist.get", { playlistId: "1001" }, {
        continuation: plReq.continuation,
        body: {
            code: 200,
            playlist: {
                id: 1001,
                name: "歌单甲",
                coverImgUrl: "https://p2.music.126.net/c.jpg",
                trackIds: [{ id: 901 }, { id: 902 }],
                tracks: [{ id: 901, name: "歌单一", ar: [{ name: "歌手C" }], al: {} }]
            }
        }
    });
    assert.equal(new URL(plRes.request.url).pathname, "/eapi/v3/song/detail");
    const plDone = run("playlist.get", { playlistId: "1001" }, {
        continuation: plRes.continuation,
        body: {
            code: 200,
            songs: [
                { id: 901, name: "歌单一", ar: [{ name: "歌手C" }], al: {} },
                { id: 902, name: "歌单二", ar: [{ name: "歌手D" }], al: {} }
            ]
        }
    });
    assert.equal(plDone.type, "playlist");
    assert.deepEqual(plDone.tracks.map(t => t.id), ["901", "902"]);
    assert.equal(plDone.hasMore, false);

    const manySongs = Array.from({ length: 30 }, (_, i) => ({
        id: 1000 + i,
        name: "Very Long Song Title " + i + " (Taylor's Version From The Vault)",
        artists: [{ id: i + 1, name: "Taylor Swift / Featured Artist Name " + i }]
    }));
    const sStep1 = run("catalog.search", { query: "Taylor", offset: 0, limit: 30 }, {
        body: { code: 200, result: { songs: manySongs, songCount: 100 } }
    });
    assert.ok(Buffer.byteLength(JSON.stringify(sStep1.continuation)) < 4096);
    const sRes = run("catalog.search", { query: "Taylor", offset: 0, limit: 30 }, {
        continuation: sStep1.continuation,
        body: { code: 200, songs: manySongs.map(s => ({ id: s.id, name: s.name, ar: s.artists, al: { picUrl: "http://p1.music.126.net/s.jpg" } })) }
    });
    assert.equal(sRes.type, "search");
    assert.equal(sRes.tracks.length, 30);
    assert.equal(sRes.tracks[0].id, "1000");
    assert.equal(sRes.hasMore, true);
});

test("room member profiles, user playlists, and insert-next queue command work as expected", () => {
    const info = {
        roomId: "room:123",
        creatorId: 99,
        roomUsers: [
            { userId: 99, nickname: "开房人", avatarUrl: "http://p1.music.126.net/a.jpg" },
            { userId: 100, nickname: "好友", avatarUrl: "https://other.example.com/b.jpg" }
        ]
    };
    const resumed = run("room.resume", {}, {
        session: ticket,
        continuation: { step: "status" },
        body: { code: 200, data: { inRoom: true, roomInfo: info } }
    });
    assert.deepEqual(resumed.memberProfiles, [
        { id: "99", name: "开房人", avatar: "https://p1.music.126.net/a.jpg?param=128y128" },
        { id: "100", name: "好友" }
    ]);

    const plStep1 = run("room.playlists", {}, { session: ticket });
    assert.equal(new URL(plStep1.request.url).pathname, "/eapi/w/nuser/account/get");
    const plStep2 = run("room.playlists", {}, {
        session: ticket,
        continuation: plStep1.continuation,
        body: { code: 200, profile: { userId: 99 } }
    });
    assert.equal(new URL(plStep2.request.url).pathname, "/eapi/user/playlist");
    const plDone = run("room.playlists", {}, {
        session: ticket,
        continuation: plStep2.continuation,
        body: { code: 200, playlist: [{ id: 555, name: "我喜欢的音乐", trackCount: 42 }] }
    });
    assert.equal(plDone.type, "playlists");
    assert.equal(plDone.items[0].id, "daily");
    assert.equal(plDone.items[1].playlistId, "555");
    assert.equal(plDone.items[1].trackCount, 42);

    const qStep1 = run("room.queueNext", { roomId: "room:123", trackId: "303" }, { session: ticket });
    const qStep2 = run("room.queueNext", { roomId: "room:123", trackId: "303" }, {
        session: ticket,
        continuation: qStep1.continuation,
        body: { code: 200, profile: { userId: 99 } }
    });
    const qStep3 = run("room.queueNext", { roomId: "room:123", trackId: "303" }, {
        session: ticket,
        continuation: qStep2.continuation,
        body: {
            code: 200,
            data: {
                playCommand: { targetSongId: 101, serverSeq: 1 },
                playlist: {
                    displayList: { result: [101, 202] },
                    randomList: { result: [202, 101] },
                    version: [{ userId: "99", version: 3 }]
                }
            }
        }
    });
    const queuedParam = JSON.parse(payload(qStep3.request).playlistParam);
    assert.deepEqual(queuedParam.displayList, ["101", "303", "202"]);
    assert.deepEqual(queuedParam.randomList, ["202", "101", "303"]);
    assert.equal(queuedParam.version[0].version, 4);
    const qDone = run("room.queueNext", { roomId: "room:123", trackId: "303" }, {
        session: ticket,
        continuation: qStep3.continuation,
        body: { code: 200, data: { result: true } }
    });
    assert.deepEqual(qDone, { type: "queued", trackId: "303" });
});

test("wrHost fast path uses native crypto, parallel httpAll, and userId cache across room calls", () => {
    const seenPaths = [];
    const batchCounts = [];
    const cacheMap = new Map();

    function makeHost(responder) {
        return {
            version: 1,
            http(req) {
                payload(req);
                const path = new URL(req.url).pathname;
                seenPaths.push(path);
                return responder(path, req);
            },
            httpAll(reqs) {
                batchCounts.push(reqs.length);
                return reqs.map(req => {
                    payload(req);
                    const path = new URL(req.url).pathname;
                    seenPaths.push(path);
                    return responder(path, req);
                });
            },
            crypto: {
                md5(text) {
                    return createHash("md5").update(String(text)).digest("hex");
                },
                aesEcbEncryptHex(text, key) {
                    const cipher = createCipheriv("aes-128-ecb", Buffer.from(String(key)), null);
                    return Buffer.concat([cipher.update(String(text)), cipher.final()]).toString("hex").toUpperCase();
                }
            },
            cache: {
                get(k) { return cacheMap.has(k) ? cacheMap.get(k) : null; },
                set(k, v) { cacheMap.set(k, v); },
                remove(k) { cacheMap.delete(k); }
            }
        };
    }

    const sandbox = vm.createContext({
        wrHost: makeHost(path => {
            if (path === "/eapi/v1/discovery/recommend/resource") {
                return {
                    status: 200, headers: {}, body: JSON.stringify({
                        code: 200,
                        recommend: [{ id: 10, name: "日系私人雷达", picUrl: "http://p1.music.126.net/stale.jpg", trackCount: 55 }]
                    })
                };
            }
            if (path === "/eapi/v3/discovery/recommend/songs") {
                return { status: 200, headers: {}, body: JSON.stringify({ code: 200, data: { dailySongs: [{ id: 1, name: "Daily", al: { picUrl: "http://p1.music.126.net/daily.jpg" } }] } }) };
            }
            if (path === "/eapi/play-record/song/list") {
                return {
                    status: 200, headers: {}, body: JSON.stringify({
                        code: 200,
                        data: {
                            total: 45,
                            list: [{
                                data: { id: 505, name: "最近曲目", ar: [{ name: "歌手X" }], al: { picUrl: "http://p1.music.126.net/recent.jpg" } }
                            }]
                        }
                    })
                };
            }
            if (path === "/eapi/v6/playlist/detail") {
                return {
                    status: 200, headers: {}, body: JSON.stringify({
                        code: 200,
                        playlist: {
                            id: 10,
                            name: "日系私人雷达｜最懂你的日系推荐",
                            coverImgUrl: "http://p2.music.126.net/fresh.jpg",
                            creator: { nickname: "云音乐官方歌单" },
                            trackCount: 35
                        }
                    })
                };
            }
            if (path === "/eapi/w/nuser/account/get") {
                return { status: 200, headers: {}, body: JSON.stringify({ code: 200, profile: { userId: 777 } }) };
            }
            if (path === "/eapi/user/playlist") {
                return {
                    status: 200, headers: {}, body: JSON.stringify({
                        code: 200,
                        playlist: [{ id: 88, specialType: 5, name: "我喜欢的音乐", coverImgUrl: "http://p1.music.126.net/liked.jpg", trackCount: 84 }]
                    })
                };
            }
            if (path === "/eapi/listen/together/sync/playlist/get") {
                return {
                    status: 200, headers: {}, body: JSON.stringify({
                        code: 200,
                        data: { playCommand: { targetSongId: 101, serverSeq: 1 }, playlist: { displayList: [101], randomList: [101], version: [] } }
                    })
                };
            }
            if (path === "/eapi/listen/together/sync/list/command/report") {
                return { status: 200, headers: {}, body: JSON.stringify({ code: 200, data: { result: true } }) };
            }
            throw new Error("Unexpected path: " + path);
        })
    });
    source.runInContext(sandbox);

    const homeRes = JSON.parse(JSON.stringify(sandbox.wearRipple({ operation: "feed.home", params: {}, session: ticket })));
    assert.equal(homeRes.type, "home");
    assert.deepEqual(batchCounts, [4, 2]);
    // Shortcuts: daily, liked, history
    assert.deepEqual(homeRes.sections[0].cards.map(c => c.id), ["daily", "liked", "history"]);
    assert.equal(homeRes.sections[0].cards[0].artwork, "https://p1.music.126.net/daily.jpg?param=512y512");
    assert.equal(homeRes.sections[0].cards[0].trackCount, 1);
    assert.equal(homeRes.sections[0].cards[1].playlistId, "88");
    assert.equal(homeRes.sections[0].cards[1].artwork, "https://p1.music.126.net/liked.jpg?param=512y512");
    assert.equal(homeRes.sections[0].cards[2].artwork, "https://p1.music.126.net/recent.jpg?param=512y512");
    assert.equal(homeRes.sections[0].cards[2].trackCount, 45);
    // Home playlists match playlist.get detail metadata (cover, title, count)
    assert.equal(homeRes.sections[1].cards[0].playlistId, "10");
    assert.equal(homeRes.sections[1].cards[0].artwork, "https://p2.music.126.net/fresh.jpg?param=512y512");
    assert.equal(homeRes.sections[1].cards[0].trackCount, 35);

    const historyRes = JSON.parse(JSON.stringify(sandbox.wearRipple({
        operation: "playlist.get",
        params: { playlistId: "history" },
        session: ticket
    })));
    assert.equal(historyRes.type, "playlist");
    assert.equal(historyRes.id, "history");
    assert.equal(historyRes.tracks[0].id, "505");

    const plRes = JSON.parse(JSON.stringify(sandbox.wearRipple({ operation: "room.playlists", params: {}, session: ticket })));
    assert.equal(plRes.items[0].id, "daily");
    assert.equal(plRes.items[0].artwork, "https://p1.music.126.net/daily.jpg?param=512y512");
    assert.equal(plRes.items[0].trackCount, 1);
    assert.equal(plRes.items[1].playlistId, "88");

    // Second call (room.queueNext) skips /eapi/w/nuser/account/get thanks to wrHost.cache uid!
    seenPaths.length = 0;
    const queueRes = JSON.parse(JSON.stringify(sandbox.wearRipple({
        operation: "room.queueNext",
        params: { roomId: "room:123", trackId: "303" },
        session: ticket
    })));
    assert.deepEqual(queueRes, { type: "queued", trackId: "303" });
    assert.ok(!seenPaths.includes("/eapi/w/nuser/account/get"));

    // room.control supports progress command with exact positionMs
    const progressSandbox = vm.createContext({});
    source.runInContext(progressSandbox);
    const progressCmd = JSON.parse(JSON.stringify(progressSandbox.wearRipple({
        operation: "room.control",
        params: { roomId: "room:123", action: "progress", trackId: "101", local: { trackId: "101", positionMs: 42500, playing: true } },
        session: ticket
    })));
    const parsedCmd = JSON.parse(payload(progressCmd.request).commandInfo);
    assert.equal(parsedCmd.commandType, "PROGRESS");
    assert.equal(parsedCmd.progress, 42500);
    assert.equal(parsedCmd.playStatus, "PLAY");
});

test("complex search ranks exact artist match first and artist/album operations resolve full details", () => {
    const sandbox = vm.createContext({
        wrHost: {
            crypto: { md5: text => createHash("md5").update(String(text)).digest("hex") },
            http(req) {
                const path = new URL(req.url).pathname;
                if (path === "/api/search/get") {
                    const form = new URLSearchParams(req.body);
                    const type = Number(form.get("type"));
                    if (type === 100) {
                        return { status: 200, body: JSON.stringify({ code: 200, result: {
                            artists: [
                                { id: 44266, name: "Taylor Swift", transNames: ["泰勒·斯威夫特"], albumSize: 40, musicSize: 300, fansSize: 9429510, picId: 109951173321269330, picUrl: "http://p1.music.126.net/ts.jpg" },
                                { id: 122886548, name: "Taylor Swiftt", albumSize: 1, musicSize: 1, fansSize: 28, picId: 0, picUrl: null },
                                { id: 56378718, name: "Taylor Swift.", albumSize: 2, musicSize: 15, fansSize: 1435, picId: 12345, picUrl: "http://p1.music.126.net/fake.jpg" }
                            ],
                            artistCount: 3
                        } }) };
                    }
                    if (type === 10) {
                        return { status: 200, body: JSON.stringify({ code: 200, result: {
                            albums: [{ id: 189, name: "1989", picUrl: "http://p1.music.126.net/1989.jpg", size: 13, publishTime: 1414368000000, artists: [{ name: "Taylor Swift" }] }],
                            albumCount: 1
                        } }) };
                    }
                    if (type === 1000) {
                        return { status: 200, body: JSON.stringify({ code: 200, result: {
                            playlists: [{ id: 777, name: "Taylor Swift 精选合集", coverImgUrl: "http://p1.music.126.net/tspl.jpg", trackCount: 50, creator: { nickname: "云音乐" } }],
                            playlistCount: 1
                        } }) };
                    }
                    return { status: 200, body: JSON.stringify({ code: 200, result: {
                        songs: [{ id: 29482157, name: "Cruel Summer", artists: [{ name: "Taylor Swift" }] }],
                        songCount: 1
                    } }) };
                }
                if (path === "/eapi/v3/song/detail") {
                    return { status: 200, body: JSON.stringify({ code: 200, songs: [
                        { id: 29482157, name: "Cruel Summer", ar: [{ name: "Taylor Swift" }], al: { picUrl: "http://p2.music.126.net/cs.jpg" } }
                    ] }) };
                }
                if (path === "/eapi/v1/artist/44266") {
                    return { status: 200, body: JSON.stringify({ code: 200, artist: {
                        id: 44266, name: "Taylor Swift", transNames: ["泰勒·斯威夫特"],
                        picUrl: "http://p1.music.126.net/ts.jpg", briefDesc: "American singer-songwriter.",
                        musicSize: 300, albumSize: 40, followed: false
                    }, hotSongs: [
                        { id: 29482157, name: "Cruel Summer", ar: [{ name: "Taylor Swift" }], al: { picUrl: "http://p2.music.126.net/cs.jpg" } }
                    ] }) };
                }
                if (path === "/eapi/artist/albums/44266") {
                    return { status: 200, body: JSON.stringify({ code: 200, hotAlbums: [
                        { id: 189, name: "1989", picUrl: "http://p1.music.126.net/1989.jpg", size: 13, publishTime: 1414368000000, artists: [{ name: "Taylor Swift" }] }
                    ], more: true }) };
                }
                if (path === "/eapi/artist/follow/count/get") {
                    return { status: 200, body: JSON.stringify({ code: 200, data: { fansCnt: 1234567, isFollow: true } }) };
                }
                if (path === "/eapi/artist/desc") {
                    return { status: 200, body: JSON.stringify({ code: 200, briefDesc: "Extended bio", introduction: [
                        { ti: "演艺经历", txt: "多次获得格莱美奖项。" }
                    ] }) };
                }
                if (path === "/eapi/v1/album/189") {
                    return { status: 200, body: JSON.stringify({ code: 200, album: {
                        id: 189, name: "1989", picUrl: "http://p1.music.126.net/1989.jpg", publishTime: 1414368000000,
                        artists: [{ name: "Taylor Swift" }]
                    }, songs: [
                        { id: 29482158, name: "Blank Space", ar: [{ name: "Taylor Swift" }], al: { picUrl: "http://p1.music.126.net/1989.jpg" } }
                    ] }) };
                }
                if (path === "/eapi/album/detail/dynamic") {
                    return { status: 200, body: JSON.stringify({ code: 200, isSub: true, commentCount: 88 }) };
                }
                throw new Error("Unexpected path: " + path);
            },
            httpAll(reqs) { return reqs.map(r => this.http(r)); }
        }
    });
    source.runInContext(sandbox);

    const search = JSON.parse(JSON.stringify(sandbox.wearRipple({
        operation: "catalog.search",
        params: { query: "Taylor Swift", scope: "all", limit: 20, offset: 0 },
        session: ticket
    })));
    assert.equal(search.type, "search");
    assert.equal(search.items[0].type, "artist");
    assert.equal(search.items[0].id, "44266");
    assert.equal(search.items[0].name, "Taylor Swift");
    assert.equal(search.items.filter(i => i.type === "artist").length, 1);
    assert.ok(search.items.some(i => i.type === "album" && i.id === "189"));
    assert.ok(!search.items.some(i => i.type === "playlist"));
    assert.ok(search.items.some(i => i.type === "track" && i.id === "29482157"));

    const playlistSearch = JSON.parse(JSON.stringify(sandbox.wearRipple({
        operation: "catalog.search",
        params: { query: "Taylor Swift", scope: "playlists", limit: 20, offset: 0 },
        session: ticket
    })));
    assert.ok(playlistSearch.items.some(i => i.type === "playlist" && i.id === "777"));

    const artist = JSON.parse(JSON.stringify(sandbox.wearRipple({
        operation: "catalog.artist",
        params: { artistId: "44266" },
        session: ticket
    })));
    assert.equal(artist.type, "artist");
    assert.equal(artist.name, "Taylor Swift");
    assert.equal(artist.fansCount, 1234567);
    assert.equal(artist.followed, true);
    assert.equal(artist.bio, "Extended bio");
    assert.equal(artist.introductions[0].title, "演艺经历");
    assert.equal(artist.hotSongs[0].id, "29482157");
    assert.equal(artist.albums[0].id, "189");
    assert.equal(artist.hasMoreAlbums, true);

    const album = JSON.parse(JSON.stringify(sandbox.wearRipple({
        operation: "catalog.album",
        params: { albumId: "189" },
        session: ticket
    })));
    assert.equal(album.type, "playlist");
    assert.equal(album.title, "1989");
    assert.equal(album.saved, true);
    assert.equal(album.canSave, true);
    assert.equal(album.commentCount, 88);
    assert.equal(album.resourceId, "189");
    assert.equal(album.resourceKind, "album");
    assert.equal(album.tracks[0].id, "29482158");

    const plSaveReq = run("catalog.collectionSave", { kind: "playlist", id: "1001", saved: true }, { session: ticket });
    assert.equal(new URL(plSaveReq.request.url).pathname, "/weapi/playlist/subscribe");
    assert.equal(new URL(plSaveReq.request.url).hostname, "music.163.com");
    assert.ok(plSaveReq.request.headers.Cookie.includes("MUSIC_U=ticket"));
    assert.ok(plSaveReq.request.headers.Cookie.includes("_ntes_nuid="));
    assert.equal(payload(plSaveReq.request).encSecKey.length, 256);
    const plSaveDone = run("catalog.collectionSave", { kind: "playlist", id: "1001", saved: true }, {
        session: ticket, continuation: plSaveReq.continuation, body: { code: 200 }
    });
    assert.deepEqual(plSaveDone, { type: "collectionSave", kind: "playlist", id: "1001", saved: true });

    const alSaveReq = run("catalog.collectionSave", { kind: "album", id: "album-189", saved: false }, { session: ticket });
    assert.equal(new URL(alSaveReq.request.url).pathname, "/weapi/album/unsub");
    assert.equal(new URL(alSaveReq.request.url).hostname, "music.163.com");
    assert.equal(alSaveReq.request.headers.Referer, "https://music.163.com");
    assert.equal(payload(alSaveReq.request).encSecKey.length, 256);

    const plCommentsReq = run("catalog.comments", { targetType: "playlist", targetId: "1001", offset: 0, limit: 20 }, { session: ticket });
    assert.equal(new URL(plCommentsReq.request.url).pathname, "/eapi/v1/resource/comments/A_PL_0_1001");
    const alCommentsReq = run("catalog.comments", { targetType: "album", targetId: "189", offset: 0, limit: 20 }, { session: ticket });
    assert.equal(new URL(alCommentsReq.request.url).pathname, "/eapi/v1/resource/comments/R_AL_3_189");

    const followReq = run("catalog.artistFollow", { artistId: "44266", follow: true }, { session: ticket });
    assert.equal(new URL(followReq.request.url).pathname, "/weapi/artist/sub");
    assert.equal(new URL(followReq.request.url).hostname, "music.163.com");
    assert.equal(new URL(followReq.request.url).searchParams.get("csrf_token"), "fake_csrf");
    assert.ok(followReq.request.headers.Cookie.includes("MUSIC_U=ticket"));
    assert.equal(payload(followReq.request).encSecKey.length, 256);
    const followDone = run("catalog.artistFollow", { artistId: "44266", follow: true }, {
        session: ticket, continuation: followReq.continuation, body: { code: 200 }
    });
    assert.deepEqual(followDone, { type: "artistFollow", id: "44266", followed: true });

    // Verify fallback WEAPI key pair when BigInt is unavailable in a constrained JS engine
    const noBigIntSandbox = vm.createContext({ BigInt: undefined });
    source.runInContext(noBigIntSandbox);
    const fallbackFollowReq = JSON.parse(JSON.stringify(noBigIntSandbox.wearRipple({
        operation: "catalog.artistFollow",
        params: { artistId: "44266", follow: true },
        session: ticket
    })));
    const fallbackForm = payload(fallbackFollowReq.request);
    assert.equal(
        fallbackForm.encSecKey,
        "35701388baf89fed412e11269b9c76625d095ecaf17f03fa018abe19ea2d38b949debf242ee39a71ca1f6cda71b1b86a45aa909ee27f7e78e267d34e732f0de948206c3340a788d0003372183e2f753c1f78b66ac23d134ac1fc9b993156520ea826b8aa89a962d4491b4b8d7e08738e1da9b07aa39bf4a7ef0b1c210728cd52"
    );
    const iv = Buffer.from("0102030405060708");
    const step2Decipher = createDecipheriv("aes-128-cbc", Buffer.from("0123456789abcdef"), iv);
    const innerBase64 = Buffer.concat([
        step2Decipher.update(Buffer.from(fallbackForm.params, "base64")),
        step2Decipher.final()
    ]).toString("utf8");
    const step1Decipher = createDecipheriv("aes-128-cbc", Buffer.from("0CoJUm6Qyw8W8jud"), iv);
    const decryptedWeapi = JSON.parse(Buffer.concat([
        step1Decipher.update(Buffer.from(innerBase64, "base64")),
        step1Decipher.final()
    ]).toString("utf8"));
    assert.deepEqual(decryptedWeapi, {
        artistId: "44266",
        artistIds: "[\"44266\"]",
        csrf_token: "fake_csrf"
    });
});

test("song comments fetch, reply preview, send, and like operations work", () => {
    const fetchReq = run("catalog.comments", { trackId: "29482157", offset: 0, limit: 20 }, { session: ticket });
    assert.equal(new URL(fetchReq.request.url).pathname, "/eapi/v1/resource/comments/R_SO_4_29482157");
    const list = run("catalog.comments", { trackId: "29482157", offset: 0, limit: 20 }, {
        session: ticket,
        continuation: fetchReq.continuation,
        body: {
            code: 200,
            total: 42,
            more: true,
            hotComments: [{
                commentId: 9001,
                content: "神曲",
                timeStr: "2023-08-01",
                likedCount: 1500,
                liked: true,
                showFloorComment: { replyCount: 14 },
                ipLocation: { location: "北京" },
                user: { userId: 11, nickname: "乐迷A", avatarUrl: "http://p1.music.126.net/u1.jpg", vipType: 11 }
            }],
            comments: [{
                commentId: 9002,
                content: "确实好听",
                timeStr: "昨天 12:00",
                likedCount: 3,
                liked: false,
                beReplied: [{ commentId: 9001, content: "神曲", user: { nickname: "乐迷A" } }],
                user: { userId: 12, nickname: "乐迷B", vipType: 0 }
            }]
        }
    });
    assert.equal(list.type, "comments");
    assert.equal(list.total, 42);
    assert.equal(list.hot[0].id, "9001");
    assert.equal(list.hot[0].replyCount, 14);
    assert.equal(list.hot[0].location, "北京");
    assert.equal(list.hot[0].user.vip, true);
    assert.equal(list.comments[0].replyTo.name, "乐迷A");
    assert.equal(list.hasMore, true);
    assert.equal(list.canComment, true);

    const floorReq = run("catalog.comments", { trackId: "29482157", parentCommentId: "9001", limit: 20 }, { session: ticket });
    assert.equal(new URL(floorReq.request.url).pathname, "/eapi/resource/comment/floor/get");
    assert.equal(payload(floorReq.request).parentCommentId, "9001");
    const floorRes = run("catalog.comments", { trackId: "29482157", parentCommentId: "9001", limit: 20 }, {
        session: ticket,
        continuation: floorReq.continuation,
        body: {
            code: 200,
            data: {
                totalCount: 14,
                hasMore: true,
                comments: [{
                    commentId: 9010,
                    content: "同感！",
                    timeStr: "刚刚",
                    likedCount: 5,
                    liked: false,
                    user: { userId: 13, nickname: "乐迷C" }
                }]
            }
        }
    });
    assert.equal(floorRes.type, "comments");
    assert.equal(floorRes.total, 14);
    assert.equal(floorRes.comments[0].id, "9010");
    assert.equal(floorRes.hasMore, true);

    const reportReq = run("media.reportPlay", {
        trackId: "29482157",
        title: "Cruel Summer",
        artist: "Taylor Swift",
        durationMs: 178000,
        playedMs: 12000
    }, { session: ticket });
    assert.equal(new URL(reportReq.request.url).pathname, "/eapi/feedback/weblog");
    const logs = JSON.parse(payload(reportReq.request).logs);
    assert.equal(logs[0].action, "play");
    assert.equal(logs[0].json.id, 29482157);
    assert.equal(logs[0].json.time, 178);
    const reportDone = run("media.reportPlay", {
        trackId: "29482157"
    }, { session: ticket, continuation: reportReq.continuation, body: { code: 200 } });
    assert.deepEqual(reportDone, { type: "reported", id: "29482157", synced: true });

    assert.throws(() => run("catalog.commentSend", { trackId: "29482157", content: "hi" }), /Sign-in required/);
    const addReq = run("catalog.commentSend", { trackId: "29482157", content: "好听" }, { session: ticket });
    assert.equal(new URL(addReq.request.url).pathname, "/eapi/resource/comments/add");
    assert.equal(payload(addReq.request).threadId, "R_SO_4_29482157");
    const addRes = run("catalog.commentSend", { trackId: "29482157", content: "好听" }, {
        session: ticket,
        continuation: addReq.continuation,
        body: { code: 200, comment: { commentId: 9003, content: "好听", user: { userId: 99, nickname: "我" } } }
    });
    assert.equal(addRes.type, "commentSent");
    assert.equal(addRes.comment.id, "9003");

    const replyReq = run("catalog.commentSend", { trackId: "29482157", commentId: "9001", content: "赞同" }, { session: ticket });
    assert.equal(new URL(replyReq.request.url).pathname, "/eapi/resource/comments/reply");
    assert.equal(payload(replyReq.request).commentId, "9001");

    const likeReq = run("catalog.commentLike", { trackId: "29482157", commentId: "9001", like: true }, { session: ticket });
    assert.equal(new URL(likeReq.request.url).pathname, "/eapi/v1/comment/like");
    const likeRes = run("catalog.commentLike", { trackId: "29482157", commentId: "9001", like: true }, {
        session: ticket, continuation: likeReq.continuation, body: { code: 200 }
    });
    assert.deepEqual(likeRes, { type: "commentLiked", id: "9001", liked: true });
});

test("track like status, toggle like, and share link operations work", () => {
    const signedOutCheck = run("catalog.trackLiked", {
        trackId: "29482157",
        title: "Cruel Summer",
        artist: "Taylor Swift"
    });
    assert.deepEqual(signedOutCheck, {
        type: "trackLiked",
        id: "29482157",
        liked: false,
        canLike: false,
        shareUrl: "https://music.163.com/song?id=29482157",
        shareText: "分享 Taylor Swift 的单曲《Cruel Summer》 https://music.163.com/song?id=29482157 (来自@网易云音乐)"
    });

    const checkReq = run("catalog.trackLiked", {
        trackId: "29482157",
        title: "Cruel Summer",
        artist: "Taylor Swift"
    }, { session: ticket });
    assert.equal(new URL(checkReq.request.url).pathname, "/eapi/song/like/check");
    assert.equal(payload(checkReq.request).trackIds, "[29482157]");

    const checkLiked = run("catalog.trackLiked", {
        trackId: "29482157",
        title: "Cruel Summer",
        artist: "Taylor Swift"
    }, {
        session: ticket,
        continuation: checkReq.continuation,
        body: { code: 200, ids: [29482157] }
    });
    assert.equal(checkLiked.type, "trackLiked");
    assert.equal(checkLiked.liked, true);
    assert.equal(checkLiked.canLike, true);
    assert.equal(checkLiked.shareUrl, "https://music.163.com/song?id=29482157");

    assert.throws(() => run("catalog.trackLike", { trackId: "29482157", liked: true }), /Sign-in required/);
    const likeSongReq = run("catalog.trackLike", { trackId: "29482157", liked: true }, { session: ticket });
    assert.equal(new URL(likeSongReq.request.url).pathname, "/eapi/radio/like");
    const likePayload = payload(likeSongReq.request);
    assert.equal(likePayload.trackId, "29482157");
    assert.equal(likePayload.like, true);
    assert.equal(likePayload.alg, "itembased");
    assert.equal(likePayload.time, "3");
    const likeSongRes = run("catalog.trackLike", { trackId: "29482157", liked: true }, {
        session: ticket,
        continuation: likeSongReq.continuation,
        body: { code: 200 }
    });
    assert.deepEqual(likeSongRes, { type: "trackLiked", id: "29482157", liked: true, canLike: true });

    const unlikeSongReq = run("catalog.trackLike", { trackId: "29482157", liked: false }, { session: ticket });
    assert.equal(payload(unlikeSongReq.request).like, false);
    const unlikeSongRes = run("catalog.trackLike", { trackId: "29482157", liked: false }, {
        session: ticket,
        continuation: unlikeSongReq.continuation,
        body: { code: 200 }
    });
    assert.deepEqual(unlikeSongRes, { type: "trackLiked", id: "29482157", liked: false, canLike: true });

    const shareRes = run("catalog.trackShare", {
        trackId: "29482157",
        title: "Cruel Summer",
        artist: "Taylor Swift"
    });
    assert.deepEqual(shareRes, {
        type: "trackShare",
        id: "29482157",
        shareUrl: "https://music.163.com/song?id=29482157",
        shareText: "分享 Taylor Swift 的单曲《Cruel Summer》 https://music.163.com/song?id=29482157 (来自@网易云音乐)"
    });

    const detailReq = run("catalog.trackDetail", { trackId: "29482157" }, { session: ticket });
    assert.equal(new URL(detailReq.request.url).pathname, "/eapi/v3/song/detail");
    const detailRes = run("catalog.trackDetail", { trackId: "29482157" }, {
        session: ticket,
        continuation: detailReq.continuation,
        body: {
            code: 200,
            songs: [{
                id: 29482157,
                name: "Cruel Summer",
                no: 2,
                cd: "01",
                publishTime: 1566518400000,
                ar: [{ name: "Taylor Swift" }],
                al: { id: 189, name: "Lover", picUrl: "http://p1.music.126.net/lover.jpg" }
            }]
        }
    });
    assert.equal(detailRes.type, "trackDetail");
    assert.equal(detailRes.album, "Lover");
    assert.equal(detailRes.trackNumber, 2);
    assert.equal(detailRes.discNumber, 1);
    assert.equal(detailRes.year, "2019");

    assert.throws(() => run("library.savedAlbums"), /Sign-in required/);
    const savedAlbumsReq = run("library.savedAlbums", { offset: 0, limit: 20 }, { session: ticket });
    assert.equal(new URL(savedAlbumsReq.request.url).pathname, "/weapi/album/sublist");
    const savedAlbumsRes = run("library.savedAlbums", { offset: 0, limit: 20 }, {
        session: ticket,
        continuation: savedAlbumsReq.continuation,
        body: {
            code: 200,
            count: 2,
            hasMore: false,
            data: [
                { id: 189, name: "1989", size: 13, picUrl: "http://p1.music.126.net/1989.jpg", artists: [{ name: "Taylor Swift" }] }
            ]
        }
    });
    assert.equal(savedAlbumsRes.type, "savedAlbums");
    assert.equal(savedAlbumsRes.total, 2);
    assert.equal(savedAlbumsRes.albums[0].id, "189");
    assert.equal(savedAlbumsRes.albums[0].title, "1989");
});
