-- Add a lightweight securities portfolio to the family asset ledger.
-- The portfolio stores dated capital entries, a manually entered current value,
-- and full-sale history. It deliberately does not model tickers or quantities.

alter table public.automatic_transaction_defaults
  drop constraint if exists automatic_transaction_defaults_automation_key_check;

alter table public.automatic_transaction_defaults
  add constraint automatic_transaction_defaults_automation_key_check
  check (automation_key in (
    'savings_opening',
    'savings_interest',
    'savings_settlement',
    'gold_purchase',
    'gold_sale',
    'securities_investment',
    'securities_sale'
  ));

create table public.securities_assets(
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references public.families(id) on delete cascade,
  current_value numeric(15,0) not null default 0 check(current_value >= 0 and current_value = trunc(current_value)),
  status text not null default 'active' check(status in ('active','closed')),
  note text,
  created_by uuid not null references auth.users(id),
  updated_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  closed_at timestamptz,
  unique(family_id),
  unique(family_id, id)
);

create table public.securities_investments(
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references public.families(id) on delete cascade,
  securities_asset_id uuid not null,
  investment_date date not null,
  amount numeric(15,0) not null check(amount > 0 and amount = trunc(amount)),
  status text not null default 'active' check(status in ('active','sold')),
  transaction_id uuid,
  note text,
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  sold_at timestamptz,
  unique(family_id, id),
  foreign key (family_id, securities_asset_id) references public.securities_assets(family_id, id),
  foreign key (family_id, transaction_id) references public.transactions(family_id, id)
);

create table public.securities_sales(
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references public.families(id) on delete cascade,
  securities_asset_id uuid not null,
  sale_date date not null,
  invested_value numeric(15,0) not null check(invested_value > 0 and invested_value = trunc(invested_value)),
  sale_value numeric(15,0) not null check(sale_value > 0 and sale_value = trunc(sale_value)),
  realized_pnl numeric(16,0) not null,
  current_value_before numeric(15,0) not null check(current_value_before >= 0 and current_value_before = trunc(current_value_before)),
  transaction_id uuid,
  note text,
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  unique(family_id, id),
  foreign key (family_id, securities_asset_id) references public.securities_assets(family_id, id),
  foreign key (family_id, transaction_id) references public.transactions(family_id, id)
);

create index securities_assets_family_status_idx on public.securities_assets(family_id, status);
create index securities_investments_family_asset_date_idx on public.securities_investments(family_id, securities_asset_id, investment_date desc);
create index securities_sales_family_asset_date_idx on public.securities_sales(family_id, securities_asset_id, sale_date desc);

create trigger securities_assets_touch
before update on public.securities_assets
for each row execute function public.touch_updated_at();

alter table public.securities_assets enable row level security;
alter table public.securities_investments enable row level security;
alter table public.securities_sales enable row level security;

drop policy if exists securities_assets_select on public.securities_assets;
create policy securities_assets_select on public.securities_assets for select to authenticated
  using(public.is_family_member(family_id));
drop policy if exists securities_investments_select on public.securities_investments;
create policy securities_investments_select on public.securities_investments for select to authenticated
  using(public.is_family_member(family_id));
drop policy if exists securities_sales_select on public.securities_sales;
create policy securities_sales_select on public.securities_sales for select to authenticated
  using(public.is_family_member(family_id));

revoke all on table public.securities_assets, public.securities_investments, public.securities_sales from anon, authenticated;
grant select on table public.securities_assets, public.securities_investments, public.securities_sales to authenticated;

create or replace function public.ensure_securities_catalogs(p_family_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.expense_types(family_id, name, name_en, code, icon, sort_order, active)
  values
    (p_family_id, 'Đầu tư chứng khoán', 'Stock investments', 'expense-24', 'chart-candlestick', 24, true),
    (p_family_id, 'Tiền bán chứng khoán', 'Securities sale proceeds', 'asset-securities-sale', 'banknote', 105, true)
  on conflict (family_id, code) do nothing;
end;
$$;

revoke all on function public.ensure_securities_catalogs(uuid) from public, anon, authenticated;

do $$
declare
  family_row record;
begin
  for family_row in select f.id from public.families f loop
    perform public.ensure_securities_catalogs(family_row.id);
  end loop;
end;
$$;

create or replace function public.seed_automatic_transaction_defaults(p_family_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  config record;
  resolved_purpose_id uuid;
  resolved_expense_type_id uuid;
  resolved_payment_method_id uuid;
begin
  perform public.ensure_securities_catalogs(p_family_id);
  for config in
    select * from (values
      ('savings_opening', 'asset-savings-deposit', 'Gửi tiết kiệm', 'Chuyển khoản'),
      ('savings_interest', 'asset-savings-interest', 'Lãi tiền gửi', 'Chuyển khoản'),
      ('savings_settlement', 'asset-savings-settlement', 'Tất toán tiết kiệm', 'Chuyển khoản'),
      ('gold_purchase', 'expense-25', 'Vàng', 'Chuyển khoản'),
      ('gold_sale', 'expense-25', 'Vàng', 'Chuyển khoản'),
      ('securities_investment', 'expense-24', 'Đầu tư chứng khoán', 'Chuyển khoản'),
      ('securities_sale', 'asset-securities-sale', 'Tiền bán chứng khoán', 'Chuyển khoản')
    ) as defaults(automation_key, expense_type_code, expense_type_name, payment_method_name)
  loop
    select p.id into resolved_purpose_id
    from public.purposes p
    where p.family_id = p_family_id
      and p.active
      and (p.code = 'purpose-8' or p.name = 'Đầu tư')
    order by (p.code = 'purpose-8') desc, p.sort_order, p.id
    limit 1;

    select e.id into resolved_expense_type_id
    from public.expense_types e
    where e.family_id = p_family_id
      and e.active
      and (e.code = config.expense_type_code or e.name = config.expense_type_name)
    order by (e.code = config.expense_type_code) desc, e.sort_order, e.id
    limit 1;

    select pm.id into resolved_payment_method_id
    from public.payment_methods pm
    where pm.family_id = p_family_id
      and pm.active
      and pm.name = config.payment_method_name
    order by pm.sort_order, pm.id
    limit 1;

    if resolved_purpose_id is not null
      and resolved_expense_type_id is not null
      and resolved_payment_method_id is not null then
      insert into public.automatic_transaction_defaults(
        family_id, automation_key, purpose_id, expense_type_id, payment_method_id
      ) values (
        p_family_id, config.automation_key, resolved_purpose_id,
        resolved_expense_type_id, resolved_payment_method_id
      ) on conflict (family_id, automation_key) do nothing;
    end if;
  end loop;
end;
$$;

create or replace function public.create_family(p_name text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  family_id uuid;
begin
  insert into public.families(name, created_by)
  values (trim(p_name), auth.uid())
  returning id into family_id;

  insert into public.family_members(family_id, user_id, display_name, role)
  values (family_id, auth.uid(), coalesce(auth.jwt() ->> 'email', 'Chủ gia đình'), 'owner');

  perform public.seed_family_defaults(family_id);
  perform public.ensure_securities_catalogs(family_id);
  perform public.seed_automatic_transaction_defaults(family_id);
  return family_id;
end;
$$;

create or replace function public.save_automatic_transaction_defaults(
  p_family_id uuid,
  p_defaults jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  item jsonb;
  key text;
  seen_keys text[] := array[]::text[];
  purpose_id uuid;
  expense_type_id uuid;
  payment_method_id uuid;
begin
  if not public.is_family_owner(p_family_id) then
    raise exception 'FORBIDDEN';
  end if;
  if jsonb_typeof(p_defaults) <> 'array' or jsonb_array_length(p_defaults) <> 7 then
    raise exception 'INVALID_AUTOMATIC_TRANSACTION_DEFAULTS';
  end if;

  for item in select value from jsonb_array_elements(p_defaults) loop
    key := item ->> 'automation_key';
    if key is null or key not in (
      'savings_opening',
      'savings_interest',
      'savings_settlement',
      'gold_purchase',
      'gold_sale',
      'securities_investment',
      'securities_sale'
    ) or key = any(seen_keys) then
      raise exception 'INVALID_AUTOMATIC_TRANSACTION_DEFAULTS';
    end if;
    seen_keys := array_append(seen_keys, key);

    purpose_id := nullif(item ->> 'purpose_id', '')::uuid;
    expense_type_id := nullif(item ->> 'expense_type_id', '')::uuid;
    payment_method_id := nullif(item ->> 'payment_method_id', '')::uuid;

    if not exists(select 1 from public.purposes p where p.family_id = p_family_id and p.id = purpose_id and p.active) then
      raise exception 'INVALID_PURPOSE';
    end if;
    if not exists(select 1 from public.expense_types e where e.family_id = p_family_id and e.id = expense_type_id and e.active) then
      raise exception 'INVALID_EXPENSE_TYPE';
    end if;
    if not exists(select 1 from public.payment_methods pm where pm.family_id = p_family_id and pm.id = payment_method_id and pm.active) then
      raise exception 'INVALID_PAYMENT_METHOD';
    end if;

    insert into public.automatic_transaction_defaults(
      family_id, automation_key, purpose_id, expense_type_id, payment_method_id
    ) values (
      p_family_id, key, purpose_id, expense_type_id, payment_method_id
    ) on conflict (family_id, automation_key) do update set
      purpose_id = excluded.purpose_id,
      expense_type_id = excluded.expense_type_id,
      payment_method_id = excluded.payment_method_id,
      updated_at = now();
  end loop;

  delete from public.automatic_transaction_defaults
  where family_id = p_family_id
    and automation_key not in (
      'savings_opening', 'savings_interest', 'savings_settlement',
      'gold_purchase', 'gold_sale', 'securities_investment', 'securities_sale'
    );

  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'automation_key', d.automation_key,
      'purpose_id', d.purpose_id,
      'expense_type_id', d.expense_type_id,
      'payment_method_id', d.payment_method_id
    ) order by d.automation_key)
    from public.automatic_transaction_defaults d
    where d.family_id = p_family_id
  ), '[]'::jsonb);
end;
$$;

create or replace function public.automatic_transaction_default_key(p_source_reference text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p_source_reference like 'asset:savings:%:opening' then 'savings_opening'
    when p_source_reference like 'asset:savings:%:settlement-interest' then 'savings_interest'
    when p_source_reference like 'asset:savings:%:settlement' then 'savings_settlement'
    when p_source_reference like 'asset:gold:%:purchase' then 'gold_purchase'
    when p_source_reference like 'asset:gold:%:sale:%' then 'gold_sale'
    when p_source_reference like 'asset:securities:investment:%' then 'securities_investment'
    when p_source_reference like 'asset:securities:sale:%' then 'securities_sale'
    else null
  end;
$$;

create or replace function public.record_securities_investment(
  p_family_id uuid,
  p_investment_date date,
  p_amount numeric,
  p_payment_method_id uuid,
  p_note text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  asset_row public.securities_assets%rowtype;
  investment_row public.securities_investments%rowtype;
  default_row public.automatic_transaction_defaults%rowtype;
  linked_transaction_id uuid;
  today_date date := (now() at time zone 'Asia/Ho_Chi_Minh')::date;
begin
  if not public.is_family_member(p_family_id) then raise exception 'FORBIDDEN'; end if;
  if p_investment_date is null then raise exception 'INVALID_DATE'; end if;
  if p_amount is null or p_amount <= 0 or p_amount <> trunc(p_amount) then raise exception 'INVALID_AMOUNT'; end if;
  if p_payment_method_id is not null and not exists(
    select 1 from public.payment_methods pm
    where pm.id = p_payment_method_id and pm.family_id = p_family_id and pm.active
  ) then
    raise exception 'PAYMENT_METHOD_NOT_FOUND';
  end if;

  select d.* into default_row
  from public.automatic_transaction_defaults d
  join public.purposes p on p.id = d.purpose_id and p.family_id = d.family_id and p.active
  join public.expense_types e on e.id = d.expense_type_id and e.family_id = d.family_id and e.active
  join public.payment_methods pm on pm.id = d.payment_method_id and pm.family_id = d.family_id and pm.active
  where d.family_id = p_family_id and d.automation_key = 'securities_investment';
  if not found then raise exception 'CATALOG_NOT_READY'; end if;

  select * into asset_row
  from public.securities_assets sa
  where sa.family_id = p_family_id
  for update;

  if not found then
    insert into public.securities_assets(family_id, current_value, status, note, created_by, updated_by)
    values (p_family_id, 0, 'active', null, auth.uid(), auth.uid())
    returning * into asset_row;
  elsif asset_row.status <> 'active' then
    update public.securities_assets
    set status = 'active', closed_at = null, updated_by = auth.uid()
    where id = asset_row.id and family_id = p_family_id
    returning * into asset_row;
  end if;

  insert into public.securities_investments(
    family_id, securities_asset_id, investment_date, amount, status, note, created_by
  ) values (
    p_family_id, asset_row.id, p_investment_date, p_amount, 'active',
    nullif(trim(coalesce(p_note, '')), ''), auth.uid()
  ) returning * into investment_row;

  insert into public.transactions(
    family_id, transaction_date, transaction_type, status, description, amount,
    purpose_id, expense_type_id, payment_method_id, note, created_by, updated_by,
    source, source_reference, ai_generated
  ) values (
    p_family_id, p_investment_date, 'Chi tiêu',
    case when p_investment_date <= today_date then 'Thực tế'::public.transaction_status else 'Dự kiến'::public.transaction_status end,
    'Đầu tư chứng khoán', p_amount,
    default_row.purpose_id, default_row.expense_type_id, coalesce(p_payment_method_id, default_row.payment_method_id),
    nullif(trim(coalesce(p_note, '')), ''), auth.uid(), auth.uid(),
    'asset', 'asset:securities:investment:' || investment_row.id, false
  ) returning id into linked_transaction_id;

  update public.securities_investments
  set transaction_id = linked_transaction_id
  where id = investment_row.id and family_id = p_family_id;
  investment_row.transaction_id := linked_transaction_id;
  return jsonb_build_object('asset', to_jsonb(asset_row), 'investment', to_jsonb(investment_row));
end;
$$;

create or replace function public.update_securities_current_value(
  p_family_id uuid,
  p_current_value numeric,
  p_note text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  asset_row public.securities_assets%rowtype;
begin
  if not public.is_family_member(p_family_id) then raise exception 'FORBIDDEN'; end if;
  if p_current_value is null or p_current_value < 0 or p_current_value <> trunc(p_current_value) then raise exception 'INVALID_CURRENT_VALUE'; end if;

  select * into asset_row
  from public.securities_assets sa
  where sa.family_id = p_family_id
  for update;
  if not found or asset_row.status <> 'active' then raise exception 'NO_ACTIVE_SECURITIES'; end if;
  if not exists(select 1 from public.securities_investments si where si.family_id = p_family_id and si.securities_asset_id = asset_row.id and si.status = 'active') then
    raise exception 'NO_ACTIVE_SECURITIES';
  end if;

  update public.securities_assets
  set current_value = p_current_value,
      note = case when p_note is null then note else nullif(trim(p_note), '') end,
      updated_by = auth.uid()
  where id = asset_row.id and family_id = p_family_id
  returning * into asset_row;
  return jsonb_build_object('asset', to_jsonb(asset_row));
end;
$$;

create or replace function public.record_securities_sale(
  p_family_id uuid,
  p_sale_date date,
  p_sale_value numeric,
  p_payment_method_id uuid,
  p_note text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  asset_row public.securities_assets%rowtype;
  sale_row public.securities_sales%rowtype;
  default_row public.automatic_transaction_defaults%rowtype;
  linked_transaction_id uuid;
  invested_value numeric;
  today_date date := (now() at time zone 'Asia/Ho_Chi_Minh')::date;
begin
  if not public.is_family_member(p_family_id) then raise exception 'FORBIDDEN'; end if;
  if p_sale_date is null then raise exception 'INVALID_DATE'; end if;
  if p_sale_value is null or p_sale_value <= 0 or p_sale_value <> trunc(p_sale_value) then raise exception 'INVALID_SALE_VALUE'; end if;
  if p_payment_method_id is not null and not exists(
    select 1 from public.payment_methods pm
    where pm.id = p_payment_method_id and pm.family_id = p_family_id and pm.active
  ) then
    raise exception 'PAYMENT_METHOD_NOT_FOUND';
  end if;

  select * into asset_row
  from public.securities_assets sa
  where sa.family_id = p_family_id
  for update;
  if not found or asset_row.status <> 'active' then raise exception 'NO_ACTIVE_SECURITIES'; end if;

  select coalesce(sum(si.amount), 0) into invested_value
  from public.securities_investments si
  where si.family_id = p_family_id
    and si.securities_asset_id = asset_row.id
    and si.status = 'active';
  if invested_value <= 0 then raise exception 'NO_ACTIVE_SECURITIES'; end if;

  select d.* into default_row
  from public.automatic_transaction_defaults d
  join public.purposes p on p.id = d.purpose_id and p.family_id = d.family_id and p.active
  join public.expense_types e on e.id = d.expense_type_id and e.family_id = d.family_id and e.active
  join public.payment_methods pm on pm.id = d.payment_method_id and pm.family_id = d.family_id and pm.active
  where d.family_id = p_family_id and d.automation_key = 'securities_sale';
  if not found then raise exception 'CATALOG_NOT_READY'; end if;

  insert into public.securities_sales(
    family_id, securities_asset_id, sale_date, invested_value, sale_value,
    realized_pnl, current_value_before, note, created_by
  ) values (
    p_family_id, asset_row.id, p_sale_date, invested_value, p_sale_value,
    p_sale_value - invested_value, asset_row.current_value,
    nullif(trim(coalesce(p_note, '')), ''), auth.uid()
  ) returning * into sale_row;

  insert into public.transactions(
    family_id, transaction_date, transaction_type, status, description, amount,
    purpose_id, expense_type_id, payment_method_id, note, created_by, updated_by,
    source, source_reference, ai_generated
  ) values (
    p_family_id, p_sale_date, 'Thu nhập',
    case when p_sale_date <= today_date then 'Thực tế'::public.transaction_status else 'Dự kiến'::public.transaction_status end,
    'Bán chứng khoán', p_sale_value,
    default_row.purpose_id, default_row.expense_type_id, coalesce(p_payment_method_id, default_row.payment_method_id),
    nullif(trim(coalesce(p_note, '')), ''), auth.uid(), auth.uid(),
    'asset', 'asset:securities:sale:' || sale_row.id, false
  ) returning id into linked_transaction_id;

  update public.securities_sales
  set transaction_id = linked_transaction_id
  where id = sale_row.id and family_id = p_family_id;
  sale_row.transaction_id := linked_transaction_id;

  update public.securities_investments
  set status = 'sold', sold_at = now()
  where family_id = p_family_id
    and securities_asset_id = asset_row.id
    and status = 'active';
  update public.securities_assets
  set current_value = 0, status = 'closed', closed_at = now(), updated_by = auth.uid()
  where id = asset_row.id and family_id = p_family_id
  returning * into asset_row;
  return jsonb_build_object('asset', to_jsonb(asset_row), 'sale', to_jsonb(sale_row));
end;
$$;

create or replace function public.get_asset_summary(p_family_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  result jsonb;
  gold_buyback_price numeric;
begin
  if not public.is_family_member(p_family_id) then raise exception 'FORBIDDEN'; end if;

  select f.gold_buyback_price_per_chi into gold_buyback_price
  from public.families f where f.id = p_family_id;

  select jsonb_build_object(
    'netCash', coalesce((select sum(case when t.transaction_type in ('Thu nhập','Hoàn tiền') then t.amount when t.transaction_type in ('Chi tiêu','Tạm ứng') then -t.amount else 0 end) from public.transactions t where t.family_id = p_family_id and t.status = 'Thực tế' and t.deleted_at is null), 0),
    'savingsTotal', coalesce((select sum(sa.current_balance) from public.savings_accounts sa where sa.family_id = p_family_id and sa.status <> 'archived'), 0),
    'goldEstimatedTotal', coalesce((select sum(ga.remaining_quantity_chi * coalesce(gold_buyback_price, 0)) from public.gold_assets ga where ga.family_id = p_family_id and ga.status = 'active'), 0),
    'goldCost', coalesce((select sum(ga.remaining_quantity_chi * ga.purchase_price_per_chi) from public.gold_assets ga where ga.family_id = p_family_id and ga.status = 'active'), 0),
    'goldQuantityChi', coalesce((select sum(ga.remaining_quantity_chi) from public.gold_assets ga where ga.family_id = p_family_id and ga.status = 'active'), 0),
    'savingsCount', (select count(*) from public.savings_accounts sa where sa.family_id = p_family_id and sa.status <> 'archived'),
    'goldCount', (select count(*) from public.gold_assets ga where ga.family_id = p_family_id and ga.status = 'active'),
    'goldMissingEstimateCount', case when gold_buyback_price is null then (select count(*) from public.gold_assets ga where ga.family_id = p_family_id and ga.status = 'active') else 0 end,
    'goldBuybackPricePerChi', gold_buyback_price,
    'securitiesInvested', coalesce((select sum(si.amount) from public.securities_investments si where si.family_id = p_family_id and si.status = 'active'), 0),
    'securitiesCurrentValue', coalesce((select sa.current_value from public.securities_assets sa where sa.family_id = p_family_id and sa.status = 'active'), 0),
    'securitiesPnl', coalesce((select sa.current_value from public.securities_assets sa where sa.family_id = p_family_id and sa.status = 'active'), 0) - coalesce((select sum(si.amount) from public.securities_investments si where si.family_id = p_family_id and si.status = 'active'), 0),
    'securitiesInvestmentCount', (select count(*) from public.securities_investments si where si.family_id = p_family_id and si.status = 'active'),
    'securitiesSaleCount', (select count(*) from public.securities_sales ss where ss.family_id = p_family_id),
    'savings', coalesce((select jsonb_agg(jsonb_build_object(
      'id', sa.id, 'family_id', sa.family_id, 'bank_name', sa.bank_name, 'name', sa.name,
      'principal', sa.principal, 'current_balance', sa.current_balance,
      'annual_interest_rate', sa.annual_interest_rate, 'term_months', sa.term_months,
      'opened_on', sa.opened_on, 'maturity_on', sa.maturity_on,
      'interest_method', sa.interest_method, 'status', sa.status, 'note', sa.note,
      'created_by', sa.created_by, 'updated_by', sa.updated_by, 'created_at', sa.created_at,
      'updated_at', sa.updated_at, 'closed_at', sa.closed_at, 'archived_at', sa.archived_at
    ) order by sa.maturity_on) from public.savings_accounts sa where sa.family_id = p_family_id and sa.status <> 'archived'), '[]'::jsonb),
    'gold', coalesce((select jsonb_agg(jsonb_build_object(
      'id', ga.id, 'family_id', ga.family_id, 'purchase_date', ga.purchase_date,
      'quantity_chi', ga.quantity_chi, 'remaining_quantity_chi', ga.remaining_quantity_chi,
      'purchase_price_per_chi', ga.purchase_price_per_chi, 'estimated_sell_price_per_chi', gold_buyback_price,
      'status', ga.status, 'transaction_id', ga.transaction_id, 'note', ga.note,
      'created_by', ga.created_by, 'created_at', ga.created_at, 'updated_at', ga.updated_at, 'archived_at', ga.archived_at
    ) order by ga.purchase_date desc) from public.gold_assets ga where ga.family_id = p_family_id and ga.status = 'active'), '[]'::jsonb),
    'securitiesAsset', (select to_jsonb(sa) from public.securities_assets sa where sa.family_id = p_family_id),
    'securitiesInvestments', coalesce((select jsonb_agg(to_jsonb(si) order by si.investment_date desc, si.created_at desc) from public.securities_investments si where si.family_id = p_family_id), '[]'::jsonb),
    'securitiesSales', coalesce((select jsonb_agg(to_jsonb(ss) order by ss.sale_date desc, ss.created_at desc) from public.securities_sales ss where ss.family_id = p_family_id), '[]'::jsonb)
  ) into result;
  return result;
end;
$$;

revoke all on function public.seed_automatic_transaction_defaults(uuid) from public, anon, authenticated;
revoke all on function public.create_family(text) from public, anon, authenticated;
revoke all on function public.save_automatic_transaction_defaults(uuid, jsonb) from public, anon, authenticated;
revoke all on function public.automatic_transaction_default_key(text) from public, anon, authenticated;
revoke all on function public.record_securities_investment(uuid, date, numeric, uuid, text) from public, anon, authenticated;
revoke all on function public.update_securities_current_value(uuid, numeric, text) from public, anon, authenticated;
revoke all on function public.record_securities_sale(uuid, date, numeric, uuid, text) from public, anon, authenticated;
revoke all on function public.get_asset_summary(uuid) from public, anon, authenticated;
grant execute on function public.create_family(text) to authenticated;
grant execute on function public.save_automatic_transaction_defaults(uuid, jsonb) to authenticated;
grant execute on function public.record_securities_investment(uuid, date, numeric, uuid, text) to authenticated;
grant execute on function public.update_securities_current_value(uuid, numeric, text) to authenticated;
grant execute on function public.record_securities_sale(uuid, date, numeric, uuid, text) to authenticated;
grant execute on function public.get_asset_summary(uuid) to authenticated;

do $$
declare
  family_row record;
begin
  for family_row in select f.id from public.families f loop
    perform public.ensure_securities_catalogs(family_row.id);
    perform public.seed_automatic_transaction_defaults(family_row.id);
  end loop;
end;
$$;

select pg_notify('pgrst', 'reload schema');
