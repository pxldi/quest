-- A column's status, finer than its category (backlog, review, blocked ...). The list of statuses
-- lives in shared/api.ts, so there is no check here: a new status needs no migration. The column
-- stays nullable because older images and the Planka import insert columns without it; the server
-- reads a missing or foreign status as the category (statusOf in shared/api.ts).
alter table columns add column status text;

-- Until now the web UI drew a column's icon from its name. Keep that look where the name's status
-- belongs to the column's category; every other column gets the status named like its category.
update columns set status = case
  when category = 'todo' and name ~* '(propos|backlog|idee|idea)' then 'backlog'
  when category = 'doing' and name ~* '(hold|block|wart)' then 'blocked'
  when category = 'doing' and name ~* '(review|test|prüf)' then 'review'
  else category
end;
