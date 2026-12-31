# DerrickSafe Backend
NestJS + MongoDB (Atlas) API for DerrickSafe — HSE inspection platform, ETAP PFE.

## 1. Create the free database (once)
1. Sign up at **cloud.mongodb.com** → create a **free M0** cluster.
2. **Database Access** → add a user (username + password).
3. **Network Access** → add your IP (or `0.0.0.0/0` for development only).
4. **Connect → Drivers** → copy the URI and add `/safelens` before the `?`.

## 2. Run
```bash
npm install
cp .env.example .env     # paste MONGODB_URI, set JWT_SECRET and ADMIN_PASSWORD
npm run seed             # admin + demo site + 1 demo user per role
npm run start:dev        # http://localhost:3000/docs
npm test
```
No database yet? `npm run start:mem` runs the API with in-memory data and the demo accounts (lost on stop).

Optional, against a real database. It is **wiped**, so its name must contain `test` (the test refuses otherwise):
`MONGODB_URI_TEST="mongodb+srv://.../safelens_test?..." npm test`

## Accounts and sign-in
| Endpoint | Who | What |
|---|---|---|
| `POST /auth/login` | public | `{email, password, deviceToken?}` → a token, or `{otpRequired, challengeId, method}` on a new device |
| `POST /auth/login/verify` | public | `{challengeId, code}` → token + `deviceToken` (this device is trusted for 90 days) |
| `POST /auth/register`, `/register/verify` | public | account request: the address is checked by a code, then an admin decides |
| `POST /auth/password/forgot`, `/password/reset` | public | same answer whether the address has an account or not |
| `POST /auth/invitation/accept` | public | `{email, code, password}` |
| `GET/PATCH /auth/me`, `/me/password`, `/me/email`, `/me/totp/*`, `/me/sessions` | logged in | profile, authenticator app, connected devices |
| `POST/DELETE /auth/me/photo` | logged in | own profile photo (field `file`, JPEG or PNG, 3 MB max). Position, device and date are removed from the file before it is stored |
| `GET /users/:id/photo`, `DELETE /users/:id/photo` | logged in, managers | see someone's photo; whoever manages the account can remove it |
| `GET /users`, `/users/rights`, `PATCH /users/:id` | managers | the accounts you manage, each with what you `can` do; accounts: name, address, language, role, sites, activation. A new address is announced to both addresses, and verified by the next code |
| `GET /users/:id/departure`, `DELETE /users/:id {successorId?}` | admin, hse_manager | deletes an account for good. `departure` says what it holds. Open actions and inspections go to `successorId`; a permit in progress blocks. Sign-in, address and sessions disappear; the name stays in signed reports |
| `POST /users/invite`, `/users/:id/approve · reject · unlock · logout` | managers | decisions and help |
| `POST /users`, `/users/:id/reset-totp` | admin | account with a password; lost phone |
| `GET/PATCH /settings`, `POST /settings/test-mail` | admin | sign-up open or closed, accepted e-mail domains, sending test |

Who manages whom (`users/user-rights.service.ts`): nobody can change their own rights or give a role above their own.

| | sees and edits | can give | e-mail address, authenticator | delete |
|---|---|---|---|---|
| admin | everyone | every role | yes | yes |
| hse_manager | inspectors, supervisors, viewers | those roles | no | yes |
| supervisor | inspectors of their sites, account requests for an inspector | inspector, on their own sites | no | only an invitation |

A supervisor adds or removes only their own sites, and cannot turn off someone who also works elsewhere. A supervisor without any site follows them all.

Rules: 6-digit codes, 10 minutes, 5 tries, used once, stored as a keyed hash. 5 wrong passwords lock the sign-in for 15 minutes;
a trusted device has its own counter, so a stranger cannot lock the owner out. A token stops working as soon as its session is closed.
E-mail goes through SMTP (`SMTP_USER`, `SMTP_PASS`): `npm run mail:setup` asks for them, checks them and fills `.env`.
New account requests are mailed to the admins, or to the sending mailbox when no admin has a real address. Without SMTP, codes are printed in the server window in
development and the features are off in production. `OTP_EXEMPT_DOMAINS` skips the code for the demo addresses, which do not exist.
Changing `JWT_SECRET` signs everyone out and makes authenticator apps unreadable: use a recovery code or `reset-totp`.
Locked out of an account that cannot receive e-mail: `npm run reset-password -- admin@safelens.tn`.

Every route needs a JWT except those marked `@Public()`. Restrict by role with `@Roles(Role.Supervisor, Role.HseManager)`.
Roles: `inspector`, `supervisor`, `hse_manager`, `admin`, `viewer`. JSON fields are camelCase; ids are MongoDB ObjectId strings.

Demo accounts (password `Demo@2026`): `inspecteur@`, `superviseur@`, `hse@`, `direction@safelens.tn`.

## Incidents (Sprint 2)
| Endpoint | Who | What |
|---|---|---|
| `POST /incidents` | inspector, supervisor, hse_manager | create (`submit: true` to send at once). Same `clientUuid` again → `200` with the existing incident (offline resend) |
| `GET /incidents` | all | `status` (comma list), `severity`, `type`, `siteId`, `q`, `from`, `to`, `mine`, `page`, `limit` → `{items, total, page, limit}`. Inspectors only see their own |
| `GET /incidents/:id` | all | detail with `history`, `allowedTransitions` and `canEdit` for the current user |
| `PATCH /incidents/:id` | reporter | edit while `draft` or `returned` |
| `POST /incidents/:id/transitions` | by rule | `{to, comment}` |

Workflow (rules in `src/incidents/incident.enums.ts`):
`draft →(reporter) submitted →(supervisor/HSE) approved | returned*` · `returned →(reporter) submitted` ·
`approved → actions_in_progress → verification` (supervisor/HSE) · `verification →(HSE) closed | actions_in_progress*` — `*` comment required.
References: `INC-<year>-0001`, one counter per year. `npm run seed` also adds 8 demo incidents.

## Photos and voice notes (Sprint 3)
| Endpoint | Who | What |
|---|---|---|
| `POST /incidents/:id/media` | reporter, while `draft`/`returned` | multipart field `file`: photo JPEG/PNG/WebP (10 MB, max 6) or audio M4A/AAC/MP3/WAV/OGG (20 MB, max 3) |
| `GET /incidents/:id/media/:mediaId` | anyone who can see the incident | the file (send the JWT) |
| `DELETE /incidents/:id/media/:mediaId` | reporter, while `draft`/`returned` | remove |
| `POST /incidents/:id/media/:mediaId/transcribe` | anyone who can see it | retry a transcription |

Files go to `STORAGE_DIR` (default `uploads/`). Voice notes are sent to the Python AI service (`AI_SERVICE_URL`, Whisper);
each audio item has `transcript.status`: `pending → done | failed`, or `unavailable` when no AI service is set.

## Offline phones
`npm run voice:get` downloads the two speech models once (about 300 MB, checked by SHA-256) into `voice-models/`
(`VOICE_DIR` to change it). Phones take them over Wi-Fi from Profile → Offline mode, then understand a voice note with no network.

| Endpoint | |
|---|---|
| `GET /offline/voice` | models complete on this server, with sizes and hashes |
| `GET /offline/voice/:pack/:file` | one file; `Range` resumes a broken download |

Models: NVIDIA FastConformer (CC-BY 4.0), converted for sherpa-onnx. Sources are in `voice-packs.json`.

## Permits to work
| Endpoint | Who | What |
|---|---|---|
| `GET /permits/types` | all | the 7 kinds of work, their precautions, gas limits |
| `POST /permits` | inspector, supervisor, hse_manager | request, 12 h at most. Same `clientUuid` again returns the existing permit |
| `GET /permits`, `/permits/:id` | requester, holder, people of the site; all for supervisor, HSE, admin, viewer | `state=open·done`, `status`, `type`, `siteId`, `scope=mine`. The detail adds `conflicts`, `openIncidents` and `can` |
| `POST /permits/:id/approve · reject` | supervisor of the site, then HSE for hot work, confined space and electrical | never the requester or the holder; two signatures = two people |
| `POST /permits/:id/gas-tests` | holder, supervisor, HSE | out of limits: the work is suspended at once and everyone is told |
| `POST /permits/:id/start · hand-back` | holder | every precaution confirmed one by one |
| `POST /permits/:id/suspend` | anyone who sees it, except viewer | stop-work authority |
| `POST /permits/:id/resume · close` | supervisor of the site, HSE | `close {accepted: false, comment}` sends the holder back |
| `GET /permits/:id/pdf` | all who see it | sheet to display on site, with a QR code to the live state |

`requested → hse_review* → approved → active ⇄ suspended → handed_back → closed` · `rejected`, `cancelled`, `expired` (checked every minute; `*` only for the most
dangerous work). Rules and sources (HSG250, OSHA 1910.146 and 1915.11, NIOSH) are in `src/permits/permit.catalog.ts`; ETAP must replace them with its own procedure
before real use. `npm run seed:permits` adds four permits of the day for a demo.

## Emergency
| Endpoint | Who | What |
|---|---|---|
| `POST /emergencies` | field roles, admin | `type: sos` for anyone in danger; `evacuation` and `drill: true` for managers of the site. The site is the one given, else the nearest to the position (50 km), else the person's only site, else `400 site_needed` |
| `GET /emergencies/active`, `/emergencies`, `/:id` | people of the site; all for HSE, admin, viewer | what is going on, history, roll call with timeline |
| `POST /emergencies/:id/answer` | anyone on the roll call | `safe`, `help` or `away` |
| `POST /emergencies/:id/people/:userId` | managers of the site | answer for someone they have seen |
| `POST /emergencies/:id/position · details` | the person · the author or a manager | better position, kind of danger |
| `POST /emergencies` and `…/details` with `avoid: [{x, y}]` | managers of the site | exits of the site plan nobody must use; at least one stays open; everyone is told again when it changes |
| `POST /emergencies/:id/remind · close` | managers of the site | the author can only close as a false alarm; a reason is required while someone is missing |
| `GET /emergencies/sites`, `PATCH /emergencies/sites/:siteId` | managers | who is called and which phones ring; assembly point and site phone number |

`evacuate` says whether everyone has to leave. An evacuation launched while an SOS is open turns that SOS into an evacuation: people who had
answered "safe" are asked again. Phones that have DerrickSafe open ring and show the exits; a closed app stays silent.

**Automatic evacuation.** When the analysis of a report finds a danger that spreads (fire, smoke, gas, critical leak) with a high or critical severity, the
server counts down (15 s, `PATCH /settings {autoEvacuationDelay}`) and evacuates the site, even if the phone is lost meanwhile. The reporter cancels, starts at
once or says which site with `POST /incidents/:id/evacuation {action: cancel | now | site, siteId?}`; a cancelled one is told to the managers. Exits within a fifth of the plan's
width of the danger zone are closed; the farthest always stays open. Never for a missing helmet, a fall or a spill, a danger said to be over or a drill. A report older than
10 minutes, or from an unknown site, only asks the reporter (`asking`; `GET /incidents/evacuation/mine`). `PATCH /settings {autoEvacuation: false}` turns it off. The rule is in `incidents/ai/evacuation-rule.ts`.

One emergency at a time per site: a second SOS joins the first one, and a real SOS ends a drill. People who have not answered are called again every
2 minutes, 5 times at most. Positions of people are erased when it ends; only the place of the call for help is kept. Phone alerts (ntfy, top
priority) carry no name and no place. **This does not replace the site's alarm, radio or emergency plan**: it needs a network and a charged phone.

## Live updates
`ws://host:3000/live`. First message: `{"token": "<JWT>"}`, within 5 seconds; the server answers `{"ready": true}`, then `{"changed": ["incidents", "actions"]}` each time
something may have changed. It never sends the data: the apps read it again through the API, so its rights apply. Close code 4401: sign in again; 4429: more than 10 devices.
Topics: incidents, actions, inspections, permits, ppe, handovers, sites, users, emergencies, notifications, settings, weather, me.

## Sites
| Endpoint | Who | What |
|---|---|---|
| `GET /sites` | all | open sites with their zones. `?all=1` adds the closed ones (not for inspectors) |
| `POST /sites`, `PATCH /sites/:id` | admin | name, code, kind, region, operator, exact position |
| `GET /sites/:id/closing`, `POST /sites/:id/close {reason}`, `POST /sites/:id/reopen` | admin | closing is refused during an emergency or while a permit is running. The history stays |
| `GET /sites/:id`, `GET /sites/:id/overview` | all (inspectors: their own sites) | site card; incidents, actions, permits, inspections, weather, PPE, people, score and reports per zone |
| `POST /sites/:id/zones`, `PATCH`, `DELETE /sites/:id/zones/:zoneId` | admin, HSE, supervisor of the site | wells, tanks, workshop, living quarters... A removed zone stays readable on old reports |
| `GET /sites/:id/plan`, `POST` (`file`), `DELETE` | read: people of the site; write: same as zones | JPEG or PNG, 8 MB. Cleaned and kept in private storage |
| `PUT /sites/:id/layout {zones, markers}` | same as zones | places on the plan, from 0 to 1: zones, assembly points, exits, extinguishers, first aid, showers, emergency stops |
| `GET /sites/scores?months` | all but inspectors | safety score of each site, month by month, with what took points away |
| `PATCH /incidents/:id/zone {zoneId}` | admin, HSE, supervisor of the site | puts a zone on a report already sent, old ones included |

The score starts at 100 each month; the rules are in `src/site-board/site-score.ts`. Low incidents and near misses never cost a point, so that reporting is never punished.
**The points are a proposal to be confirmed by ETAP**, and a large site reports more than a small one: compare a site mostly with itself.

## Weather
| Endpoint | Who | What |
|---|---|---|
| `GET /weather` | all | every site: now, and the worst of each of the next 5 days |
| `GET /weather/sites/:id` | all | hour by hour, minutes of work per hour, permits the weather gets in the way of |
| `GET /weather/check?siteId&type&from&to` | all | dangers during a job and a safer time. `known: false` beyond the forecast |
| `GET /weather/heat?months&siteId` | all (inspectors: their own reports) | reports per 100 days by the highest temperature of the day |
| `GET /weather/alerts` | all | alerts already sent |
| `POST /weather/replay {day}`, `DELETE` | admin, HSE | plays a real past day for an hour, to see the alerts out of season. Everything is marked `ESSAI` |
| `POST /permits/:id/reschedule {startAt, endAt, comment?}` | requester before any signature; then supervisor of the site or HSE, never the requester or the holder | HSE signs again if a supervisor moves the most dangerous work |

Forecasts come from [Open-Meteo](https://open-meteo.com) (free without an account for non-commercial use, 10,000 calls a day, data CC BY 4.0; dust from CAMS),
once every 30 minutes for all sites. `WEATHER=off` turns it off. The team of a site is told 3 hours before level 2 or 3, once per day, danger and level; at night only
for level 3. A level 2 wind only goes to supervisors, HSE and people with a permit it stops. Each report keeps the weather of its place and hour, filled in later if the network was down.

Limits and sources are in `src/weather/weather.rules.ts`: NIOSH 2017-127 for heat (work and rest minutes), confirmed by the OSHA heat index, EN 280 (45 km/h, adjustable) and CNAM R406 (72 km/h) for
wind, dust turned into visibility (D'Almeida 1986) with the WMO/UNDRR sandstorm thresholds, simplified. **They are guides based on a forecast, not a measurement on
site**: the limit of the machine and the site manager come first, and ETAP must confirm them before real use.

**PPE stock** (`/ppe`): quantity per site and size, requests, hand-over with confirmation, returns, and one-by-one gear (harness, gas detector,
breathing set) that cannot be handed over once its check is overdue. Stock and its history are written in one atomic update. The order list compares
the last 90 days of hand-overs with what is left; missing-PPE reports (AI detections and text) are shown next to the stock. Life and check intervals
come from public guidance (manufacturers, HSE INDG367 and HSG53, OSHA); ETAP must confirm them. `npm run seed:ppe` adds a demo stock.

`npm run seed:plan` adds a site called TEST with a real, public evacuation plan (a building in Dresden, CC BY-SA 4.0, see `demo/CREDITS.md`)
and its safety signs, so the plan can be tried during a drill. It is not an oil site: close it from its page when it is no longer needed.

## Structure
```
src/
  main.ts, app.module.ts, config.ts, setup.ts
  common/      roles enum, @Public @Roles @CurrentUser
  auth/        login, JWT, global guards
  users/       schema, service, admin controller
  incidents/   schema, workflow rules, service, controller; media/ uploads
  storage/     file storage (disk; MinIO later)
  transcription/ client of the Whisper service
  permits/     permit-to-work rules, workflow, PDF
  emergencies/ SOS, roll call, drills
  live/        WebSocket: tells the apps what to read again
  weather/     forecast per site, alerts, safer times
  sites/       site schema
  database/    seed script + demo data
test/          API tests (in-memory models, `test-app.ts`) + optional real-MongoDB test
```
