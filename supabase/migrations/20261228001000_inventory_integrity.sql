begin;

-- Ownership is explicit only when an owner choice is made. Existing null-owner
-- rows remain legacy/unclassified; no historical financial data is rewritten.
alter table squishy_shop.lots add column ownership_kind text;
alter table squishy_shop.lots add constraint lots_ownership_kind_check check (
  ownership_kind is null or
  (ownership_kind='personal' and owner_id is not null) or
  (ownership_kind='shared' and owner_id is null)
);
create function squishy_shop.record_lot_ownership()
returns trigger language plpgsql security invoker set search_path='' as $$
begin
  if new.owner_id is not null then new.ownership_kind := 'personal';
  elsif tg_op='UPDATE' then new.ownership_kind := 'shared';
  end if;
  return new;
end $$;
revoke all on function squishy_shop.record_lot_ownership() from public,anon,authenticated;
grant execute on function squishy_shop.record_lot_ownership() to service_role;
create trigger explicit_lot_ownership before insert or update of owner_id on squishy_shop.lots
for each row execute function squishy_shop.record_lot_ownership();

-- Date guards apply to all write paths, including old RPCs and order edits.
create function squishy_shop.check_order_line_purchase_date()
returns trigger language plpgsql security invoker set search_path='' as $$
begin
  if exists(select 1 from squishy_shop.lots l join squishy_shop.purchases p on p.id=l.purchase_id
    join squishy_shop.orders o on o.id=new.order_id where l.id=new.lot_id and p.date>o.date) then
    raise exception using errcode='P0001',message='Satış tarihi seçilen stok partisinin alım tarihinden önce olamaz.',detail='409';
  end if;
  return new;
end $$;
revoke all on function squishy_shop.check_order_line_purchase_date() from public,anon,authenticated;
grant execute on function squishy_shop.check_order_line_purchase_date() to service_role;
create trigger check_order_line_purchase_date before insert or update of lot_id,order_id on squishy_shop.order_lines
for each row execute function squishy_shop.check_order_line_purchase_date();

create function squishy_shop.check_order_date()
returns trigger language plpgsql security invoker set search_path='' as $$
begin
  if new.date is distinct from old.date and exists(
    select 1 from squishy_shop.order_lines ol
    join squishy_shop.lots l on l.id=ol.lot_id join squishy_shop.purchases p on p.id=l.purchase_id
    where ol.order_id=old.id and p.date>new.date
  ) then
    raise exception using errcode='P0001',message='Satış tarihi kullanılan stok partisinin alım tarihinden önce olamaz.',detail='409';
  end if;
  return new;
end $$;
revoke all on function squishy_shop.check_order_date() from public,anon,authenticated;
grant execute on function squishy_shop.check_order_date() to service_role;
create trigger check_order_date before update of date on squishy_shop.orders
for each row execute function squishy_shop.check_order_date();

create function squishy_shop.check_purchase_date()
returns trigger language plpgsql security invoker set search_path='' as $$
begin
  if new.date is distinct from old.date and (
    exists(select 1 from squishy_shop.lots l join squishy_shop.order_lines ol on ol.lot_id=l.id
      join squishy_shop.orders o on o.id=ol.order_id where l.purchase_id=old.id and o.date<new.date)
    or exists(select 1 from squishy_shop.lots l join squishy_shop.stock_loss_lines sl on sl.lot_id=l.id
      join squishy_shop.stock_losses s on s.id=sl.loss_id where l.purchase_id=old.id and s.date<new.date)
  ) then
    raise exception using errcode='P0001',message='Alım tarihi bu partinin kayıtlı satış veya hasar/kayıp tarihinden sonra olamaz.',detail='409';
  end if;
  return new;
end $$;
revoke all on function squishy_shop.check_purchase_date() from public,anon,authenticated;
grant execute on function squishy_shop.check_purchase_date() to service_role;
create trigger check_purchase_date before update of date on squishy_shop.purchases
for each row execute function squishy_shop.check_purchase_date();

-- Historical availability. Preserve later allocations and refuse a backdated
-- consumption that would rely on a future return/cancellation. Legacy closing
-- events use their audit date when known. No automatic reallocation of old sales.
create function squishy_shop.lot_available_on(p_lot integer,p_day date,p_exclude_order integer default null)
returns bigint language sql stable security invoker set search_path='' as $$
  select case when p.date>p_day then 0 else greatest(0,l.quantity::bigint
    - coalesce((select sum(ol.quantity::bigint -
        case when o.status='cancelled' and coalesce(close_day.day,(now() at time zone 'Europe/Istanbul')::date)<=p_day then ol.quantity
        when o.status='returned' and not exists(select 1 from squishy_shop.order_refunds rf where rf.order_line_id=ol.id)
          and coalesce(close_day.day,(now() at time zone 'Europe/Istanbul')::date)<=p_day then ol.returned_quantity
        else coalesce((select sum(r.restocked) from squishy_shop.order_refunds r where r.order_line_id=ol.id and r.date<=p_day),0)
        end)
      from squishy_shop.order_lines ol join squishy_shop.orders o on o.id=ol.order_id
      left join lateral (select max(a.business_date) as day from squishy_shop.audit a
        where a.entity_id=o.id and a.action='order-status' and a.status=o.status) close_day on true
      where ol.lot_id=l.id and o.date<=p_day and o.id is distinct from p_exclude_order),0)
    - coalesce((select sum(sl.quantity) from squishy_shop.stock_loss_lines sl join squishy_shop.stock_losses s on s.id=sl.loss_id
      where sl.lot_id=l.id and s.date<=p_day),0)) end
  from squishy_shop.lots l join squishy_shop.purchases p on p.id=l.purchase_id where l.id=p_lot;
$$;
revoke all on function squishy_shop.lot_available_on(integer,date,integer) from public,anon,authenticated;
grant execute on function squishy_shop.lot_available_on(integer,date,integer) to service_role;

create function squishy_shop.lot_minimum_available_onward(p_lot integer,p_day date,p_exclude_order integer default null)
returns bigint language sql stable security invoker set search_path='' as $$
  select min(squishy_shop.lot_available_on(p_lot,d.day,p_exclude_order))
  from (
    select p_day as day
    union select o.date from squishy_shop.order_lines ol join squishy_shop.orders o on o.id=ol.order_id
      where ol.lot_id=p_lot and o.date>=p_day and o.id is distinct from p_exclude_order
    union select s.date from squishy_shop.stock_loss_lines sl join squishy_shop.stock_losses s on s.id=sl.loss_id
      where sl.lot_id=p_lot and s.date>=p_day
    union select r.date from squishy_shop.order_refunds r join squishy_shop.order_lines ol on ol.id=r.order_line_id
      where ol.lot_id=p_lot and r.date>=p_day and ol.order_id is distinct from p_exclude_order
    union select a.business_date from squishy_shop.audit a
      join squishy_shop.order_lines ol on ol.order_id=a.entity_id
      where ol.lot_id=p_lot and a.action='order-status' and a.status in ('returned','cancelled')
      and a.business_date>=p_day and ol.order_id is distinct from p_exclude_order
  ) d;
$$;
revoke all on function squishy_shop.lot_minimum_available_onward(integer,date,integer) from public,anon,authenticated;
grant execute on function squishy_shop.lot_minimum_available_onward(integer,date,integer) to service_role;

create function squishy_shop.check_order_line_availability()
returns trigger language plpgsql security invoker set search_path='' as $$
declare sale_day date; requested bigint;
begin
  select date into sale_day from squishy_shop.orders where id=new.order_id;
  select coalesce(sum(quantity),0)+new.quantity into requested from squishy_shop.order_lines
    where order_id=new.order_id and lot_id=new.lot_id and id is distinct from new.id;
  if requested>squishy_shop.lot_minimum_available_onward(new.lot_id,sale_day,new.order_id) then
    raise exception using errcode='P0001',message='Bu tarihte seçilen stok partisinde yeterli ürün yok. Satış tarihini veya partiyi kontrol edin.',detail='409';
  end if;
  return new;
end $$;
revoke all on function squishy_shop.check_order_line_availability() from public,anon,authenticated;
grant execute on function squishy_shop.check_order_line_availability() to service_role;
create trigger check_order_line_availability before insert or update of quantity,lot_id,order_id on squishy_shop.order_lines
for each row execute function squishy_shop.check_order_line_availability();

-- Only replace the affected stock-loss action. Other inventory operations retain
-- existing production rules, especially opening stock payment restrictions.
alter function public.shop_inventory_write(integer,text,jsonb) rename to shop_inventory_before_integrity;
alter function public.shop_inventory_before_integrity(integer,text,jsonb) set schema squishy_shop;
create function public.shop_inventory_write(p_actor integer,p_action text,p_data jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  day date := (p_data->>'date')::date;
  product_key integer := (p_data->>'productId')::integer;
  requested integer := (p_data->>'quantity')::integer;
  outstanding integer := requested;
  item_id integer;
  product_name_value text;
  lot record;
  taken integer;
  loss_share smallint;
  first_member integer;
begin
  perform pg_advisory_xact_lock(149313,1);
  if p_action<>'stock-loss' then
    return squishy_shop.shop_inventory_before_integrity(p_actor,p_action,p_data);
  end if;
  if not exists(select 1 from squishy_shop.members where id=p_actor) then
    raise exception using errcode='P0001',message='Kullanıcı bulunamadı.',detail='404';
  end if;
  select name into product_name_value from squishy_shop.products where id=product_key for update;
  if not found then raise exception using errcode='P0001',message='Ürün bulunamadı.',detail='404'; end if;
  if requested is null or requested<1 or day is null then
    raise exception using errcode='P0001',message='Geçerli adet ve tarih girin.',detail='400';
  end if;
  select min(id) into first_member from squishy_shop.members;
  insert into squishy_shop.stock_losses(product_id,product_name,quantity,date,reason,note,actor_id)
    values(product_key,product_name_value,requested,day,p_data->>'reason',coalesce(p_data->>'note',''),p_actor)
    returning id into item_id;
  for lot in select l.*,least(l.remaining,squishy_shop.lot_minimum_available_onward(l.id,day)) as historical_remaining
    from squishy_shop.lots l join squishy_shop.purchases p on p.id=l.purchase_id
    where l.product_id=product_key and l.remaining>0 and p.date<=day
    order by p.date,l.id
  loop
    taken := least(outstanding,lot.historical_remaining)::integer;
    if taken<=0 then continue; end if;
    loss_share := case when lot.owner_id is not null then
      case when lot.owner_id=first_member then 100 else 0 end
      else lot.first_partner_share end;
    if loss_share is null then
      raise exception using errcode='P0001',message='Önce bu ürünün stok alımındaki ortaklık payını tamamlayın.',detail='409';
    end if;
    update squishy_shop.lots set remaining=remaining-taken where id=lot.id;
    insert into squishy_shop.stock_loss_lines(loss_id,lot_id,quantity,unit_cost,first_partner_share)
      values(item_id,lot.id,taken,lot.unit_cost,loss_share);
    insert into squishy_shop.stock(product_id,product_name,date,kind,quantity,unit_cost,actor_id,reference)
      values(product_key,product_name_value,day,'loss',-taken,lot.unit_cost,p_actor,'#'||item_id||' '||(p_data->>'reason'));
    outstanding := outstanding-taken;
    exit when outstanding=0;
  end loop;
  if outstanding>0 then raise exception using errcode='P0001',message='Bu tarihte yeterli stok yok.',detail='409'; end if;
  insert into squishy_shop.audit(action,entity_id,actor_id,business_date) values(p_action,item_id,p_actor,day);
  return jsonb_build_object('ok',true,'id',item_id);
end $$;
revoke all on function squishy_shop.shop_inventory_before_integrity(integer,text,jsonb) from public,anon,authenticated;
grant execute on function squishy_shop.shop_inventory_before_integrity(integer,text,jsonb) to service_role;
revoke all on function public.shop_inventory_write(integer,text,jsonb) from public,anon,authenticated;
grant execute on function public.shop_inventory_write(integer,text,jsonb) to service_role;

-- Deleting settled/refunded/linked sales would erase financial evidence.
-- Leave the original private delete implementation for uncollected corrections.
create or replace function public.shop_order_delete(p_actor integer,p_action text,p_data jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare sale_id integer := (p_data->>'id')::integer;
begin
  perform pg_advisory_xact_lock(149313,1);
  if exists(select 1 from squishy_shop.cash c where c.entity_id=sale_id and c.kind='receipt')
    or exists(select 1 from squishy_shop.order_refunds r join squishy_shop.order_lines l on l.id=r.order_line_id where l.order_id=sale_id)
    or exists(select 1 from squishy_shop.transfer_orders t where t.order_id=sale_id)
    or exists(select 1 from squishy_shop.orders o where o.id=sale_id and o.status='returned')
  then
    raise exception using errcode='P0001',message='Tahsilat, iade veya ortak transferi olan satış silinemez. Önce kayıtları inceleyip düzeltme işlemini kullanın.',detail='409';
  end if;
  return squishy_shop.shop_order_delete(p_actor,p_action,p_data);
end $$;
revoke all on function public.shop_order_delete(integer,text,jsonb) from public,anon,authenticated;
grant execute on function public.shop_order_delete(integer,text,jsonb) to service_role;

-- Surface explicit shared vs legacy unknown ownership without touching old rows.
alter function public.shop_read(text,jsonb) rename to shop_read_before_inventory_integrity;
alter function public.shop_read_before_inventory_integrity(text,jsonb) set schema squishy_shop;
create function public.shop_read(p_action text,p_data jsonb)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare state jsonb := squishy_shop.shop_read_before_inventory_integrity(p_action,p_data);
  purchases jsonb;
begin
  if p_action<>'state' then return state; end if;
  select coalesce(jsonb_agg(p.value || jsonb_build_object('lines',coalesce((
    select jsonb_agg(l.value || jsonb_build_object('ownershipKind',
      coalesce(stock.ownership_kind,case when stock.owner_id is not null then 'personal' else 'legacy' end))
      order by l.position)
    from jsonb_array_elements(p.value->'lines') with ordinality as l(value,position)
    join squishy_shop.lots stock on stock.id=(l.value->>'lotId')::integer
  ),'[]'::jsonb)) order by p.position),'[]'::jsonb)
  into purchases from jsonb_array_elements(state->'purchases') with ordinality as p(value,position);
  return state || jsonb_build_object('purchases',purchases);
end $$;
revoke all on function squishy_shop.shop_read_before_inventory_integrity(text,jsonb) from public,anon,authenticated;
grant execute on function squishy_shop.shop_read_before_inventory_integrity(text,jsonb) to service_role;
revoke all on function public.shop_read(text,jsonb) from public,anon,authenticated;
grant execute on function public.shop_read(text,jsonb) to service_role;

notify pgrst,'reload schema';
commit;
