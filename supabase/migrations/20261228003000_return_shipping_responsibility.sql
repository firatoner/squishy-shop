begin;

-- Additional carrier costs caused by a return/cancellation, not the original
-- sale's shipping/platform deduction. No legacy data is rewritten.
create table squishy_shop.return_shipping_costs (
  id integer generated always as identity primary key,
  order_id integer not null references squishy_shop.orders(id) on delete restrict,
  date date not null,
  amount integer not null check(amount between 1 and 100000000),
  payer_id integer not null references squishy_shop.members(id),
  first_partner_share smallint not null check(first_partner_share between 0 and 100),
  actor_id integer not null references squishy_shop.members(id)
);
create index on squishy_shop.return_shipping_costs(order_id);
alter table squishy_shop.return_shipping_costs enable row level security;
revoke all on squishy_shop.return_shipping_costs from public,anon,authenticated;
grant select,insert on squishy_shop.return_shipping_costs to service_role;
grant usage on sequence squishy_shop.return_shipping_costs_id_seq to service_role;

alter function public.shop_write(integer,text,jsonb) rename to shop_write_before_return_shipping;
alter function public.shop_write_before_return_shipping(integer,text,jsonb) set schema squishy_shop;
create function public.shop_write(p_actor integer,p_action text,p_data jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  order_key integer := (p_data->>'id')::integer;
  fee integer := coalesce((p_data->>'returnShippingAmount')::integer,0);
  payer integer := (p_data->>'returnShippingPayerId')::integer;
  day date := (p_data->>'date')::date;
  share smallint := (p_data->>'returnShippingShare')::smallint;
  sale squishy_shop.orders%rowtype;
  seller integer;
  result jsonb;
begin
  perform pg_advisory_xact_lock(149313,1);
  if fee=0 and p_action<>'order-return-shipping' then
    return squishy_shop.shop_write_before_return_shipping(p_actor,p_action,p_data);
  end if;
  if fee<1 or fee>100000000 or p_action not in ('order-status','order-refund','order-return-shipping')
    or (p_action='order-status' and coalesce(p_data->>'status','') not in ('cancelled','returned')) then
    raise exception using errcode='P0001',message='Ek iade/iptal kargo bedelini geçerli bir iade veya iptal işleminde girin.',detail='400';
  end if;
  if payer is null or day is null or not exists(select 1 from squishy_shop.members where id=payer)
    or not exists(select 1 from squishy_shop.members where id=p_actor) then
    raise exception using errcode='P0001',message='Tarihi ve kargoyu gerçekten ödeyen ortağı seçin.',detail='400';
  end if;
  select * into sale from squishy_shop.orders where id=order_key for update;
  if not found then
    raise exception using errcode='P0001',message='Satış bulunamadı.',detail='404';
  end if;
  if day<sale.date then
    raise exception using errcode='P0001',message='Ek kargo tarihi satıştan önce olamaz.',detail='400';
  end if;
  if exists(select 1 from squishy_shop.transfer_orders t where t.order_id=order_key) then
    raise exception using errcode='P0001',message='Satışa bağlanmış ortak ödemesi var. Önce eşleştirmeyi kaldırın.',detail='409';
  end if;
  if share is null then
    seller := coalesce(sale.sold_by_id,sale.personal_seller_id);
    if seller is null then
      raise exception using errcode='P0001',message='Eski satışın satıcısı bilinmiyor. Kargo zararının kime ait olduğunu açıkça seçin.',detail='400';
    end if;
    share := case when seller=(select min(id) from squishy_shop.members) then 100 else 0 end;
  end if;
  if share<0 or share>100 then
    raise exception using errcode='P0001',message='Geçerli bir kargo zarar payı seçin.',detail='400';
  end if;
  if p_action='order-return-shipping' then
    if sale.revision is distinct from (p_data->>'revision')::integer then
      raise exception using errcode='P0001',message='Satış değişti. Sayfayı yenileyin.',detail='409';
    end if;
    if sale.status not in ('cancelled','returned') and not exists(
      select 1 from squishy_shop.order_refunds r join squishy_shop.order_lines l on l.id=r.order_line_id
      where l.order_id=order_key
    ) then
      raise exception using errcode='P0001',message='Bu satışta henüz iade veya iptal kaydı yok.',detail='409';
    end if;
    update squishy_shop.orders set revision=revision+1 where id=order_key;
    result := jsonb_build_object('ok',true,'id',order_key);
  else
    -- If the status/refund or additional cost fails, the entire transaction rolls back.
    result := squishy_shop.shop_write_before_return_shipping(p_actor,p_action,p_data);
  end if;
  insert into squishy_shop.return_shipping_costs(order_id,date,amount,payer_id,first_partner_share,actor_id)
    values(order_key,day,fee,payer,share,p_actor);
  insert into squishy_shop.audit(action,entity_id,actor_id,business_date)
    values('order-return-shipping',order_key,p_actor,day);
  return result;
end $$;
revoke all on function squishy_shop.shop_write_before_return_shipping(integer,text,jsonb),public.shop_write(integer,text,jsonb) from public,anon,authenticated;
grant execute on function squishy_shop.shop_write_before_return_shipping(integer,text,jsonb),public.shop_write(integer,text,jsonb) to service_role;

-- A sale with additional return freight is a financial record; never delete it.
alter function public.shop_order_delete(integer,text,jsonb) rename to shop_order_delete_before_return_shipping;
alter function public.shop_order_delete_before_return_shipping(integer,text,jsonb) set schema squishy_shop;
create function public.shop_order_delete(p_actor integer,p_action text,p_data jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
begin
  perform pg_advisory_xact_lock(149313,1);
  if exists(select 1 from squishy_shop.return_shipping_costs where order_id=(p_data->>'id')::integer) then
    raise exception using errcode='P0001',message='İade/iptal kargo masrafı olan finansal satış silinemez.',detail='409';
  end if;
  return squishy_shop.shop_order_delete_before_return_shipping(p_actor,p_action,p_data);
end $$;
revoke all on function squishy_shop.shop_order_delete_before_return_shipping(integer,text,jsonb),public.shop_order_delete(integer,text,jsonb) from public,anon,authenticated;
grant execute on function squishy_shop.shop_order_delete_before_return_shipping(integer,text,jsonb),public.shop_order_delete(integer,text,jsonb) to service_role;

-- Keep costs separate in sale details, actual cash movements and summary. The
-- partner ledger reads the event and cash entry independently (cash is a report,
-- responsibility is the settlement), so money is not counted twice.
alter function public.shop_read(text,jsonb) rename to shop_read_before_return_shipping;
alter function public.shop_read_before_return_shipping(text,jsonb) set schema squishy_shop;
create function public.shop_read(p_action text,p_data jsonb)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare
  state jsonb := squishy_shop.shop_read_before_return_shipping(p_action,p_data);
  orders jsonb;
  movements jsonb;
  return_total bigint;
  month_total bigint;
begin
  if p_action<>'state' then return state; end if;
  select coalesce(jsonb_agg(item.value || jsonb_build_object(
    'returnShippingCosts',coalesce(fees.costs,'[]'::jsonb),
    'profit',(item.value->>'profit')::bigint-coalesce(fees.total,0)
  ) order by item.position),'[]'::jsonb)
  into orders from jsonb_array_elements(state->'orders') with ordinality item(value,position)
  left join lateral (
    select sum(c.amount)::bigint total,jsonb_agg(jsonb_build_object('id',c.id,'date',c.date,
      'amount',c.amount,'payerId',c.payer_id,'firstPartnerShare',c.first_partner_share) order by c.date,c.id) costs
    from squishy_shop.return_shipping_costs c where c.order_id=(item.value->>'id')::integer
  ) fees on true;

  select coalesce(sum(c.amount::bigint),0),
    coalesce(sum(c.amount::bigint) filter(where to_char(c.date,'YYYY-MM')=state->'summary'->>'month'),0),
    coalesce(jsonb_agg(jsonb_build_object('kind','sale-cost','id',c.order_id,'date',c.date,
      'amount',-c.amount,'memberId',c.payer_id,'actorId',c.actor_id,
      'description','Ek iade/iptal kargosu · #'||c.order_id||' · masraf #'||c.id) order by c.date desc,c.id desc),'[]'::jsonb)
  into return_total,month_total,movements from squishy_shop.return_shipping_costs c;

  return state || jsonb_build_object('orders',orders,'cash',state->'cash'||movements,
    'summary',state->'summary'||jsonb_build_object(
      'cashBalance',(state->'summary'->>'cashBalance')::bigint-return_total,
      'profit',(state->'summary'->>'profit')::bigint-month_total));
end $$;
revoke all on function squishy_shop.shop_read_before_return_shipping(text,jsonb),public.shop_read(text,jsonb) from public,anon,authenticated;
grant execute on function squishy_shop.shop_read_before_return_shipping(text,jsonb),public.shop_read(text,jsonb) to service_role;

notify pgrst,'reload schema';
commit;
