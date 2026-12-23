# SafeLens Backend
NestJS + MongoDB (Atlas) API for SafeLens — HSE inspection platform, ETAP PFE.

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
| `GET /users`, `PATCH /users/:id` | admin | accounts, roles, sites, activation |
| `POST /users/invite`, `/users/:id/approve · reject · unlock · logout · reset-totp` | admin | decisions and help |
| `GET/PATCH /settings`, `POST /settings/test-mail` | admin | sign-up open or closed, accepted e-mail domains, sending test |

Rules: 6-digit codes, 10 minutes, 5 tries, used once, stored as a keyed hash. 5 wrong passwords lock the sign-in for 15 minutes;
a trusted device has its own counter, so a stranger cannot lock the owner out. A token stops working as soon as its session is closed.
E-mail goes through SMTP (`SMTP_USER`, `SMTP_PASS`): `npm run mail:setup` asks for them, checks them and fills `.env`.
New account requests are mailed to the admins, or to the sending mailbox when no admin has a real address. Without it, codes are printed in the server window in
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
  sites/       site schema
  database/    seed script + demo data
test/          API tests (in-memory models, `test-app.ts`) + optional real-MongoDB test
```
