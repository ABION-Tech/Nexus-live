-- Session 63 — Finance, Phase 1: the books ("NEXUS Finance module PRD").
--
-- Departments, a chart of accounts, monthly periods and a double-entry
-- journal for each company. The ledger rules live here, in the database,
-- not only in the API, so no bug or direct query can unbalance the books:
--
--   1. Money is whole kobo (bigint). No floating point.
--   2. A line is a debit or a credit, never both, never zero.
--   3. An entry is posted only if it has two or more lines and its debits
--      equal its credits.
--   4. A posted entry and its lines can't be changed or deleted. The only
--      later write allowed is linking the entry that reverses it.
--   5. A posted entry's date must be in an open period. A closed period
--      takes only adjustments; a locked period takes nothing. A month with
--      no period row yet gets one, open, when its first entry posts.
--   6. Only leaf accounts of the same company take lines. Group accounts
--      only add up; a parent must be a group of the same type.
--
-- Balances are never stored: every report sums posted lines.

-- ---------------------------------------------------------------------
-- departments — real departments with a head (PRD "Departments"). The
-- task department text label stays as it is for now; Phase 2 routes
-- approvals by these.
-- ---------------------------------------------------------------------
create table departments (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references organizations(id),
  name          text not null check (length(trim(name)) between 1 and 80),
  head_user_id  uuid references users(id) on delete set null,
  active        boolean not null default true,
  created_at    timestamptz not null default now()
);
create unique index departments_name_unique on departments (org_id, lower(name));

-- ---------------------------------------------------------------------
-- fin_settings — one row per company.
-- Rates are basis points (750 = 7.5%) and are the company's own entries.
-- ---------------------------------------------------------------------
create table fin_settings (
  org_id                   uuid primary key references organizations(id),
  base_currency            text not null default 'NGN' check (base_currency ~ '^[A-Z]{3}$'),
  fiscal_year_start_month  integer not null default 1 check (fiscal_year_start_month between 1 and 12),
  vat_rate_bp              integer check (vat_rate_bp between 0 and 10000),
  wht_rate_bp              integer check (wht_rate_bp between 0 and 10000),
  next_journal_number      integer not null default 1 check (next_journal_number >= 1),
  chart_seeded_at          timestamptz,
  updated_at               timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- fin_accounts — the chart of accounts.
-- ---------------------------------------------------------------------
create table fin_accounts (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references organizations(id),
  code        text not null check (code ~ '^[0-9A-Za-z.-]{1,20}$'),
  name        text not null check (length(trim(name)) between 1 and 120),
  type        text not null check (type in ('asset', 'liability', 'equity', 'income', 'expense')),
  parent_id   uuid references fin_accounts(id),
  is_group    boolean not null default false,
  -- What the system posts to automatically (bank, accounts_payable …).
  system_key  text,
  active      boolean not null default true,
  created_at  timestamptz not null default now(),
  unique (org_id, code)
);
create unique index fin_accounts_system_key on fin_accounts (org_id, system_key) where system_key is not null;
create index fin_accounts_parent on fin_accounts (parent_id);

create function fin_accounts_guard() returns trigger
language plpgsql as $$
declare
  p fin_accounts%rowtype;
begin
  if new.parent_id is not null then
    select * into p from fin_accounts where id = new.parent_id;
    if not found or p.org_id <> new.org_id then
      raise exception 'fin: parent account not found' using errcode = 'check_violation';
    end if;
    if not p.is_group then
      raise exception 'fin: a parent account must be a group' using errcode = 'check_violation';
    end if;
    if p.type <> new.type then
      raise exception 'fin: a parent account must be the same type' using errcode = 'check_violation';
    end if;
    if new.id = new.parent_id then
      raise exception 'fin: an account cannot be its own parent' using errcode = 'check_violation';
    end if;
  end if;
  if tg_op = 'UPDATE' and (new.type <> old.type or (new.is_group and not old.is_group)) then
    if exists (select 1 from fin_journal_lines where account_id = new.id) then
      raise exception 'fin: an account with entries cannot change type or become a group' using errcode = 'check_violation';
    end if;
  end if;
  if tg_op = 'UPDATE' and new.org_id <> old.org_id then
    raise exception 'fin: an account cannot move company' using errcode = 'check_violation';
  end if;
  return new;
end $$;

-- ---------------------------------------------------------------------
-- fin_periods — one row per company per month.
-- ---------------------------------------------------------------------
create table fin_periods (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references organizations(id),
  month_start  date not null check (extract(day from month_start) = 1),
  status       text not null default 'open' check (status in ('open', 'closed', 'locked')),
  changed_by   uuid references users(id),
  changed_at   timestamptz,
  unique (org_id, month_start)
);

-- ---------------------------------------------------------------------
-- fin_journal_entries / fin_journal_lines
-- ---------------------------------------------------------------------
create table fin_journal_entries (
  id              uuid primary key default gen_random_uuid(),
  org_id          uuid not null references organizations(id),
  number          text not null,
  entry_date      date not null,
  memo            text not null default '' check (length(memo) <= 500),
  -- manual | adjustment | reversal now; requisition, bill, payment … in Phase 2.
  source_kind     text not null default 'manual' check (source_kind ~ '^[a-z_]{1,40}$'),
  source_id       uuid,
  status          text not null default 'draft' check (status in ('draft', 'posted')),
  reverses_id     uuid references fin_journal_entries(id),
  reversed_by_id  uuid references fin_journal_entries(id),
  created_by      uuid references users(id),
  posted_by       uuid references users(id),
  posted_at       timestamptz,
  created_at      timestamptz not null default now(),
  unique (org_id, number)
);
create index fin_entries_date on fin_journal_entries (org_id, entry_date desc);
create index fin_entries_source on fin_journal_entries (org_id, source_kind, source_id) where source_id is not null;
-- An entry can be reversed once.
create unique index fin_entries_one_reversal on fin_journal_entries (reverses_id) where reverses_id is not null;

create table fin_journal_lines (
  id             uuid primary key default gen_random_uuid(),
  org_id         uuid not null references organizations(id),
  entry_id       uuid not null references fin_journal_entries(id) on delete cascade,
  line_no        integer not null check (line_no >= 1),
  account_id     uuid not null references fin_accounts(id),
  debit          bigint not null default 0 check (debit >= 0),
  credit         bigint not null default 0 check (credit >= 0),
  department_id  uuid references departments(id),
  business       text,
  project_id     uuid references projects(id),
  memo           text check (length(memo) <= 300),
  check ((debit > 0 and credit = 0) or (credit > 0 and debit = 0)),
  unique (entry_id, line_no)
);
create index fin_lines_account on fin_journal_lines (org_id, account_id);
create index fin_lines_entry on fin_journal_lines (entry_id);

create function fin_lines_guard() returns trigger
language plpgsql as $$
declare
  e fin_journal_entries%rowtype;
  a fin_accounts%rowtype;
begin
  if tg_op in ('UPDATE', 'DELETE') then
    select * into e from fin_journal_entries where id = old.entry_id;
    if found and e.status = 'posted' then
      raise exception 'fin: lines of a posted entry cannot change; reverse the entry instead' using errcode = 'check_violation';
    end if;
    if tg_op = 'DELETE' then
      return old;
    end if;
  end if;
  select * into e from fin_journal_entries where id = new.entry_id;
  if not found or e.org_id <> new.org_id then
    raise exception 'fin: entry not found' using errcode = 'check_violation';
  end if;
  if e.status = 'posted' then
    raise exception 'fin: lines of a posted entry cannot change; reverse the entry instead' using errcode = 'check_violation';
  end if;
  select * into a from fin_accounts where id = new.account_id;
  if not found or a.org_id <> new.org_id then
    raise exception 'fin: account not found' using errcode = 'check_violation';
  end if;
  if a.is_group then
    raise exception 'fin: % % is a group account; post to an account under it', a.code, a.name using errcode = 'check_violation';
  end if;
  if not a.active then
    raise exception 'fin: % % is inactive', a.code, a.name using errcode = 'check_violation';
  end if;
  if new.department_id is not null
     and not exists (select 1 from departments where id = new.department_id and org_id = new.org_id) then
    raise exception 'fin: department not found' using errcode = 'check_violation';
  end if;
  if new.project_id is not null
     and not exists (select 1 from projects where id = new.project_id and org_id = new.org_id) then
    raise exception 'fin: project not found' using errcode = 'check_violation';
  end if;
  return new;
end $$;

create function fin_entries_guard() returns trigger
language plpgsql as $$
declare
  n_lines integer;
  total_dr bigint;
  total_cr bigint;
  p_status text;
  m date;
begin
  if tg_op = 'DELETE' then
    if old.status = 'posted' then
      raise exception 'fin: a posted entry cannot be deleted; reverse it instead' using errcode = 'check_violation';
    end if;
    return old;
  end if;

  if tg_op = 'UPDATE' and old.status = 'posted' then
    -- The one write allowed after posting: linking its reversal, once.
    if old.reversed_by_id is null and new.reversed_by_id is not null
       and (to_jsonb(new) - 'reversed_by_id') = (to_jsonb(old) - 'reversed_by_id') then
      return new;
    end if;
    raise exception 'fin: a posted entry cannot change; reverse it instead' using errcode = 'check_violation';
  end if;

  if new.status = 'posted' then
    if tg_op = 'INSERT' then
      raise exception 'fin: insert an entry as draft, add its lines, then post it' using errcode = 'check_violation';
    end if;
    select count(*), coalesce(sum(debit), 0), coalesce(sum(credit), 0)
      into n_lines, total_dr, total_cr
      from fin_journal_lines where entry_id = new.id;
    if n_lines < 2 then
      raise exception 'fin: an entry needs at least two lines' using errcode = 'check_violation';
    end if;
    if total_dr <> total_cr then
      raise exception 'fin: entry does not balance (debits %, credits %)', total_dr, total_cr using errcode = 'check_violation';
    end if;
    m := date_trunc('month', new.entry_date)::date;
    select status into p_status from fin_periods where org_id = new.org_id and month_start = m;
    if not found then
      insert into fin_periods (org_id, month_start) values (new.org_id, m) on conflict do nothing;
      p_status := 'open';
    end if;
    if p_status = 'locked' then
      raise exception 'fin: % is locked', to_char(m, 'Mon YYYY') using errcode = 'check_violation';
    end if;
    if p_status = 'closed' and new.source_kind <> 'adjustment' then
      raise exception 'fin: % is closed; only adjustments can be posted to it', to_char(m, 'Mon YYYY') using errcode = 'check_violation';
    end if;
    new.posted_at := coalesce(new.posted_at, now());
  end if;
  return new;
end $$;

create trigger fin_accounts_guard before insert or update on fin_accounts
  for each row execute function fin_accounts_guard();
create trigger fin_lines_guard before insert or update or delete on fin_journal_lines
  for each row execute function fin_lines_guard();
create trigger fin_entries_guard before insert or update or delete on fin_journal_entries
  for each row execute function fin_entries_guard();

-- ---------------------------------------------------------------------
-- Company isolation, same as every other company table.
-- ---------------------------------------------------------------------
do $$
declare
  t text;
begin
  foreach t in array array['departments', 'fin_settings', 'fin_accounts', 'fin_periods', 'fin_journal_entries', 'fin_journal_lines'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format(
      'create policy tenant_isolation on %I using (org_id = current_setting(''app.current_org_id'', true)::uuid)',
      t
    );
  end loop;
end $$;

grant select, insert, update, delete on departments, fin_settings, fin_accounts, fin_periods, fin_journal_entries, fin_journal_lines to nexus_app;
