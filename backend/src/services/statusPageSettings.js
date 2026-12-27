// Optional Tier 3 settings. A field left out of the request keeps its value.
const isUrl = (value, protocols) => {
    try {
        const url = new URL(value);
        return protocols.includes(url.protocol) && !url.username && !url.password;
    } catch (_) {
        return false;
    }
};

const TEXT_FIELDS = {
    logo_url: [value => isUrl(value, ['https:']), 'logo_url must be an https:// address'],
    accent_color: [value => /^#[0-9a-f]{6}$/i.test(value), 'accent_color must look like #10b981'],
    support_url: [
        value => isUrl(value, ['https:', 'http:', 'mailto:']),
        'support_url must be an http(s) or mailto: address'
    ]
};
const FLAGS = ['show_response_times', 'allow_subscribers'];

function parseOptions(body) {
    const options = {};

    for (const [field, [isValid, error]] of Object.entries(TEXT_FIELDS)) {
        if (body[field] === undefined) continue;
        if (body[field] !== null && typeof body[field] !== 'string') return { error };
        const value = (body[field] || '').trim();
        if (value && (value.length > 500 || !isValid(value))) return { error };
        options[field] = value || null;
    }

    for (const field of FLAGS) {
        if (body[field] === undefined) continue;
        if (typeof body[field] !== 'boolean') return { error: `${field} must be a boolean` };
        options[field] = body[field];
    }

    return { options };
}

module.exports = { parseOptions };
