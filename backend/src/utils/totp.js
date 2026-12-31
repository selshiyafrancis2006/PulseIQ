// Time-based one-time codes (RFC 6238): SHA-1, 6 digits, 30 second steps,
// which is what authenticator apps expect.
const crypto = require('crypto');

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STEP_SECONDS = 30;

function base32Encode(buffer) {
    let bits = '';
    for (const byte of buffer) bits += byte.toString(2).padStart(8, '0');
    return (bits.match(/.{1,5}/g) || [])
        .map((chunk) => ALPHABET[parseInt(chunk.padEnd(5, '0'), 2)])
        .join('');
}

function base32Decode(text) {
    let bits = '';
    for (const char of text.replace(/=+$/, '').toUpperCase()) {
        const value = ALPHABET.indexOf(char);
        if (value === -1) throw new Error('Invalid base32');
        bits += value.toString(2).padStart(5, '0');
    }
    return Buffer.from((bits.match(/.{8}/g) || []).map((byte) => parseInt(byte, 2)));
}

function codeAt(secret, step) {
    const counter = Buffer.alloc(8);
    counter.writeBigUInt64BE(BigInt(step));
    const digest = crypto.createHmac('sha1', base32Decode(secret)).update(counter).digest();
    const offset = digest[digest.length - 1] & 0x0f;
    const number = digest.readUInt32BE(offset) & 0x7fffffff;
    return String(number % 1000000).padStart(6, '0');
}

// The step the code belongs to, or null. One step either side allows for clocks
// that differ a little.
function matchingStep(secret, code, now = Date.now()) {
    if (!/^\d{6}$/.test(code)) return null;
    const current = Math.floor(now / 1000 / STEP_SECONDS);

    for (const step of [current, current - 1, current + 1]) {
        if (crypto.timingSafeEqual(Buffer.from(codeAt(secret, step)), Buffer.from(code))) return step;
    }

    return null;
}

const generateSecret = () => base32Encode(crypto.randomBytes(20));

module.exports = { base32Encode, base32Decode, codeAt, matchingStep, generateSecret, STEP_SECONDS };
