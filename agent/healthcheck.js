require('dotenv').config();

process.exit(require('./health-file').isHealthy() ? 0 : 1);
