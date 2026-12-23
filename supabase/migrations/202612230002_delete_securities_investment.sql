create or replace function public.delete_securities_investment(
  p_family_id uuid,
  p_investment_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  asset_row public.securities_assets%rowtype;
  investment_row public.securities_investments%rowtype;
  remaining_active integer;
  deleted_transactions integer := 0;
begin
  if not public.is_family_member(p_family_id) then
    raise exception 'FORBIDDEN';
  end if;

  select * into asset_row
  from public.securities_assets sa
  where sa.family_id = p_family_id
  for update;
  if not found then
    raise exception 'SECURITIES_ASSET_NOT_FOUND';
  end if;

  select * into investment_row
  from public.securities_investments si
  where si.family_id = p_family_id
    and si.id = p_investment_id
  for update;
  if not found then
    raise exception 'SECURITIES_INVESTMENT_NOT_FOUND';
  end if;
  if investment_row.status <> 'active' then
    raise exception 'SECURITIES_INVESTMENT_NOT_ACTIVE';
  end if;

  delete from public.securities_investments
  where family_id = p_family_id
    and id = p_investment_id;

  delete from public.transactions t
  where t.family_id = p_family_id
    and t.source = 'asset'
    and t.id = investment_row.transaction_id
    and t.source_reference = 'asset:securities:investment:' || p_investment_id::text;
  get diagnostics deleted_transactions = row_count;

  select count(*) into remaining_active
  from public.securities_investments si
  where si.family_id = p_family_id
    and si.securities_asset_id = asset_row.id
    and si.status = 'active';

  if remaining_active = 0 then
    update public.securities_assets
    set current_value = 0,
        status = 'closed',
        closed_at = now(),
        updated_by = auth.uid()
    where family_id = p_family_id
      and id = asset_row.id
    returning * into asset_row;
  else
    update public.securities_assets
    set updated_by = auth.uid()
    where family_id = p_family_id
      and id = asset_row.id
    returning * into asset_row;
  end if;

  return jsonb_build_object(
    'deleted', true,
    'transactionsDeleted', deleted_transactions,
    'asset', to_jsonb(asset_row)
  );
end;
$$;

revoke all on function public.delete_securities_investment(uuid, uuid) from public, anon, authenticated;
grant execute on function public.delete_securities_investment(uuid, uuid) to authenticated;

select pg_notify('pgrst', 'reload schema');
