# Outreach Desk

A standalone web app for committee sponsorship outreach. It has its own login, event access, shared lead list, draft review, and send history.

## Open the local demo

Install Node.js 22.13+ and Python 3. Open **Start Demo.command** on macOS or, from this directory, run:

    DEMO_MODE=1 npm start

Open [the demo](http://127.0.0.1:4173) and choose an account. Use separate browser profiles to keep two sessions open. The demo never sends real email.

| Demo user | Role | How to join |
| --- | --- | --- |
| Samanvitha | Admin | Select the existing Xenora MUN event or enter XENORA-ADMIN |
| Ananya | OC member | Enter XENORA-OC |
| Arjun | OC member | Enter XENORA-OC |
| Committee Head | Observer | Enter XENORA-HEAD |

Try **Leads → Paper Boat → Generate draft** as the assigned member. Import a list or add a new OC member to see uncontacted leads divide across the team. The admin can also use **Balance assignments** from Overview. Use **Send test to myself** to put a message in that member’s demo inbox. Then send the first pitch to the displayed sample address. Another member’s view updates automatically. A manual record on an untouched company also counts as a first pitch and blocks a duplicate.

## What V1 records

- Each event has its own members, join codes, campaign brief, PDF brochure, company list, and history. Only event admins issue join codes. Admin codes are tied to a nominated account and can be redeemed once. The local demo has a reusable example tied to its admin account.
- Import CSV, TSV, XLSX, pasted references, PDFs, and screenshots. The preview and lead directory show up to 250 references per page, with navigation across all results. A separate row number appears next to the contact name, company and email. The importer recognizes sheets that switch headers or group contacts under company headings. New companies are assigned as evenly as possible to eligible OC members, while sent and manually assigned companies retain their owners. Excel tabs without a recognizable company header are flagged. Pasted emails can also be saved as writing samples.
- AI handles text and image extraction for configured deployments. It researches a listed company, suggests a route and pitch, and drafts a message. A person reviews the final recipient and copy. AI cannot send mail.
- App sends update the team after Gmail accepts the send. Direct Gmail sends, replies and calls can be logged manually. A first-send reservation also checks for the same recipient at another company. If the send result is unclear, the record stays blocked until an administrator reconciles it.
- Observers see high-level activity and counts. Their account cannot open contact records or change event data. Live updates currently refresh about every 1.2 seconds while the app is active.

## Test a batch from your queue

In Leads, select **Test batch agent**, then **Next 5** or **Next 10** and enter your test inbox. The agent selects pending companies in the order used by My leads. Review the first five drafts and explicitly approve the batch. With Next 10, this approval lets the remaining five send without a second stop. The recipient is locked for the whole run and samples are marked [TEST]. These sends never change sponsor outreach status. Demo mode simulates delivery. For live use, connect Gmail and enter your connected mailbox address or add the controlled destination to PILOT_RECIPIENTS.

## Deploy an invite-only pilot

1. Put the source on a host that runs Node.js and Python 3 or use the Dockerfile. Use one process with a persistent volume for the SQLite database. Set a public HTTPS address for the app. Configure the proxy for upload bodies up to 22 MB and AI processing responses up to 90 seconds.
2. Copy .env.example to .env for local configuration, or set environment variables in the host. Set DEMO_MODE to 0, HOST to 0.0.0.0, APP_URL to the exact HTTPS origin, DB_PATH to the persistent volume, and ADMIN_EMAIL to your Google sign-in address. Keep secrets in the host's environment.
3. In Google Cloud, enable the Gmail API and configure a web OAuth client. Register APP_URL followed by /auth/google/callback as an authorized redirect URI. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET. In OAuth testing, add the real pilot Gmail accounts as test users. Sign-in uses Google identity. Sending requests a separate Gmail send-only permission.
4. Set OPENAI_API_KEY and AI_MODEL on the server for AI research, pasted-reference extraction, and PDF/image extraction. Select a model enabled for web search, image input, structured outputs and PDF input. CSV/XLSX imports, lead workflow, and manually written messages do not require an AI provider. Use the Privacy page as a starting point and add your operator contact and retention policy before a broader release.
5. Set PILOT_RECIPIENTS to a comma-separated list of addresses you control. This limits first pitches while allowing members to send self-tests. Then start the service, sign in as admin, create Xenora MUN, upload current materials, and privately share the appropriate event codes.

A Gmail sending connection stays in its server session until the access token expires, the member disconnects, signs out, or the service restarts. Members reconnect when needed. The app does not store Gmail passwords or refresh tokens. Keep backups of the database and attachments. Google OAuth verification may be required before inviting users outside your test group.

## Tests

Run npm test. The automated suite uses separate OC sessions and simulated mail. It checks concurrent attempts, shared activity, manual sends, observer permissions, Excel and CSV handling, event isolation, code rotation, and email encoding. Use Gmail test users and an approved recipient for the first real provider test.
