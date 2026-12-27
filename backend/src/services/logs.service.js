const pool = require("../config/db");
const { encodeCursor } = require("../utils/logQuery");

const COLUMNS = `
  id, level, service, source, method, endpoint, status_code,
  response_time_ms, ip_address, message, created_at,
  host_id, attributes, trace_id,
  (SELECT name FROM hosts WHERE hosts.id = logs.host_id) AS host
`;

// % and _ are matched literally.
const contains = (value) => `%${value.replace(/[\\%_]/g, "\\$&")}%`;

// Column names and operators come from these fixed lists, never from the query.
const NUMBER_COLUMNS = ["status_code", "response_time_ms"];
const OPERATORS = ["=", ">", ">=", "<", "<="];

function fieldCondition({ field, op, path, value }, bind) {
  if (NUMBER_COLUMNS.includes(field) && OPERATORS.includes(op)) {
    return `${field} ${op} ${bind(value)}::int`;
  }

  switch (field) {
    case "attribute":
      return `attributes #>> ${bind(path)}::text[] = ${bind(value)}`;
    case "level":
      return `level = ${bind(value)}`;
    case "method":
      return `method = ${bind(value.toUpperCase())}`;
    case "trace_id":
      return `trace_id = ${bind(value.toLowerCase())}`;
    case "ip_address":
      return `ip_address = ${bind(value)}`;
    case "service":
    case "source":
    case "endpoint":
      return `${field} ILIKE ${bind(contains(value))}`;
    case "host":
      return `host_id IN (SELECT id FROM hosts
                WHERE user_id = $1 AND name ILIKE ${bind(contains(value))})`;
    default:
      throw new Error(`Unknown log field: ${field}`);
  }
}

function buildWhere(userId, filters) {
  const params = [userId];
  const bind = (value) => `$${params.push(value)}`;
  const where = ["user_id = $1", `created_at >= ${bind(filters.from)}`];

  if (filters.to) where.push(`created_at <= ${bind(filters.to)}`);
  if (filters.level) where.push(`level = ${bind(filters.level)}`);
  if (filters.service) where.push(`service ILIKE ${bind(contains(filters.service))}`);
  if (filters.source) where.push(`source ILIKE ${bind(contains(filters.source))}`);

  if (filters.host) where.push(`host_id = ${bind(filters.host)}`);

  for (const condition of filters.fields) {
    where.push(fieldCondition(condition, bind));
  }

  if (filters.text) {
    const term = bind(contains(filters.text));

    where.push(
      `(message ILIKE ${term} OR service ILIKE ${term}
        OR source ILIKE ${term} OR endpoint ILIKE ${term})`
    );
  }

  return { where, params, bind };
}

async function getLogs(userId, filters) {
  const { where, params, bind } = buildWhere(userId, filters);

  if (filters.cursor) {
    where.push(
      `(created_at, id) < (${bind(filters.cursor.at)}::timestamptz, ${bind(filters.cursor.id)}::int)`
    );
  }

  // One extra row tells whether another page exists. The cursor keeps the
  // database's microseconds, which a JavaScript Date would lose.
  const result = await pool.query(
    `
    SELECT ${COLUMNS},
      to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at
    FROM logs
    WHERE ${where.join(" AND ")}
    ORDER BY created_at DESC, id DESC
    LIMIT ${bind(filters.limit + 1)}
    `,
    params
  );

  const page = result.rows.slice(0, filters.limit);
  const last = page[page.length - 1];
  const nextCursor =
    result.rows.length > filters.limit
      ? encodeCursor({ at: last.cursor_at, id: last.id, filters })
      : null;

  return {
    logs: page.map(({ cursor_at: _cursorAt, ...log }) => log),
    nextCursor,
  };
}

async function countLogs(userId, filters) {
  const { where, params } = buildWhere(userId, filters);

  const result = await pool.query(
    `SELECT COUNT(*)::int AS count FROM logs WHERE ${where.join(" AND ")}`,
    params
  );

  return result.rows[0].count;
}

// Bucket widths in seconds. The narrowest one giving at most 60 bars is used.
const STEPS = [
  1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800,
  3600, 7200, 10800, 21600, 43200, 86400,
];
const MAX_BUCKETS = 60;

function bucketStep(spanMs) {
  const wanted = spanMs / 1000 / MAX_BUCKETS;

  return (
    STEPS.find((step) => step >= wanted) ?? Math.ceil(wanted / 86400) * 86400
  );
}

async function getHistogram(userId, filters, now = Date.now()) {
  const fromMs = Date.parse(filters.from);
  const toMs = filters.to ? Date.parse(filters.to) : now;
  const step = bucketStep(Math.max(0, toMs - fromMs));
  const { where, params, bind } = buildWhere(userId, filters);

  // A live range has no upper bound in the list, but the chart needs one.
  if (!filters.to) where.push(`created_at <= ${bind(new Date(toMs).toISOString())}`);

  const size = bind(step);
  const result = await pool.query(
    `SELECT (floor(extract(epoch FROM created_at) / ${size}::int) * ${size}::int)::bigint AS start,
            level, COUNT(*)::int AS count
     FROM logs
     WHERE ${where.join(" AND ")}
     GROUP BY 1, 2`,
    params
  );

  const buckets = new Map();
  const first = Math.floor(fromMs / 1000 / step) * step;

  for (let start = first; start * 1000 <= toMs; start += step) {
    buckets.set(start, {
      start: new Date(start * 1000).toISOString(),
      ERROR: 0,
      WARN: 0,
      INFO: 0,
      DEBUG: 0,
    });
  }

  for (const row of result.rows) {
    const bucket = buckets.get(Number(row.start));

    if (bucket && Object.hasOwn(bucket, row.level)) bucket[row.level] = row.count;
  }

  return {
    from: new Date(fromMs).toISOString(),
    to: new Date(toMs).toISOString(),
    stepSeconds: step,
    buckets: [...buckets.values()],
  };
}

module.exports = {
  getLogs,
  countLogs,
  getHistogram,
};
