begin;

-- The historical ledger is left unchanged. All safeguards are prospective
-- checks around the already authorized application writers and their lock.
create function squishy_shop.assert_actual_day(p_day date)
returns void language plpgsql stable security invoker set search_path='' as $$
begin
  if p_day is null or p_day>(now() at time zone 'Europe/Istanbul')::date then
    raise exception using errcode='P0001',message='Gerçekleşen işlem için bugünden ileri bir tarih kullanılamaz.',detail='400';
  end if;
end $$;
revoke all on function squishy_shop.assert_actual_day(date) from public,anon,authenticated;
grant execute on function squishy_shop.assert_actual_day(date) to service_role;

-- Older packed sales can predate the priced packaging feature. Prefer the
-- recorded pack event (when available) rather than inferring its actual date
-- from an order entry or a different movement.
create function squishy_shop.known_packed_day(p_order integer)
returns date language sql stable security invoker set search_path='' as $$
  select greatest(
    (select p.packed_date from squishy_shop.order_packaging_plans p where p.order_id=p_order),
    (select max(a.business_date) from squishy_shop.audit a
      where a.entity_id=p_order and a.action='order-status' and a.status='packed')
  );
$$;
revoke all on function squishy_shop.known_packed_day(integer) from public,anon,authenticated;
grant execute on function squishy_shop.known_packed_day(integer) to service_role;

alter function public.shop_write(integer,text,jsonb) rename to shop_write_before_lifecycle;
alter function public.shop_write_before_lifecycle(integer,text,jsonb) set schema squishy_shop;
create function public.shop_write(p_actor integer,p_action text,p_data jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  order_key integer := (p_data->>'id')::integer;
  day date := (p_data->>'date')::date;
  sale squishy_shop.orders%rowtype;
  packed_day date;
  receipt_day date;
  result jsonb;
  new_status text := p_data->>'status';
begin
  perform pg_advisory_xact_lock(149313,1);
  if p_action in ('order','order-personal','order-by-seller','order-by-seller-owner-profit','order-edit',
      'order-status','receipt','order-refund','order-return-shipping','purchase','purchase-by-owner','purchase-edit','purchase-edit-by-owner','expense') then
    perform squishy_shop.assert_actual_day(day);
  end if;
  if p_action in ('purchase','purchase-by-owner') and p_data->'payment' is not null and p_data->'payment'<>'null'::jsonb then
    -- Advance payment before delivery is legitimate; only future actual payment is prohibited.
    perform squishy_shop.assert_actual_day((p_data->'payment'->>'date')::date);
  end if;
  if p_action not in ('order-status','receipt','order-refund','order-return-shipping','order-edit') then
    return squishy_shop.shop_write_before_lifecycle(p_actor,p_action,p_data);
  end if;
  select * into sale from squishy_shop.orders where id=order_key for update;
  if not found then raise exception using errcode='P0001',message='Sipariş bulunamadı.',detail='404'; end if;
  if p_action in ('order-status','receipt') and p_data ? 'revision' and sale.revision is distinct from (p_data->>'revision')::integer then
    raise exception using errcode='P0001',message='Sipariş değişti. Sayfayı yenileyip güncel kaydı açın.',detail='409';
  end if;
  packed_day := squishy_shop.known_packed_day(order_key);
  select c.date into receipt_day from squishy_shop.cash c where c.kind='receipt' and c.entity_id=order_key;
  if p_action='order-edit' then
    -- Do not reinterpret an existing legacy chronology unless the actual date changes.
    if day is distinct from sale.date and (day>packed_day or day>receipt_day or exists(
      select 1 from squishy_shop.order_refunds r join squishy_shop.order_lines l on l.id=r.order_line_id
      where l.order_id=order_key and r.date<day
    ) or exists(select 1 from squishy_shop.return_shipping_costs r where r.order_id=order_key and r.date<day)) then
      raise exception using errcode='P0001',message='Satış tarihi paketleme, tahsilat veya iade tarihinden sonra olamaz.',detail='409';
    end if;
  elsif p_action='receipt' then
    if sale.status<>'packed' then
      raise exception using errcode='P0001',message='Tahsilattan önce siparişi paketleyin; kapanan satışa tahsilat girilemez.',detail='409';
    end if;
    if (p_data->>'amount')::integer is null or (p_data->>'amount')::integer<=0 then
      raise exception using errcode='P0001',message='Tahsilat tutarı sıfırdan büyük olmalı.',detail='400';
    end if;
    if day<sale.date or day<packed_day then
      raise exception using errcode='P0001',message='Tahsilat tarihi satış veya paketleme tarihinden önce olamaz.',detail='400';
    end if;
  elsif p_action='order-status' then
    if new_status in ('cancelled','returned') and receipt_day is not null then
      raise exception using errcode='P0001',message='Tahsil edilmiş satışı olağan iptal/iade ile kapatmayın. İade kaydet bölümünden gerçek geri ödemeyi ve adedi girin.',detail='409';
    end if;
    if day<sale.date or (new_status in ('cancelled','returned') and day<packed_day) then
      raise exception using errcode='P0001',message='İşlem tarihi satış veya paketleme tarihinden önce olamaz.',detail='400';
    end if;
    if new_status='packed' and receipt_day is not null and day>receipt_day then
      raise exception using errcode='P0001',message='Paketleme tarihi mevcut tahsilat tarihinden sonra olamaz.',detail='400';
    end if;
  elsif p_action='order-refund' then
    if day<sale.date or day<packed_day or day<receipt_day then
      raise exception using errcode='P0001',message='İade tarihi satış, paketleme veya tahsilat tarihinden önce olamaz.',detail='400';
    end if;
  elsif p_action='order-return-shipping' and (day<sale.date or day<packed_day) then
    raise exception using errcode='P0001',message='Ek kargo tarihi satış veya paketleme tarihinden önce olamaz.',detail='400';
  end if;

  result := squishy_shop.shop_write_before_lifecycle(p_actor,p_action,p_data);
  -- Earlier implementations sometimes increment revision (tracked packing,
  -- refund etc.). Bump only when the successful status/receipt did not.
  if p_action in ('order-status','receipt') then
    update squishy_shop.orders set revision=revision+1 where id=order_key and revision=sale.revision;
  end if;
  return result;
end $$;
revoke all on function squishy_shop.shop_write_before_lifecycle(integer,text,jsonb), public.shop_write(integer,text,jsonb) from public,anon,authenticated;
grant execute on function squishy_shop.shop_write_before_lifecycle(integer,text,jsonb), public.shop_write(integer,text,jsonb) to service_role;

alter function public.shop_stock_write(integer,text,jsonb) rename to shop_stock_before_lifecycle;
alter function public.shop_stock_before_lifecycle(integer,text,jsonb) set schema squishy_shop;
create function public.shop_stock_write(p_actor integer,p_action text,p_data jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  purchase_key integer := (p_data->>'id')::integer;
  purchase_row squishy_shop.purchases%rowtype;
  historical boolean;
begin
  perform pg_advisory_xact_lock(149313,1);
  if p_action<>'purchase-edit' then
    return squishy_shop.shop_stock_before_lifecycle(p_actor,p_action,p_data);
  end if;
  perform squishy_shop.assert_actual_day((p_data->>'date')::date);
  select * into purchase_row from squishy_shop.purchases where id=purchase_key for update;
  if not found then raise exception using errcode='P0001',message='Stok alımı bulunamadı.',detail='404'; end if;
  -- Never silently rewrite an existing paid cash amount while its payer
  -- contributions are frozen. Unused purchases may be corrected by the
  -- explicit payment correction workflow before amending acquisition cost.
  if (p_data->>'total')::integer is distinct from purchase_row.total and exists(
      select 1 from squishy_shop.cash c where c.kind='purchase' and c.entity_id=purchase_key
  ) then
    raise exception using errcode='P0001',message='Ödenmiş alımın toplamı ödeme kaydından bağımsız değiştirilemez. Önce ödeme düzeltme işlemini kullanın.',detail='409';
  end if;
  select exists(
    select 1 from squishy_shop.lots l where l.purchase_id=purchase_key and (
      l.quantity<>l.remaining or exists(select 1 from squishy_shop.order_lines ol where ol.lot_id=l.id)
      or exists(select 1 from squishy_shop.stock_loss_lines sl where sl.lot_id=l.id))
  ) into historical;
  if historical and (
    (p_data->>'date')::date is distinct from purchase_row.date
    or (p_data->>'total')::integer is distinct from purchase_row.total
    or (p_data ? 'openingPayerId' and p_data->>'openingPayerId' is not null and (p_data->>'openingPayerId')::integer is distinct from purchase_row.opening_payer_id)
    or exists(select 1 from squishy_shop.lots l where l.purchase_id=purchase_key and not exists(
        select 1 from jsonb_array_elements(p_data->'lines') item
        where (item->>'lotId')::integer=l.id and (item->>'productId')::integer=l.product_id
        and (item->>'quantity')::integer=l.quantity and (item->>'unitCost')::integer=l.unit_cost))
    or exists(select 1 from jsonb_array_elements(p_data->'lines') item where not exists(
        select 1 from squishy_shop.lots l where l.purchase_id=purchase_key and l.id=(item->>'lotId')::integer))
  ) then
    raise exception using errcode='P0001',message='Kullanılmış stok alımının tarihi, adedi, maliyeti veya ürünleri geçmiş kayıtları korumak için değiştirilemez. Yeni stok/düzeltme kaydı kullanın.',detail='409';
  end if;
  return squishy_shop.shop_stock_before_lifecycle(p_actor,p_action,p_data);
end $$;
revoke all on function squishy_shop.shop_stock_before_lifecycle(integer,text,jsonb),public.shop_stock_write(integer,text,jsonb) from public,anon,authenticated;
grant execute on function squishy_shop.shop_stock_before_lifecycle(integer,text,jsonb),public.shop_stock_write(integer,text,jsonb) to service_role;

alter function public.shop_inventory_write(integer,text,jsonb) rename to shop_inventory_before_lifecycle;
alter function public.shop_inventory_before_lifecycle(integer,text,jsonb) set schema squishy_shop;
create function public.shop_inventory_write(p_actor integer,p_action text,p_data jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare purchase_key integer := (p_data->>'id')::integer; prior_revision integer; result jsonb;
begin
  perform pg_advisory_xact_lock(149313,1);
  if p_action in ('purchase-payment','purchase-payment-edit','stock-loss','stock-loss-delete','packaging-move','packaging-purchase') then
    perform squishy_shop.assert_actual_day((p_data->>'date')::date);
  end if;
  if p_action in ('purchase-payment','purchase-payment-edit') then
    select revision into prior_revision from squishy_shop.purchases where id=purchase_key for update;
    if not found then raise exception using errcode='P0001',message='Alım bulunamadı.',detail='404'; end if;
    if p_data ? 'revision' and prior_revision is distinct from (p_data->>'revision')::integer then
      raise exception using errcode='P0001',message='Alım değişti. Sayfayı yenileyin.',detail='409';
    end if;
  end if;
  result := squishy_shop.shop_inventory_before_lifecycle(p_actor,p_action,p_data);
  if p_action in ('purchase-payment','purchase-payment-edit') then
    update squishy_shop.purchases set revision=revision+1 where id=purchase_key and revision=prior_revision;
  end if;
  return result;
end $$;
revoke all on function squishy_shop.shop_inventory_before_lifecycle(integer,text,jsonb),public.shop_inventory_write(integer,text,jsonb) from public,anon,authenticated;
grant execute on function squishy_shop.shop_inventory_before_lifecycle(integer,text,jsonb),public.shop_inventory_write(integer,text,jsonb) to service_role;

alter function public.shop_cash_write(integer,text,jsonb) rename to shop_cash_before_lifecycle;
alter function public.shop_cash_before_lifecycle(integer,text,jsonb) set schema squishy_shop;
create function public.shop_cash_write(p_actor integer,p_action text,p_data jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare item_key integer := (p_data->>'id')::integer; movement_kind text := p_data->>'kind';
  day date := (p_data->>'date')::date; sale squishy_shop.orders%rowtype; prior_revision integer; result jsonb;
begin
  perform pg_advisory_xact_lock(149313,1);
  if p_action='cash-edit' then perform squishy_shop.assert_actual_day(day); end if;
  if p_action in ('cash-edit','cash-delete') and movement_kind='receipt' then
    select * into sale from squishy_shop.orders where id=item_key for update;
    if not found then raise exception using errcode='P0001',message='Sipariş bulunamadı.',detail='404'; end if;
    prior_revision := sale.revision;
    if p_data ? 'revision' and sale.revision is distinct from (p_data->>'revision')::integer then
      raise exception using errcode='P0001',message='Sipariş değişti. Sayfayı yenileyin.',detail='409';
    end if;
    if p_action='cash-edit' and (day<sale.date or day<squishy_shop.known_packed_day(item_key)) then
      raise exception using errcode='P0001',message='Tahsilat tarihi satış veya paketleme tarihinden önce olamaz.',detail='400';
    end if;
  elsif p_action in ('cash-edit','cash-delete') and movement_kind='purchase' then
    select revision into prior_revision from squishy_shop.purchases where id=item_key for update;
  end if;
  result := squishy_shop.shop_cash_before_lifecycle(p_actor,p_action,p_data);
  if p_action in ('cash-edit','cash-delete') and movement_kind='receipt' then
    update squishy_shop.orders set revision=revision+1 where id=item_key and revision=prior_revision;
  elsif p_action in ('cash-edit','cash-delete') and movement_kind='purchase' then
    update squishy_shop.purchases set revision=revision+1 where id=item_key and revision=prior_revision;
  end if;
  return result;
end $$;
revoke all on function squishy_shop.shop_cash_before_lifecycle(integer,text,jsonb),public.shop_cash_write(integer,text,jsonb) from public,anon,authenticated;
grant execute on function squishy_shop.shop_cash_before_lifecycle(integer,text,jsonb),public.shop_cash_write(integer,text,jsonb) to service_role;

alter function public.shop_partnership_write(integer,text,jsonb) rename to shop_partnership_before_lifecycle;
alter function public.shop_partnership_before_lifecycle(integer,text,jsonb) set schema squishy_shop;
create function public.shop_partnership_write(p_actor integer,p_action text,p_data jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
begin
  perform pg_advisory_xact_lock(149313,1);
  if p_action='partner-transfer' then perform squishy_shop.assert_actual_day((p_data->>'date')::date); end if;
  return squishy_shop.shop_partnership_before_lifecycle(p_actor,p_action,p_data);
end $$;
revoke all on function squishy_shop.shop_partnership_before_lifecycle(integer,text,jsonb),public.shop_partnership_write(integer,text,jsonb) from public,anon,authenticated;
grant execute on function squishy_shop.shop_partnership_before_lifecycle(integer,text,jsonb),public.shop_partnership_write(integer,text,jsonb) to service_role;

notify pgrst,'reload schema';
commit;
