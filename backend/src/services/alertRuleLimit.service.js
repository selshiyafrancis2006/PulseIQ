// Every active rule is evaluated on every incoming sample, so an unbounded
// number of rules per user would slow ingestion for everyone.
const MAX_RULES_PER_USER = 100;

class RuleLimitError extends Error {
    constructor() {
        super(
            `Alert rule limit reached (${MAX_RULES_PER_USER}). ` +
            'Delete a rule before adding another.'
        );
        this.name = 'RuleLimitError';
        this.code = 'RULE_LIMIT';
    }
}

// Counts every rule the user owns, host and APM alike. It must run inside the
// transaction that holds lockUserRules(): the lock is what stops two
// simultaneous creates from both reading 99 and both inserting.
async function assertRuleLimit(client, userId) {
    const result = await client.query(
        'SELECT COUNT(*)::int AS count FROM alert_rules WHERE user_id = $1',
        [userId]
    );

    if (result.rows[0].count >= MAX_RULES_PER_USER) {
        throw new RuleLimitError();
    }
}

module.exports = { MAX_RULES_PER_USER, RuleLimitError, assertRuleLimit };
