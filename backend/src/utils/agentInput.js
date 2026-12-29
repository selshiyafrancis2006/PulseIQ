function cleanString(value, max = 255) {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed ? trimmed.slice(0, max) : null;
}

function cleanInt(value) {
    return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function cleanDate(value) {
    if (!value) return null;
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

module.exports = {
    cleanString,
    cleanInt,
    cleanDate
};
