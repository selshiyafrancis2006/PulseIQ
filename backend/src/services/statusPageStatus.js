// The headline status of a public status page, worst first. It combines what the
// monitors report with the incidents the owner has announced and not resolved.
const DOWN_STATES = ['DOWN', 'ERROR', 'FAILED'];

const IMPACT_STATUS = {
    critical: 'MAJOR_OUTAGE',
    major: 'PARTIAL_OUTAGE',
    minor: 'DEGRADED'
};

function getOverallStatus(monitorStatuses, openImpacts = []) {
    const states = monitorStatuses.map(status => String(status).toUpperCase());
    const down = states.filter(state => DOWN_STATES.includes(state)).length;
    const announced = openImpacts.map(impact => IMPACT_STATUS[impact]);

    // "Major" means every service on the page is down.
    if (announced.includes('MAJOR_OUTAGE') || (down > 0 && down === states.length)) {
        return 'MAJOR_OUTAGE';
    }
    if (announced.includes('PARTIAL_OUTAGE') || down > 0) return 'PARTIAL_OUTAGE';
    if (announced.includes('DEGRADED')) return 'DEGRADED';
    if (!states.length || states.includes('UNKNOWN')) return 'UNKNOWN';
    if (states.includes('MAINTENANCE')) return 'MAINTENANCE';

    return 'OPERATIONAL';
}

module.exports = { getOverallStatus };
