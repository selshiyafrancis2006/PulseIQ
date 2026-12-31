-- Database-level separation of accounts. Signed-in requests run as the role
-- pulseiq_tenant with app.user_id set, and these policies then hide every other
-- account's rows, even from a query that forgets to filter. The table owner,
-- which runs migrations, jobs and agent ingestion, is not restricted.
-- Run this again after adding a table that belongs to an account.
DO $$
DECLARE
    item RECORD;
    condition TEXT;
    protected TEXT[];
    added BOOLEAN := TRUE;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'pulseiq_tenant') THEN
        BEGIN
            CREATE ROLE pulseiq_tenant NOLOGIN;
        EXCEPTION WHEN duplicate_object OR unique_violation THEN
            NULL;
        END;
    END IF;

    IF NOT pg_has_role(current_user, 'pulseiq_tenant', 'MEMBER') THEN
        EXECUTE format('GRANT pulseiq_tenant TO %I', current_user);
    END IF;

    GRANT USAGE ON SCHEMA public TO pulseiq_tenant;
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO pulseiq_tenant;
    GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO pulseiq_tenant;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public
        GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO pulseiq_tenant;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public
        GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO pulseiq_tenant;

    -- Tables that name their account. In alert_events, user_id is who acted,
    -- so it is matched through its alert and host below instead.
    FOR item IN
        SELECT c.table_name AS name
        FROM information_schema.columns c
        JOIN information_schema.tables t USING (table_schema, table_name)
        WHERE c.table_schema = 'public' AND c.column_name = 'user_id'
          AND t.table_type = 'BASE TABLE' AND c.table_name <> 'alert_events'
    LOOP
        EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', item.name);
        EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON public.%I', item.name);
        EXECUTE format(
            'CREATE POLICY tenant_isolation ON public.%I USING (user_id = NULLIF(current_setting(''app.user_id'', true), '''')::int)',
            item.name);
    END LOOP;

    SELECT array_agg(c.relname::text) INTO protected
    FROM pg_class c
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'
      AND c.relname <> 'alert_events'
      AND EXISTS (SELECT 1 FROM pg_attribute a
                  WHERE a.attrelid = c.oid AND a.attname = 'user_id' AND NOT a.attisdropped);

    -- Tables that belong to an account through a parent row. A row is visible
    -- when every parent it names is visible, and it names at least one. Repeats
    -- until no further table is reached.
    WHILE added LOOP
        added := FALSE;

        FOR item IN
            SELECT child.relname::text AS name,
                   string_agg(format('%I IS NOT NULL', col.attname), ' OR '
                              ORDER BY col.attname) AS has_parent,
                   string_agg(format(
                       '(%1$I IS NULL OR EXISTS (SELECT 1 FROM public.%2$I p WHERE p.%3$I = %4$I.%1$I))',
                       col.attname, parent.relname, ref.attname, child.relname), ' AND '
                              ORDER BY col.attname) AS parents_visible
            FROM pg_constraint k
            JOIN pg_class child ON child.oid = k.conrelid
            JOIN pg_class parent ON parent.oid = k.confrelid
            JOIN pg_attribute col ON col.attrelid = k.conrelid AND col.attnum = k.conkey[1]
            JOIN pg_attribute ref ON ref.attrelid = k.confrelid AND ref.attnum = k.confkey[1]
            WHERE k.contype = 'f'
              AND child.relnamespace = 'public'::regnamespace
              AND parent.relname::text = ANY (protected)
              AND NOT child.relname::text = ANY (protected)
              AND child.relname <> 'users'
            GROUP BY child.relname
        LOOP
            condition := format('(%s) AND %s', item.has_parent, item.parents_visible);
            EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', item.name);
            EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON public.%I', item.name);
            EXECUTE format('CREATE POLICY tenant_isolation ON public.%I USING (%s)',
                           item.name, condition);
            protected := protected || item.name;
            added := TRUE;
        END LOOP;
    END LOOP;
END
$$;
