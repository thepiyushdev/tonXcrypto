-- tonXcrypto schema: run once in Supabase > SQL Editor

create table if not exists settings (
  id int primary key default 1 check (id = 1),
  monetag_zone_id text not null default '',
  ad_reward numeric not null default 0.005,
  daily_ad_limit int not null default 20,
  min_deposit numeric not null default 5,
  min_withdraw numeric not null default 5,
  withdraw_fee numeric not null default 5,          -- percent
  referral_bonus numeric not null default 0.05,     -- USD to referrer on signup
  referral_commission numeric not null default 15,  -- percent of referred user's card purchases
  bot_username text not null default 'Tonxcryptoo_bot',
  ton_address text not null default '',
  ton_qr_url text not null default '',
  usdt_address text not null default '',
  usdt_qr_url text not null default ''
);
insert into settings (id) values (1) on conflict (id) do nothing;

create table if not exists users (
  tg_id text primary key,
  username text,
  first_name text,
  balance numeric not null default 0 check (balance >= 0),
  deposit_balance numeric not null default 0 check (deposit_balance >= 0),
  total_deposited numeric not null default 0,
  total_withdrawn numeric not null default 0,
  referred_by text,
  referral_count int not null default 0,
  referral_earned numeric not null default 0,
  bronze_claimed boolean not null default false,
  cards jsonb not null default '[]'::jsonb,
  done_tasks jsonb not null default '[]'::jsonb,
  activity jsonb not null default '[]'::jsonb,
  ads_today int not null default 0,
  ads_date text,
  last_ad bigint not null default 0,
  ver int not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists users_referred_by_idx on users (referred_by);

create table if not exists tasks (
  id bigserial primary key,
  title text not null,
  url text not null,
  reward numeric not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists deposits (
  id bigserial primary key,
  tg_id text not null references users(tg_id),
  amount numeric not null,
  method text not null,
  tx_hash text,
  status text not null default 'pending',  -- pending | approved | rejected
  created_at timestamptz not null default now()
);
create index if not exists deposits_status_idx on deposits (status);

create table if not exists withdrawals (
  id bigserial primary key,
  tg_id text not null references users(tg_id),
  amount numeric not null,
  fee numeric not null default 0,
  method text not null,
  address text not null,
  status text not null default 'pending',  -- pending | approved | rejected
  created_at timestamptz not null default now()
);
create index if not exists withdrawals_status_idx on withdrawals (status);

-- Atomic balance changes (CHECK constraints reject negative balances)
create or replace function adjust_user(
  p_tg text,
  p_balance numeric default 0,
  p_deposit numeric default 0,
  p_total_deposited numeric default 0,
  p_total_withdrawn numeric default 0,
  p_ref_count int default 0,
  p_ref_earned numeric default 0
) returns users
language plpgsql security definer as $$
declare r users;
begin
  update users set
    balance = balance + p_balance,
    deposit_balance = deposit_balance + p_deposit,
    total_deposited = total_deposited + p_total_deposited,
    total_withdrawn = total_withdrawn + p_total_withdrawn,
    referral_count = referral_count + p_ref_count,
    referral_earned = referral_earned + p_ref_earned
  where tg_id = p_tg
  returning * into r;
  if not found then raise exception 'user_not_found'; end if;
  return r;
end $$;

-- Lock everything down: only the backend (service_role) may touch data
alter table settings enable row level security;
alter table users enable row level security;
alter table tasks enable row level security;
alter table deposits enable row level security;
alter table withdrawals enable row level security;
revoke execute on function adjust_user from public, anon, authenticated;
