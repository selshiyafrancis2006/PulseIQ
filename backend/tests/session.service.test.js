jest.mock('../src/config/db', () => ({
    query: jest.fn()
}));

jest.mock('jsonwebtoken', () => ({
    sign: jest.fn()
}));

const pool = require('../src/config/db');
const { findSession } = require('../src/services/session.service');

describe('Session service user ID validation', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    test.each([
        0,
        -1,
        2147483648,
        Number.MAX_SAFE_INTEGER + 1,
        1.5,
        '10',
        null,
        undefined
    ])('rejects invalid user ID: %s without querying the database', async (id) => {
        await expect(findSession({ id })).resolves.toBeNull();
        expect(pool.query).not.toHaveBeenCalled();
    });

    test('allows the maximum PostgreSQL INTEGER ID to reach the database lookup', async () => {
        pool.query.mockResolvedValue({ rows: [] });

        await expect(findSession({ id: 2147483647 })).resolves.toBeNull();

        expect(pool.query).toHaveBeenCalledWith(
            'SELECT session_version, account_owner_id, role FROM users WHERE id = $1',
            [2147483647]
        );
    });
});
