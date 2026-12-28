begin;

-- The result is persisted in the same transaction as the financial write,
-- so a lost response can be replayed without repeating the operation.
-- No raw client payload (including private notes) is retained.
create table squishy_shop.financial_request_results (
  actor_id integer not null references squishy_shop.members(id),
  request_id uuid not null,
  action text not null,
  payload_hash text not null check (payload_hash ~ '^[0-9a-f]{64}$'),
  result jsonb not null,
  created_at timestamptz not null default now(),
  primary key(actor_id,request_id)
);
alter table squishy_shop.financial_request_results enable row level security;
revoke all on squishy_shop.financial_request_results from public,anon,authenticated;
grant select,insert on squishy_shop.financial_request_results to service_role;

create function public.shop_idempotency_replay(p_actor integer,p_action text,p_data jsonb)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare
  request_key uuid;
  fingerprint text := p_data->>'payloadHash';
  saved squishy_shop.financial_request_results%rowtype;
begin
  if not exists(select 1 from squishy_shop.members where id=p_actor) then
    raise exception using errcode='P0001',message='Kullanıcı bulunamadı.',detail='404';
  end if;
  if coalesce(p_data->>'requestId','') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
    or fingerprint is null or fingerprint !~ '^[0-9a-f]{64}$' or p_action is null or p_action='' then
    raise exception using errcode='P0001',message='İşlem anahtarı geçersiz.',detail='400';
  end if;
  request_key := (p_data->>'requestId')::uuid;
  select * into saved from squishy_shop.financial_request_results where actor_id=p_actor and request_id=request_key;
  if not found then return jsonb_build_object('found',false); end if;
  if saved.action is distinct from p_action or saved.payload_hash is distinct from fingerprint then
    raise exception using errcode='P0001',message='Bu işlem anahtarı farklı bir kayıt için kullanıldı. Kaydı kontrol edin.',detail='409';
  end if;
  return jsonb_build_object('found',true,'result',saved.result);
end $$;
revoke all on function public.shop_idempotency_replay(integer,text,jsonb) from public,anon,authenticated;
grant execute on function public.shop_idempotency_replay(integer,text,jsonb) to service_role;

create function public.shop_idempotent_write(p_actor integer,p_action text,p_data jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  replay jsonb;
  result jsonb;
  payload jsonb := p_data->'payload';
  rpc_group text := p_data->>'group';
begin
  -- All existing financial writers already take the same transaction lock.
  perform pg_advisory_xact_lock(149313,1);
  replay := public.shop_idempotency_replay(p_actor,p_action,p_data);
  if (replay->>'found')::boolean then return replay->'result'; end if;
  if jsonb_typeof(payload) is distinct from 'object' then
    raise exception using errcode='P0001',message='İşlem verisi geçersiz.',detail='400';
  end if;
  case rpc_group
    when 'write' then result := public.shop_write(p_actor,p_action,payload);
    when 'inventory_write' then result := public.shop_inventory_write(p_actor,p_action,payload);
    when 'cash_write' then result := public.shop_cash_write(p_actor,p_action,payload);
    when 'partnership_write' then result := public.shop_partnership_write(p_actor,p_action,payload);
    when 'stock_write' then result := public.shop_stock_write(p_actor,p_action,payload);
    when 'settings_write' then result := public.shop_settings_write(p_actor,p_action,payload);
    when 'order_delete' then result := public.shop_order_delete(p_actor,p_action,payload);
    else raise exception using errcode='P0001',message='İşlem türü geçersiz.',detail='400';
  end case;
  insert into squishy_shop.financial_request_results(actor_id,request_id,action,payload_hash,result)
    values(p_actor,(p_data->>'requestId')::uuid,p_action,p_data->>'payloadHash',result);
  return result;
end $$;
revoke all on function public.shop_idempotent_write(integer,text,jsonb) from public,anon,authenticated;
grant execute on function public.shop_idempotent_write(integer,text,jsonb) to service_role;

-- Preserve historical blank references; enforce normalized platform/reference
-- uniqueness for meaningful references, including cancelled/returned records.
-- Pre-deployment read-only verification found no nonblank duplicates.
create function squishy_shop.prevent_duplicate_order_reference()
returns trigger language plpgsql security invoker set search_path='' as $$
declare normalized text := lower(btrim(new.reference));
begin
  if normalized is null or normalized='' then return new; end if;
  if tg_op='UPDATE' and new.platform is not distinct from old.platform and normalized is not distinct from lower(btrim(old.reference)) then
    return new;
  end if;
  perform pg_advisory_xact_lock(149313,1);
  if exists(select 1 from squishy_shop.orders o where o.platform=new.platform
    and lower(btrim(o.reference))=normalized and o.id is distinct from new.id) then
    raise exception using errcode='P0001',message='Bu platformda aynı sipariş numarası zaten kayıtlı. Mevcut satışı kontrol edin.',detail='409';
  end if;
  return new;
end $$;
revoke all on function squishy_shop.prevent_duplicate_order_reference() from public,anon,authenticated;
grant execute on function squishy_shop.prevent_duplicate_order_reference() to service_role;
create trigger prevent_duplicate_order_reference before insert or update of platform,reference on squishy_shop.orders
for each row execute function squishy_shop.prevent_duplicate_order_reference();
create unique index orders_unique_platform_reference
on squishy_shop.orders(platform,lower(btrim(reference))) where nullif(btrim(reference),'') is not null;

notify pgrst,'reload schema';
commit;
