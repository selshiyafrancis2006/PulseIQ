// Command lines often carry secrets (passwords, tokens, connection strings).
// This removes the obvious ones and cuts the text short. It is a best effort,
// not a guarantee, which is why command lines are only sent when the
// PROCESS_COMMAND_ENABLED flag is turned on.

const MAX_COMMAND_LENGTH = 300;
const MASK = '***';

// A value is either quoted or runs to the next space.
const VALUE = `("[^"]*"|'[^']*'|[^\\s"']+)`;
const SECRET_NAME =
    '(?:pass(?:word|wd|phrase)?|pwd|secret|token|api[-_]?key|access[-_]?key|private[-_]?key|credential|auth|cookie|signature)';

const RULES = [
    // scheme://user:password@host and scheme://token@host
    [/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/?#"']+@/gi, `$1${MASK}@`],
    // Authorization headers, whatever the scheme or length
    [
        /(authorization["']?\s*[:=]\s*["']?(?:bearer|basic|token|apikey|digest)\s+)[^\s"']+/gi,
        `$1${MASK}`
    ],
    // Bearer / Basic credentials without the header name
    [/\b(bearer|basic)\s+[a-z0-9._~+/=-]{8,}/gi, `$1 ${MASK}`],
    // name=value and name: value (PGPASSWORD=x, ?token=x, X-API-Key: x)
    [
        new RegExp(
            `([\\w.-]*${SECRET_NAME}[\\w.-]*["']?\\s*[=:]\\s*)(?!["']?(?:bearer|basic|token|apikey|digest)\\s)${VALUE}`,
            'gi'
        ),
        `$1${MASK}`
    ],
    // --password value, -token value
    [
        new RegExp(`((?:^|\\s)--?[\\w.-]*${SECRET_NAME}[\\w.-]*\\s+)(?!-)${VALUE}`, 'gi'),
        `$1${MASK}`
    ],
    // Short flags that are secrets only for particular tools
    [/\b((?:mysql|mariadb)[\w.-]*\b.*?\s-p)(?!\s)[^\s]+/gi, `$1${MASK}`],
    [/\b(sshpass\s+-p\s*)[^\s]+/gi, `$1${MASK}`],
    [/\b(redis-cli\b.*?\s-a\s+)[^\s]+/gi, `$1${MASK}`],
    [/((?:^|\s)(?:-u|--user)(?:\s+|=)["']?[^\s:"']+:)[^\s"']+/g, `$1${MASK}`],
    // Well-known token formats, wherever they appear
    [
        /\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,}|eyJ[\w-]{8,}\.[\w-]+\.[\w-]+)/g,
        MASK
    ],
    // Long random-looking strings: 32+ characters mixing letters and digits.
    // "/" and "." are left out so file paths survive.
    [
        /(?<![\w+=-])(?=[\w+=-]*\d)(?=[\w+=-]*[A-Za-z])[A-Za-z0-9_+-]{32,}={0,2}(?![\w+=-])/g,
        MASK
    ]
];

// Redacts first and truncates second, so a cut can never leave half a secret
// that no rule recognises any more.
function redactCommand(value, maxLength = MAX_COMMAND_LENGTH) {
    if (typeof value !== 'string') return null;

    // Very long lines are cut before matching to keep the work bounded.
    let text = value
        .slice(0, 4000)
        .replace(/[\u0000-\u001F\u007F]+/g, ' ')
        .trim();

    if (!text) return null;

    for (const [pattern, replacement] of RULES) {
        text = text.replace(pattern, replacement);
    }

    return text.length > maxLength ? `${text.slice(0, maxLength - 1)}\u2026` : text;
}

module.exports = {
    MAX_COMMAND_LENGTH,
    redactCommand
};
