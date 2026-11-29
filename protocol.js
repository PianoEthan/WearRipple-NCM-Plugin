"use strict";

// Wire layout and client profile follow libncm 06db142e1d7f1ad1c23d187dcad593a009faad68,
// src/protocol.cpp. Cryptographic primitives are the unmodified CryptoJS modules.
const eapiOrigin = "https://interfacepc.music.163.com";
const weapiOrigin = "https://music.163.com";
const desktopUserAgent = "Mozilla/5.0 (Windows NT 10.0; WOW64) AppleWebKit/537.36 (KHTML, like Gecko) Safari/537.36 Chrome/91.0.4472.164 NeteaseMusicDesktop/3.0.18.203152";
const webUserAgent = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36 Edg/124.0.0.0";
const weapiPresetKey = "0CoJUm6Qyw8W8jud";
const weapiIv = "0102030405060708";
const weapiFallbackKey = "0123456789abcdef";
const weapiFallbackEncSecKey = "35701388baf89fed412e11269b9c76625d095ecaf17f03fa018abe19ea2d38b949debf242ee39a71ca1f6cda71b1b86a45aa909ee27f7e78e267d34e732f0de948206c3340a788d0003372183e2f753c1f78b66ac23d134ac1fc9b993156520ea826b8aa89a962d4491b4b8d7e08738e1da9b07aa39bf4a7ef0b1c210728cd52";
const weapiModulusHex = "00e0b509f6259df8642dbc35662901477df22677ec152b5ff68ace615bb7b725152b3ab17a876aea8a5aa76d2e417629ec4ee341f56135fccf695280104e0312ecbda92557c93870114af6c9d05c4f7f0c3685b7a46bee255932575cce10b424d813cfe4875d3e82047b97ddef52741d546b8e289dc6935b3ece0462db0a22b8e7";
const weapiAlphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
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
                "User-Agent": desktopUserAgent,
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

function weapiRsaEncrypt(secretKey) {
    if (typeof BigInt !== "function") return weapiFallbackEncSecKey;
    const mod = BigInt("0x" + weapiModulusHex);
    let hex = "";
    for (let i = secretKey.length - 1; i >= 0; i--) {
        hex += secretKey.charCodeAt(i).toString(16).padStart(2, "0");
    }
    const base = BigInt("0x" + hex) % mod;
    let x = base;
    for (let i = 0; i < 16; i++) x = (x * x) % mod;
    return ((x * base) % mod).toString(16).padStart(256, "0");
}

function weapiAesCbcBase64(text, keyText) {
    const encrypted = CryptoJS.AES.encrypt(
        CryptoJS.enc.Utf8.parse(text),
        CryptoJS.enc.Utf8.parse(keyText),
        {
            iv: CryptoJS.enc.Utf8.parse(weapiIv),
            mode: CryptoJS.mode.CBC,
            padding: CryptoJS.pad.Pkcs7
        }
    );
    return encrypted.ciphertext.toString(CryptoJS.enc.Base64);
}

function weapi(path, values, context, continuation = {}, fixedKey = null) {
    const { device, cookies } = context;
    const csrf = cookies.__csrf ?? "";
    const secretKey = fixedKey || (typeof BigInt === "function"
        ? Array.from({ length: 16 }, () => weapiAlphabet[Math.floor(Math.random() * weapiAlphabet.length)]).join("")
        : weapiFallbackKey);
    const bodyJson = JSON.stringify({ ...values, csrf_token: csrf });
    const params = weapiAesCbcBase64(weapiAesCbcBase64(bodyJson, weapiPresetKey), secretKey);
    const encSecKey = secretKey === weapiFallbackKey ? weapiFallbackEncSecKey : weapiRsaEncrypt(secretKey);
    const rawId = String(device.id || "").toLowerCase().replace(/[^0-9a-f]/g, "");
    const nuid = (rawId + "0123456789abcdef0123456789abcdef").slice(0, 32);
    const wnmcidPrefix = Array.from({ length: 6 }, (_, idx) =>
        String.fromCharCode(97 + (parseInt(nuid[idx] || "0", 16) % 26))
    ).join("");
    const wnmcid = `${wnmcidPrefix}.${Number(device.buildver || 1768990079) * 1000}.01.0`;
    const cookieParts = [
        ["os", "pc"],
        ["appver", "3.0.18.203152"],
        ["osver", "Microsoft-Windows-10-Professional-build-22631-64bit"],
        ["channel", "netease"],
        ["versioncode", "6006066"],
        ["resolution", "2268x1080"],
        ["deviceId", device.id],
        ["ntes_kaola_ad", "1"],
        ["_ntes_nuid", nuid],
        ["WNMCID", wnmcid],
        ["WEVNSM", "1.0.0"]
    ];
    for (const key of ["MUSIC_U", "MUSIC_A", "__csrf", "NMTID"]) {
        if (cookies[key]) cookieParts.push([key, cookies[key]]);
    }
    const wirePath = path.replace(/^\/api\//, "/weapi/") +
        (csrf ? "?csrf_token=" + encodeURIComponent(csrf) : "");
    return {
        type: "http",
        request: {
            method: "POST",
            url: weapiOrigin + wirePath,
            headers: {
                "Content-Type": "application/x-www-form-urlencoded",
                "Referer": weapiOrigin,
                "User-Agent": webUserAgent,
                "Cookie": cookieParts.map(([k, v]) => k + "=" + v).join("; ")
            },
            body: "params=" + encodeURIComponent(params) + "&encSecKey=" + encodeURIComponent(encSecKey)
        },
        continuation
    };
}

function weapiAccountRequest(path, values, session, continuation = {}) {
    return weapi(path, values, credentials(session), continuation);
}
