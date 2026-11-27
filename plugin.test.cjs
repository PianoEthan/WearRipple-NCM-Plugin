const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { test } = require("node:test");
const vm = require("node:vm");

const manifest = JSON.parse(readFileSync("manifest.json"));
const source = new vm.Script(readFileSync("index.js", "utf8"));

function run(operation, params = {}, { session, body, headers = {}, continuation } = {}) {
    assert.ok(manifest.operations.includes(operation));
    const sandbox = vm.createContext({});
    source.runInContext(sandbox);
    const response = body && { status: 200, body: JSON.stringify(body), headers };
    return JSON.parse(JSON.stringify(sandbox.wearRipple({ operation, params, session, response, continuation })));
}

test("QR challenge polls until a session is issued; the cookie stays out of the page", () => {
    const challenge = run("account.login", {}, { body: { code: 200, unikey: "test=key" } });
    assert.equal(challenge.poll.params.key, "test=key");
    assert.equal(challenge.blocks[1].value, "https://music.163.com/login?codekey=test%3Dkey");
    assert.ok(run("account.poll", challenge.poll.params, { body: { code: 802 } }).poll);
    assert.equal(run("account.poll", challenge.poll.params, { body: { code: 800 } }).poll, undefined);
    const result = run("account.poll", challenge.poll.params, {
        body: { code: 803 },
        headers: { "set-cookie": ["OTHER=ignored", "MUSIC_U=opaque_ticket; Path=/; Secure"] }
    });
    assert.equal(result.type, "session");
    assert.equal(result.value, "opaque_ticket");
    assert.ok(!JSON.stringify(result.page).includes("opaque_ticket"));
    assert.equal(run("account.logout").value, null);
    const missing = run("account.poll", challenge.poll.params, { body: { code: 803 } });
    assert.equal(missing.type, "page");
    assert.equal(missing.blocks[0].text, "登录未完成，请重试");
    assert.equal(missing.blocks[1].action.operation, "account.login");
});

test("confirmed QR login accepts raw API inline cookie formats without exposing the credential", () => {
    const cookies = [
        { cookieSet: ["OTHER=ignored; Path=/", "MUSIC_U=inline_ticket; Path=/; HttpOnly"] },
        { cookie: "__csrf=test_csrf; MUSIC_U=inline_ticket; OTHER=ignored" },
        { cookie: ["__csrf=test_csrf", "MUSIC_U=inline_ticket; Path=/"] }
    ];
    for (const cookie of cookies) {
        const result = run("account.poll", { key: "test-key" }, { body: { code: 803, ...cookie } });
        assert.equal(result.type, "session");
        assert.equal(result.value, "inline_ticket");
        assert.ok(!JSON.stringify(result.page).includes("inline_ticket"));
        assert.ok(result.page.blocks.some(block => block.action?.operation === "account.logout"));
    }
});

test("QR login reports service refusal and never saves a missing or unsafe credential", () => {
    for (const cookie of ["MUSIC_U=", "MUSIC_U=bad\r\nInjected: yes", "OTHER=not_a_credential"]) {
        const result = run("account.poll", { key: "test-key" }, { body: { code: 803, cookie } });
        assert.equal(result.type, "page");
        assert.equal(result.value, undefined);
        assert.equal(result.blocks[1].action.operation, "account.login");
    }
    const refused = run("account.poll", { key: "test-key" }, { body: { code: 8821, message: "untrusted server text" } });
    assert.equal(refused.blocks[0].text, "网易云登录失败（8821）");
    assert.ok(!JSON.stringify(refused).includes("untrusted server text"));
    const scanned = run("account.poll", { key: "test-key" }, { body: { code: "802" } });
    assert.ok(scanned.poll);
});

test("search builds a playable queue and sends authentication only to NetEase", () => {
    const request = run("catalog.search", { query: "测试" }, { session: "ticket" }).request;
    assert.equal(new URL(request.url).hostname, "music.163.com");
    assert.equal(request.headers.Cookie, "MUSIC_U=ticket");
    assert.equal(new URLSearchParams(request.body).get("s"), "测试");
    const page = run("catalog.search", { query: "测试" }, { body: {
        code: 200, result: { songs: [{ id: 101, name: "曲甲", artists: [{ name: "乐队" }] },
            { id: 102, name: "曲乙", artists: [] }] }
    } });
    const { operation, params } = page.blocks[1].action;
    const track = run(operation, params);
    assert.equal(track.blocks.find(block => block.type === "offline.track").track.id, "102");
    const play = run(track.edgeAction.action.operation, track.edgeAction.action.params);
    assert.deepEqual(play.tracks.map(track => track.id), ["101", "102"]);
    assert.equal(play.index, 1);
});

test("offline download is separate from streaming, requires authenticated provider approval", () => {
    const params = { trackId: "101" };
    assert.ok(run("ui.open").blocks.some(block => block.type === "offline.library"));
    assert.equal(run("media.download", params).type, "unavailable");
    const request = run("media.download", params, { session: "ticket" }).request;
    assert.equal(new URL(request.url).pathname, "/api/song/enhance/download/url/v1");
    assert.equal(request.headers.Cookie, "MUSIC_U=ticket");
    const finish = (data, code = 200) => run("media.download", params, { session: "ticket", body: { code, data } });
    const allowed = { id: 101, code: 200, url: "https://m10.music.126.net/authorized.mp3" };
    assert.equal(finish(allowed).type, "download");
    assert.equal(finish(null, 301).type, "unavailable");
    assert.equal(finish({ ...allowed, code: 404 }).type, "unavailable");
    assert.equal(finish({ ...allowed, id: 102 }).type, "unavailable");
    assert.equal(finish({ ...allowed, freeTrialInfo: {} }).type, "unavailable");
});

test("resolve rejects previews and unknown hosts; no account data travels with the stream", () => {
    const valid = { id: 101, code: 200, url: "http://m701.music.126.net/track.mp3", freeTrialInfo: null };
    const finish = row => run("media.resolve", { trackId: "101" }, { body: { code: 200, data: [row] }, session: "ticket" });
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
        session: "ticket", body, continuation: last?.continuation
    });
    let step = request();
    assert.equal(new URL(step.request.url).pathname, "/api/listen/together/room/create");
    step = request(step, { code: 200, data: { roomInfo: info } });
    assert.equal(new URL(step.request.url).pathname, "/api/nuser/account/get");
    step = request(step, { code: 200, profile: { userId: 99 } });
    const queue = JSON.parse(new URLSearchParams(step.request.body).get("playlistParam"));
    assert.deepEqual(queue.displayList, ["101", "102"]);
    step = request(step, { code: 200 });
    const command = JSON.parse(new URLSearchParams(step.request.body).get("commandInfo"));
    assert.equal(command.commandType, "GOTO");
    assert.equal(command.targetSongId, "102");
    const room = request(step, { code: 200 });
    assert.equal(room.type, "room");
    assert.deepEqual(room.members, ["开房人"]);
});

test("joining uses a direct invite; room synchronization uses heartbeat and authoritative playback", () => {
    const info = { roomId: "room:123", creatorId: 99, roomUsers: [{ userId: 99, nickname: "开房人" }] };
    const invite = { invite: "https://st.music.163.com/listen-together/share?roomId=room%3A123&inviterId=99&songId=101" };
    assert.throws(() => run("room.join", { invite: "https://other.com/" }, { session: "ticket" }));
    const check = run("room.join", invite, { session: "ticket" });
    assert.match(check.request.url, /\/room\/check$/);
    const join = run("room.join", invite, { session: "ticket", body: { code: 200, data: { joinable: true } },
        continuation: check.continuation });
    assert.equal(new URLSearchParams(join.request.body).get("inviterId"), "99");
    const joined = run("room.join", invite, { session: "ticket", body: {
        code: 200, data: { roomInfo: info }
    }, continuation: join.continuation });
    assert.equal(joined.id, "room:123");

    const params = { roomId: "room:123", local: { trackId: "101", positionMs: 5000, playing: true },
        knownTracks: [{ id: "101", title: "曲一", artist: "歌手" }] };
    const sync = (last, body) => run("room.sync", params, { session: "ticket", body, continuation: last?.continuation });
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
    const control = run("room.control", { ...params, action: "pause", trackId: "101" }, { session: "ticket" });
    const command = JSON.parse(new URLSearchParams(control.request.body).get("commandInfo"));
    assert.equal(command.commandType, "PAUSE");
    assert.equal(command.progress, 5000);
    const leave = run("room.leave", params, { session: "ticket" });
    assert.equal(run("room.leave", params, { session: "ticket", body: { code: 200 },
        continuation: leave.continuation }).type, "room.closed");
});

test("room queues retain wrapped track IDs and follow the provider's shuffle order", () => {
    const params = { roomId: "room:123", knownTracks: [
        { id: "101", title: "曲一" }, { id: "102", title: "曲二" }, { id: "103", title: "曲三" }
    ] };
    const room = { id: params.roomId, members: [], creator: "99" };
    const finish = playlist => run("room.sync", params, { session: "ticket", continuation: { step: "playlist", room },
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
