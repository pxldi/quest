-- Single-use upload links that the MCP tool `attach` hands out, so an agent can send files with
-- its shell instead of passing the bytes through the model. A link is bound to one card and to the
-- connection or personal token that asked for it; disconnecting the app or revoking the token
-- ends its open links. Only the SHA-256 hash of the link's secret is stored.
create table upload_links (
  hash text primary key,
  card_id int not null references cards on delete cascade,
  user_id int not null references users on delete cascade,
  via text,
  grant_id int references oauth_grants on delete cascade,
  token_id int references api_tokens on delete cascade,
  max_bytes int not null,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create index upload_links_expires on upload_links (expires_at);
