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

function buildWhere(userId, filters) {
  const params = [userId];
  const bind = (value) => `$${params.push(value)}`;
  const where = ["user_id = $1", `created_at >= ${bind(filters.from)}`];

  if (filters.to) where.push(`created_at <= ${bind(filters.to)}`);
  if (filters.level) where.push(`level = ${bind(filters.level)}`);
  if (filters.service) where.push(`service ILIKE ${bind(contains(filters.service))}`);
  if (filters.source) where.push(`source ILIKE ${bind(contains(filters.source))}`);

  if (filters.search) {
    const term = bind(contains(filters.search));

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

module.exports = {
  getLogs,
  countLogs,
};
