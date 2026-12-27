const crypto = require('crypto');

const SIGNATURE_HEADER = 'X-PulseIQ-Signature';

const createSigningSecret = () => `whsec_${crypto.randomBytes(32).toString('hex')}`;

// "t=<unix seconds>,v1=<hex HMAC-SHA256 of `${t}.${body}`>". The timestamp is
// signed so a receiver can reject old, replayed requests.
function signatureFor(secret, body, timestamp = Math.floor(Date.now() / 1000)) {
    const digest = crypto
        .createHmac('sha256', secret)
        .update(`${timestamp}.${body}`)
        .digest('hex');

    return `t=${timestamp},v1=${digest}`;
}

module.exports = { SIGNATURE_HEADER, createSigningSecret, signatureFor };
