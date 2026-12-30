const cron = require('node-cron');
const { runExclusive } = require('../services/jobLock.service');
const {
    materializeSchedules
} = require('../services/maintenanceSchedule.service');

async function runMaintenanceScheduleJob() {
    try {
        await materializeSchedules();
    } catch (error) {
        console.error('Recurring maintenance job failed:', error);
    }
}

// Occurrences are created two weeks ahead, so hourly is plenty. Also run at
// startup to catch up after the server was down.
cron.schedule(
    '5 * * * *',
    () => runExclusive('maintenance-schedules', runMaintenanceScheduleJob, { periodMs: 60 * 60 * 1000 }),
    { noOverlap: true }
);
void runExclusive('maintenance-schedules', runMaintenanceScheduleJob);

module.exports = { runMaintenanceScheduleJob };
