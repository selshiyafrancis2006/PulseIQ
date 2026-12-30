// With LOG_FORMAT=json every console line becomes one JSON object carrying the
// request ID, so all existing log calls are searchable without rewriting them.
const util = require('util');
const { AsyncLocalStorage } = require('async_hooks');
const { instanceId } = require('../services/eventBus.service');

const requestContext = new AsyncLocalStorage();

const jsonLogging = () =>
    String(process.env.LOG_FORMAT || '').trim().toLowerCase() === 'json';

const instanceName = () => process.env.INSTANCE_ID || instanceId.slice(0, 8);

function formatLine(level, args, now = new Date()) {
    // An object passed last is merged in as searchable fields.
    const last = args.at(-1);
    const fields = args.length > 1 && last?.constructor === Object ? last : null;

    return JSON.stringify({
        ...fields,
        time: now.toISOString(),
        level,
        instance: instanceName(),
        request_id: requestContext.getStore()?.requestId,
        message: util.format(...(fields ? args.slice(0, -1) : args))
    });
}

let installed = false;

function installJsonLogging() {
    if (installed || !jsonLogging()) return;
    installed = true;

    for (const [method, level, stream] of [
        ['log', 'info', process.stdout],
        ['info', 'info', process.stdout],
        ['warn', 'warn', process.stderr],
        ['error', 'error', process.stderr]
    ]) {
        console[method] = (...args) => stream.write(`${formatLine(level, args)}\n`);
    }
}

module.exports = { requestContext, jsonLogging, installJsonLogging, formatLine, instanceName };
