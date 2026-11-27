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
    assert.throws(() => run("account.poll", challenge.poll.params, { body: { code: 803 } }));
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
    const play = run(operation, params);
    assert.deepEqual(play.tracks.map(track => track.id), ["101", "102"]);
    assert.equal(play.index, 1);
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
