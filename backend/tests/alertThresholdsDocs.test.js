const fs = require('fs');
const path = require('path');

// Keeps backend/.env.example and docs/alert-thresholds.md in step with the
// alert settings the code really reads. A setting that is added, renamed or
// removed without updating both files fails here.

const SRC_DIR = path.join(__dirname, '..', 'src');
const ENV_EXAMPLE = path.join(__dirname, '..', '.env.example');
const DOC = path.join(__dirname, '..', '..', 'docs', 'alert-thresholds.md');

const listJsFiles = (dir) => fs.readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) => {
        const full = path.join(dir, entry.name);

        if (entry.isDirectory()) return listJsFiles(full);

        return entry.name.endsWith('.js') ? [full] : [];
    });

const isAlertSetting = (name) => /^ALERT_|^METRIC_ALERT_/.test(name);

const readSettings = () => {
    const patterns = [
        /process\.env\.([A-Z][A-Z0-9_]*)/g,
        /(?:daysFromEnv|intFromEnv)\(\s*['"]([A-Z][A-Z0-9_]*)['"]/g
    ];
    const names = new Set();

    for (const file of listJsFiles(SRC_DIR)) {
        const source = fs.readFileSync(file, 'utf8');

        for (const pattern of patterns) {
            for (const match of source.matchAll(pattern)) {
                if (isAlertSetting(match[1])) names.add(match[1]);
            }
        }
    }

    return [...names].sort();
};

describe('alert thresholds settings are documented', () => {
    const settings = readSettings();
    const envExample = fs.readFileSync(ENV_EXAMPLE, 'utf8');
    const doc = fs.readFileSync(DOC, 'utf8');

    test('the source reads the settings this test expects', () => {
        expect(settings).toEqual(expect.arrayContaining([
            'ALERT_RETENTION_DAYS',
            'ALERT_OUTBOX_RETENTION_DAYS',
            'ALERT_NOTIFY_MAX_ATTEMPTS',
            'ALERT_NOTIFY_RETRY_BASE_SECONDS',
            'ALERT_DURATION_MAX_GAP_SECONDS',
            'METRIC_ALERT_MAX_SAMPLE_AGE_SECONDS'
        ]));
    });

    test.each(settings)('%s is in .env.example', (name) => {
        expect(envExample).toMatch(new RegExp(`^${name}=`, 'm'));
    });

    test.each(settings)('%s is explained in docs/alert-thresholds.md', (name) => {
        expect(doc).toContain(`\`${name}\``);
    });
});
