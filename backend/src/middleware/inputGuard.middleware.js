// Refuses input that PostgreSQL cannot store, so it is answered with a 400
// instead of failing inside a query with a 500.

// Largest value of an INTEGER / SERIAL column.
const MAX_ID = 2147483647;

// Query and top-level body fields that carry record IDs.
const ID_FIELDS = [
    'host_id', 'monitor_id', 'rule_id', 'chart_host_id',
    'host_ids', 'monitor_ids', 'channel_ids', 'ids'
];

const reject = (res, message) => res.status(400).json({ error: message, message });

// Iterative, so a deeply nested body cannot overflow the stack.
function hasNullCharacter(input) {
    const pending = [input];

    while (pending.length) {
        const value = pending.pop();

        if (typeof value === 'string') {
            if (value.includes('\0')) return true;
        } else if (value && typeof value === 'object') {
            for (const [key, child] of Object.entries(value)) {
                if (key.includes('\0')) return true;
                pending.push(child);
            }
        }
    }

    return false;
}

const isTooLarge = (value) =>
    (typeof value === 'number' || typeof value === 'string') &&
    Math.abs(Number(value)) > MAX_ID;

function inputGuard(req, res, next) {
    // %00 is the only way a null character can arrive in the path.
    if (req.path.includes('%00') || hasNullCharacter(req.query) || hasNullCharacter(req.body)) {
        return reject(res, 'Input cannot contain null characters');
    }

    for (const source of [req.query, req.body]) {
        if (!source || typeof source !== 'object') continue;

        for (const field of ID_FIELDS) {
            if ([source[field]].flat().some(isTooLarge)) {
                return reject(res, `${field} must be a positive integer`);
            }
        }
    }

    return next();
}

// For numeric router parameters backed by PostgreSQL INTEGER columns.
const idParam = (message = 'Invalid ID', status = 400) => (req, res, next, value) => {
    const text = String(value);
    const number = Number(text);

    if (!/^[1-9]\d*$/.test(text) || !Number.isSafeInteger(number) || number > MAX_ID) {
        return res.status(status).json({ error: message, message });
    }

    return next();
};

module.exports = { inputGuard, idParam, MAX_ID };
