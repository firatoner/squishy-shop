begin;

alter table squishy_shop.orders add column personal_seller_id integer references squishy_shop.members;

-- Keep the existing inventory, cash, audit and refund paths transactional.
alter function public.shop_write(integer,text,jsonb) rename to shop_write_before_personal_sales;
alter function public.shop_write_before_personal_sales(integer,text,jsonb) set schema squishy_shop;

create function public.shop_write(p_actor integer,p_action text,p_data jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  result jsonb;
  sale_id integer;
  seller_id integer;
  first_id integer;
begin
  if p_action not in ('order-personal','order-edit') then
    return squishy_shop.shop_write_before_personal_sales(p_actor,p_action,p_data);
  end if;

  result := squishy_shop.shop_write_before_personal_sales(
    p_actor,case when p_action='order-personal' then 'order' else p_action end,p_data
  );
  sale_id := (result->>'id')::integer;

  if p_action='order-personal' then
    seller_id := p_actor;
    update squishy_shop.orders set personal_seller_id=seller_id where id=sale_id;
  else
    select personal_seller_id into seller_id from squishy_shop.orders where id=sale_id;
  end if;

  if seller_id is not null then
    select min(id) into first_id from squishy_shop.members;
    update squishy_shop.order_lines set first_partner_share=case when seller_id=first_id then 100 else 0 end
    where order_id=sale_id;
  end if;
  return result;
end $$;

alter function public.shop_read(text,jsonb) rename to shop_read_before_personal_sales;
alter function public.shop_read_before_personal_sales(text,jsonb) set schema squishy_shop;

create function public.shop_read(p_action text,p_data jsonb)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare
  state jsonb := squishy_shop.shop_read_before_personal_sales(p_action,p_data);
  sales jsonb;
begin
  if p_action<>'state' then return state; end if;
  select coalesce(jsonb_agg(
    case when o.personal_seller_id is null then item.value
      else item.value || jsonb_build_object('personalSellerId',o.personal_seller_id) end
    order by item.position),'[]'::jsonb)
    into sales
    from jsonb_array_elements(state->'orders') with ordinality as item(value,position)
    left join squishy_shop.orders o on o.id=(item.value->>'id')::integer;
  return state || jsonb_build_object('orders',sales);
end $$;

revoke execute on function public.shop_write(integer,text,jsonb),public.shop_read(text,jsonb)
  from public,anon,authenticated;
grant execute on function public.shop_write(integer,text,jsonb),public.shop_read(text,jsonb)
  to service_role;
notify pgrst,'reload schema';
commit;

