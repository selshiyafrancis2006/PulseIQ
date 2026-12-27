const cron = require('node-cron');
const { sendDueEmails } = require('../services/statusPageSubscribers');

// Every 30 seconds; a slow mail server must not start overlapping runs.
cron.schedule('*/30 * * * * *', async () => {
    try {
        await sendDueEmails();
    } catch (err) {
        console.error('Status page email job failed:', err.message);
    }
}, { noOverlap: true });
