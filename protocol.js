"use strict";

// Wire layout and client profile follow libncm 06db142e1d7f1ad1c23d187dcad593a009faad68,
// src/protocol.cpp. Cryptographic primitives are the unmodified CryptoJS modules.
const eapiOrigin = "https://interfacepc.music.163.com";
const cookieValuePattern = /^[a-zA-Z0-9%._~+=/-]{1,4000}$/;

function newDevice() {
    // This is a client identifier, not an authentication key or crypto nonce.
    return { id: Array.from({ length: 52 }, () => Math.floor(Math.random() * 16).toString(16)).join("").toUpperCase(),
        buildver: String(Math.floor(Date.now() / 1000)) };
}

function credentials(session) {
    if (!session) return { device: newDevice(), cookies: {} };
    const context = JSON.parse(session);
    if (!context.device || !context.cookies || !cookieValuePattern.test(context.cookies.MUSIC_U ?? "")) {
        throw new Error("Invalid account session");
    }
    return context;
}

function responseCookies(response, body = {}, previous = {}) {
    const result = { ...previous };
    const inline = typeof body.cookie === "string" ? [body.cookie]
        : Array.isArray(body.cookie) ? body.cookie : [];
    const cookies = [
        ...(response.headers?.["set-cookie"] ?? []).map(line => typeof line === "string" ? line.split(";", 1)[0] : line),
        ...(Array.isArray(body.cookieSet) ? body.cookieSet : []),
        ...inline
    ];
    for (const cookie of cookies) {
        if (typeof cookie !== "string") continue;
        for (const pair of cookie.split(";")) {
            const at = pair.indexOf("=");
            const key = pair.slice(0, at).trim();
            if (at < 1 || !["MUSIC_U", "MUSIC_A", "__csrf", "NMTID"].includes(key)) continue;
            const value = pair.slice(at + 1).trim();
            if (cookieValuePattern.test(value)) result[key] = value;
            else delete result[key];
        }
    }
    return result;
}

function scanContext(device, cookies = {}) {
    // Only anonymous transport state may travel in a page's polling parameters.
    return { device, cookies: Object.fromEntries(Object.entries(cookies)
        .filter(([key]) => ["__csrf", "NMTID"].includes(key))) };
}

function sortedJson(value) {
    return JSON.stringify(value, (_, item) => item && typeof item === "object" && !Array.isArray(item)
        ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
}

function eapi(path, values, context, continuation = {}, extraHeader = null) {
    const { device, cookies } = context;
    const header = {
        osver: "Microsoft-Windows-10-Professional-build-19045-64bit",
        deviceId: device.id, os: "pc", appver: "3.1.17.204416", versioncode: "140", mobilename: "",
        buildver: device.buildver, resolution: "1920x1080", __csrf: cookies.__csrf ?? "", channel: "netease",
        requestId: Date.now() + "_" + String(Math.floor(Math.random() * 10000)).padStart(4, "0"),
        ...(extraHeader || {})
    };
    for (const key of ["MUSIC_U", "MUSIC_A", "NMTID"]) if (cookies[key]) header[key] = cookies[key];
    const json = sortedJson({ ...values, header, e_r: false });
    const hostCrypto = globalThis.wrHost?.crypto;
    const digestInput = "nobody" + path + "use" + json + "md5forencrypt";
    const digest = hostCrypto?.md5
        ? hostCrypto.md5(digestInput)
        : CryptoJS.MD5(digestInput).toString();
    const plaintext = path + "-36cd479b6b5-" + json + "-36cd479b6b5-" + digest;
    const encrypted = hostCrypto?.aesEcbEncryptHex
        ? hostCrypto.aesEcbEncryptHex(plaintext, "e82ckenh8dichen8")
        : CryptoJS.AES.encrypt(plaintext, CryptoJS.enc.Utf8.parse("e82ckenh8dichen8"), {
            mode: CryptoJS.mode.ECB, padding: CryptoJS.pad.Pkcs7
        }).ciphertext.toString(CryptoJS.enc.Hex).toUpperCase();
    return {
        type: "http",
        request: {
            method: "POST", url: eapiOrigin + path.replace(/^\/api\//, "/eapi/"),
            headers: {
                "Content-Type": "application/x-www-form-urlencoded", Accept: "*/*",
                "User-Agent": "NeteaseMusic 9.0.90/5038 (iPhone; iOS 16.2; zh_CN)",
                Cookie: Object.keys(header).sort().map(key => encodeURIComponent(key) + "=" +
                    encodeURIComponent(header[key])).join("; ")
            },
            body: "params=" + encrypted
        },
        continuation
    };
}

function accountRequest(path, values, session, continuation = {}, extraHeader = null) {
    return eapi(path, values, credentials(session), continuation, extraHeader);
}
