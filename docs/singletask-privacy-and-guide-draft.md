# Privacy notice and first-use guide — release review

The static `todo-stopwatch/privacy.html` page is a **draft**, has no script, and can be opened without a session. The main app links it from settings, the account section and account-safety gate. It must not be represented as the current production policy. Do not publish the draft or configure it as the production Google OAuth privacy URL yet.

The five-step guide remains optional and can be reopened from Settings. Its example timer operates exclusively in the guide: no real task, history, sync, or statistics writes. Leaving a step or closing the guide resets the practice timer.

## Verify before publication

- Approve actual operator information and a public contact channel capable of handling requests about personal data; confirm the legally appropriate method of making operator information available. Do not use a private personal email or home address without explicit authorization.
- Verify actual Google OAuth branding, consent-screen data scopes, redirect destinations, and public homepage/privacy URL; policy must describe actual data access, including basic profile metadata if present. Account sync is not Google Calendar integration.
- Confirm hosting/processing providers, data regions, access controls, contractual safeguards and relevant international-transfer disclosures; confirm actual logging/retention and privacy-related operational settings. Verify links.
- Verify the current backup cadence/retention and procedures for missing history. Test account/data access, correction, deletion, consent withdrawal and retention across live data, auth, backups, legacy metrics and local devices through an authorized non-production rehearsal. Do not present logout, unlinking Google, or timer reset as account deletion.
- Confirm chosen usage-collection scope; keep new telemetry disabled until legacy access closure, privacy notice, admin authorization and retention are reviewed. Existing legacy measurements must have a separately approved disposition. See `usage-statistics-draft/README.md`.
- Confirm the procedure for identity verification, request handling, incident response, and applicable legal requirements. This draft is not a legal-compliance certification.
- After the operator confirms the final text and operational readiness, remove draft labels and the noindex directive, set the effective date, publish the correct URL, verify it without authentication including on mobile, and only then update the Google OAuth branding/consent configuration if appropriate.
- Test the user journey with a new account and a guest on real devices; check data preservation and guide reopening/skip. Do not deploy from this branch without separate review.

## Official references (reviewed for drafting)

- Personal Information Protection Commission: https://www.ppc.go.jp/personalinfo/legal/guidelines_tsusoku/
- Google API Services User Data Policy: https://developers.google.com/terms/api-services-user-data-policy
- Google authentication app branding: https://developers.google.com/identity/verification/authentication-policy-compliance
- Google privacy: https://policies.google.com/privacy
- Supabase privacy: https://supabase.com/privacy
- Cloudflare privacy: https://www.cloudflare.com/privacypolicy/
- jsDelivr privacy: https://www.jsdelivr.com/terms/privacy-policy

No actual production credentials, identities, audit data, user inputs or operational findings are part of this draft.
