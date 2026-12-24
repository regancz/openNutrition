# Garmin integration

Connect a Garmin account and openNutrition reads what Garmin recorded: your weigh-ins, your days
(sleep, HRV, stress, Body Battery, steps, heart rate) and your activities. It only ever reads. Nothing
is written to Garmin, and nothing Garmin sent changes a target.

## Connect

Settings, Garmin. Three steps:

1. Open Garmin's sign-in page in the new tab and log in there.
2. When Garmin sends you back, copy the whole address of that page from the browser bar.
3. Paste it here and press Connect. A ticket works once, so do it right away.

The first import then starts by itself and can take a quarter of an hour or more: the weigh-ins come
first, in one request for the whole range, then about 91 days of wellness data are read one request at
a time, 1.5 seconds apart, and the activities after those days. Only the writes of the weigh-ins to
the weight table come after the days. Settings says so while it does. From then on a sync starts when
you open Today or the calendar and the last one is older than three hours, and in the background at
start-up and every six hours after that.

This uses Garmin's consumer API for personal use, not a Garmin business integration: it is the same
API Garmin's own phone app calls, for one person's own account, and nothing here is offered as a
service for other people's accounts.

## Regions

Only the international service is supported. A Garmin China account is refused
(`garmin_region_unsupported`): the China service is a separate deployment with its own sign-in hosts,
and its ticket hand-off has not been tried against a live account, so v1 refuses the region instead
of offering a link that may not work.

## What is synced

- **Weigh-ins**: weight, body fat, muscle mass, bone mass, body water, visceral fat.
- **The day**: steps, distance, active energy, resting energy (BMR), intensity minutes, resting heart
  rate.
- **Sleep**: score, duration and its stages, average heart rate, average SpO2, average respiration,
  resting heart rate, overnight HRV, HRV status, Body Battery change.
- **HRV**: status, last night, weekly average, last night's five-minute high, and Garmin's baseline as
  it sent it.
- **Stress**: average and maximum. **Body Battery**: minimum, maximum and current level.
- **Training status**: VO2 max, the status and the load balance, the last two as Garmin sent them.
- **Activities**: type, name, minutes, distance, energy, average and maximum heart rate. For a
  strength activity also the working sets: how many, the volume, and the best estimated one-rep max
  per exercise.

A weigh-in's weight also becomes a body weight like any other: it takes over an openGym row for the
same day, never a weight you entered by hand, and a weight Garmin no longer has is removed.

Everything on the Today card and on the body-fat row beside the tape measurements is display-only.
Garmin's energy numbers (active, resting, an activity's) never enter a target.

## What is not synced

- **Garmin's own food log is never imported.** The daily summary's `consumedKilocalories` is not read.
- **The time of day of an activity is not kept.** `garmin_activities` stores the date only: Garmin's
  start time is a local wall-clock string with no timezone, and the account's timezone is not stored
  here, so it cannot be turned into a moment without inventing one. Two things that openGym's timed
  workouts feed are therefore missing on a Garmin day: the "usual start" time on Today, and the fuel
  hint that goes with it.
- **Training readiness** is not parsed in v1: the payload was not available when the parsers were
  written. VO2 max and the training status come from the training status path instead.
- **Body Battery charged and drained** are not in the stress payload and are left out.
- **Nothing is written to Garmin**: no workout is created, scheduled or deleted.
- The Personal API key path and a loopback bridge are not part of v1.

## Endpoints

| Endpoint | What it answers |
|---|---|
| `GET /api/v1/integration/garmin` | The link as it stands: region, name, last sync, last error, imported days, whether it needs a new sign-in. Never a session, a token or a ticket. |
| `POST /api/v1/integration/garmin` | `{ "region": "intl", "ticket": "ST-…" }` links the account and reads today's summary as a live check. |
| `DELETE /api/v1/integration/garmin` | Unlinks and keeps the data. With `?removeImported=1` the days, activities and Garmin weigh-ins go too; weights you entered stay. |
| `POST /api/v1/integration/garmin/sync` | Starts a run. Waits up to a minute, then answers `202 { "status": "running" }` while it goes on in the background. |
| `GET /api/v1/integration/garmin/today?date=YYYY-MM-DD` | The day's numbers and its activities. Read-only, starts no sync. `day` is null when the account is linked but has no row for that date. |
| `GET /api/v1/integration/garmin/body?from=YYYY-MM-DD&to=YYYY-MM-DD` | The days in the range that carry body composition, newest last. Read-only. |
| `GET /api/v1/integration/training?from=&to=` | The merged training view (Garmin activities and openGym). Read-only; it offers a stale Garmin account a sync. |

Limits:

- The first import reads 90 days of wellness data and 400 days of weigh-ins and activities. A later
  sync re-reads the days since the last one and three more, because Garmin fills a day in late.
- Activities are read 100 at a time, at most ten pages.
- `body` takes a range of at most two years, and `from` has to come before `to`.
- Requests to Garmin go one at a time per account, at least 1.5 seconds apart. A `429` is waited out
  once, then the run stops with the reason on the link.
- One request stream per account: a second connect or sync answers `409` while one is running, and
  while the account is being unlinked.
- A sync older than three hours counts as stale. After a failed try the next one waits fifteen
  minutes. A session Garmin refused is not offered again until the person signs in again.
- The app on the phone alone has no server: every Garmin route answers 404 and the Today card draws
  nothing.

## Why the password never reaches this server

You sign in on Garmin's own page, the same embed widget Garmin's phone apps use; this server only
builds the address. Garmin then sends the browser back with a one-time service ticket in the address,
and the server exchanges that ticket for a token pair at Garmin's token endpoint. The password was
typed into Garmin's page and never sent here.

A ticket works once, and only an address on Garmin's own sign-in hosts over https is accepted, so
another site cannot make the server spend one. The session is sealed with AES-256-GCM under a key the
server creates for itself and keeps in `app_config`, bound to the account it was made for. So a dump
of `garmin_links` alone gives no tokens, and a seal copied into another account's row does not open.
The key is in the same database as the seals it opens, so `app_config` has to be treated like a
password: whoever holds that key can open every seal. A session, a token or a ticket is never logged,
never in an error message and never in an API response.

## Troubleshooting

- **"Garmin refused that request" (403).** Garmin refused one path for this account. Nothing is
  retried in a loop; the reason stays on the link and Settings shows it as the last error. Unlink
  while keeping the data and connect again. If it keeps happening, that path is not one this build
  may read.
- **Empty training readiness.** Not read in v1, so there is nothing to show. That is expected.
- **"Garmin no longer accepts this sign-in" (`needsReauth`).** The stored session was refused, or this
  server could no longer open it, for example after a password change. Settings shows a row to unlink
  and keep your data; connect again and the import carries on from where it was instead of reading
  the whole history again. No page retries a refused session.
- **"That is not a Garmin sign-in ticket."** Copy the whole address of the page Garmin sent you back
  to, right after signing in: a ticket works once.
- **"A sync or a connect is already running for this account."** One request stream per account. Try
  again in a moment.
- **The first import takes a quarter of an hour or more.** Settings says so while it runs; the Today
  card fills in as the days arrive.
