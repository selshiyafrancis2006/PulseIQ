if (process.env.NODE_ENV !== 'production') {
    require('dotenv').config();
}

const pool = require('../src/config/db');
const {
    backfillApmRollups,
    countRollupsMissingStatusCodes
} = require('../src/services/apmRollupBackfill.service');

async function main() {
    const before = await countRollupsMissingStatusCodes();
    console.log(`Rollup buckets without status-code detail: ${before}`);

    const result = await backfillApmRollups();
    console.log(
        `Rebuilt ${result.chunks} chunk(s) from ${result.from.toISOString()} to ${result.to.toISOString()}`
    );

    const after = await countRollupsMissingStatusCodes();
    console.log(
        `Still without detail: ${after} (older than the raw trace retention window; they age out)`
    );
}

main()
    .catch((err) => {
        console.error('APM rollup backfill failed:', err);
        process.exitCode = 1;
    })
    .finally(() => pool.end());