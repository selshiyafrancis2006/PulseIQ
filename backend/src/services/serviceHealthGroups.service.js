const db = require('../config/db');
const { getServiceHealth, summarize } = require('./serviceHealth.service');

const MAX_MEMBERS = 50;

function validateGroupInput(body, partial = false) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return 'Request body must be an object';
    }

    const allowed = ['name', 'description', 'members'];
    const keys = Object.keys(body);

    if (!keys.length || keys.some(key => !allowed.includes(key))) {
        return 'Provide supported group fields';
    }

    if (!partial || Object.hasOwn(body, 'name')) {
        if (
            typeof body.name !== 'string' ||
            !body.name.trim() ||
            body.name.trim().length > 120
        ) {
            return 'name must contain between 1 and 120 characters';
        }
    }

    if (Object.hasOwn(body, 'description')) {
        if (
            body.description !== null &&
            (typeof body.description !== 'string' ||
                body.description.length > 500)
        ) {
            return 'description must be a string of at most 500 characters or null';
        }
    }

    if (Object.hasOwn(body, 'members')) {
        if (
            !Array.isArray(body.members) ||
            body.members.length > MAX_MEMBERS
        ) {
            return `members must be an array with at most ${MAX_MEMBERS} entries`;
        }

        const identities = new Set();

        for (const member of body.members) {
            if (!member || typeof member !== 'object' || Array.isArray(member)) {
                return 'Every group member must be an object';
            }

            let identity;

            if (member.type === 'monitor') {
                if (
                    !Number.isSafeInteger(member.monitor_id) ||
                    member.monitor_id <= 0 ||
                    member.monitor_id > 2147483647 ||
                    Object.keys(member).some(key =>
                        !['type', 'monitor_id'].includes(key)
                    )
                ) {
                    return 'Monitor members require a positive monitor_id';
                }

                identity = `monitor:${member.monitor_id}`;
            } else if (member.type === 'host') {
                if (
                    !Number.isSafeInteger(member.host_id) ||
                    member.host_id <= 0 ||
                    member.host_id > 2147483647 ||
                    Object.keys(member).some(key =>
                        !['type', 'host_id'].includes(key)
                    )
                ) {
                    return 'Host members require a positive host_id';
                }

                identity = `host:${member.host_id}`;
            } else if (member.type === 'apm') {
                if (
                    !Number.isSafeInteger(member.host_id) ||
                    member.host_id <= 0 ||
                    member.host_id > 2147483647 ||
                    typeof member.service_name !== 'string' ||
                    !member.service_name.trim() ||
                    member.service_name.trim().length > 100 ||
                    Object.keys(member).some(key =>
                        !['type', 'host_id', 'service_name'].includes(key)
                    )
                ) {
                    return 'APM members require a positive host_id and service_name';
                }

                identity = `apm:${member.host_id}:${member.service_name.trim()}`;
            } else {
                return 'Member type must be monitor, host or apm';
            }

            if (identities.has(identity)) {
                return 'A group cannot contain duplicate members';
            }

            identities.add(identity);
        }
    }

    return null;
}

// `keptApm` holds "host:service" of APM members already in the group. They
// stay valid after their stored requests have expired.
async function validateMembers(client, userId, members, keptApm = new Set()) {
    for (const member of members) {
        if (member.type === 'monitor') {
            const result = await client.query(
                'SELECT id FROM monitors WHERE id = $1 AND user_id = $2',
                [member.monitor_id, userId]
            );

            if (!result.rows.length) {
                return 'Every monitor must belong to your account';
            }
        } else {
            const host = await client.query(
                'SELECT id FROM hosts WHERE id = $1 AND user_id = $2',
                [member.host_id, userId]
            );

            if (!host.rows.length) {
                return 'Every host must belong to your account';
            }

            if (
                member.type === 'apm' &&
                !keptApm.has(`${member.host_id}:${member.service_name.trim()}`)
            ) {
                const service = await client.query(
                    `SELECT EXISTS (
                        SELECT 1 FROM traces
                        WHERE host_id = $1 AND service_name = $2
                        UNION ALL
                        SELECT 1 FROM apm_rollups
                        WHERE host_id = $1 AND service_name = $2
                    ) AS exists`,
                    [member.host_id, member.service_name.trim()]
                );

                if (!service.rows[0].exists) {
                    return 'The selected APM service was not found on that host';
                }
            }
        }
    }

    return null;
}

async function insertMembers(client, groupId, members) {
    for (const member of members) {
        await client.query(
            `INSERT INTO service_group_members
                (group_id, resource_type, monitor_id, host_id, service_name)
             VALUES ($1, $2, $3, $4, $5)`,
            [
                groupId,
                member.type,
                member.type === 'monitor' ? member.monitor_id : null,
                member.type === 'monitor' ? null : member.host_id,
                member.type === 'apm' ? member.service_name.trim() : null
            ]
        );
    }
}

function groupStatus(members) {
    if (!members.length) return 'No data';

    const statuses = members.map(member => member.service?.status || 'No data');
    const activeStatuses = statuses.filter(status => status !== 'Maintenance');

    // Maintenance applies only when every available member is in maintenance.
    if (!activeStatuses.length) return 'Maintenance';

    // A member with nothing to report does not hide what the others say.
    const priority = ['Down', 'Degraded', 'Healthy', 'No data'];

    return priority.find(status => activeStatuses.includes(status)) || 'No data';
}

function groupReason(status, members) {
    if (status === 'No data') return 'No health data is available for this group';
    if (status === 'Maintenance') return 'All group members are in maintenance';

    if (status === 'Healthy') {
        const unknown = members.filter(member =>
            (member.service?.status || 'No data') === 'No data'
        ).length;

        return unknown
            ? `Healthy, but ${unknown} group member(s) have no data`
            : 'All active group members are healthy';
    }

    const affected = members.filter(member => member.service?.status === status);

    return `${affected.length} group member(s) are ${status.toLowerCase()}`;
}
// A bucket takes the worst member status that has data, so one quiet member
// does not blank the whole group.
const HISTORY_PRIORITY = ['Down', 'Degraded', 'Healthy', 'Maintenance'];

function groupHistory(members) {
    const services = members.map(m => m.service).filter(Boolean);
    const template = services.find(s => s.timeline?.length)?.timeline || [];

    const timeline = template.map((bucket, index) => ({
        start: bucket.start,
        status: HISTORY_PRIORITY.find(status => services.some(
            s => s.timeline[index]?.status === status
        )) || 'No data'
    }));

    const uptimes = services
        .map(s => s.uptime_percent)
        .filter(value => value !== null);

    return {
        timeline,
        uptime_percent: uptimes.length ? Math.min(...uptimes) : null
    };
}

// The user's groups, with members looked up in already computed health.
async function buildGroups(userId, health, groupId = null) {
    const services = new Map(health.services.map(service => [service.id, service]));

    const groupsResult = await db.query(
        `SELECT id, name, description, created_at, updated_at
         FROM service_groups
         WHERE user_id = $1
           AND ($2::bigint IS NULL OR id = $2)
         ORDER BY name, id`,
        [userId, groupId]
    );

    if (!groupsResult.rows.length) return [];

    const ids = groupsResult.rows.map(group => group.id);

    const membersResult = await db.query(
        `SELECT id, group_id, resource_type, monitor_id, host_id, service_name
         FROM service_group_members
         WHERE group_id = ANY($1::bigint[])
         ORDER BY id`,
        [ids]
    );

    const byGroup = new Map(ids.map(id => [String(id), []]));

    for (const member of membersResult.rows) {
        const serviceId = member.resource_type === 'monitor'
            ? `monitor:${member.monitor_id}`
            : member.resource_type === 'host'
                ? `host:${member.host_id}`
                : `apm:${member.host_id}:${member.service_name}`;

        byGroup.get(String(member.group_id)).push({
            id: member.id,
            type: member.resource_type,
            monitor_id: member.monitor_id,
            host_id: member.host_id,
            service_name: member.service_name,
            service: services.get(serviceId) || null
        });
    }

    return groupsResult.rows.map(group => {
        const members = byGroup.get(String(group.id));
        const status = groupStatus(members);

        return {
            ...group,
            status,
            reason: groupReason(status, members),
            ...groupHistory(members),
            members
        };
    });
}

async function getGroups(userId, groupId = null, options = {}) {
    const health = await getServiceHealth(userId, options);
    const groups = await buildGroups(userId, health, groupId);

    if (groupId === null) return groups;

    return groups[0] || null;
}

// A group in the same shape as any other entry of the Service Health list.
function toEntry(group) {
    const seen = group.members
        .map(m => m.service?.last_seen_at)
        .filter(Boolean)
        .map(value => new Date(value).getTime());

    return {
        id: `group:${group.id}`,
        type: 'group',
        name: group.name,
        description: group.description ||
            `${group.members.length} member(s)`,
        status: group.status,
        reason: group.reason,
        maintenance_ends_at: null,
        response_time_ms: null,
        error_rate: null,
        last_seen_at: seen.length ? new Date(Math.max(...seen)) : null,
        uptime_percent: group.uptime_percent,
        timeline: group.timeline
    };
}

// Everything on the Service Health page: groups and individual resources.
async function getOverview(userId, options = {}) {
    const health = await getServiceHealth(userId, options);
    const groups = await buildGroups(userId, health);
    const services = [...groups.map(toEntry), ...health.services];

    return {
        summary: summarize(services),
        services,
        groups
    };
}

async function createGroup(userId, input) {
    const client = await db.connect();
    let groupId;

    try {
        await client.query('BEGIN');

        const members = input.members || [];
        const memberError = await validateMembers(client, userId, members);

        if (memberError) {
            const error = new Error(memberError);
            error.status = 400;
            throw error;
        }

        const result = await client.query(
            `INSERT INTO service_groups (user_id, name, description)
             VALUES ($1, $2, $3)
             RETURNING id`,
            [userId, input.name.trim(), input.description?.trim() || null]
        );

        groupId = result.rows[0].id;
        await insertMembers(client, groupId, members);
        await client.query('COMMIT');
    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally {
        client.release();
    }

    // Read back only after the connection is returned to the pool.
    return getGroups(userId, groupId);
}
async function updateGroup(userId, groupId, input) {
    const client = await db.connect();

    try {
        await client.query('BEGIN');

        const current = await client.query(
            `SELECT id, name, description
             FROM service_groups
             WHERE id = $1 AND user_id = $2
             FOR UPDATE`,
            [groupId, userId]
        );

        if (!current.rows.length) {
            await client.query('ROLLBACK');
            return null;
        }

        const group = current.rows[0];
        const members = Object.hasOwn(input, 'members')
            ? input.members
            : null;

        if (members !== null) {
            const existing = await client.query(
                `SELECT host_id, service_name FROM service_group_members
                 WHERE group_id = $1 AND resource_type = 'apm'`,
                [groupId]
            );
            const memberError = await validateMembers(
                client,
                userId,
                members,
                new Set(existing.rows.map(m => `${m.host_id}:${m.service_name}`))
            );

            if (memberError) {
                const error = new Error(memberError);
                error.status = 400;
                throw error;
            }
        }

        await client.query(
            `UPDATE service_groups
             SET name = $1, description = $2, updated_at = NOW()
             WHERE id = $3 AND user_id = $4`,
            [
                Object.hasOwn(input, 'name') ? input.name.trim() : group.name,
                Object.hasOwn(input, 'description')
                    ? input.description?.trim() || null
                    : group.description,
                groupId,
                userId
            ]
        );

        if (members !== null) {
            await client.query(
                'DELETE FROM service_group_members WHERE group_id = $1',
                [groupId]
            );

            await insertMembers(client, groupId, members);
        }

        await client.query('COMMIT');
        return getGroups(userId, groupId);
    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally {
        client.release();
    }
}

async function deleteGroup(userId, groupId) {
    const result = await db.query(
        `DELETE FROM service_groups
         WHERE id = $1 AND user_id = $2
         RETURNING id`,
        [groupId, userId]
    );

    return result.rows.length > 0;
}

module.exports = {
    validateGroupInput,
    getGroups,
    getOverview,
    createGroup,
    updateGroup,
    deleteGroup
};

