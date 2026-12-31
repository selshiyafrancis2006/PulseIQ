const { AsyncLocalStorage } = require('node:async_hooks');

// The account a signed-in request belongs to. db.js reads it on every checkout.
const storage = new AsyncLocalStorage();

const runAsTenant = (userId, work) => storage.run(userId, work);
const currentTenant = () => storage.getStore();

module.exports = { runAsTenant, currentTenant };
