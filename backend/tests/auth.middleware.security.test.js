jest.mock('jsonwebtoken', () => ({
    verify: jest.fn()
}));

jest.mock('../src/config/jwt', () => 'test-jwt-secret');

jest.mock('../src/services/session.service', () => ({
    findSession: jest.fn()
}));

const jwt = require('jsonwebtoken');
const { findSession } = require('../src/services/session.service');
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
        findSession.mockResolvedValue({ ownerId: 10, role: 'owner' });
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

        expect(findSession).toHaveBeenCalledWith({
            id: 10,
            email: 'student@test.dev',
            sv: 0
        });

        expect(next).toHaveBeenCalledTimes(1);
        expect(req.user.id).toBe(10);
        expect(req.actor).toEqual({ id: 10, email: 'student@test.dev', role: 'owner' });
    });

    test('keeps the signed-in member separate from the shared account owner', async () => {
        findSession.mockResolvedValue({ ownerId: 99, role: 'viewer' });

        const req = {
            method: 'GET',
            originalUrl: '/api/hosts',
            headers: { authorization: 'Bearer member-token' }
        };
        const res = createResponse();
        const next = jest.fn();

        await authenticate(req, res, next);

        expect(next).toHaveBeenCalledTimes(1);
        expect(req.actor).toEqual({ id: 10, email: 'student@test.dev', role: 'viewer' });
        expect(req.user.id).toBe(99);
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
            expect(findSession).not.toHaveBeenCalled();
            expect(next).not.toHaveBeenCalled();
        } finally {
            console.error.mockRestore();
        }
    });

    test('rejects a token belonging to an outdated session', async () => {
        findSession.mockResolvedValue(false);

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
