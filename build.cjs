const { readFileSync, mkdirSync, writeFileSync, copyFileSync } = require("node:fs");
const { join } = require("node:path");

function script() {
    const modules = ["core", "enc-base64", "md5", "evpkdf", "cipher-core", "mode-ecb", "aes"];
    return [
        ...modules.map(name => readFileSync(join(__dirname, "vendor/crypto-js", name + ".js"), "utf8")),
        readFileSync(join(__dirname, "protocol.js"), "utf8"),
        readFileSync(join(__dirname, "index.js"), "utf8")
    ].join("\n");
}
module.exports = { script };

if (require.main === module) {
    const directory = join(__dirname, "dist/package");
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, "index.js"), script());
    copyFileSync(join(__dirname, "manifest.json"), join(directory, "manifest.json"));
    copyFileSync(join(__dirname, "menu-icon.svg"), join(directory, "menu-icon.svg"));
    copyFileSync(join(__dirname, "icon.svg"), join(directory, "icon.svg"));
    copyFileSync(join(__dirname, "vendor/crypto-js/LICENSE"), join(directory, "LICENSE"));
    writeFileSync(join(directory, "NOTICE"), "Includes CryptoJS 4.2.0 (MIT), brix/crypto-js, commit 808f499ec789fcd68416328a40b8735a5c962116.\n");
}
