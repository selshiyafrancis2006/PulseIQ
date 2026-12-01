const fs = require('fs');
const path = require('path');
const { METRIC_NAMES } = require('../src/config/metrics');
const { loadAnomalyConfig } = require('../src/config/anomalyConfig');

// Keeps backend/.env.example and docs/anomaly-detection.md in step with the
// settings the code really reads. A setting that is renamed, added or removed
// in the code without updating both files fails here.

const SRC_DIR = path.join(__dirname, '..', 'src');
const ENV_EXAMPLE = path.join(__dirname, '..', '.env.example');
const DOC_CANDIDATES = [
    path.join(__dirname, '..', 'docs', 'anomaly-detection.md'),
    path.join(__dirname, '..', '..', 'docs', 'anomaly-detection.md')
];

const DOC = DOC_CANDIDATES.find((file) => fs.existsSync(file)) || DOC_CANDIDATES[0];

const PER_METRIC_SUFFIXES = ['DIRECTION', 'MIN_DELTA', 'MIN_RATIO', 'Z_THRESHOLD'];
const isAnomalySetting = (name) => /^(APM_)?ANOMALY_|^BASELINE_/.test(name);

const listJsFiles = (dir) => fs.readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) => {
        const full = path.join(dir, entry.name);

        if (entry.isDirectory()) return listJsFiles(full);

        return entry.name.endsWith('.js') ? [full] : [];
    });

// Every anomaly-related environment variable the source reads by name.
// Per-metric overrides are built from a template string in anomalyConfig.js,
// so they are checked separately below.
const readSettings = () => {
    const patterns = [
        /process\.env\.([A-Z][A-Z0-9_]*)/g,
        /\benv\.([A-Z][A-Z0-9_]*)/g,
        /(?:numberFromEnv|intFromEnv)\(\s*(?:env\s*,\s*)?['"]([A-Z][A-Z0-9_]*)['"]/g
    ];
    const names = new Set();

    for (const file of listJsFiles(SRC_DIR)) {
        const text = fs.readFileSync(file, 'utf8');

        for (const pattern of patterns) {
            for (const match of text.matchAll(pattern)) {
                if (isAnomalySetting(match[1])) names.add(match[1]);
            }
        }
    }

    return [...names].sort();
};

// KEY=value lines of .env.example, commented ones included.
const parseExample = () => {
    const entries = [];

    for (const line of fs.readFileSync(ENV_EXAMPLE, 'utf8').split(/\r?\n/)) {
        const match = line.match(/^(#\s*)?([A-Z][A-Z0-9_]*)=(.*)$/);

        if (match) {
            entries.push({ name: match[2], value: match[3].trim(), active: !match[1] });
        }
    }

    return entries;
};

const perMetricSettings = METRIC_NAMES.flatMap((metricName) =>
    PER_METRIC_SUFFIXES.map((suffix) => `ANOMALY_${metricName.toUpperCase()}_${suffix}`)
);

describe('anomaly settings documentation', () => {
    const settings = readSettings();
    const example = parseExample();
    const exampleNames = example.map((entry) => entry.name);
    const doc = fs.readFileSync(DOC, 'utf8');

    test('finds the settings the code reads', () => {
        // Guards the scan itself: if the patterns stop matching, the other
        // tests below would pass with nothing to check.
        expect(settings).toContain('ANOMALY_Z_THRESHOLD');
        expect(settings).toContain('ANOMALY_BASELINE_MAX_AGE_MINUTES');
        expect(settings).toContain('ANOMALY_NOTIFY_MIN_SEVERITY');
        expect(settings).toContain('ANOMALY_RETENTION_DAYS');
        expect(settings).toContain('APM_ANOMALY_COOLDOWN_MINUTES');
    });

    test('.env.example lists every setting the code reads', () => {
        const missing = settings.filter((name) => !exampleNames.includes(name));

        expect(missing).toEqual([]);
    });

    test('.env.example has no anomaly setting the code ignores', () => {
        const unused = exampleNames
            .filter(isAnomalySetting)
            .filter((name) => !settings.includes(name) && !perMetricSettings.includes(name));

        expect(unused).toEqual([]);
    });

    test('docs/anomaly-detection.md describes every setting the code reads', () => {
        const missing = settings.filter((name) => !doc.includes(`\`${name}\``));

        expect(missing).toEqual([]);
    });

    test('docs describe the per-metric overrides', () => {
        for (const suffix of PER_METRIC_SUFFIXES) {
            expect(doc).toContain(`ANOMALY_<METRIC>_${suffix}`);
        }
    });

    test('the values in .env.example are the real defaults', () => {
        const active = Object.fromEntries(
            example.filter((entry) => entry.active).map((entry) => [entry.name, entry.value])
        );

        expect(loadAnomalyConfig(active)).toEqual(loadAnomalyConfig({}));
    });
});
