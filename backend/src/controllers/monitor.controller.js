// Split by concern into ./monitor/; this file keeps the public interface.
const {
    createMonitor
} = require('./monitor/create');
const {
    updateMonitor,
    deleteMonitor,
    pauseMonitor,
    resumeMonitor
} = require('./monitor/update');
const {
    getMonitors,
    getMonitorById,
    getMonitorStatus,
    getMonitorHistory
} = require('./monitor/read');
const {
    getMonitorUptime
} = require('./monitor/uptime');
const {
    getMonitorEvents,
    acknowledgeMonitorEvent
} = require('./monitor/events');
const {
    getMonitorLocations,
    updateMonitorLocations
} = require('./monitor/locations');

module.exports = {
    createMonitor,
    updateMonitor,
    deleteMonitor,
    pauseMonitor,
    resumeMonitor,
    getMonitors,
    getMonitorById,
    getMonitorStatus,
    getMonitorHistory,
    getMonitorUptime,
    getMonitorEvents,
    acknowledgeMonitorEvent,
    getMonitorLocations,
    updateMonitorLocations
};
