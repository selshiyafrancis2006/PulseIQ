// ISO timestamps in message text, but not ones inside a URL or an identifier.
const ISO = /(?<![\w=/.-])\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})/g;

// Rewrites them in the reader's time zone. Without one the text is unchanged.
function localizeText(text, timeZone) {
    if (!timeZone) return text;

    let format;

    try {
        format = new Intl.DateTimeFormat('en-GB', {
            timeZone,
            year: 'numeric', month: 'short', day: 'numeric',
            hour: '2-digit', minute: '2-digit', second: '2-digit',
            timeZoneName: 'short'
        });
    } catch {
        return text;
    }

    return text.replace(ISO, (match) => {
        const time = Date.parse(match);

        return Number.isNaN(time) ? match : format.format(time);
    });
}

module.exports = { localizeText };
