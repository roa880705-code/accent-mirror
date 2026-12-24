# Usage statistics — disabled development proposal

This change removes the old browser password gate, per-device tracking and raw stats calls from the app. It does **not** deploy to production or change any production permissions. Both the client flag and the proposed database collection switch start off.

Proposed scope, subject to owner approval:
- Signed-in users who opt in on that browser only (off by default).
- One row per account and Japanese calendar day, recording whether the app was used and whether an edit action occurred. Multiple devices do not inflate daily account totals. Existing edit counts are not comparable.
- No task contents, email addresses, device identifiers or arbitrary client-specified user/date/count fields. The account identifier is used inside the protected database for deduplication; this is not fully anonymous.
- Authorized admins see only four account counts, not individual records. The owner assigns admin authorization using the verified account UUID through privileged database administration; no credentials or owner identities belong in source control.
- Consent withdrawal stops new submissions from that browser; already submitted daily rows are retained until expiration. Account deletion cascades to new records.
- Before enabling collection, verify a daily owner-operated retention job that calls the private prune function and retains at most 90 Japanese calendar days. Update public privacy information to match actual operation; opt-in is browser-specific.

## Separate operational review required

1. Verify the owner's choice of collection scope, privacy notice, admin identity, retention job, and the entire migration in a non-production environment.
2. Release reviewed frontend without legacy telemetry; keep the new feature off. Confirm login, task sync, planner and older-client behavior.
3. Separately authorize legacy access closure. Rehearse `02-disable-legacy-access.sql`; verify no public/client reads or writes to these two legacy tables, with all rows preserved. Assess dependencies before changing permissions and keep a reviewed rollback plan. Do not enable the old tracking as a rollback.
4. If approved, install the aggregate schema, add only the verified owner as administrator, verify access with separate test accounts, ensure retention is scheduled, enable database and client switches in order. Test the real public flow with consent disabled/enabled, normal user, admin, guest and account switching. Until these gates pass, leave collection off.
5. Legacy historical records are not migrated, exposed, or deleted by this proposal. Their retention/deletion requires separate owner review.

Tests run against fictional accounts and a disposable PostgreSQL service—not production.
