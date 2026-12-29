jest.mock('jsonwebtoken', () => ({
    verify: jest.fn()
}));

jest.mock('../src/config/jwt', () => 'test-jwt-secret');

jest.mock('../src/services/session.service', () => ({
    isSessionCurrent: jest.fn()
}));

const jwt = require('jsonwebtoken');
const { isSessionCurrent } = require('../src/services/session.service');
const authenticate = require('../src/middleware/auth.middleware');

function createResponse() {
    const res = {
        status: jest.fn(),
        json: jest.fn()
    };

    res.status.mockReturnValue(res);
    res.json.mockReturnValue(res);

    return res;
}

describe('Authentication middleware security', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        isSessionCurrent.mockResolvedValue(true);
        jwt.verify.mockReturnValue({
            id: 10,
            email: 'student@test.dev',
            sv: 0
        });
    });

    test('rejects a missing authorization header', async () => {
        const req = { headers: {} };
        const res = createResponse();
        const next = jest.fn();

        await authenticate(req, res, next);

        expect(res.status).toHaveBeenCalledWith(401);
        expect(jwt.verify).not.toHaveBeenCalled();
        expect(next).not.toHaveBeenCalled();
    });

    test.each([
        'Basic abc123',
        'Bearer',
        'Bearer token extra',
        'Bearer ',
        'Token abc123'
    ])('rejects malformed authorization header: %s', async (authorization) => {
        const req = { headers: { authorization } };
        const res = createResponse();
        const next = jest.fn();

        await authenticate(req, res, next);

        expect(res.status).toHaveBeenCalledWith(401);
        expect(jwt.verify).not.toHaveBeenCalled();
        expect(next).not.toHaveBeenCalled();
    });

    test('verifies Bearer tokens using only HS256', async () => {
        const req = {
            headers: { authorization: 'Bearer valid-token' }
        };
        const res = createResponse();
        const next = jest.fn();

        await authenticate(req, res, next);

        expect(jwt.verify).toHaveBeenCalledWith(
            'valid-token',
            'test-jwt-secret',
            { algorithms: ['HS256'] }
        );

        expect(isSessionCurrent).toHaveBeenCalledWith({
            id: 10,
            email: 'student@test.dev',
            sv: 0
        });

        expect(next).toHaveBeenCalledTimes(1);
        expect(req.user.id).toBe(10);
    });

    test('rejects a token when JWT verification fails', async () => {
        jwt.verify.mockImplementation(() => {
            throw new Error('invalid algorithm');
        });

        const req = {
            headers: { authorization: 'Bearer invalid-token' }
        };
        const res = createResponse();
        const next = jest.fn();

        jest.spyOn(console, 'error').mockImplementation(() => {});

        try {
            await authenticate(req, res, next);

            expect(res.status).toHaveBeenCalledWith(401);
            expect(isSessionCurrent).not.toHaveBeenCalled();
            expect(next).not.toHaveBeenCalled();
        } finally {
            console.error.mockRestore();
        }
    });

    test('rejects a token belonging to an outdated session', async () => {
        isSessionCurrent.mockResolvedValue(false);

        const req = {
            headers: { authorization: 'Bearer old-session-token' }
        };
        const res = createResponse();
        const next = jest.fn();

        await authenticate(req, res, next);

        expect(res.status).toHaveBeenCalledWith(401);
        expect(next).not.toHaveBeenCalled();
    });
});
