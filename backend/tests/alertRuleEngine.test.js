const { step, simulate, initialState, breachLevel, thresholdFor } =
    require('../src/services/alertRuleEngine');

const samples = (values, everyMs = 10000) =>
    values.map((value, index) => ({ at: index * everyMs, value }));

describe('warning and critical thresholds (17)', () => {
    const rule = {
        operator: '>', threshold: 80, critical_threshold: 90,
        duration: 1, severity: 'warning'
    };

    test('levels follow the thresholds, not a hardcoded 90', () => {
        expect(breachLevel(rule, 79)).toBeNull();
        expect(breachLevel(rule, 85)).toBe('warning');
        expect(breachLevel(rule, 91)).toBe('critical');
        expect(breachLevel({ ...rule, critical_threshold: null }, 99)).toBe('warning');
        expect(breachLevel({ ...rule, critical_threshold: null, severity: 'critical' }, 81))
            .toBe('critical');
    });

    test('works downwards for < rules', () => {
        const low = { operator: '<', threshold: 20, critical_threshold: 5, duration: 1 };

        expect(breachLevel(low, 30)).toBeNull();
        expect(breachLevel(low, 10)).toBe('warning');
        expect(breachLevel(low, 3)).toBe('critical');
        expect(thresholdFor(low, 'critical')).toBe(5);
        expect(thresholdFor(low, 'warning')).toBe(20);
    });

    test('an open warning escalates once, and is never downgraded', () => {
        let state = initialState();
        const events = [];

        for (const s of samples([85, 95, 95, 85])) {
            const result = step(rule, state, s.value, s.at);
            state = result.state;
            if (result.event) events.push(`${result.event.type}:${result.event.severity ?? ''}`);
        }

        expect(events).toEqual(['trigger:warning', 'escalate:critical']);
        expect(state.severity).toBe('critical');
    });
});

describe('recovery threshold (18)', () => {
    const rule = {
        operator: '>', threshold: 80, recovery_threshold: 70, duration: 1
    };

    test('a value hovering around the threshold fires once, not repeatedly', () => {
        const firings = simulate(rule, samples([85, 79, 82, 78, 81, 75, 85]));

        expect(firings).toHaveLength(1);
        expect(firings[0].resolved_at).toBeNull();
    });

    test('recovers only at the recovery level', () => {
        const firings = simulate(rule, samples([85, 75, 70, 85]));

        expect(firings).toHaveLength(2);
        expect(firings[0].resolved_at).toBe(20000);
    });

    test('without one, it recovers as soon as the condition clears', () => {
        const firings = simulate({ ...rule, recovery_threshold: null }, samples([85, 79, 85]));

        expect(firings).toHaveLength(2);
    });

    test('works for < rules (fire below 20, recover above 30)', () => {
        const low = { operator: '<', threshold: 20, recovery_threshold: 30, duration: 1 };
        const firings = simulate(low, samples([10, 25, 35]));

        expect(firings).toHaveLength(1);
        expect(firings[0].resolved_at).toBe(20000);
    });
});

describe('time-based duration (19)', () => {
    const rule = { operator: '>', threshold: 80, duration: 1, duration_seconds: 60 };

    test('fires after the time has passed, not after a sample count', () => {
        expect(simulate(rule, samples([90, 90, 90, 90, 90, 90]))).toHaveLength(0);
        expect(simulate(rule, samples([90, 90, 90, 90, 90, 90, 90]))).toHaveLength(1);
    });

    test('a dip resets the clock', () => {
        expect(simulate(rule, samples([90, 90, 90, 50, 90, 90, 90, 90]))).toHaveLength(0);
    });

    test('depends on sample time, so a slow agent still needs the full minute', () => {
        const slow = [{ at: 0, value: 90 }, { at: 30000, value: 90 }, { at: 59000, value: 90 }];

        expect(simulate(rule, slow)).toHaveLength(0);
        expect(simulate(rule, [...slow, { at: 60000, value: 90 }])).toHaveLength(1);
    });

    test('a long silence restarts the clock instead of counting as breaching', () => {
        const gap = [{ at: 0, value: 90 }, { at: 30000, value: 90 }, { at: 10 * 60000, value: 90 }];

        expect(simulate(rule, gap)).toHaveLength(0);
    });

    test('sample-count mode is unchanged', () => {
        const count = { operator: '>', threshold: 80, duration: 3 };

        expect(simulate(count, samples([90, 90]))).toHaveLength(0);
        expect(simulate(count, samples([90, 90, 90]))).toHaveLength(1);
    });
});

test('allowOpen = false only closes alerts', () => {
    const rule = { operator: '>', threshold: 80, duration: 1 };
    const opened = step(rule, initialState(), 90, 0).state;

    expect(step(rule, initialState(), 90, 0, { allowOpen: false }).event).toBeNull();
    expect(step(rule, opened, 10, 1, { allowOpen: false }).event).toEqual({ type: 'recover' });
});
