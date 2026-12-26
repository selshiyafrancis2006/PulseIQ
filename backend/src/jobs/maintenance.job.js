const cron = require('node-cron');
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
cron.schedule('5 * * * *', runMaintenanceScheduleJob, { noOverlap: true });
void runMaintenanceScheduleJob();

module.exports = { runMaintenanceScheduleJob };
