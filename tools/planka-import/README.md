# planka-import

Moves the data of a Planka 2.x instance into schnipsel: projects, boards, lists, cards, labels,
members, attachments, covers, checklists, comments, and the archive and trash. It reads a
plain-format `pg_dump` of Planka's database and Planka's attachment directory, and writes into
schnipsel's database and `DATA_DIR` with the server's own code (`server/`), so card numbers,
attachments and the event log come out as they do for cards made in the app.

It writes directly instead of calling the API because the API records every write as done by the
caller, now. The import keeps who created each card, comment and attachment, and when.

## What it needs

- `planka.sql`: `pg_dump --no-owner --no-privileges <planka database>` (the default, plain format).
- The attachment directory: Planka's `/app/data/private/attachments`, which holds
  `<uploadedFileId>/<filename>`. Thumbnails are not needed.
- `DATABASE_URL` and `DATA_DIR` of the schnipsel instance. The tool applies schnipsel's migrations
  first, so the database may be empty.
- A schnipsel project key for each Planka project (`--key DD`, or `--key "Project name=DD"` when
  there are several).

## Running it

```bash
node tools/planka-import/main.ts import --dump planka.sql --files attachments --key DD --dry-run
```

```bash
node tools/planka-import/main.ts import --dump planka.sql --files attachments --key DD
```

The dry run reads the dump, checks that every attachment file is there and prints what Planka
holds. The real run writes everything in one transaction and then counts what it wrote. If any
count differs from Planka's, it rolls the whole import back and exits with code 2. It exits with
code 1 on any other error, and writes nothing then either.

The tool refuses a schnipsel that already has a project. `--allow-existing` imports next to
existing projects; the keys must still be free. A second run against the same database therefore
stops before it writes anything.

The image contains the tool, so it can run inside the schnipsel container, where `DATABASE_URL`
and `DATA_DIR` are already set:

```bash
kubectl exec -it deploy/schnipsel -- node tools/planka-import/main.ts import --dump /data/import/planka.sql --files /data/import/attachments --key DD
```

## People

Planka users are matched to schnipsel users by email, among people who have logged in to
schnipsel. A Planka user nobody matches becomes a placeholder user (`sub` = `planka:<id>`) that
holds their cards, comments and memberships. `--sub <email>=<sub>` names the OIDC subject for a
Planka user whose subject you know.

After that person logs in for the first time, there are two accounts: the placeholder and the one
from the login. `bind` moves everything from the login account to the placeholder, deletes the
login account, and gives the placeholder the login's subject, name and email:

```bash
node tools/planka-import/main.ts bind --placeholder <planka email or username> --user <username or email from the login>
```

`bind` runs by hand on purpose. Joining accounts on login by email would trust an email claim
that the identity provider may not have verified.

## Mapping

| Planka | schnipsel |
|---|---|
| project | project with the key from `--key`; every board member and project manager becomes a member |
| board | board |
| active list | column, in Planka's order. The first active list is `todo`, the others `doing` |
| closed list | column with category `done` |
| card | card, numbered per project by creation time, oldest first (`DD-1` is the oldest). Order in the column follows Planka's |
| card in the archive or trash | archived or trashed card, in the column it was in before (`prev_list_id`), with the time it moved there |
| card members | the first member to join becomes the assignee; all members become followers |
| card subscribers | followers |
| labels | label names; colours are dropped |
| file attachment | attachment; an image cover stays the cover |
| link attachment | link of kind `url` |
| image pasted into a description or comment (a `data:` URI) | attachment, with the text pointing at it |
| task list and tasks | checklist and items with their done flags |
| comment | comment with its author and times |
| deleted user | a placeholder "Deleted Planka user" |

Every event the import records carries `via: planka-import` and the time of the Planka original.
Nobody is notified: followers are added after the events.

Not imported: Planka's history (`action`), its notifications, label colours, custom fields, task
assignees, stopwatches, due-date done flags, webhooks and project backgrounds. The tool prints how
many of each the dump holds.
