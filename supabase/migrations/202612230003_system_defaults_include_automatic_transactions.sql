-- Include the saved automatic-transaction mapping in the system template.
-- Existing families keep their own settings; this only changes what a new
-- family receives after an owner promotes the current setup.
create table public.system_automatic_transaction_template(
  automation_key text primary key check (automation_key in (
    'savings_opening',
    'savings_interest',
    'savings_settlement',
    'gold_purchase',
    'gold_sale',
    'securities_investment',
    'securities_sale'
  )),
  purpose_code text not null check (length(trim(purpose_code)) > 0),
  expense_type_code text not null check (length(trim(expense_type_code)) > 0),
  payment_method_name text not null check (length(trim(payment_method_name)) > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.system_automatic_transaction_template enable row level security;
revoke all on table public.system_automatic_transaction_template from anon, authenticated, public;

create or replace function public.save_system_catalog_template(p_family_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  purpose_count integer;
  expense_type_count integer;
  payment_method_count integer;
  automatic_default_count integer;
begin
  if auth.uid() is null or not public.is_family_owner(p_family_id) then
    raise exception 'FORBIDDEN';
  end if;

  select count(*) into purpose_count
  from public.purposes
  where family_id = p_family_id and active;

  select count(*) into expense_type_count
  from public.expense_types
  where family_id = p_family_id and active;

  select count(*) into payment_method_count
  from public.payment_methods
  where family_id = p_family_id and active;

  select count(*) into automatic_default_count
  from public.automatic_transaction_defaults d
  join public.purposes p on p.id = d.purpose_id and p.family_id = d.family_id
  join public.expense_types e on e.id = d.expense_type_id and e.family_id = d.family_id
  join public.payment_methods pm on pm.id = d.payment_method_id and pm.family_id = d.family_id
  where d.family_id = p_family_id
    and p.active
    and e.active
    and pm.active;

  if purpose_count = 0 or expense_type_count = 0 or payment_method_count = 0 then
    raise exception 'INVALID_CATALOG_TEMPLATE';
  end if;
  if automatic_default_count <> 7 then
    raise exception 'INVALID_AUTOMATIC_TRANSACTION_DEFAULTS';
  end if;

  lock table public.system_catalog_template_items, public.system_automatic_transaction_template in exclusive mode;

  delete from public.system_catalog_template_items;
  delete from public.system_automatic_transaction_template;

  insert into public.system_catalog_template_items(
    kind, catalog_key, name, name_en, color, icon, budget_enabled, sort_order
  )
  select
    'purpose', p.code, p.name, p.name_en, p.color, p.icon,
    coalesce(p.budget_enabled, true), p.sort_order
  from public.purposes p
  where p.family_id = p_family_id and p.active;

  insert into public.system_catalog_template_items(
    kind, catalog_key, name, name_en, color, icon, budget_enabled, sort_order
  )
  select
    'expense_type', e.code, e.name, e.name_en, null, e.icon, true, e.sort_order
  from public.expense_types e
  where e.family_id = p_family_id and e.active;

  insert into public.system_catalog_template_items(
    kind, catalog_key, name, name_en, color, icon, budget_enabled, sort_order
  )
  select
    'payment_method', 'payment-' || md5(pm.name), pm.name, pm.name_en,
    null, pm.icon, true, pm.sort_order
  from public.payment_methods pm
  where pm.family_id = p_family_id and pm.active;

  insert into public.system_automatic_transaction_template(
    automation_key, purpose_code, expense_type_code, payment_method_name
  )
  select
    d.automation_key, p.code, e.code, pm.name
  from public.automatic_transaction_defaults d
  join public.purposes p on p.id = d.purpose_id and p.family_id = d.family_id
  join public.expense_types e on e.id = d.expense_type_id and e.family_id = d.family_id
  join public.payment_methods pm on pm.id = d.payment_method_id and pm.family_id = d.family_id
  where d.family_id = p_family_id
    and p.active
    and e.active
    and pm.active;

  insert into public.system_catalog_template_meta(singleton, source_family_id, updated_by, updated_at)
  values (true, p_family_id, auth.uid(), now())
  on conflict (singleton) do update
  set source_family_id = excluded.source_family_id,
      updated_by = excluded.updated_by,
      updated_at = excluded.updated_at;

  return jsonb_build_object(
    'purposes', purpose_count,
    'expenseTypes', expense_type_count,
    'paymentMethods', payment_method_count,
    'automaticTransactions', automatic_default_count
  );
end;
$$;

revoke all on function public.save_system_catalog_template(uuid) from anon, authenticated, public;
grant execute on function public.save_system_catalog_template(uuid) to authenticated;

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
    select defaults.automation_key,
      defaults.expense_type_code as fallback_expense_type_code,
      defaults.expense_type_name as fallback_expense_type_name,
      defaults.payment_method_name as fallback_payment_method_name,
      template.purpose_code as template_purpose_code,
      template.expense_type_code as template_expense_type_code,
      template.payment_method_name as template_payment_method_name
    from (values
      ('savings_opening', 'asset-savings-deposit', 'Gửi tiết kiệm', 'Chuyển khoản'),
      ('savings_interest', 'asset-savings-interest', 'Lãi tiền gửi', 'Chuyển khoản'),
      ('savings_settlement', 'asset-savings-settlement', 'Tất toán tiết kiệm', 'Chuyển khoản'),
      ('gold_purchase', 'expense-25', 'Vàng', 'Chuyển khoản'),
      ('gold_sale', 'expense-25', 'Vàng', 'Chuyển khoản'),
      ('securities_investment', 'expense-24', 'Đầu tư chứng khoán', 'Chuyển khoản'),
      ('securities_sale', 'asset-securities-sale', 'Tiền bán chứng khoán', 'Chuyển khoản')
    ) as defaults(automation_key, expense_type_code, expense_type_name, payment_method_name)
    left join public.system_automatic_transaction_template template
      on template.automation_key = defaults.automation_key
  loop
    select p.id into resolved_purpose_id
    from public.purposes p
    where p.family_id = p_family_id
      and p.active
      and (
        (config.template_purpose_code is not null and p.code = config.template_purpose_code)
        or p.code = 'purpose-8'
        or p.name = 'Đầu tư'
      )
    order by
      case when config.template_purpose_code is not null and p.code = config.template_purpose_code then 0 else 1 end,
      case when p.code = 'purpose-8' then 0 else 1 end,
      p.sort_order,
      p.id
    limit 1;

    select e.id into resolved_expense_type_id
    from public.expense_types e
    where e.family_id = p_family_id
      and e.active
      and (
        (config.template_expense_type_code is not null and e.code = config.template_expense_type_code)
        or e.code = config.fallback_expense_type_code
        or e.name = config.fallback_expense_type_name
      )
    order by
      case when config.template_expense_type_code is not null and e.code = config.template_expense_type_code then 0 else 1 end,
      case when e.code = config.fallback_expense_type_code then 0 else 1 end,
      e.sort_order,
      e.id
    limit 1;

    select pm.id into resolved_payment_method_id
    from public.payment_methods pm
    where pm.family_id = p_family_id
      and pm.active
      and (
        (config.template_payment_method_name is not null and pm.name = config.template_payment_method_name)
        or pm.name = config.fallback_payment_method_name
      )
    order by
      case when config.template_payment_method_name is not null and pm.name = config.template_payment_method_name then 0 else 1 end,
      pm.sort_order,
      pm.id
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

revoke all on function public.seed_automatic_transaction_defaults(uuid) from public, anon, authenticated;

select pg_notify('pgrst', 'reload schema');
