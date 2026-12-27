-- Index for newest-first cursor pagination of one user's logs.
CREATE INDEX IF NOT EXISTS idx_logs_user_created_id
    ON logs (user_id, created_at DESC, id DESC);

-- Covered by the index above.
DROP INDEX IF EXISTS idx_logs_user_id;

-- Redact secrets in query strings that were stored before redaction existed.
UPDATE logs
SET endpoint = regexp_replace(
        endpoint,
        '([?&](?:[^=& ]*(?:token|secret|passw|pwd|api[_-]?key|auth|signature|credential|session|cookie|jwt)[^=& ]*|key|sig|code)=)[^& ]*',
        '\1[REDACTED]',
        'gi'
    ),
    message = regexp_replace(
        message,
        '([?&](?:[^=& ]*(?:token|secret|passw|pwd|api[_-]?key|auth|signature|credential|session|cookie|jwt)[^=& ]*|key|sig|code)=)[^& ]*',
        '\1[REDACTED]',
        'gi'
    )
WHERE endpoint LIKE '%?%' OR message LIKE '%?%';
