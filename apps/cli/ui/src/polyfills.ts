// 局域网通过普通 HTTP（非 localhost）访问时不是安全上下文，浏览器不会提供 crypto.randomUUID。
// getRandomValues 在非安全上下文同样可用，这里补一个等价的 UUID v4 实现，保证工作台能正常启动。
const webCrypto = globalThis.crypto as (Crypto & { randomUUID?: () => string }) | undefined;
if (webCrypto && typeof webCrypto.randomUUID !== "function") {
    Object.defineProperty(webCrypto, "randomUUID", {
        configurable: true,
        writable: true,
        value: () => {
            const bytes = webCrypto.getRandomValues(new Uint8Array(16));
            bytes[6] = (bytes[6] & 0x0f) | 0x40;
            bytes[8] = (bytes[8] & 0x3f) | 0x80;
            const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
            return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
        },
    });
}
