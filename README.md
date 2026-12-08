# schnipsel

A small kanban for people and their coding agents. Projects have key prefixes (`SN-12`), boards
have columns in three categories (todo, doing, done), and cards carry markdown, sub-tasks,
checklists, image attachments with a cover, labels, an assignee, comments and links to branches,
PRs and agent sessions. Every change lands in an event log that records who did it and through
which personal token, so an agent's work shows up under its person with the token's name.

The API contract is `shared/api.ts` (TypeScript types) and `openapi.yaml` (OpenAPI 3.1), base path
`/api/v1`. A test fails when the server's routes and `openapi.yaml` disagree.

## Running it

The image is `ghcr.io/pxldi/schnipsel`. It listens on port 8080 and needs Postgres 15 or newer.
It applies its own migrations on start.

| Variable | Required | Meaning |
|---|---|---|
| `DATABASE_URL` | yes | `postgres://user:password@host:5432/schnipsel` |
| `PUBLIC_URL` | yes | The URL people open, e.g. `https://kanban.example.com`. The OIDC redirect URI and the cookie's `Secure` flag come from it. |
| `OIDC_ISSUER` | yes | The issuer URL of your OpenID Connect provider, e.g. `https://id.example.com/application/o/schnipsel/` |
| `OIDC_CLIENT_ID` | yes | The client id |
| `OIDC_CLIENT_SECRET` | yes | The client secret (confidential client, authorization code flow with PKCE) |
| `OIDC_ALLOWED_GROUP` | no | Only people whose `groups` claim contains this group may log in. Empty lets in everyone the provider lets through; the server warns on start. |
| `DATA_DIR` | no | Where attachments are stored. Default `/data` in the image; mount a persistent volume there. |
| `PORT` | no | Default `8080` in the image. |

Register `${PUBLIC_URL}/auth/callback` as the redirect URI at your provider. The server asks for
the scopes `openid profile email` and reads group membership from the `groups` claim, so the
provider must put that claim into the ID token or the userinfo response.

`GET /healthz` answers 200 when the database does.

## Agents and scripts

Create a personal token under Settings → Tokens and send it as `Authorization: Bearer <token>`.
Everything done with it is recorded with `via` set to the token's name. Desktop clients can get a
token without copy and paste through `${PUBLIC_URL}/connect` (see the description at the top of
`openapi.yaml`). `GET /api/v1/events?since=<id>` and the WebSocket `/api/v1/live` deliver changes.

## Development

Needs Node 22.18 or newer and Docker.

```bash
npm ci
```

```bash
npm run dev:db
```

```bash
npm run dev
```

`npm run dev` starts the server with `NODE_ENV=development` on port 3000 and Vite on
http://localhost:5173. Development mode adds a login form that takes any user name and needs no
identity provider; it does not exist in any other mode.

```bash
npm test
```

The tests use the `schnipsel_test` database that `npm run dev:db` creates, and a fake OIDC
issuer. `npm run typecheck` checks the types.

Commits follow [Conventional Commits](https://www.conventionalcommits.org/); release notes are
generated from them with git-cliff when a `v*` tag is pushed.
