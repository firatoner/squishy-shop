begin;

alter table squishy_shop.settings add column minimum_sale_profit integer not null default 0
  check (minimum_sale_profit between 0 and 100000000);

create table squishy_shop.transfer_orders (
  transfer_id integer not null references squishy_shop.partner_transfers on delete cascade,
  order_id integer not null references squishy_shop.orders on delete cascade,
  amount integer not null check (amount>0),
  primary key(transfer_id,order_id)
);
create index on squishy_shop.transfer_orders(order_id);

create table squishy_shop.order_refunds (
  order_line_id integer not null references squishy_shop.order_lines on delete cascade,
  date date not null,
  quantity integer not null check (quantity>0),
  restocked integer not null check (restocked between 0 and quantity),
  amount integer not null check (amount>=0),
  payer_id integer references squishy_shop.members,
  actor_id integer not null references squishy_shop.members,
  check (amount=0 or payer_id is not null),
  id bigint generated always as identity primary key
);
create index on squishy_shop.order_refunds(order_line_id);
alter table squishy_shop.order_refunds enable row level security;
alter table squishy_shop.transfer_orders enable row level security;
grant select,insert on squishy_shop.order_refunds,squishy_shop.transfer_orders to service_role;
grant usage on sequence squishy_shop.order_refunds_id_seq to service_role;

alter function public.shop_write(integer,text,jsonb) rename to shop_write_before_refunds;
alter function public.shop_write_before_refunds(integer,text,jsonb) set schema squishy_shop;

create function public.shop_write(p_actor integer,p_action text,p_data jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  sale_id integer := (p_data->>'id')::integer;
  sale squishy_shop.orders%rowtype;
  receipt squishy_shop.cash%rowtype;
  day date := (p_data->>'date')::date;
  item jsonb;
  batch record;
  units integer;
  sellable integer;
  refund integer;
  taken integer;
  restored integer;
  allocated integer;
  previous_amount integer;
  refunded_total bigint;
  item_qty integer;
  product integer;
begin
  perform pg_advisory_xact_lock(149313,1);
  if p_action='minimum-profit' then
    if not exists(select 1 from squishy_shop.members where id=p_actor) then
      raise exception using errcode='P0001',message='Kullanıcı bulunamadı.',detail='404';
    end if;
    update squishy_shop.settings set minimum_sale_profit=(p_data->>'amount')::integer where singleton;
    insert into squishy_shop.audit(action,entity_id,actor_id) values (p_action,1,p_actor);
    return jsonb_build_object('ok',true);
  end if;
  if p_action in ('order-edit','order-status') and exists(
    select 1 from squishy_shop.order_refunds r join squishy_shop.order_lines l on l.id=r.order_line_id where l.order_id=sale_id
  ) then
    raise exception using errcode='P0001',message='İade kaydı olan satışta kalan ürünler için İade kaydet seçeneğini kullanın.',detail='409';
  end if;
  if p_action<>'order-refund' then
    return squishy_shop.shop_write_before_refunds(p_actor,p_action,p_data);
  end if;

  if not exists(select 1 from squishy_shop.members where id=p_actor) then
    raise exception using errcode='P0001',message='Kullanıcı bulunamadı.',detail='404';
  end if;
  select * into sale from squishy_shop.orders where id=sale_id for update;
  if not found or sale.status<>'packed' or sale.revision is distinct from (p_data->>'revision')::integer then
    raise exception using errcode='P0001',message='Satışı yenileyip uygun siparişi tekrar açın.',detail='409';
  end if;
  if day<sale.date then
    raise exception using errcode='P0001',message='İade tarihi satış tarihinden önce olamaz.',detail='400';
  end if;

  select * into receipt from squishy_shop.cash where kind='receipt' and entity_id=sale_id;
  select coalesce(sum(r.amount),0) into refunded_total
    from squishy_shop.order_refunds r join squishy_shop.order_lines l on l.id=r.order_line_id where l.order_id=sale_id;
  refunded_total := refunded_total + (select sum((value->>'amount')::integer) from jsonb_array_elements(p_data->'lines'));
  if refunded_total>coalesce(receipt.amount,0) or (refunded_total>0 and day<receipt.date) then
    raise exception using errcode='P0001',message='Önce tahsilatı kaydedin. İade toplamı tahsilatı aşamaz ve iade ödemesi tahsilattan önce olamaz.',detail='400';
  end if;
  for item in select value from jsonb_array_elements(p_data->'lines') loop
    product := (item->>'productId')::integer;
    item_qty := (item->>'quantity')::integer;
    units := item_qty;
    sellable := (item->>'restocked')::integer;
    refund := (item->>'amount')::integer;
    previous_amount := 0;

    -- Reverse the latest allocations first so each return stays tied to a real lot.
    for batch in
      select l.*, l.quantity-coalesce((select sum(r.quantity)::integer from squishy_shop.order_refunds r where r.order_line_id=l.id),0) as available
      from squishy_shop.order_lines l where l.order_id=sale_id and l.product_id=product order by l.id desc
    loop
      if batch.available=0 then continue; end if;
      taken := least(units,batch.available);
      restored := least(taken,sellable);
      allocated := round(refund::numeric*(item_qty-units+taken)/item_qty)::integer;
      insert into squishy_shop.order_refunds(order_line_id,date,quantity,restocked,amount,payer_id,actor_id)
      values(batch.id,day,taken,restored,allocated-previous_amount,receipt.member_id,p_actor);
      if restored>0 then
        update squishy_shop.lots set remaining=remaining+restored where id=batch.lot_id;
        update squishy_shop.order_lines set returned_quantity=returned_quantity+restored where id=batch.id;
        insert into squishy_shop.stock(product_id,product_name,date,kind,quantity,unit_cost,actor_id,reference)
        values(batch.product_id,batch.product_name,day,'returned',restored,batch.unit_cost,p_actor,sale.reference);
      end if;
      previous_amount := allocated;
      units := units-taken;
      sellable := sellable-restored;
      exit when units=0;
    end loop;
    if units<>0 then
      raise exception using errcode='P0001',message='İade adedi siparişte kalan adedi aşamaz.',detail='409';
    end if;
  end loop;

  update squishy_shop.orders set revision=revision+1,
    status=case when (select sum(l.quantity) from squishy_shop.order_lines l where l.order_id=sale_id)=(
      select sum(r.quantity) from squishy_shop.order_refunds r join squishy_shop.order_lines l on l.id=r.order_line_id where l.order_id=sale_id
    ) then 'returned' else status end where id=sale_id;
  insert into squishy_shop.audit(action,entity_id,actor_id,business_date) values(p_action,sale_id,p_actor,day);
  return jsonb_build_object('ok',true,'id',sale_id);
end $$;

alter function public.shop_partnership_write(integer,text,jsonb) rename to shop_partnership_before_links;
alter function public.shop_partnership_before_links(integer,text,jsonb) set schema squishy_shop;

create function public.shop_partnership_write(p_actor integer,p_action text,p_data jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  result jsonb;
  link jsonb;
begin
  perform pg_advisory_xact_lock(149313,1);
  result := squishy_shop.shop_partnership_before_links(p_actor,p_action,p_data);
  if p_action='partner-transfer' and p_data ? 'allocations' then
    if (select sum((value->>'amount')::integer) from jsonb_array_elements(p_data->'allocations'))>(p_data->>'amount')::integer then
      raise exception using errcode='P0001',message='Satışlara ayrılan tutar transferi aşamaz.',detail='400';
    end if;
    for link in select value from jsonb_array_elements(p_data->'allocations') loop
      if not exists (
        select 1 from squishy_shop.orders o join squishy_shop.cash c on c.kind='receipt' and c.entity_id=o.id
        where o.id=(link->>'orderId')::integer and o.status<>'cancelled' and c.date<=(p_data->>'date')::date
      ) then
        raise exception using errcode='P0001',message='Eşleştirilen satışın transfer tarihinde kayıtlı bir tahsilatı olmalı.',detail='409';
      end if;
      insert into squishy_shop.transfer_orders(transfer_id,order_id,amount)
      values((result->>'id')::integer,(link->>'orderId')::integer,(link->>'amount')::integer);
    end loop;
  end if;
  return result;
end $$;

create or replace function public.shop_order_delete(p_actor integer,p_action text,p_data jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
begin
  perform pg_advisory_xact_lock(149313,1);
  if exists(select 1 from squishy_shop.order_refunds r join squishy_shop.order_lines l on l.id=r.order_line_id where l.order_id=(p_data->>'id')::integer) then
    update squishy_shop.orders set status='returned' where id=(p_data->>'id')::integer;
  end if;
  return squishy_shop.shop_order_delete(p_actor,p_action,p_data);
end $$;

alter function public.shop_cash_write(integer,text,jsonb) rename to shop_cash_before_refunds;
alter function public.shop_cash_before_refunds(integer,text,jsonb) set schema squishy_shop;

create function public.shop_cash_write(p_actor integer,p_action text,p_data jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
begin
  perform pg_advisory_xact_lock(149313,1);
  if p_data->>'kind'='receipt' and exists(
    select 1 from squishy_shop.order_refunds r join squishy_shop.order_lines l on l.id=r.order_line_id
    where l.order_id=(p_data->>'id')::integer and r.amount>0
  ) then
    raise exception using errcode='P0001',message='Ödenen iadeye bağlı tahsilat korunur.',detail='409';
  end if;
  return squishy_shop.shop_cash_before_refunds(p_actor,p_action,p_data);
end $$;

alter function public.shop_read(text,jsonb) rename to shop_read_before_refunds;
alter function public.shop_read_before_refunds(text,jsonb) set schema squishy_shop;

create function public.shop_read(p_action text,p_data jsonb)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare
  state jsonb := squishy_shop.shop_read_before_refunds(p_action,p_data);
  sales jsonb;
  transfers jsonb;
  movements jsonb;
  refunds bigint;
begin
  if p_action<>'state' then return state; end if;
  select coalesce(jsonb_agg(value || jsonb_build_object('lines',coalesce((
    select jsonb_agg(item || jsonb_build_object('lineId',ids.id) order by number)
    from jsonb_array_elements(value->'lines') with ordinality as lines(item,number)
    join lateral (select l.id,row_number() over(order by l.id) as position
      from squishy_shop.order_lines l where l.order_id=(value->>'id')::integer) ids on ids.position=number
  ),'[]'::jsonb),'refunds',coalesce((
    select jsonb_agg(jsonb_build_object('lineId',l.id,'productId',l.product_id,
      'date',r.date,'quantity',r.quantity,'restocked',r.restocked,'amount',r.amount) order by r.id)
    from squishy_shop.order_refunds r join squishy_shop.order_lines l on l.id=r.order_line_id
    where l.order_id=(value->>'id')::integer
  ),'[]'::jsonb)) order by position),'[]'::jsonb)
  into sales from jsonb_array_elements(state->'orders') with ordinality as items(value,position);

  select coalesce(jsonb_agg(value || coalesce((
    select jsonb_build_object('allocations',jsonb_agg(jsonb_build_object('orderId',a.order_id,'amount',a.amount) order by a.order_id))
    from squishy_shop.transfer_orders a where a.transfer_id=(value->>'id')::integer having count(*)>0
  ),'{}'::jsonb) order by position),'[]'::jsonb)
  into transfers from jsonb_array_elements(state->'partnerTransfers') with ordinality as items(value,position);

  select coalesce(sum(r.amount),0),coalesce(jsonb_agg(jsonb_build_object(
    'kind','refund','id',l.order_id,'date',r.date,'amount',-r.amount,'memberId',r.payer_id,
    'actorId',r.actor_id,'description','İade · '||l.product_name||' · #'||l.order_id
  ) order by r.date desc,r.id desc),'[]'::jsonb)
  into refunds,movements from squishy_shop.order_refunds r join squishy_shop.order_lines l on l.id=r.order_line_id where r.amount>0;

  return state || jsonb_build_object('orders',sales,'partnerTransfers',transfers,'cash',state->'cash'||movements,
    'settings',state->'settings'||jsonb_build_object('minimumSaleProfit',(select minimum_sale_profit from squishy_shop.settings where singleton)),
    'summary',state->'summary'||jsonb_build_object('cashBalance',(state->'summary'->>'cashBalance')::bigint-refunds));
end $$;

revoke execute on function public.shop_write(integer,text,jsonb),public.shop_partnership_write(integer,text,jsonb),
  public.shop_cash_write(integer,text,jsonb),public.shop_read(text,jsonb) from public,anon,authenticated;
grant execute on function public.shop_write(integer,text,jsonb),public.shop_partnership_write(integer,text,jsonb),
  public.shop_cash_write(integer,text,jsonb),public.shop_read(text,jsonb) to service_role;

notify pgrst,'reload schema';
commit;
