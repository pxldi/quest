-- OAuth 2.1 for MCP clients and desktop apps. Clients register themselves (RFC 7591); a person
-- approves each one on a consent page, which creates a grant with one access and one refresh
-- token. Only SHA-256 hashes of secrets, codes and tokens are stored.
create table oauth_clients (
  id text primary key,
  -- Null for public clients (PKCE only).
  secret_hash text,
  name text not null,
  redirect_uris text[] not null,
  created_at timestamptz not null default now(),
  -- Set when a person first approved the client. Clients that never got approved are dropped
  -- after a day; approved ones stay, so an app can come back after a disconnect.
  approved_at timestamptz
);

-- An authorization request between /oauth/authorize and the token exchange. The code is set
-- when the person approves and is good for one exchange within a few minutes.
create table oauth_requests (
  id text primary key,
  client_id text not null references oauth_clients on delete cascade,
  user_id int not null references users on delete cascade,
  redirect_uri text not null,
  code_challenge text not null,
  state text,
  scope text,
  resource text,
  created_at timestamptz not null default now(),
  code_hash text unique,
  approved_at timestamptz,
  -- The connection's name, shown as `via`.
  name text
);

-- One approved connection of a client for a person. Revoking it deletes both tokens.
create table oauth_grants (
  id serial primary key,
  user_id int not null references users on delete cascade,
  client_id text not null references oauth_clients on delete cascade,
  name text not null,
  scope text,
  resource text,
  access_hash text not null unique,
  access_expires_at timestamptz not null,
  refresh_hash text not null unique,
  refresh_expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  last_used_at timestamptz
);
create index oauth_grants_user on oauth_grants (user_id);
