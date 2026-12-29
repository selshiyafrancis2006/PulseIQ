const { cleanInt } = require('../src/utils/agentInput');

describe('agentInput.cleanInt', () => {
    test.each([0, 1, 8, 1024])('accepts valid integer %s', value => {
        expect(cleanInt(value)).toBe(value);
    });

    test.each([-1, 1.5, '8', '', true, false, null, NaN, Infinity])(
        'rejects invalid integer input %s',
        value => {
            expect(cleanInt(value)).toBeNull();
        }
    );
});
