# PitchMates

**A shared workspace for event teams to organize sponsorship outreach, assign companies, and track every first pitch.**

PitchMates helps event organisers, marketing/ outreach departments of companies, and other event teams work from miscellaneous sponsor/lead lists. Import your leads, give each company an owner, and see who has already reached out before anyone sends another email.

## Why teams use PitchMates

- **Clear ownership.** Assign each company to one teammate. Everyone can see who is responsible and what has happened so far.
- **Fewer duplicate emails.** PitchMates checks the shared history before a first pitch goes out. Emails sent outside the app can be recorded in the same history.
- **A pitch specific to each company.** With AI research enabled, the app looks up the company and drafts a pitch using your event brief. The sender reviews the recipient, the ask, and any brochure attachment before sending through Gmail.
- **Progress the team can see.** Organizers can follow assignments, sends, and issues from the dashboard. Team members can log replies, calls, and next steps from the same workspace.

## How it works

1. **Set up an event.** Add a brief describing the event, the support you’re looking for, and any approved sponsorship benefits.
2. **Import leads.** Upload a spreadsheet such as CSV or Excel. With AI extraction enabled, you can also import from PDFs, screenshots, or pasted references.
3. **Assign companies.** Divide leads among team members and give everyone a queue to work through.
4. **Review and send.** Draft a pitch, review the recipient and message, and send from the member’s connected Gmail.
5. **Follow up.** Check the shared send history and record replies, calls, and next actions.

| Role | What they can do |
| --- | --- |
| Admin | Create events, invite teammates, manage assignments and materials, and pause sending. |
| Team member | Work on assigned leads, review drafts, send pitches, and log follow-ups. |
| Observer | View the event’s read-only progress summary. |

## Try the demo

Install Node.js 22.13 or newer and Python 3, then run:

```sh
git clone https://github.com/samanvithashivapuram/Pitchmates.git
cd Pitchmates
DEMO_MODE=1 npm start
```

Open [PitchMates locally](http://127.0.0.1:4173/), choose **Admin**, and open the sample event. Try **Overview** for team progress and **Leads** for company assignments and draft review. The demo uses sample data and a simulated inbox.

## Connect a real event

- **Google and Gmail.** Use the settings in [`.env.example`](.env.example) to configure Google sign-in. Each sender connects their own Gmail. Gmail acceptance is recorded as a send.
- **AI research.** Add a funded OpenAI API key to enable live company research and document extraction.
- **Test sends.** Set an approved test inbox before live outreach. The test batch lets a sender review the first five drafts and approve a batch of five or ten to that inbox.

For a hosted pilot, use HTTPS, keep credentials on the server, and use persistent storage for the event database. A [Dockerfile](Dockerfile) is included.

Run `npm test` to check the core workflows.
