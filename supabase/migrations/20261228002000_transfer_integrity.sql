begin;

-- The server computes exact signed settlement amounts with the same integer-cent
-- calculator used by the UI. The RPC accepts that result only with its matching
-- financial snapshot, while holding the existing ledger advisory lock. It is
-- service-role only; the browser cannot supply or override this evidence.
alter function public.shop_partnership_write(integer,text,jsonb) rename to shop_partnership_before_integrity;
alter function public.shop_partnership_before_integrity(integer,text,jsonb) set schema squishy_shop;
grant delete on squishy_shop.transfer_orders to service_role;

create function public.shop_partnership_write(p_actor integer,p_action text,p_data jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  snapshot jsonb; evidence jsonb; key text; links jsonb; limit_row jsonb;
  result jsonb; transfer squishy_shop.partner_transfers%rowtype;
  v_transfer_id integer; from_id integer; to_id integer; transfer_day date; transfer_amount integer;
  first_id integer; second_id integer; requested bigint; other_amount bigint; entry jsonb; current_links jsonb;
begin
  perform pg_advisory_xact_lock(149313,1);
  if p_action='order-share' and exists(select 1 from squishy_shop.transfer_orders where order_id=(p_data->>'id')::integer) then
    raise exception using errcode='P0001',message='Önce satışın transfer eşleştirmesini kaldırın.',detail='409';
  end if;
  if p_action not in ('partner-transfer','partner-transfer-allocate')
     or (p_action='partner-transfer' and coalesce(jsonb_array_length(p_data->'allocations'),0)=0) then
    return squishy_shop.shop_partnership_before_integrity(p_actor,p_action,p_data);
  end if;
  if not exists(select 1 from squishy_shop.members where id=p_actor) then
    raise exception using errcode='P0001',message='Kullanıcı bulunamadı.',detail='404';
  end if;
  snapshot := public.shop_read('state','{}'::jsonb);
  evidence := p_data->'allocationSnapshot';
  foreach key in array array['users','orders','purchases','partnerTransfers','stockLosses','expenses','cash'] loop
    if coalesce(snapshot->key,'[]'::jsonb) is distinct from evidence->key then
      raise exception using errcode='P0001',message='Mali kayıtlar değişti. Sayfayı yenileyip yeniden deneyin.',detail='409';
    end if;
  end loop;
  links := p_data->'allocations';
  if jsonb_typeof(links) is distinct from 'array' or jsonb_typeof(p_data->'allocationLimits') is distinct from 'array'
    or jsonb_array_length(links)<>jsonb_array_length(p_data->'allocationLimits') then
    raise exception using errcode='P0001',message='Geçersiz eşleştirme.',detail='400';
  end if;
  select min(id),max(id) into first_id,second_id from squishy_shop.members;
  if p_action='partner-transfer-allocate' then
    v_transfer_id := (p_data->>'id')::integer;
    select * into transfer from squishy_shop.partner_transfers where id=v_transfer_id;
    if not found then raise exception using errcode='P0001',message='Transfer bulunamadı.',detail='404'; end if;
    from_id := transfer.sender_id; to_id := transfer.recipient_id; transfer_day := transfer.date; transfer_amount := transfer.amount;
    select coalesce(jsonb_agg(jsonb_build_object('orderId',a.order_id,'amount',a.amount) order by a.order_id),'[]'::jsonb)
      into current_links from squishy_shop.transfer_orders a where a.transfer_id=v_transfer_id;
    if current_links is distinct from (select coalesce(jsonb_agg(value order by (value->>'orderId')::integer),'[]'::jsonb)
        from jsonb_array_elements(p_data->'expectedAllocations')) then
      raise exception using errcode='P0001',message='Eşleştirme değişti. Sayfayı yenileyin.',detail='409';
    end if;
  else
    from_id := (p_data->>'senderId')::integer; to_id := (p_data->>'recipientId')::integer;
    transfer_day := (p_data->>'date')::date; transfer_amount := (p_data->>'amount')::integer;
  end if;
  if from_id=to_id or from_id not in (first_id,second_id) or to_id not in (first_id,second_id) then
    raise exception using errcode='P0001',message='Geçerli iki ortak seçin.',detail='400';
  end if;
  select coalesce(sum((value->>'amount')::bigint),0) into requested from jsonb_array_elements(links);
  if requested>transfer_amount or exists(select 1 from jsonb_array_elements(links) where (value->>'amount')::bigint<=0)
      or (select count(*) from jsonb_array_elements(links))<>(select count(distinct (value->>'orderId')::integer) from jsonb_array_elements(links)) then
    raise exception using errcode='P0001',message='Tekrarlanan satış veya geçersiz eşleştirme tutarı.',detail='400';
  end if;
  for entry in select value from jsonb_array_elements(links) loop
    select value into limit_row from jsonb_array_elements(p_data->'allocationLimits') where value->>'orderId'=entry->>'orderId';
    if not found or (limit_row->>'eligibleDate')::date>transfer_day
      or sign((limit_row->>'total')::numeric)<>(case when from_id=first_id then -1 else 1 end)
      or not exists(select 1 from squishy_shop.orders o join squishy_shop.cash c on c.kind='receipt' and c.entity_id=o.id
           where o.id=(entry->>'orderId')::integer and o.status<>'cancelled' and c.date<=transfer_day) then
      raise exception using errcode='P0001',message='Satışın transfer tarihinde bu yönde ödenebilir bir alacağı yok.',detail='409';
    end if;
    if exists(select 1 from squishy_shop.transfer_orders a join squishy_shop.partner_transfers t on t.id=a.transfer_id
        where a.order_id=(entry->>'orderId')::integer and a.transfer_id is distinct from v_transfer_id
        and (t.sender_id<>from_id or t.recipient_id<>to_id)) then
      raise exception using errcode='P0001',message='Satışın ters yönlü eşleştirmesi önce düzeltilmeli.',detail='409';
    end if;
    select coalesce(sum(a.amount),0) into other_amount from squishy_shop.transfer_orders a
      where a.order_id=(entry->>'orderId')::integer and a.transfer_id is distinct from v_transfer_id;
    if other_amount+(entry->>'amount')::bigint>abs((limit_row->>'total')::bigint) then
      raise exception using errcode='P0001',message='Eşleştirme satışın kalan alacağını aşamaz.',detail='409';
    end if;
  end loop;
  if p_action='partner-transfer-allocate' then
    delete from squishy_shop.transfer_orders a where a.transfer_id=v_transfer_id;
    insert into squishy_shop.audit(action,entity_id,actor_id,business_date) values(p_action,v_transfer_id,p_actor,transfer_day);
    result := jsonb_build_object('ok',true,'id',v_transfer_id);
  else
    result := squishy_shop.shop_partnership_before_integrity(p_actor,p_action,p_data-'allocations'-'allocationSnapshot'-'allocationLimits');
    v_transfer_id := (result->>'id')::integer;
  end if;
  insert into squishy_shop.transfer_orders(transfer_id,order_id,amount)
    select v_transfer_id,(value->>'orderId')::integer,(value->>'amount')::integer from jsonb_array_elements(links);
  return result;
end $$;

alter function public.shop_write(integer,text,jsonb) rename to shop_write_before_transfer_integrity;
alter function public.shop_write_before_transfer_integrity(integer,text,jsonb) set schema squishy_shop;
create function public.shop_write(p_actor integer,p_action text,p_data jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
begin
  perform pg_advisory_xact_lock(149313,1);
  if p_action in ('order-edit','order-status','order-refund','receipt') and exists(
    select 1 from squishy_shop.transfer_orders where order_id=(p_data->>'id')::integer) then
    raise exception using errcode='P0001',message='Önce satışın transfer eşleştirmesini kaldırın.',detail='409';
  end if;
  if p_action in ('purchase-edit-by-owner','purchase-edit') then perform squishy_shop.assert_purchase_transfer_unlinked((p_data->>'id')::integer); end if;
  return squishy_shop.shop_write_before_transfer_integrity(p_actor,p_action,p_data);
end $$;

create function squishy_shop.assert_purchase_transfer_unlinked(p_purchase integer)
returns void language plpgsql stable security invoker set search_path='' as $$
begin
  if exists(select 1 from squishy_shop.transfer_orders a
    join squishy_shop.order_lines l on l.order_id=a.order_id
    join squishy_shop.lots lot on lot.id=l.lot_id
    where lot.purchase_id=p_purchase) then
    raise exception using errcode='P0001',message='Bu stok alımına bağlı satışın transfer eşleştirmesini önce kaldırın.',detail='409';
  end if;
end $$;
revoke execute on function squishy_shop.assert_purchase_transfer_unlinked(integer) from public,anon,authenticated;
grant execute on function squishy_shop.assert_purchase_transfer_unlinked(integer) to service_role;

alter function public.shop_stock_write(integer,text,jsonb) rename to shop_stock_before_transfer_integrity;
alter function public.shop_stock_before_transfer_integrity(integer,text,jsonb) set schema squishy_shop;
create function public.shop_stock_write(p_actor integer,p_action text,p_data jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
begin
  perform pg_advisory_xact_lock(149313,1);
  if p_action='purchase-edit' then perform squishy_shop.assert_purchase_transfer_unlinked((p_data->>'id')::integer); end if;
  return squishy_shop.shop_stock_before_transfer_integrity(p_actor,p_action,p_data);
end $$;
revoke execute on function public.shop_stock_write(integer,text,jsonb) from public,anon,authenticated;
grant execute on function public.shop_stock_write(integer,text,jsonb) to service_role;

alter function public.shop_inventory_write(integer,text,jsonb) rename to shop_inventory_before_transfer_integrity;
alter function public.shop_inventory_before_transfer_integrity(integer,text,jsonb) set schema squishy_shop;
create function public.shop_inventory_write(p_actor integer,p_action text,p_data jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
begin
  perform pg_advisory_xact_lock(149313,1);
  if p_action in ('purchase-payment','purchase-payment-edit') then
    perform squishy_shop.assert_purchase_transfer_unlinked((p_data->>'id')::integer);
  end if;
  return squishy_shop.shop_inventory_before_transfer_integrity(p_actor,p_action,p_data);
end $$;
revoke execute on function public.shop_inventory_write(integer,text,jsonb) from public,anon,authenticated;
grant execute on function public.shop_inventory_write(integer,text,jsonb) to service_role;

alter function public.shop_cash_write(integer,text,jsonb) rename to shop_cash_before_transfer_integrity;
alter function public.shop_cash_before_transfer_integrity(integer,text,jsonb) set schema squishy_shop;
create function public.shop_cash_write(p_actor integer,p_action text,p_data jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
begin
  perform pg_advisory_xact_lock(149313,1);
  if p_data->>'kind'='receipt' and exists(select 1 from squishy_shop.transfer_orders where order_id=(p_data->>'id')::integer) then
    raise exception using errcode='P0001',message='Önce satışın transfer eşleştirmesini kaldırın.',detail='409';
  end if;
  if p_data->>'kind'='purchase' then perform squishy_shop.assert_purchase_transfer_unlinked((p_data->>'id')::integer); end if;
  return squishy_shop.shop_cash_before_transfer_integrity(p_actor,p_action,p_data);
end $$;

alter function public.shop_order_delete(integer,text,jsonb) rename to shop_order_delete_before_transfer_integrity;
alter function public.shop_order_delete_before_transfer_integrity(integer,text,jsonb) set schema squishy_shop;
create function public.shop_order_delete(p_actor integer,p_action text,p_data jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
begin
  perform pg_advisory_xact_lock(149313,1);
  if exists(select 1 from squishy_shop.transfer_orders where order_id=(p_data->>'id')::integer) then
    raise exception using errcode='P0001',message='Önce satışın transfer eşleştirmesini kaldırın.',detail='409';
  end if;
  return squishy_shop.shop_order_delete_before_transfer_integrity(p_actor,p_action,p_data);
end $$;

revoke execute on function public.shop_partnership_write(integer,text,jsonb),public.shop_write(integer,text,jsonb),
  public.shop_cash_write(integer,text,jsonb),public.shop_order_delete(integer,text,jsonb) from public,anon,authenticated;
grant execute on function public.shop_partnership_write(integer,text,jsonb),public.shop_write(integer,text,jsonb),
  public.shop_cash_write(integer,text,jsonb),public.shop_order_delete(integer,text,jsonb) to service_role;
notify pgrst,'reload schema';
commit;
