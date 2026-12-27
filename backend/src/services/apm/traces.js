const pool = require('../../config/db');

const verifyHostOwnership = async (hostId, userId) => {

    const result = await pool.query(
        'SELECT id FROM hosts WHERE id = $1 AND user_id = $2',
        [hostId, userId]
    );

    return result.rows.length > 0;
};

// Column each sort option orders by. Values come from this map, never from
// the request, so the ORDER BY clause is not injectable.
const SORT_COLUMNS = {
    timestamp: 'timestamp',
    duration: 'duration_ms',
    status: 'status_code'
};

// WHERE fragments for each status filter ("error" is any 4xx or 5xx).
const STATUS_CONDITIONS = {
    '2xx': 'status_code >= 200 AND status_code < 300',
    '3xx': 'status_code >= 300 AND status_code < 400',
    '4xx': 'status_code >= 400 AND status_code < 500',
    '5xx': 'status_code >= 500',
    error: 'status_code >= 400'
};

// Builds the shared WHERE clause and its parameters (host_id is $1).
const buildTraceFilter = (hostId, { rangeSeconds, method, route, status, minDurationMs, service }) => {

    const params = [hostId, rangeSeconds];
    const conditions = [
        'host_id = $1',
        "timestamp >= NOW() - make_interval(secs => $2::double precision)"
    ];

    if (service) {
        params.push(service);
        conditions.push(`service_name = $${params.length}`);
    }

    if (method) {
        params.push(method);
        conditions.push(`method = $${params.length}`);
    }

    if (route) {
        params.push(route);
        conditions.push(`route = $${params.length}`);
    }

    if (status) {
        conditions.push(STATUS_CONDITIONS[status]);
    }

    if (minDurationMs !== null && minDurationMs !== undefined) {
        params.push(minDurationMs);
        conditions.push(`duration_ms >= $${params.length}`);
    }

    return { where: conditions.join(' AND '), params };
};

// One page of requests. Powers "latest", "slowest" (sort=duration) and
// "failing" (status=5xx or error) with the same filters.
const fetchTraces = async (hostId, options = {}) => {

    const {
        rangeSeconds = 3600,
        sort = 'timestamp',
        order = 'desc',
        page = 1,
        pageSize = 25
    } = options;

    const { where, params } = buildTraceFilter(hostId, { ...options, rangeSeconds });

    const direction = order === 'asc' ? 'ASC' : 'DESC';
    const sortColumn = SORT_COLUMNS[sort] || SORT_COLUMNS.timestamp;

    const [rows, count] = await Promise.all([
        pool.query(
            `SELECT id, method, route, status_code, duration_ms, timestamp, trace_id,
                    service_name, environment, service_version
             FROM traces
             WHERE ${where}
             ORDER BY ${sortColumn} ${direction} NULLS LAST, id DESC
             LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
            [...params, pageSize, (page - 1) * pageSize]
        ),
        pool.query(`SELECT COUNT(*) AS total FROM traces WHERE ${where}`, params)
    ]);

    const total = Number(count.rows[0].total);

    return {
        items: rows.rows,
        page,
        page_size: pageSize,
        total,
        total_pages: Math.max(1, Math.ceil(total / pageSize))
    };
};

module.exports = {
    verifyHostOwnership,
    fetchTraces
};
