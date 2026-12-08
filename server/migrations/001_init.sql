-- People log in through OIDC; `sub` is the identity provider's stable id.
create table users (
  id serial primary key,
  sub text not null unique,
  username text not null,
  name text not null,
  email text,
  avatar_url text,
  created_at timestamptz not null default now(),
  last_login_at timestamptz
);

-- Browser sessions. Only the SHA-256 of the cookie value is stored.
create table sessions (
  id_hash text primary key,
  user_id int not null references users on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index sessions_user on sessions (user_id);

-- An OIDC login in flight: state, PKCE verifier and nonce until the callback.
create table login_states (
  state text primary key,
  code_verifier text not null,
  nonce text not null,
  return_to text not null,
  created_at timestamptz not null default now()
);

-- Personal API tokens. Only the SHA-256 of the secret is stored.
create table api_tokens (
  id serial primary key,
  user_id int not null references users on delete cascade,
  name text not null,
  prefix text not null,
  hash text not null unique,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);
create index api_tokens_user on api_tokens (user_id);

create table projects (
  id serial primary key,
  key text not null unique check (key ~ '^[A-Z][A-Z0-9]{1,9}$'),
  name text not null,
  description text not null default '',
  -- The number the next card gets. Taken with UPDATE ... RETURNING inside the insert transaction.
  next_number int not null default 1,
  created_at timestamptz not null default now()
);

create table project_members (
  project_id int not null references projects on delete cascade,
  user_id int not null references users on delete cascade,
  added_at timestamptz not null default now(),
  primary key (project_id, user_id)
);
create index project_members_user on project_members (user_id);

create table boards (
  id serial primary key,
  project_id int not null references projects on delete cascade,
  name text not null,
  position int not null,
  created_at timestamptz not null default now()
);
create index boards_project on boards (project_id, position);

create table columns (
  id serial primary key,
  board_id int not null references boards on delete cascade,
  name text not null,
  category text not null check (category in ('todo', 'doing', 'done')),
  position int not null
);
create index columns_board on columns (board_id, position);

create table cards (
  id serial primary key,
  project_id int not null references projects on delete cascade,
  number int not null,
  board_id int not null references boards,
  column_id int not null references columns,
  parent_id int references cards on delete set null,
  -- Top-level cards: index in the column. Sub-tasks: index among the parent's sub-tasks.
  position int not null,
  title text not null,
  description text not null default '',
  priority text check (priority in ('low', 'medium', 'high', 'urgent')),
  labels text[] not null default '{}',
  assignee_id int references users on delete set null,
  due date,
  created_by int not null references users,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  archived_at timestamptz,
  unique (project_id, number)
);
create index cards_column on cards (column_id, position) where parent_id is null and archived_at is null;
create index cards_parent on cards (parent_id, position);
create index cards_board on cards (board_id);

create table comments (
  id serial primary key,
  card_id int not null references cards on delete cascade,
  author_id int not null references users,
  via text,
  body text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index comments_card on comments (card_id, id);

create table links (
  id serial primary key,
  card_id int not null references cards on delete cascade,
  kind text not null check (kind in ('branch', 'pr', 'session', 'url')),
  ref text not null,
  url text,
  title text,
  created_by int not null references users,
  via text,
  created_at timestamptz not null default now(),
  unique (card_id, kind, ref)
);

-- Every change. Inserts take an advisory lock held until commit, so ids become visible in
-- order and `since=<id>` never skips one.
create table events (
  id bigserial primary key,
  at timestamptz not null default now(),
  actor_id int not null references users,
  via text,
  project_id int not null references projects on delete cascade,
  board_id int,
  card_key text,
  type text not null,
  data jsonb not null
);
create index events_project on events (project_id, id);
create index events_card on events (card_key, id) where card_key is not null;
