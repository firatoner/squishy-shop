begin;

alter table squishy_shop.lots add column owner_id integer references squishy_shop.members;
alter table squishy_shop.orders add column sold_by_id integer references squishy_shop.members;

alter function public.shop_write(integer,text,jsonb) rename to shop_write_before_seller_rules;
alter function public.shop_write_before_seller_rules(integer,text,jsonb) set schema squishy_shop;

create function public.shop_write(p_actor integer,p_action text,p_data jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  result jsonb;
  sale_id integer := (p_data->>'id')::integer;
  selling_member integer;
  first_member integer;
  existing_shares jsonb := '{}'::jsonb;
begin
  if p_action not in ('order-by-seller','order-edit','purchase-by-owner','purchase-edit-by-owner') then
    return squishy_shop.shop_write_before_seller_rules(p_actor,p_action,p_data);
  end if;
  perform pg_advisory_xact_lock(149313,1);

  if p_action in ('purchase-by-owner','purchase-edit-by-owner') then
    if exists (select 1 from jsonb_array_elements(p_data->'lines') x
      where x->>'ownerId' is not null and not exists (
        select 1 from squishy_shop.members m where m.id=(x->>'ownerId')::integer
      )) then
      raise exception using errcode='P0001',message='Stok sahibi bulunamadı.',detail='400';
    end if;
    if exists (select 1 from jsonb_array_elements(p_data->'lines') x
      group by (x->>'productId')::integer having count(*)>1 and bool_or(x->>'lotId' is null)) then
      raise exception using errcode='P0001',message='Her ürünü alıma bir kez ekleyin.',detail='400';
    end if;
    if p_action='purchase-edit-by-owner' then
      result := public.shop_stock_write(p_actor,'purchase-edit',p_data);
    else
      result := squishy_shop.shop_write_before_seller_rules(p_actor,'purchase',p_data);
    end if;
    update squishy_shop.lots l set owner_id=(x->>'ownerId')::integer
    from jsonb_array_elements(p_data->'lines') x
    where l.purchase_id=(result->>'id')::integer and l.product_id=(x->>'productId')::integer
      and (x->>'lotId' is null or l.id=(x->>'lotId')::integer) and x ? 'ownerId';
    return result;
  end if;

  if p_action='order-by-seller' then
    selling_member := (p_data->>'sellerId')::integer;
    if not exists(select 1 from squishy_shop.members where id=selling_member) then
      raise exception using errcode='P0001',message='Satışı yapan kişiyi seçin.',detail='400';
    end if;
    result := squishy_shop.shop_write_before_seller_rules(p_actor,'order',p_data);
    sale_id := (result->>'id')::integer;
    update squishy_shop.orders set sold_by_id=selling_member where id=sale_id;
  else
    select sold_by_id into selling_member from squishy_shop.orders where id=sale_id;
    if selling_member is not null then
      select coalesce(jsonb_object_agg(s.lot_id,s.first_partner_share),'{}'::jsonb)
        into existing_shares
      from (select distinct on (lot_id) lot_id,first_partner_share
        from squishy_shop.order_lines where order_id=sale_id order by lot_id,id) s;
    end if;
    result := squishy_shop.shop_write_before_seller_rules(p_actor,'order-edit',p_data);
  end if;

  if selling_member is not null then
    select min(id) into first_member from squishy_shop.members;
    update squishy_shop.order_lines o set first_partner_share=case
      when existing_shares ? l.id::text then (existing_shares->>l.id::text)::smallint
      when l.owner_id is null then o.first_partner_share
      when l.owner_id<>selling_member then 50
      when l.owner_id=first_member then 100
      else 0 end
    from squishy_shop.lots l where o.order_id=sale_id and o.lot_id=l.id;
  end if;
  return result;
end $$;

alter function public.shop_read(text,jsonb) rename to shop_read_before_seller_rules;
alter function public.shop_read_before_seller_rules(text,jsonb) set schema squishy_shop;

create function public.shop_read(p_action text,p_data jsonb)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare
  state jsonb := squishy_shop.shop_read_before_seller_rules(p_action,p_data);
  sales jsonb;
  purchases jsonb;
begin
  if p_action<>'state' then return state; end if;
  select coalesce(jsonb_agg(case when o.sold_by_id is null then item.value
    else item.value || jsonb_build_object('sellerId',o.sold_by_id) end order by item.position),'[]'::jsonb)
    into sales from jsonb_array_elements(state->'orders') with ordinality as item(value,position)
    left join squishy_shop.orders o on o.id=(item.value->>'id')::integer;
  select coalesce(jsonb_agg(p.value || jsonb_build_object('lines',coalesce((
      select jsonb_agg(l.value || jsonb_build_object('ownerId',stock.owner_id) order by l.position)
      from jsonb_array_elements(p.value->'lines') with ordinality as l(value,position)
      left join squishy_shop.lots stock on stock.id=(l.value->>'lotId')::integer
    ),'[]'::jsonb)) order by p.position),'[]'::jsonb)
    into purchases from jsonb_array_elements(state->'purchases') with ordinality as p(value,position);
  return state || jsonb_build_object('orders',sales,'purchases',purchases);
end $$;

revoke execute on function public.shop_write(integer,text,jsonb),public.shop_read(text,jsonb)
  from public,anon,authenticated;
grant execute on function public.shop_write(integer,text,jsonb),public.shop_read(text,jsonb)
  to service_role;
notify pgrst,'reload schema';
commit;
