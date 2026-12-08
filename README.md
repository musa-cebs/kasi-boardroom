# Kasi Boardroom Tour

Landing page and back office for the Kasi Boardroom Tour (Gauteng): Lerato Sennelo meets, interviews and mentors 20 people.

| Path | What it is |
|---|---|
| `/` | Public landing page and application form (posts to the Make webhook "Kasi Boardroom Intake") |
| `/team/` | Back office: GPS-style hub planner, pipeline, itinerary, outreach drafts. Password protected |
| `/privacy/`, `/terms/` | DRAFT legal pages. Have them reviewed and fill the highlighted blanks |
| `/api/kb.js` | Read-only feed from GoHighLevel (counts and pipeline names, no phone numbers) |
| `/data/gauteng.js` | Shared regions, towns and candidate venues |

## Environment variables (Vercel, production)
- `TEAM_KEY`: the back-office password
- `GHL_TOKEN`: GoHighLevel private integration token, read access to contacts (same token as the sampling-tour project can be used)

Without `GHL_TOKEN` the back office runs in sample mode with placeholder numbers.

## GoHighLevel tags
Make applies `kasi-boardroom`, `kb-applied`, `kb-region-<province>` and `kb-aplgo-yes` or `kb-aplgo-no` (already an APLGO distributor or not) to each applicant.
The team moves people through the pipeline by adding tags in GoHighLevel:
`kb-contacted`, `kb-shortlisted`, `kb-interviewed`, `kb-chosen`, `kb-waitlist`, `kb-joined-aplgo`, `kb-mentoring`.

## Before public launch
- Fill the highlighted blanks (company name, APLGO joining cost, dates, contact email, retention period).
- Have `/privacy/` and `/terms/` reviewed by a legal adviser.
- The landing page is public and indexable. `/team/`, `/api/` and the draft legal pages stay `noindex` (see `robots.txt` and `vercel.json`).
- Activate the Make scenario "Kasi Boardroom Intake -> GHL" and test with a clearly marked test contact.

Map tiles: OpenStreetMap, rendered with Leaflet 1.9.4 (no account or API key needed).

## Source tracking
Share the landing page with a source on the link, one per platform:
`/?utm_source=facebook`, `/?utm_source=instagram`, `/?utm_source=tiktok`, `/?utm_source=whatsapp`
(optionally `&utm_campaign=launch`). The page sends it as `channel`/`campaign`; Make adds the tag `kb-src-<platform>`,
and the back office Pipeline tab shows the counts. Applicants with no source are tagged `kb-src-direct`.

## Test guide
`/test/` is a phone-friendly checklist for testers (noindex). It builds a report they can send by WhatsApp. Remove the folder when testing is finished.
