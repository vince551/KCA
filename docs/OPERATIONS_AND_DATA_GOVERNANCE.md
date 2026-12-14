# KCA / Sauti Yetu — operational safeguards

## Child-data and safeguarding retention

The platform must not invent or silently apply retention periods. Migration 0032 creates a governance register for the Assembly's approved retention decisions. It deliberately does not delete, anonymise, or archive any existing records.

Before a policy is approved, the responsible authority must document the applicable legal basis, category, retention mode, period (or explicitly approved indefinite retention), effective date, reviewer, and next review date. Safeguarding referrals and guardian-consent evidence require separate consideration; they must not inherit ordinary participation-submission periods by default.

Persistent child-account enrollment remains feature-gated. Do not enable it until the organisation has approved the consent notice, evidence handling, access roles, withdrawal process, and staff verification procedure.

## Access review

At least quarterly, the designated administrator and safeguarding lead should review:
- active coordinator and safeguarding access;
- staff and stakeholder accounts that no longer need access;
- access to safeguarding queues and referral history;
- child-account consent evidence and paper-reference handling;
- audit events for restricted child-data access.

Immediately suspend access when a role is no longer required, and preserve the corresponding audit record.

## Backups and recovery

Configure encrypted automated PostgreSQL backups and point-in-time recovery in the database provider's dashboard. Store a separate encrypted export outside the production database account. Restrict restore access to designated administrators.

A recovery exercise must use a separate non-production database:
1. Record the backup timestamp and recovery point.
2. Restore into an isolated database, never over production.
3. Verify migration history and row counts for core tables.
4. Verify sitting, minutes, vote, resolution, consent, and safeguarding relationships.
5. Run the backend test suite and application smoke checks against the restored database.
6. Record recovery duration, data-loss window, operator, and any defects.

Do not claim recovery readiness until a restore has actually been completed and documented. Database-provider backup settings and credentials are infrastructure configuration and are not changed by the application migration.

## Scheduled stakeholder reminders

The existing reminder sweep is currently invoked by authorised workflow requests. It is not an independent scheduler. A production cron job must run the reminder sweep using a least-privilege database credential or a signed internal endpoint. Never place a database URL or cron secret in source control. Confirm the scheduled job's environment, timezone (UTC), logs, deduplication, and failure alerting before treating reminders as guaranteed.

## Incident response

For suspected child-data exposure: restrict affected access, preserve logs and relevant evidence, notify the designated safeguarding and data-protection leads through the approved internal channel, assess scope and impact, and follow the organisation's legally approved notification process. Do not place child narratives or identifying details in public incident tickets.
