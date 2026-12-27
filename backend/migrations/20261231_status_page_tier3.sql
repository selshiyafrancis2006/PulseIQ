-- Status page Tier 3: branding, optional response time charts and email subscribers.
BEGIN;

ALTER TABLE status_pages
    ADD COLUMN IF NOT EXISTS logo_url VARCHAR(500),
    ADD COLUMN IF NOT EXISTS accent_color VARCHAR(7),
    ADD COLUMN IF NOT EXISTS support_url VARCHAR(500),
    ADD COLUMN IF NOT EXISTS show_response_times BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS allow_subscribers BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS status_page_subscribers (
    id BIGSERIAL PRIMARY KEY,
    status_page_id INTEGER NOT NULL
        REFERENCES status_pages(id) ON DELETE CASCADE,
    email VARCHAR(254) NOT NULL,
    confirmed_at TIMESTAMPTZ,
    confirmation_sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (status_page_id, email)
);

-- Emails waiting to be sent. Rows are removed once sent or given up on.
CREATE TABLE IF NOT EXISTS status_page_email_outbox (
    id BIGSERIAL PRIMARY KEY,
    subscriber_id BIGINT NOT NULL
        REFERENCES status_page_subscribers(id) ON DELETE CASCADE,
    subject VARCHAR(300) NOT NULL,
    body TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_status_page_email_outbox_due
    ON status_page_email_outbox (next_attempt_at);
CREATE INDEX IF NOT EXISTS idx_status_page_email_outbox_subscriber
    ON status_page_email_outbox (subscriber_id);

COMMIT;
