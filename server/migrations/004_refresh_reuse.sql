-- The refresh token a grant held before its last rotation. Seeing it again after the rotation
-- means two parties hold tokens of one connection, so the connection ends for both.
alter table oauth_grants add column prev_refresh_hash text;
alter table oauth_grants add column rotated_at timestamptz;
create index oauth_grants_prev_refresh on oauth_grants (prev_refresh_hash) where prev_refresh_hash is not null;
