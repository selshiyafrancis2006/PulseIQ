const cron = require('node-cron');
const { runDueApiTests } = require('../services/apiTestScheduler.service');

// Check every 5 seconds; each test runs according to its own next_run_at.
cron.schedule('*/5 * * * * *', () => {
    void runDueApiTests().catch(error => {
        console.error('API test scheduler error:', error.message);
    });
});
