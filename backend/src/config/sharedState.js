// Whether state is shared through PostgreSQL so that several backend instances
// can run together. On by default; off under test, where most suites expect a
// single process with in-memory limits.
function sharedStateEnabled() {
    const value = String(process.env.SHARED_STATE || '').trim().toLowerCase();

    if (value === 'true') return true;
    if (value === 'false') return false;

    return process.env.NODE_ENV !== 'test';
}

module.exports = { sharedStateEnabled };
