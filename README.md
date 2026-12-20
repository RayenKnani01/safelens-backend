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

Optional, against a real database (it is wiped, use a separate one):
`MONGODB_URI_TEST="mongodb+srv://.../safelens_test" npm test`

## Auth (Sprint 1)
| Endpoint | Who | What |
|---|---|---|
| `POST /auth/login` | public | `{email, password}` → `{accessToken, tokenType, expiresIn}` |
| `GET /auth/me` | logged in | current profile |
| `POST /auth/me/password` | logged in | `{currentPassword, newPassword}` |
| `GET/POST /users`, `PATCH /users/:id` | admin | manage accounts, roles, activation |

Every route needs a JWT except those marked `@Public()`. Restrict by role with `@Roles(Role.Supervisor, Role.HseManager)`.
Roles: `inspector`, `supervisor`, `hse_manager`, `admin`, `viewer`. JSON fields are camelCase; ids are MongoDB ObjectId strings.

Demo accounts (password `Demo@2026`): `inspecteur@`, `superviseur@`, `hse@`, `direction@safelens.tn`.

## Structure
```
src/
  main.ts, app.module.ts, config.ts, setup.ts
  common/      roles enum, @Public @Roles @CurrentUser
  auth/        login, JWT, global guards
  users/       schema, service, admin controller
  sites/       site schema
  database/    seed script
test/          API tests (in-memory model) + optional real-MongoDB test
```
