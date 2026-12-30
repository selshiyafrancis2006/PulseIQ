if (process.env.NODE_ENV !== 'production') {
    require('dotenv').config();
}

// First, so that startup messages are formatted too.
require('./src/utils/logger').installJsonLogging();

const { server, wss } = require('./src/app');
const eventBus = require('./src/services/eventBus.service');
const { registerShutdown } = require('./src/services/lifecycle.service');

const PORT = process.env.PORT || 5000;

server.listen(PORT, () => {

    console.log(
        `Server running on port ${PORT}`
    );

});

void eventBus.start();
registerShutdown({ server, wss });
