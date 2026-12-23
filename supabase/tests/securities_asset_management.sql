begin;
select plan(16);

select ok(
  exists(select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relname = 'securities_assets' and c.relrowsecurity),
  'securities assets has RLS'
);
select ok(
  exists(select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relname = 'securities_investments' and c.relrowsecurity),
  'securities investments has RLS'
);
select ok(
  exists(select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relname = 'securities_sales' and c.relrowsecurity),
  'securities sales has RLS'
);
select ok(
  exists(select 1 from pg_policies where schemaname = 'public' and tablename = 'securities_assets' and policyname = 'securities_assets_select' and qual ilike '%is_family_member%'),
  'securities assets has family-scoped select policy'
);
select ok(
  exists(select 1 from pg_constraint where conname = 'securities_assets_family_id_key'),
  'one securities portfolio is stored per family'
);
select ok(
  exists(select 1 from pg_constraint where conname = 'automatic_transaction_defaults_automation_key_check' and pg_get_constraintdef(oid) ilike '%securities_investment%' and pg_get_constraintdef(oid) ilike '%securities_sale%'),
  'automatic mappings include securities operations'
);
select has_function('public', 'record_securities_investment', array['uuid','date','numeric','uuid','text'], 'securities investment RPC exists');
select has_function('public', 'delete_securities_investment', array['uuid','uuid'], 'securities investment delete RPC exists');
select has_function('public', 'update_securities_current_value', array['uuid','numeric','text'], 'securities current value RPC exists');
select has_function('public', 'record_securities_sale', array['uuid','date','numeric','uuid','text'], 'securities sale RPC exists');
select ok(
  (select count(*) from pg_proc where prosecdef and oid in (
    'public.record_securities_investment(uuid,date,numeric,uuid,text)'::regprocedure,
    'public.delete_securities_investment(uuid,uuid)'::regprocedure,
    'public.update_securities_current_value(uuid,numeric,text)'::regprocedure,
    'public.record_securities_sale(uuid,date,numeric,uuid,text)'::regprocedure
  )) = 4,
  'securities mutations use security definer'
);
select ok(
  pg_get_functiondef('public.delete_securities_investment(uuid,uuid)'::regprocedure) ilike '%SECURITIES_INVESTMENT_NOT_ACTIVE%'
  and pg_get_functiondef('public.delete_securities_investment(uuid,uuid)'::regprocedure) ilike '%asset:securities:investment:%',
  'securities investment deletion only removes active linked cash transactions'
);
select ok(
  pg_get_functiondef('public.record_securities_investment(uuid,date,numeric,uuid,text)'::regprocedure) ilike '%asset:securities:investment:%'
  and pg_get_functiondef('public.record_securities_sale(uuid,date,numeric,uuid,text)'::regprocedure) ilike '%asset:securities:sale:%',
  'securities cash transactions have stable asset references'
);
select ok(
  pg_get_functiondef('public.record_securities_sale(uuid,date,numeric,uuid,text)'::regprocedure) ilike '%realized_pnl%'
  and pg_get_functiondef('public.record_securities_sale(uuid,date,numeric,uuid,text)'::regprocedure) ilike '%sale_value - invested_value%',
  'securities sale calculates positive or negative realized P/L'
);
select ok(
  pg_get_functiondef('public.get_asset_summary(uuid)'::regprocedure) ilike '%securitiescurrentvalue%'
  and pg_get_functiondef('public.get_asset_summary(uuid)'::regprocedure) ilike '%securitiesinvested%',
  'asset summary includes securities values'
);
select ok(
  not has_table_privilege('authenticated', 'public.securities_assets', 'INSERT')
  and not has_table_privilege('authenticated', 'public.securities_investments', 'INSERT')
  and not has_table_privilege('authenticated', 'public.securities_sales', 'INSERT'),
  'authenticated clients cannot insert securities rows directly'
);

select * from finish();
rollback;
