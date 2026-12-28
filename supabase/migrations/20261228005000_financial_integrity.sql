begin;

-- Immutable evidence for financial corrections. No historical rows are
-- recalculated or backfilled. Only approved future corrections append evidence.
create table squishy_shop.financial_corrections (
  id integer generated always as identity primary key,
  action text not null,
  entity_type text not null check(entity_type in ('order','receipt','purchase','expense','partner-transfer')),
  entity_id integer not null,
  actor_id integer not null references squishy_shop.members,
  reason text not null check(length(btrim(reason)) between 3 and 500),
  before_state jsonb not null,
  after_state jsonb,
  created_at timestamptz not null default now()
);
create index on squishy_shop.financial_corrections(entity_type,entity_id,id);
alter table squishy_shop.financial_corrections enable row level security;
revoke all on squishy_shop.financial_corrections from public,anon,authenticated,service_role;
grant select,insert on squishy_shop.financial_corrections to service_role;
revoke all on sequence squishy_shop.financial_corrections_id_seq from public,anon,authenticated;
grant usage on sequence squishy_shop.financial_corrections_id_seq to service_role;

create function squishy_shop.require_correction_reason(p_data jsonb)
returns text language plpgsql immutable security invoker set search_path='' as $$
declare reason text:=btrim(coalesce(p_data->>'correctionReason',''));
begin
  if length(reason) not between 3 and 500 then
    raise exception using errcode='P0001',message='Mali düzeltmenin nedenini açıkça yazın (3–500 karakter).',detail='400';
  end if;
  return reason;
end $$;

create function squishy_shop.financial_order_snapshot(p_id integer)
returns jsonb language sql stable security invoker set search_path='' as $$
  select jsonb_build_object(
    'order',to_jsonb(o),
    'lines',coalesce((select jsonb_agg(to_jsonb(l) order by l.id) from squishy_shop.order_lines l where l.order_id=o.id),'[]'::jsonb),
    'receipt',(select to_jsonb(c) from squishy_shop.cash c where c.kind='receipt' and c.entity_id=o.id),
    'refunds',coalesce((select jsonb_agg(to_jsonb(r) order by r.id) from squishy_shop.order_refunds r
      join squishy_shop.order_lines l on l.id=r.order_line_id where l.order_id=o.id),'[]'::jsonb),
    'returnShipping',coalesce((select jsonb_agg(to_jsonb(r) order by r.id) from squishy_shop.return_shipping_costs r where r.order_id=o.id),'[]'::jsonb),
    'transferAllocations',coalesce((select jsonb_agg(to_jsonb(t) order by t.transfer_id) from squishy_shop.transfer_orders t where t.order_id=o.id),'[]'::jsonb),
    'packagingPlan',(select to_jsonb(p) from squishy_shop.order_packaging_plans p where p.order_id=o.id),
    'packagingSelection',coalesce((select jsonb_agg(to_jsonb(s) order by s.material_id) from squishy_shop.order_packaging_selection s where s.order_id=o.id),'[]'::jsonb),
    'packagingAllocations',coalesce((select jsonb_agg(to_jsonb(a) order by a.lot_id) from squishy_shop.order_packaging_allocations a where a.order_id=o.id),'[]'::jsonb),
    'packagingMovements',coalesce((select jsonb_agg(to_jsonb(m) order by m.id) from squishy_shop.packaging_movements m where m.order_id=o.id),'[]'::jsonb)
  ) from squishy_shop.orders o where o.id=p_id;
$$;

create function squishy_shop.financial_cash_snapshot(p_kind text,p_id integer)
returns jsonb language sql stable security invoker set search_path='' as $$
  select jsonb_build_object('cash',to_jsonb(c))
    || case when p_kind='expense' then jsonb_build_object('expense',(select to_jsonb(e) from squishy_shop.expenses e where e.id=p_id))
      when p_kind='purchase' then jsonb_build_object('purchase',(select to_jsonb(p) from squishy_shop.purchases p where p.id=p_id),
        'paymentShares',coalesce((select jsonb_agg(to_jsonb(s) order by s.member_id) from squishy_shop.purchase_payment_shares s where s.purchase_id=p_id),'[]'::jsonb))
      when p_kind='receipt' then jsonb_build_object('sale',squishy_shop.financial_order_snapshot(p_id))
      else '{}'::jsonb end
  from squishy_shop.cash c where c.kind=p_kind and c.entity_id=p_id;
$$;

create function squishy_shop.financial_transfer_snapshot(p_id integer)
returns jsonb language sql stable security invoker set search_path='' as $$
  select jsonb_build_object('transfer',to_jsonb(t),'allocations',
    coalesce((select jsonb_agg(to_jsonb(a) order by a.order_id) from squishy_shop.transfer_orders a where a.transfer_id=t.id),'[]'::jsonb))
  from squishy_shop.partner_transfers t where t.id=p_id;
$$;

create function squishy_shop.has_corrected_receipt(p_id integer)
returns boolean language sql stable security invoker set search_path='' as $$
  select exists(select 1 from squishy_shop.financial_corrections c where c.entity_type='receipt' and c.entity_id=p_id and c.action='cash-delete')
    or exists(select 1 from squishy_shop.audit a where a.entity_id=p_id and a.action='receipt-delete');
$$;

revoke all on function squishy_shop.require_correction_reason(jsonb),squishy_shop.financial_order_snapshot(integer),
  squishy_shop.financial_cash_snapshot(text,integer),squishy_shop.financial_transfer_snapshot(integer),squishy_shop.has_corrected_receipt(integer)
  from public,anon,authenticated;
grant execute on function squishy_shop.require_correction_reason(jsonb),squishy_shop.financial_order_snapshot(integer),
  squishy_shop.financial_cash_snapshot(text,integer),squishy_shop.financial_transfer_snapshot(integer),squishy_shop.has_corrected_receipt(integer)
  to service_role;

create function squishy_shop.expected_purchase_payments(p_id integer)
returns jsonb language sql stable security invoker set search_path='' as $$
  select coalesce(jsonb_agg(jsonb_build_object('payerId',s.member_id,'amount',s.amount,'date',c.date) order by s.member_id),'[]'::jsonb)
  from squishy_shop.purchase_payment_shares s join squishy_shop.cash c on c.kind='purchase' and c.entity_id=s.purchase_id
  where s.purchase_id=p_id and s.amount>0;
$$;
revoke all on function squishy_shop.expected_purchase_payments(integer) from public,anon,authenticated;
grant execute on function squishy_shop.expected_purchase_payments(integer) to service_role;

alter function public.shop_inventory_write(integer,text,jsonb) rename to shop_inventory_before_corrections;
alter function public.shop_inventory_before_corrections(integer,text,jsonb) set schema squishy_shop;
create function public.shop_inventory_write(p_actor integer,p_action text,p_data jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare key integer:=(p_data->>'id')::integer; purchase_revision integer; reason text; previous jsonb; result jsonb;
begin
  perform pg_advisory_xact_lock(149313,1);
  if p_action<>'purchase-payment-edit' then return squishy_shop.shop_inventory_before_corrections(p_actor,p_action,p_data); end if;
  reason := squishy_shop.require_correction_reason(p_data);
  select revision into purchase_revision from squishy_shop.purchases where id=key for update;
  if not found or purchase_revision is distinct from (p_data->>'revision')::integer
    or p_data->'expectedPayments' is distinct from squishy_shop.expected_purchase_payments(key) then
    raise exception using errcode='P0001',message='Alım veya ödeme bilgileri değişmiş. Sayfayı yenileyin.',detail='409';
  end if;
  previous := squishy_shop.financial_cash_snapshot('purchase',key);
  result := squishy_shop.shop_inventory_before_corrections(p_actor,p_action,p_data);
  update squishy_shop.purchases set revision=revision+1 where id=key and revision=purchase_revision;
  insert into squishy_shop.financial_corrections(action,entity_type,entity_id,actor_id,reason,before_state,after_state)
    values(p_action,'purchase',key,p_actor,reason,previous,squishy_shop.financial_cash_snapshot('purchase',key));
  return result;
end $$;
revoke all on function squishy_shop.shop_inventory_before_corrections(integer,text,jsonb),public.shop_inventory_write(integer,text,jsonb) from public,anon,authenticated;
grant execute on function squishy_shop.shop_inventory_before_corrections(integer,text,jsonb),public.shop_inventory_write(integer,text,jsonb) to service_role;
alter function public.shop_cash_write(integer,text,jsonb) rename to shop_cash_before_corrections;
alter function public.shop_cash_before_corrections(integer,text,jsonb) set schema squishy_shop;
create function public.shop_cash_write(p_actor integer,p_action text,p_data jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  key integer:=(p_data->>'id')::integer;
  movement_kind text:=p_data->>'kind';
  movement squishy_shop.cash%rowtype;
  sale squishy_shop.orders%rowtype;
  reason text;
  previous jsonb;
  next_state jsonb;
  result jsonb;
begin
  perform pg_advisory_xact_lock(149313,1);
  if p_action not in ('cash-edit','cash-delete') then
    return squishy_shop.shop_cash_before_corrections(p_actor,p_action,p_data);
  end if;
  if movement_kind not in ('receipt','expense','purchase') then
    raise exception using errcode='P0001',message='Geçersiz mali kayıt türü.',detail='400';
  end if;
  reason := squishy_shop.require_correction_reason(p_data);
  select * into movement from squishy_shop.cash c where c.kind=movement_kind and c.entity_id=key for update;
  if not found then raise exception using errcode='P0001',message='Kasa kaydı bulunamadı.',detail='404'; end if;
  if p_data->'expectedCash' is distinct from
     jsonb_build_object('amount',movement.amount,'date',movement.date,'memberId',movement.member_id) then
    raise exception using errcode='P0001',message='Kasa kaydı değişmiş. Sayfayı yenileyip tekrar kontrol edin.',detail='409';
  end if;
  if movement_kind='receipt' then
    select * into sale from squishy_shop.orders o where o.id=key for update;
    if not found or sale.revision is distinct from (p_data->>'revision')::integer then
      raise exception using errcode='P0001',message='Satış değişmiş. Güncel satışı açın.',detail='409';
    end if;
    if exists(select 1 from squishy_shop.order_refunds r join squishy_shop.order_lines l on l.id=r.order_line_id where l.order_id=key)
      or exists(select 1 from squishy_shop.transfer_orders t where t.order_id=key)
      or exists(select 1 from squishy_shop.return_shipping_costs r where r.order_id=key) then
      raise exception using errcode='P0001',message='Tahsilata bağlı iade, masraf veya ortak ödemesi var. Bu kayıt doğrudan düzeltilemez; inceleme gerekir.',detail='409';
    end if;
  end if;
  if movement_kind='purchase' and (
    (select revision from squishy_shop.purchases where id=key) is distinct from (p_data->>'revision')::integer
    or p_data->'expectedPayments' is distinct from squishy_shop.expected_purchase_payments(key)
  ) then
    raise exception using errcode='P0001',message='Alım veya ödeme payları değişmiş. Sayfayı yenileyin.',detail='409';
  end if;
  previous := squishy_shop.financial_cash_snapshot(movement_kind,key);
  result := squishy_shop.shop_cash_before_corrections(p_actor,p_action,p_data);
  if movement_kind='receipt' then
    update squishy_shop.orders set revision=revision+1 where id=key;
    next_state := jsonb_build_object('cash',(select to_jsonb(c) from squishy_shop.cash c where c.kind='receipt' and c.entity_id=key),
       'sale',squishy_shop.financial_order_snapshot(key));
  else
    if movement_kind='purchase' then update squishy_shop.purchases set revision=revision+1 where id=key; end if;
    next_state := squishy_shop.financial_cash_snapshot(movement_kind,key);
    if p_action='cash-delete' and movement_kind='purchase' then
      next_state := jsonb_build_object('cash',null,'purchase',(select to_jsonb(p) from squishy_shop.purchases p where p.id=key),'paymentShares','[]'::jsonb);
    end if;
  end if;
  insert into squishy_shop.financial_corrections(action,entity_type,entity_id,actor_id,reason,before_state,after_state)
    values(p_action,movement_kind,key,p_actor,reason,previous,next_state);
  return result;
end $$;
revoke all on function squishy_shop.shop_cash_before_corrections(integer,text,jsonb),public.shop_cash_write(integer,text,jsonb) from public,anon,authenticated;
grant execute on function squishy_shop.shop_cash_before_corrections(integer,text,jsonb),public.shop_cash_write(integer,text,jsonb) to service_role;

alter function public.shop_order_delete(integer,text,jsonb) rename to shop_order_delete_before_corrections;
alter function public.shop_order_delete_before_corrections(integer,text,jsonb) set schema squishy_shop;
create function public.shop_order_delete(p_actor integer,p_action text,p_data jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare key integer:=(p_data->>'id')::integer; previous jsonb; reason text; result jsonb;
begin
  perform pg_advisory_xact_lock(149313,1);
  reason := squishy_shop.require_correction_reason(p_data);
  if squishy_shop.has_corrected_receipt(key) then
    raise exception using errcode='P0001',message='Düzeltilmiş geçmiş tahsilat izi olan satış silinemez. Mali kayıt korunur.',detail='409';
  end if;
  previous := squishy_shop.financial_order_snapshot(key);
  result := squishy_shop.shop_order_delete_before_corrections(p_actor,p_action,p_data);
  insert into squishy_shop.financial_corrections(action,entity_type,entity_id,actor_id,reason,before_state,after_state)
    values(p_action,'order',key,p_actor,reason,previous,null);
  return result;
end $$;
revoke all on function squishy_shop.shop_order_delete_before_corrections(integer,text,jsonb),public.shop_order_delete(integer,text,jsonb) from public,anon,authenticated;
grant execute on function squishy_shop.shop_order_delete_before_corrections(integer,text,jsonb),public.shop_order_delete(integer,text,jsonb) to service_role;

alter function public.shop_partnership_write(integer,text,jsonb) rename to shop_partnership_before_corrections;
alter function public.shop_partnership_before_corrections(integer,text,jsonb) set schema squishy_shop;
create function public.shop_partnership_write(p_actor integer,p_action text,p_data jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare key integer:=(p_data->>'id')::integer; reason text; previous jsonb; result jsonb;
  transfer squishy_shop.partner_transfers%rowtype; links jsonb;
begin
  perform pg_advisory_xact_lock(149313,1);
  if p_action='partner-transfer-delete' then
    reason := squishy_shop.require_correction_reason(p_data);
    select * into transfer from squishy_shop.partner_transfers where id=key;
    if not found then raise exception using errcode='P0001',message='Transfer bulunamadı.',detail='404'; end if;
    select coalesce(jsonb_agg(jsonb_build_object('orderId',a.order_id,'amount',a.amount) order by a.order_id),'[]'::jsonb)
      into links from squishy_shop.transfer_orders a where a.transfer_id=key;
    if p_data->'expectedTransfer' is distinct from jsonb_build_object('senderId',transfer.sender_id,'recipientId',transfer.recipient_id,
      'date',transfer.date,'amount',transfer.amount,'note',transfer.note) or p_data->'expectedAllocations' is distinct from links then
      raise exception using errcode='P0001',message='Transfer veya eşleştirmesi değişmiş. Sayfayı yenileyin.',detail='409';
    end if;
    if jsonb_array_length(links)>0 then
      raise exception using errcode='P0001',message='Mali transferi düzeltmeden önce bağlı satış eşleştirmelerini kaldırın.',detail='409';
    end if;
    previous := squishy_shop.financial_transfer_snapshot(key);
    result := squishy_shop.shop_partnership_before_corrections(p_actor,p_action,p_data);
    insert into squishy_shop.financial_corrections(action,entity_type,entity_id,actor_id,reason,before_state,after_state)
      values(p_action,'partner-transfer',key,p_actor,reason,previous,null);
    return result;
  elsif p_action='partner-transfer-allocate' then
    previous := squishy_shop.financial_transfer_snapshot(key);
    result := squishy_shop.shop_partnership_before_corrections(p_actor,p_action,p_data);
    insert into squishy_shop.financial_corrections(action,entity_type,entity_id,actor_id,reason,before_state,after_state)
      values(p_action,'partner-transfer',key,p_actor,'Transfer satış eşleştirmesi güncellendi.',previous,squishy_shop.financial_transfer_snapshot(key));
    return result;
  elsif p_action='order-share' then
    previous := squishy_shop.financial_order_snapshot(key);
    result := squishy_shop.shop_partnership_before_corrections(p_actor,p_action,p_data);
    insert into squishy_shop.financial_corrections(action,entity_type,entity_id,actor_id,reason,before_state,after_state)
      values(p_action,'order',key,p_actor,'Eksik ortak payı açıkça tamamlandı.',previous,squishy_shop.financial_order_snapshot(key));
    return result;
  end if;
  return squishy_shop.shop_partnership_before_corrections(p_actor,p_action,p_data);
end $$;
revoke all on function squishy_shop.shop_partnership_before_corrections(integer,text,jsonb),public.shop_partnership_write(integer,text,jsonb) from public,anon,authenticated;
grant execute on function squishy_shop.shop_partnership_before_corrections(integer,text,jsonb),public.shop_partnership_write(integer,text,jsonb) to service_role;

alter function public.shop_write(integer,text,jsonb) rename to shop_write_before_corrections;
alter function public.shop_write_before_corrections(integer,text,jsonb) set schema squishy_shop;
create function public.shop_write(p_actor integer,p_action text,p_data jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare key integer:=(p_data->>'id')::integer; reason text; previous jsonb; result jsonb;
  last_action squishy_shop.audit%rowtype; sale_revision integer;
begin
  perform pg_advisory_xact_lock(149313,1);
  if p_action='order-status' and p_data->>'status' in ('cancelled','returned') and squishy_shop.has_corrected_receipt(key) then
    raise exception using errcode='P0001',message='Geçmiş tahsilatı düzeltilmiş satışın mali izi korunur. İptal/iade için inceleme gerekir.',detail='409';
  end if;
  if p_action='order-edit' then
    if exists(select 1 from squishy_shop.cash where kind='receipt' and entity_id=key) then
      reason := squishy_shop.require_correction_reason(p_data);
    else reason := coalesce(nullif(btrim(p_data->>'correctionReason'),''),'Satış bilgisi düzenlendi.'); end if;
    previous := squishy_shop.financial_order_snapshot(key);
    result := squishy_shop.shop_write_before_corrections(p_actor,p_action,p_data);
    if previous is distinct from squishy_shop.financial_order_snapshot(key) then
      insert into squishy_shop.financial_corrections(action,entity_type,entity_id,actor_id,reason,before_state,after_state)
        values(p_action,'order',key,p_actor,reason,previous,squishy_shop.financial_order_snapshot(key));
    end if;
    return result;
  end if;
  if p_action='undo' then
    select * into last_action from squishy_shop.audit order by id desc limit 1;
    if last_action.id is distinct from (p_data->>'auditId')::integer or last_action.actor_id is distinct from p_actor then
      raise exception using errcode='P0001',message='Son işlem değişti. Sayfayı yenileyin.',detail='409';
    end if;
    if last_action.action='order' then
      -- Retain legacy last-action undo only through the new immutable order correction.
      select revision into sale_revision from squishy_shop.orders where id=last_action.entity_id;
      perform public.shop_order_delete(p_actor,'order-delete',jsonb_build_object('id',last_action.entity_id,
        'revision',sale_revision,'correctionReason','Kullanıcı son tahsil edilmemiş satışı geri aldı.'));
      update squishy_shop.stock set date=last_action.business_date
        where kind='adjustment' and reference='Silinen satış #'||last_action.entity_id and actor_id=p_actor;
      insert into squishy_shop.audit(action,entity_id,actor_id,business_date) values('undo',last_action.entity_id,p_actor,last_action.business_date);
      return jsonb_build_object('ok',true,'id',last_action.entity_id);
    elsif last_action.action in ('expense','receipt','purchase-payment','partner-transfer','purchase') then
      raise exception using errcode='P0001',message='Mali işlemler son işlem ile geri alınmaz. İlgili kayıttan gerekçeli düzeltme yapın.',detail='409';
    end if;
  end if;
  return squishy_shop.shop_write_before_corrections(p_actor,p_action,p_data);
end $$;
revoke all on function squishy_shop.shop_write_before_corrections(integer,text,jsonb),public.shop_write(integer,text,jsonb) from public,anon,authenticated;
grant execute on function squishy_shop.shop_write_before_corrections(integer,text,jsonb),public.shop_write(integer,text,jsonb) to service_role;

alter function public.shop_read(text,jsonb) rename to shop_read_before_corrections;
alter function public.shop_read_before_corrections(text,jsonb) set schema squishy_shop;
create function public.shop_read(p_action text,p_data jsonb)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare state jsonb:=squishy_shop.shop_read_before_corrections(p_action,p_data);
begin
  if p_action<>'state' then return state; end if;
  return state||jsonb_build_object('financialCorrections',coalesce((
    select jsonb_agg(jsonb_build_object('id',c.id,'action',c.action,'entityType',c.entity_type,'entityId',c.entity_id,
      'actorId',c.actor_id,'reason',c.reason,'before',c.before_state,'after',c.after_state,'createdAt',c.created_at) order by c.id desc)
    from squishy_shop.financial_corrections c
  ),'[]'::jsonb));
end $$;
revoke all on function squishy_shop.shop_read_before_corrections(text,jsonb),public.shop_read(text,jsonb) from public,anon,authenticated;
grant execute on function squishy_shop.shop_read_before_corrections(text,jsonb),public.shop_read(text,jsonb) to service_role;

notify pgrst,'reload schema';
commit;
