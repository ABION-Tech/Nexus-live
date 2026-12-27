-- Nexus-side audit and retry state for optional Orbit account links.
-- This is identity linking only; it does not create an organisation/workspace mapping.
create table nexus_orbit_identity_refs (
  nexus_user_id uuid primary key references users(id) on delete cascade,
  nexus_user_ref uuid not null unique default gen_random_uuid(),
  created_at timestamptz not null default now()
);
grant select, insert on nexus_orbit_identity_refs to nexus_app;

create table orbit_account_links (
  id uuid primary key default gen_random_uuid(),
  orbit_link_intent_id uuid not null unique,
  orbit_request_hash text not null,
  approval_id text not null unique,
  nexus_user_id uuid not null references users(id) on delete cascade,
  nexus_user_ref uuid not null,
  nexus_org_id uuid not null references organizations(id) on delete cascade,
  orbit_workspace_name text not null,
  expires_at timestamptz not null,
  orbit_link_id uuid unique,
  status text not null default 'pending' check (status in ('pending','confirmed','revoked')),
  created_at timestamptz not null default now(),
  confirmed_at timestamptz,
  revoked_at timestamptz
);
create unique index orbit_account_links_one_active_user_idx
  on orbit_account_links(nexus_user_id) where status in ('pending','confirmed');
create index orbit_account_links_org_idx on orbit_account_links(nexus_org_id, created_at desc);
grant select, insert, update on orbit_account_links to nexus_app;
