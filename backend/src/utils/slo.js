const SLO_TARGET_PERCENT = 99.9;
const DEFAULT_WINDOW_DAYS = 30;
const WINDOW_MINUTES = DEFAULT_WINDOW_DAYS * 24 * 60;
const ALLOWED_DOWNTIME_MINUTES = Number(
    (WINDOW_MINUTES * (1 - SLO_TARGET_PERCENT / 100)).toFixed(2)
);

// Maintenance windows as sorted, non-overlapping [start, end] pairs in ms,
// so that overlapping windows are never subtracted twice.
function mergePeriods(windows) {
    const periods = windows
        .map(window => [
            new Date(window.starts_at).getTime(),
            new Date(window.ends_at).getTime()
        ])
        .filter(([start, end]) => end > start)
        .sort((a, b) => a[0] - b[0]);

    const merged = [];

    for (const [start, end] of periods) {
        const last = merged.at(-1);

        if (last && start <= last[1]) {
            last[1] = Math.max(last[1], end);
        } else {
            merged.push([start, end]);
        }
    }

    return merged;
}

// Length of an outage, not counting any part spent in maintenance.
function downtimeMs(start, end, maintenance) {
    return maintenance.reduce(
        (total, [from, to]) =>
            total - Math.max(0, Math.min(end, to) - Math.max(start, from)),
        end - start
    );
}

function calculateSlo(events, options = {}) {
    const targetPercent = options.targetPercent ?? SLO_TARGET_PERCENT;
    const windowDays = options.windowDays ?? DEFAULT_WINDOW_DAYS;
    const windowMinutes = windowDays * 24 * 60;

    const allowedDowntimeMinutes = Number(
        (windowMinutes * (1 - targetPercent / 100)).toFixed(2)
    );

    const now = options.now ? new Date(options.now) : new Date();

    const defaultWindowStart = new Date(
        now.getTime() - windowMinutes * 60 * 1000
    );

    const requestedWindowStart = options.windowStart
        ? new Date(options.windowStart)
        : defaultWindowStart;

    const windowStart = new Date(Math.max(
        defaultWindowStart.getTime(),
        requestedWindowStart.getTime()
    ));

    const orderedEvents = [...events]
        .map(event => ({
            ...event,
            created_at: new Date(event.created_at)
        }))
        .filter(event =>
            ['UP', 'DOWN'].includes(event.type) &&
            !Number.isNaN(event.created_at.getTime()) &&
            event.created_at <= now
        )
        .sort((a, b) => a.created_at - b.created_at);

    const previousEvent = orderedEvents
        .filter(event => event.created_at < windowStart)
        .at(-1);

    const windowEvents = orderedEvents.filter(
        event => event.created_at >= windowStart
    );

    const baseResult = {
        target_percent: targetPercent,
        window_days: windowDays,
        allowed_downtime_minutes: allowedDowntimeMinutes,
        observed_downtime_minutes: null,
        remaining_budget_minutes: null,
        status: 'insufficient_data'
    };

    if (!previousEvent) {
        const firstEvent = windowEvents[0];

        const upAtWindowStart =
            options.windowStart &&
            firstEvent?.type === 'UP' &&
            firstEvent.created_at.getTime() === windowStart.getTime();

        if (
            !firstEvent ||
            (firstEvent.type !== 'DOWN' && !upAtWindowStart)
        ) {
            return baseResult;
        }
    }

    const maintenance = mergePeriods(options.maintenanceWindows ?? []);

    let state = previousEvent?.type ?? null;
    let observedDowntimeMs = 0;
    let outageStart = state === 'DOWN' ? windowStart : null;

    for (const event of windowEvents) {
        if (event.type === 'DOWN' && state !== 'DOWN') {
            state = 'DOWN';
            outageStart = event.created_at;
        } else if (event.type === 'UP' && state === 'DOWN') {
            observedDowntimeMs += downtimeMs(
                outageStart.getTime(),
                event.created_at.getTime(),
                maintenance
            );
            outageStart = null;
            state = 'UP';
        } else {
            state = event.type;
        }
    }

    if (state === 'DOWN' && outageStart) {
        observedDowntimeMs += downtimeMs(
            outageStart.getTime(),
            now.getTime(),
            maintenance
        );
    }

    const observedDowntimeMinutes = Number(
        (observedDowntimeMs / 60000).toFixed(2)
    );

    const remainingBudgetMinutes = Number(
        Math.max(
            0,
            allowedDowntimeMinutes - observedDowntimeMinutes
        ).toFixed(2)
    );

    return {
        ...baseResult,
        observed_downtime_minutes: observedDowntimeMinutes,
        remaining_budget_minutes: remainingBudgetMinutes,
        status: observedDowntimeMinutes >= allowedDowntimeMinutes
            ? 'exhausted'
            : 'within_budget'
    };
}

module.exports = {
    calculateSlo,
    SLO_TARGET_PERCENT,
    WINDOW_MINUTES,
    ALLOWED_DOWNTIME_MINUTES
};
