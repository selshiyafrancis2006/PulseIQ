const express = require('express');
const createApmMiddleware = require('../agent/apm-middleware');

const app = express();

const apm = createApmMiddleware({
    serviceName: 'pulseiq-apm-verification',
    environment: 'test',
    version: '1.0.0',
    sampleRate: 1,
    flushIntervalMs: 60000,
    maxBatchSize: 100,
    instrumentOutbound: false
});

// Register APM before application routes.
app.use(apm);

app.get('/', (req, res) => {
    res.json({ message: 'PulseIQ APM test app is running' });
});

app.get('/orders/:id', (req, res) => {
    res.json({ orderId: req.params.id, status: 'processed' });
});

app.get('/slow', async (req, res) => {
    await new Promise(resolve => setTimeout(resolve, 300));
    res.json({ message: 'Slow request completed' });
});


app.get('/error', (req, res) => {
    res.status(500).json({
        error: 'Intentional APM verification error'
    });
});

app.get('/throw', (req, res, next) => {
    next(new RangeError('Intentional APM verification exception'));
});
app.get('/__flush', async (req, res) => {
    try {
        await apm.flush();
        res.json({ message: 'Trace flush completed', stats: apm.stats() });
    } catch (error) {
        console.error('APM flush failed:', error.message);
        res.status(500).json({ error: 'APM flush failed' });
    }
});

app.use(createApmMiddleware.errorHandler());

const server = app.listen(3001, '127.0.0.1', () => {
    console.log('APM test app listening on http://127.0.0.1:3001');
});

async function shutdown() {
    server.close(async () => {
        try {
            await apm.shutdown();
        } catch (error) {
            console.error('APM shutdown failed:', error.message);
        }
        process.exit(0);
    });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);


