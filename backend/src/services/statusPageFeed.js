// RSS 2.0 for a status page: one item per incident update, newest first.
const MAX_ITEMS = 50;

// Removes characters XML does not allow at all, then escapes the rest.
const xml = value => String(value)
    .replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

function buildFeed(page, incidents, appUrl) {
    const address = appUrl ? `${appUrl}/status/${page.slug}` : `/status/${page.slug}`;
    const items = incidents
        .flatMap(incident => incident.updates.map(update => ({ incident, update })))
        .sort((a, b) => new Date(b.update.created_at) - new Date(a.update.created_at))
        .slice(0, MAX_ITEMS)
        .map(({ incident, update }) => {
            const services = incident.affected_monitors.map(m => m.name).join(', ');
            const description = services
                ? `${update.message}\n\nAffected: ${services}`
                : update.message;
            return `<item>
<title>${xml(`${incident.title} (${update.status})`)}</title>
<link>${xml(address)}</link>
<guid isPermaLink="false">status-update-${xml(update.id)}</guid>
<pubDate>${new Date(update.created_at).toUTCString()}</pubDate>
<description>${xml(description)}</description>
</item>`;
        });

    return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel>
<title>${xml(page.title)}</title>
<link>${xml(address)}</link>
<description>${xml(page.description || `Incident updates for ${page.title}`)}</description>
${items.join('\n')}
</channel></rss>`;
}

module.exports = { buildFeed };
