-- Team accounts: a member signs in with their own email and password and works
-- on the owner's data. Deleting the owner deletes the members.
ALTER TABLE users
    ADD COLUMN IF NOT EXISTS account_owner_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
    ADD COLUMN IF NOT EXISTS role VARCHAR(10);

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'users_team_role_check' AND conrelid = 'users'::regclass
    ) THEN
        ALTER TABLE users ADD CONSTRAINT users_team_role_check CHECK (
            (account_owner_id IS NULL AND role IS NULL)
            OR (account_owner_id IS NOT NULL AND role IS NOT NULL AND role IN ('viewer', 'editor'))
        );
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_users_account_owner
    ON users (account_owner_id) WHERE account_owner_id IS NOT NULL;
