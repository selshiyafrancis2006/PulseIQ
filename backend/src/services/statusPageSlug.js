// Custom public addresses: /status/<slug>.
const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{1,48}[a-z0-9])$/;

const RESERVED_SLUGS = new Set([
    'admin', 'api', 'app', 'assets', 'auth', 'dashboard', 'feed', 'health',
    'help', 'history', 'incidents', 'login', 'metrics', 'new', 'preview',
    'public', 'pulseiq', 'register', 'rss', 'settings', 'static', 'status',
    'status-page', 'support', 'www'
]);

// Returns why the address cannot be used, or null when it can.
function getSlugError(slug) {
    if (!SLUG_PATTERN.test(slug)) {
        return 'Page address must be 3-50 characters: lowercase letters, numbers and hyphens, not starting or ending with a hyphen';
    }
    if (RESERVED_SLUGS.has(slug)) return 'That page address is reserved';
    return null;
}

module.exports = { getSlugError, RESERVED_SLUGS };
