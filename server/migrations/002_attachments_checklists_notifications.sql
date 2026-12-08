-- Files attached to cards. The bytes live under DATA_DIR/attachments/<storage_key>.
create table attachments (
  id serial primary key,
  card_id int not null references cards on delete cascade,
  name text not null,
  content_type text not null,
  size int not null,
  storage_key text not null unique,
  width int,
  height int,
  created_by int not null references users,
  via text,
  created_at timestamptz not null default now()
);
create index attachments_card on attachments (card_id, id);

alter table cards add column cover_attachment_id int references attachments on delete set null;
-- Trash sits beside the archive: archived cards are finished, trashed ones are thrown away.
alter table cards add column trashed_at timestamptz;

create table checklists (
  id serial primary key,
  card_id int not null references cards on delete cascade,
  name text not null,
  position int not null
);
create index checklists_card on checklists (card_id, position);

create table checklist_items (
  id serial primary key,
  checklist_id int not null references checklists on delete cascade,
  text text not null,
  done boolean not null default false,
  position int not null
);
create index checklist_items_list on checklist_items (checklist_id, position);

-- People who get notified about a card: its creator, its assignee, commenters, and anyone who follows it.
create table card_followers (
  card_id int not null references cards on delete cascade,
  user_id int not null references users on delete cascade,
  primary key (card_id, user_id)
);
create index card_followers_user on card_followers (user_id);

create table notifications (
  id serial primary key,
  user_id int not null references users on delete cascade,
  event_id bigint not null references events on delete cascade,
  read_at timestamptz,
  created_at timestamptz not null default now()
);
create index notifications_user on notifications (user_id, id desc);
create index notifications_unread on notifications (user_id) where read_at is null;
