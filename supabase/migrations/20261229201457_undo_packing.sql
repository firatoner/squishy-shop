begin;

-- Only the latest still-effective pack event may constrain downstream dates.
create or replace function squishy_shop.known_packed_day(p_order integer)
returns date language sql stable security invoker set search_path='' as $$
  select case when o.status='pending' then null else greatest(
    (select p.packed_date from squishy_shop.order_packaging_plans p where p.order_id=p_order),
    (select case when a.status='packed' then a.business_date end from squishy_shop.audit a
      where a.entity_id=p_order and a.action='order-status' and a.status in ('packed','pending')
      order by a.id desc limit 1)
  ) end from squishy_shop.orders o where o.id=p_order;
$$;
alter function public.shop_write(integer,text,jsonb) rename to shop_write_before_unpack;
alter function public.shop_write_before_unpack(integer,text,jsonb) set schema squishy_shop;
create function public.shop_write(p_actor integer,p_action text,p_data jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  key integer := (p_data->>'id')::integer;
  day date := (p_data->>'date')::date;
  sale squishy_shop.orders%rowtype;
  plan_day date;
  tracked boolean;
  item record;
  previous jsonb;
begin
  if p_action<>'order-status' or p_data->>'status' is distinct from 'pending' then
    return squishy_shop.shop_write_before_unpack(p_actor,p_action,p_data);
  end if;
  perform pg_advisory_xact_lock(149313,1);
  if not exists(select 1 from squishy_shop.members where id=p_actor) then
    raise exception using errcode='P0001',message='Kullanıcı bulunamadı.',detail='404';
  end if;
  select * into sale from squishy_shop.orders where id=key for update;
  if not found then raise exception using errcode='P0001',message='Sipariş bulunamadı.',detail='404'; end if;
  perform squishy_shop.assert_actual_day(day);
  if sale.status<>'packed' or sale.revision is distinct from (p_data->>'revision')::integer
    or day<sale.date or day<coalesce(squishy_shop.known_packed_day(key),sale.date) then
    raise exception using errcode='P0001',message='Sipariş veya tarih değişti. Güncel paketlenmiş kaydı açın.',detail='409';
  end if;
  if exists(select 1 from squishy_shop.cash where kind='receipt' and entity_id=key)
    or squishy_shop.has_corrected_receipt(key)
    or exists(select 1 from squishy_shop.order_refunds r join squishy_shop.order_lines l on l.id=r.order_line_id where l.order_id=key)
    or exists(select 1 from squishy_shop.return_shipping_costs where order_id=key)
    or exists(select 1 from squishy_shop.transfer_orders where order_id=key) then
    raise exception using errcode='P0001',message='Mali geçmişi olan siparişin paketleme durumu geri alınamaz.',detail='409';
  end if;
  select packed_date into plan_day from squishy_shop.order_packaging_plans where order_id=key for update;
  tracked := found;
  if tracked and plan_day is null then
    raise exception using errcode='P0001',message='Ambalaj kaydı tutarsız; önce inceleme gerekir.',detail='409';
  end if;
  -- Restore only the still-outstanding movements, never previous reversals.
  if exists(select 1 from squishy_shop.packaging_movements where order_id=key group by material_id having sum(quantity)>0) then
    raise exception using errcode='P0001',message='Ambalaj hareketleri tutarsız.',detail='409';
  end if;
  if tracked and (exists(
    with movement as (select material_id,-sum(quantity) n from squishy_shop.packaging_movements where order_id=key group by material_id),
    allocation as (select l.material_id,sum(a.quantity) n from squishy_shop.order_packaging_allocations a join squishy_shop.packaging_purchase_lots l on l.id=a.lot_id where a.order_id=key group by l.material_id)
    select 1 from movement full join allocation using(material_id) where coalesce(movement.n,0)<>coalesce(allocation.n,0)
  ) or sale.packing<>(select coalesce(sum(cost),0) from squishy_shop.order_packaging_allocations where order_id=key)) then
    raise exception using errcode='P0001',message='Ambalaj maliyeti veya adedi tutarsız; inceleme gerekir.',detail='409';
  end if;
  previous := squishy_shop.financial_order_snapshot(key);
  if tracked then
    for item in select a.lot_id,a.quantity,a.cost from squishy_shop.order_packaging_allocations a where a.order_id=key order by a.lot_id loop
      update squishy_shop.packaging_purchase_lots set remaining=remaining+item.quantity,remaining_cost=remaining_cost+item.cost where id=item.lot_id;
    end loop;
    delete from squishy_shop.order_packaging_allocations where order_id=key;
    update squishy_shop.order_packaging_plans set packed_date=null where order_id=key;
  end if;
  for item in select material_id,-sum(quantity)::integer n from squishy_shop.packaging_movements where order_id=key group by material_id having sum(quantity)<0 order by material_id loop
    update squishy_shop.packaging_materials set quantity=quantity+item.n where id=item.material_id;
    insert into squishy_shop.packaging_movements(material_id,date,quantity,order_id,note,actor_id)
      values(item.material_id,day,item.n,key,'Yanlış paketleme geri alındı',p_actor);
  end loop;
  update squishy_shop.orders set status='pending',revision=revision+1,
    packing=case when tracked then 0 else packing end where id=key;
  insert into squishy_shop.audit(action,entity_id,actor_id,business_date,status) values('order-status',key,p_actor,day,'pending');
  insert into squishy_shop.financial_corrections(action,entity_type,entity_id,actor_id,reason,before_state,after_state)
    values('order-status','order',key,p_actor,'Yanlış paketleme geri alındı; kullanılmayan ambalaj stoğa iade edildi.',previous,squishy_shop.financial_order_snapshot(key));
  return jsonb_build_object('ok',true,'id',key);
end $$;
revoke all on function squishy_shop.shop_write_before_unpack(integer,text,jsonb),public.shop_write(integer,text,jsonb) from public,anon,authenticated;
grant execute on function squishy_shop.shop_write_before_unpack(integer,text,jsonb),public.shop_write(integer,text,jsonb) to service_role;
notify pgrst,'reload schema';
commit;
