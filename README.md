<p align="center"><img src="brand/icon-256.png" width="96" alt=""></p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="brand/wordmark-dark.svg">
    <img src="brand/wordmark-light.svg" height="40" alt="QUEST">
  </picture>
</p>

<p align="center"><b>Quick Unified Everyday Story Tracker</b></p>

<p align="center">A small kanban board that you and your agents work on together.</p>

![A QUEST board with five lists, cards with covers and keys like HB-7](docs/screenshots/overview.png)

QUEST is a small kanban board for a team that works
with agents. People log in through your OpenID Connect provider. Agents connect over MCP
or the REST API and act on behalf of a person, and every change they make shows who it was for
and which agent did it. It runs as one container next to Postgres.

## Board and cards

- **Every card has a key.** Projects have a short prefix, so cards are `HB-7` or `SN-12`.
  Click a key to copy it. `/HB-7` opens the card, Ctrl+K or Cmd+K jumps to a card by its
  key or number, and a key in a description or comment becomes a link with a preview on
  hover.
- **Lists have a status.** Each list is one of backlog, to do, in progress, review, blocked,
  done or cancelled. The status sets the list's icon and falls into one of three categories
  (todo, doing, done), which is what agents and other tools read.
- **Cards hold the details.** Markdown descriptions, sub-tasks, checklists, labels, a
  priority, an assignee, a due date and comments. Image attachments open in a viewer that
  zooms, and the first image becomes the card's cover.
- **Cards open where you want them.** In a centred dialog or a side panel, set per browser.
- **Archive and trash.** Cards can be archived, and deleted cards go to the trash first.
- **Follow a card** to get a notification when it changes, including changes your own
  agents make.

![A card open in the dialog, with its status, checklist and sub-tasks](docs/screenshots/card.png)

## Agents

- **An MCP server is built in.** `POST /mcp` gives an agent ten tools to find, read, create,
  move, comment on and link cards, and to attach files. Claude Code connects with a personal
  token, claude.ai and other MCP clients through OAuth.
- **QUEST is its own OAuth 2.1 server.** Apps register themselves, the person approves
  them on a consent page, and Settings → Connected apps lists and disconnects them.
- **Personal tokens work for scripts.** Create one under Settings → Tokens and send it as a
  Bearer token to the REST API or the MCP server.
- **Every change records who made it.** An agent acts as a person, and the activity feed
  shows the person with the token or app name next to it, so "Mara via Claude Code" tells
  you whose agent moved a card.
- **Cards link to the work.** A card holds links to branches, pull requests, agent sessions
  and plain URLs.

![The board's activity feed, with changes made by an agent through a token](docs/screenshots/activity.png)

## Live updates

Every change goes into an event log. The board, the card and the activity feed update over a
WebSocket as others work, and a client that was offline asks for the events it missed with
`since=<id>`. Scripts can read the same log from `GET /api/v1/events`.

On a board you see the others' pointers with their names, and while someone drags a card a
see-through copy of it follows their pointer. Pointers go over the same WebSocket to the people
on that board only, and the server keeps none of them.

## English and German

The interface is in English and German. It follows the browser's language until you pick
one in the settings. Light and dark themes follow the system the same way.

![The board in the light theme](docs/screenshots/light.png)

## LARP

[LARP](https://github.com/pxldi/larp) is a desktop app that runs agent sessions next to
a board. It reads QUEST boards over the API and stays current over the WebSocket. Starting
a session from a card links the session and its branch to that card, so the board shows where
an agent is working.

## Coming from Planka

`tools/planka-import` moves a Planka 2.x instance over: projects, boards, lists, cards, labels,
members, attachments, covers, checklists, comments, and the archive and trash. It keeps who
created each card and comment, and when. It checks every count against Planka's and writes
nothing if one differs. See `tools/planka-import/README.md`.

## Running it

The image is `ghcr.io/pxldi/quest`. It listens on port 8080 and needs Postgres 15 or newer.
It applies its own migrations on start.

| Variable | Required | Meaning |
|---|---|---|
| `DATABASE_URL` | yes | `postgres://user:password@host:5432/quest` |
| `PUBLIC_URL` | yes | The URL people open, e.g. `https://kanban.example.com`. The OIDC redirect URI and the cookie's `Secure` flag come from it. |
| `MCP_PUBLIC_URL` | no | A second host name for the MCP endpoint and the OAuth endpoints apps call, e.g. `https://kanban-mcp.example.com`. Defaults to `PUBLIC_URL`. |
| `OIDC_ISSUER` | yes | The issuer URL of your OpenID Connect provider, e.g. `https://id.example.com/application/o/quest/` |
| `OIDC_CLIENT_ID` | yes | The client id |
| `OIDC_CLIENT_SECRET` | yes | The client secret (confidential client, authorization code flow with PKCE) |
| `OIDC_ALLOWED_GROUP` | no | Only people whose `groups` claim contains this group may log in. Empty lets in everyone the provider lets through; the server warns on start. |
| `DATA_DIR` | no | Where attachments are stored. Default `/data` in the image; mount a persistent volume there. |
| `PORT` | no | Default `8080` in the image. |

Register `${PUBLIC_URL}/auth/callback` as the redirect URI at your provider. The server asks for
the scopes `openid profile email` and reads group membership from the `groups` claim, so the
provider must put that claim into the ID token or the userinfo response.

`GET /healthz` answers 200 when the database does.

Run it behind a reverse proxy that terminates TLS. The server sets its own security headers
(content security policy, no framing, HSTS when `PUBLIC_URL` is https) and bounds what anonymous
requests can store, but it does not count requests per client: it cannot see the client's address
behind a proxy. Put a rate limit on `/auth/`, `/oauth/`, `/mcp` and `/uploads/` at the proxy.
`docs/security-review.md` lists what was reviewed and what a deployment has to provide.

## Renamed from schnipsel

QUEST was called schnipsel up to version 0.3.2. Version 0.4.0 renamed it. The database, its
schema, the card keys and the token prefixes (`sn_`, `sna_`, `snr_`) stay as they were, so an
upgrade only needs the new image.

No environment variable carried the old name, so all of them keep their names:

| Environment variable before 0.4.0 | From 0.4.0 |
|---|---|
| `DATABASE_URL`, `PUBLIC_URL`, `MCP_PUBLIC_URL`, `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`, `OIDC_ALLOWED_GROUP`, `DATA_DIR`, `PORT`, `WEB_DIR` | unchanged |

These names changed:

| Before 0.4.0 | From 0.4.0 |
|---|---|
| Image `ghcr.io/pxldi/schnipsel` | `ghcr.io/pxldi/quest` |
| Session cookie `__Host-schnipsel_session` (`schnipsel_session` over http) | `__Host-quest_session` (`quest_session`) |
| Login cookie `__Host-schnipsel_login` (`schnipsel_login` over http) | `__Host-quest_login` (`quest_login`) |
| MCP server name `schnipsel` | `quest` (the tool names are unchanged) |
| Repository `github.com/pxldi/schnipsel` | `github.com/pxldi/quest` |

The server still accepts a session or login cookie under its old name and writes only the new
one. A browser that logged in before the upgrade stays logged in until its cookie expires, 30
days after that login. The server logs one warning per old cookie name it sees. A `__Host-`
cookie belongs to one host name, so if the deployment moves to a new host name, everyone logs in
again there.

The development database in `docker-compose.yml` and CI keeps the user and database names
`schnipsel` and `schnipsel_test`, so a local volume made before the rename keeps working.

## API

The REST API lives under `/api/v1`. Its contract is `shared/api.ts` (TypeScript types) and
`openapi.yaml` (OpenAPI 3.1). A test fails when the server's routes and `openapi.yaml` disagree.

Create a personal token under Settings → Tokens and send it as `Authorization: Bearer <token>`.
Everything done with it is recorded with `via` set to the token's name. Desktop apps and MCP
clients can log in through the browser instead (see OAuth below).

`GET /api/v1/events?since=<id>` returns the changes after an event id. The WebSocket
`/api/v1/live` pushes them as they happen; reconnect with `since` to get what was missed.

## MCP server

`POST /mcp` is a [Model Context Protocol](https://modelcontextprotocol.io) server (Streamable
HTTP, stateless, JSON responses). Its tools:

| Tool | Does |
|---|---|
| `boards` | Lists projects and boards; with `board`, its columns, cards, sub-tasks and members |
| `search` | Finds cards by key or words |
| `card` | One card by key (`SN-12`): fields, description, sub-tasks, checklists, links, comments |
| `create_card` | Creates a card or a sub-task |
| `update_card` | Changes title, description, priority, labels, assignee, due date, parent, archived |
| `move_card` | Moves a card to a column (name, id, status or category) |
| `comment` | Comments on a card |
| `link` | Links a branch, PR, agent session or URL to a card |
| `checklist` | Adds checklist items and ticks or unticks them |
| `attach` | Attaches files: an upload link and a curl command, or one small file as base64 |

Each tool calls the same handlers as the REST API with the caller's identity, so a tool sees only
the projects the person is a member of. Results are short text that names cards by key.

`/mcp` takes an OAuth access token or a personal token as `Authorization: Bearer`. It never
accepts the session cookie. Without a token it answers 401 with
`WWW-Authenticate: Bearer resource_metadata="<url>/.well-known/oauth-protected-resource/mcp"`, which
is how an MCP client such as claude.ai finds the OAuth server and starts the login.

### Attachments

An agent with a shell attaches files without sending their bytes through the model and without a
personal token. `attach` with the card key and the local paths returns a link
`${PUBLIC_URL}/uploads/<card key>/snu_...` and the command to run:

```bash
curl -sS --fail-with-body -F 'file=@"/path/before.png"' -F 'file=@"/path/after.png"' 'https://kanban.example.com/uploads/SN-12/snu_...'
```

The link works once, for 10 minutes, for up to 20 files and 25 MB in all. It is bound to the card
and to the connection or personal token that asked for it: disconnecting the app, revoking the
token or leaving the project ends it. The files are stored as on `POST /cards/:key/attachments`,
recorded under the person with the connection's name. The answer is JSON with the attachments and
a markdown line for each, such as `![before.png](/api/v1/attachments/41/content)`, which shows the
image in a comment or a description. Without a shell, `attach` takes one file of at most 1 MB as
base64 in `content`. `card` lists a card's attachments with the same markdown.

The link is on `PUBLIC_URL`, so the agent's machine must reach that host on `/uploads/`.

Claude Code with a personal token:

```bash
claude mcp add --transport http quest https://kanban.example.com/mcp --header "Authorization: Bearer sn_..."
```

### OAuth

QUEST is its own OAuth 2.1 authorization server. An app registers itself, the person logs in
with the usual OIDC login and approves the app on a consent page, and the app gets tokens that act
as that person. Everything the app does is recorded with `via` set to the name chosen on the
consent page: the redirect host for web apps (`claude.ai`), the registered name for desktop apps.
The person sees and disconnects apps under Settings → Connected apps.

| Endpoint | Host | Purpose |
|---|---|---|
| `GET /.well-known/oauth-protected-resource` (also `.../mcp`) | either | RFC 9728: the resource and its authorization server |
| `GET /.well-known/oauth-authorization-server` (also `.../mcp`) | either | RFC 8414: the endpoints below |
| `POST /oauth/register` | either | RFC 7591 dynamic client registration |
| `GET /oauth/authorize` | `PUBLIC_URL` | Authorization code with PKCE (`S256` only); redirects to the login and the consent page |
| `POST /oauth/token` | either | `authorization_code` and `refresh_token` grants, form-encoded |
| `POST /oauth/revoke` | either | RFC 7009: ends the connection |

The metadata names the host it was fetched from, so a client that starts at `MCP_PUBLIC_URL`
uses that host for registration and tokens. The authorization endpoint is always on `PUBLIC_URL`,
because the session cookie and the OIDC callback live there: the person's browser must reach
`PUBLIC_URL` to approve an app. Access tokens (`sna_...`) last one hour. Refresh tokens (`snr_...`)
last 30 days and change on every use; the old one stops working at once. If a replaced refresh
token shows up again more than a minute after it was replaced, two parties hold tokens of one
connection, so the server ends the connection and the app has to log in again. A WebSocket opened
with an access token closes with code 4401 when that token expires or is replaced: refresh, then
reconnect with `since`.

Redirect URIs must be `https`, or `http` on `127.0.0.1`, `localhost` or `[::1]`. A loopback
redirect URI matches with any port, so a desktop app registers once and listens on whatever port
is free at login time.

### Desktop apps: log in through the browser

A desktop app gets a token without copy and paste. Every URL below is on `PUBLIC_URL`.

1. Register once and keep the `client_id`:

   ```http
   POST /oauth/register
   Content-Type: application/json

   {"client_name": "My desktop app", "redirect_uris": ["http://127.0.0.1/callback"], "token_endpoint_auth_method": "none"}
   ```

2. Listen on `http://127.0.0.1:<free port>/callback`. Make a PKCE verifier (43 to 128 characters
   of `A-Z a-z 0-9 - . _ ~`) and its challenge, `base64url(sha256(verifier))`, and a random `state`.
3. Open the browser at

   ```
   /oauth/authorize?response_type=code&client_id=<client_id>
     &redirect_uri=http://127.0.0.1:<port>/callback
     &code_challenge=<challenge>&code_challenge_method=S256&state=<state>
   ```

   The person logs in if needed and approves the app.
4. The browser arrives at `http://127.0.0.1:<port>/callback?code=<code>&state=<state>`, or with
   `error=access_denied`. Check `state`. The code is good for two minutes and one exchange.
5. Exchange it:

   ```http
   POST /oauth/token
   Content-Type: application/x-www-form-urlencoded

   grant_type=authorization_code&code=<code>&client_id=<client_id>
   &redirect_uri=http://127.0.0.1:<port>/callback&code_verifier=<verifier>
   ```

   The answer is `{"access_token": "sna_...", "token_type": "Bearer", "expires_in": 3600,
   "refresh_token": "snr_..."}`. The access token works on `/api/v1`, the WebSocket `/api/v1/live`
   and `/mcp`.
6. Before the hour is up, or after a 401, refresh and store both new tokens:

   ```http
   POST /oauth/token
   Content-Type: application/x-www-form-urlencoded

   grant_type=refresh_token&refresh_token=<refresh token>&client_id=<client_id>
   ```

   `invalid_grant` means the person disconnected the app or 30 days passed unused: start again at
   step 2. If the server answers `invalid_client` to the authorize step (shown in the browser) or the
   token request, register again.

To log out, `POST /oauth/revoke` with `token=<either token>&client_id=<client_id>`.

`/connect` (see `openapi.yaml`) still hands out a personal token that never expires, for clients
that cannot refresh.

### Deployment

Route these paths to the app on the `MCP_PUBLIC_URL` host, and nothing else:

- `/mcp`
- `/.well-known/` (the metadata documents)
- `/oauth/` (registration, token and revocation; `/oauth/authorize` there only redirects to
  `PUBLIC_URL`)

The `PUBLIC_URL` host serves everything, including `/oauth/authorize` and the consent page
`/oauth/consent`. An MCP client's servers call `/mcp`, `/.well-known/` and `/oauth/` on
`MCP_PUBLIC_URL`; the person's browser calls `/oauth/authorize` on `PUBLIC_URL`. For claude.ai, add
`${MCP_PUBLIC_URL}/mcp` as a custom connector with no client id: claude.ai registers itself.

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

## License

QUEST is licensed under the [GNU Affero General Public License v3.0](LICENSE).
