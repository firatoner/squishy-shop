begin;

-- New purchases are inventory assets. Existing quantity-only movements and
-- historical sales/expenses remain untouched; no historical cost is invented.
create table squishy_shop.packaging_purchase_lots (
  id integer generated always as identity primary key,
  material_id integer not null references squishy_shop.packaging_materials,
  date date not null,
  quantity integer not null check(quantity between 1 and 100000),
  remaining integer not null check(remaining between 0 and quantity),
  total_cost integer not null check(total_cost between 1 and 100000000),
  remaining_cost integer not null check(remaining_cost between 0 and total_cost),
  payer_id integer not null references squishy_shop.members,
  actor_id integer not null references squishy_shop.members,
  note text not null default '',
  check(remaining>0 or remaining_cost=0)
);
create index on squishy_shop.packaging_purchase_lots(material_id,date,id) where remaining>0;

-- Separate marker distinguishes no selected materials (valid explicit plan)
-- from legacy sales with no plan. Dates and costs freeze when actually packed.
create table squishy_shop.order_packaging_plans (
  order_id integer primary key references squishy_shop.orders on delete cascade,
  packed_date date
);
create table squishy_shop.order_packaging_selection (
  order_id integer not null references squishy_shop.order_packaging_plans on delete cascade,
  material_id integer not null references squishy_shop.packaging_materials,
  quantity integer not null check(quantity between 1 and 100000),
  primary key(order_id,material_id)
);
create table squishy_shop.order_packaging_allocations (
  order_id integer not null references squishy_shop.order_packaging_plans on delete cascade,
  lot_id integer not null references squishy_shop.packaging_purchase_lots,
  quantity integer not null check(quantity>0),
  cost integer not null check(cost>=0),
  primary key(order_id,lot_id)
);

do $permissions$
declare name text;
begin
  foreach name in array array['packaging_purchase_lots','order_packaging_plans','order_packaging_selection','order_packaging_allocations'] loop
    execute format('alter table squishy_shop.%I enable row level security',name);
    execute format('revoke all on squishy_shop.%I from public,anon,authenticated',name);
    execute format('grant select,insert,update,delete on squishy_shop.%I to service_role',name);
  end loop;
end $permissions$;
revoke all on sequence squishy_shop.packaging_purchase_lots_id_seq from public,anon,authenticated;
grant usage on sequence squishy_shop.packaging_purchase_lots_id_seq to service_role;

create function squishy_shop.validate_packaging_selection(p_selection jsonb)
returns void language plpgsql stable security invoker set search_path='' as $$
begin
  if jsonb_typeof(p_selection) is distinct from 'array' or jsonb_array_length(p_selection)>100 then
    raise exception using errcode='P0001',message='Geçerli bir ambalaj seçimi girin.',detail='400';
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_selection) x
    where (x->>'quantity')::integer is null or (x->>'quantity')::integer not between 1 and 100000
    or not exists(select 1 from squishy_shop.packaging_materials m where m.id=(x->>'materialId')::integer)
  ) or (select count(*) from jsonb_array_elements(p_selection)) <>
    (select count(distinct (value->>'materialId')::integer) from jsonb_array_elements(p_selection)) then
    raise exception using errcode='P0001',message='Geçersiz veya tekrarlanan ambalaj malzemesi.',detail='400';
  end if;
end $$;

-- Exact proportional rounding from the remaining lot value. Restoring a
-- deleted packing returns its exact consumed cents even after later allocations.
create function squishy_shop.packaging_estimate(p_selection jsonb,p_day date)
returns bigint language plpgsql stable security invoker set search_path='' as $$
declare selection jsonb; lot record; needed integer; taken integer; total bigint:=0;
begin
  for selection in select value from jsonb_array_elements(p_selection) loop
    needed := (selection->>'quantity')::integer;
    for lot in select * from squishy_shop.packaging_purchase_lots
      where material_id=(selection->>'materialId')::integer and remaining>0 and date<=p_day order by date,id
    loop
      taken := least(needed,lot.remaining);
      total := total+round(lot.remaining_cost::numeric*taken/lot.remaining)::bigint;
      needed := needed-taken;
      exit when needed=0;
    end loop;
    if needed>0 then return null; end if;
  end loop;
  return total;
end $$;
revoke all on function squishy_shop.validate_packaging_selection(jsonb),squishy_shop.packaging_estimate(jsonb,date) from public,anon,authenticated;
grant execute on function squishy_shop.validate_packaging_selection(jsonb),squishy_shop.packaging_estimate(jsonb,date) to service_role;

alter function public.shop_inventory_write(integer,text,jsonb) rename to shop_inventory_before_packaging_cost;
alter function public.shop_inventory_before_packaging_cost(integer,text,jsonb) set schema squishy_shop;
create function public.shop_inventory_write(p_actor integer,p_action text,p_data jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  material_key integer := (p_data->>'materialId')::integer;
  requested integer := (p_data->>'quantity')::integer;
  total integer := (p_data->>'totalCost')::integer;
  payer integer := (p_data->>'payerId')::integer;
  day date := (p_data->>'date')::date;
  lot_key integer;
  material squishy_shop.packaging_materials%rowtype;
  unpriced bigint;
begin
  perform pg_advisory_xact_lock(149313,1);
  if p_action='packaging-move' and p_data->>'direction'='out' then
    -- Manual count correction may touch ONLY quantity-only legacy stock.
    select * into material from squishy_shop.packaging_materials where id=(p_data->>'id')::integer for update;
    if found then
      select material.quantity-coalesce(sum(l.remaining),0) into unpriced
      from squishy_shop.packaging_purchase_lots l where l.material_id=material.id;
      if requested>unpriced then
        raise exception using errcode='P0001',message='Fiyatlı ambalaj partisi elle eksiltilemez. Kayıtlı kullanım veya fiyatlı stok düzeltmesi gerekir.',detail='409';
      end if;
    end if;
  end if;
  if p_action<>'packaging-purchase' then
    return squishy_shop.shop_inventory_before_packaging_cost(p_actor,p_action,p_data);
  end if;
  if not exists(select 1 from squishy_shop.members where id=p_actor)
    or payer is null or not exists(select 1 from squishy_shop.members where id=payer)
    or day is null or requested is null or requested not between 1 and 100000
    or total is null or total not between 1 and 100000000 then
    raise exception using errcode='P0001',message='Ambalaj adedi, toplam alış bedeli, tarihi ve gerçek ödeyen kişiyi girin.',detail='400';
  end if;
  select * into material from squishy_shop.packaging_materials where id=material_key for update;
  if not found then raise exception using errcode='P0001',message='Ambalaj malzemesi bulunamadı.',detail='404'; end if;
  insert into squishy_shop.packaging_purchase_lots(material_id,date,quantity,remaining,total_cost,remaining_cost,payer_id,actor_id,note)
    values(material.id,day,requested,requested,total,total,payer,p_actor,coalesce(p_data->>'note','')) returning id into lot_key;
  update squishy_shop.packaging_materials set quantity=quantity+requested where id=material.id;
  insert into squishy_shop.packaging_movements(material_id,date,quantity,note,actor_id)
    values(material.id,day,requested,'Fiyatlı ambalaj alımı #'||lot_key,p_actor);
  insert into squishy_shop.audit(action,entity_id,actor_id,business_date) values(p_action,lot_key,p_actor,day);
  return jsonb_build_object('ok',true,'id',lot_key);
end $$;
revoke all on function squishy_shop.shop_inventory_before_packaging_cost(integer,text,jsonb),public.shop_inventory_write(integer,text,jsonb) from public,anon,authenticated;
grant execute on function squishy_shop.shop_inventory_before_packaging_cost(integer,text,jsonb),public.shop_inventory_write(integer,text,jsonb) to service_role;

alter function public.shop_write(integer,text,jsonb) rename to shop_write_before_packaging_cost;
alter function public.shop_write_before_packaging_cost(integer,text,jsonb) set schema squishy_shop;
create function public.shop_write(p_actor integer,p_action text,p_data jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  order_key integer := (p_data->>'id')::integer;
  day date := (p_data->>'date')::date;
  result jsonb;
  tracked boolean;
  packed_on date;
  sale squishy_shop.orders%rowtype;
  selections jsonb := p_data->'packagingSelection';
  entry record;
  lot record;
  material squishy_shop.packaging_materials%rowtype;
  needed integer;
  taken integer;
  allocated integer;
  total_allocated bigint := 0;
  saved_defaults jsonb;
  unpriced bigint;
begin
  perform pg_advisory_xact_lock(149313,1);
  select p.packed_date into packed_on from squishy_shop.order_packaging_plans p where p.order_id=order_key;
  tracked := found;
  if p_action='receipt' and tracked and packed_on is null then
    raise exception using errcode='P0001',message='Önce ambalaj tüketimini kaydetmek için siparişi paketleyin.',detail='409';
  end if;

  if p_action in ('order','order-personal','order-by-seller','order-by-seller-owner-profit','order-edit') then
    if selections is not null then perform squishy_shop.validate_packaging_selection(selections); end if;
    if p_action='order-edit' and (tracked or selections is not null) then
      select * into sale from squishy_shop.orders where id=order_key for update;
      if not found then raise exception using errcode='P0001',message='Satış bulunamadı.',detail='404'; end if;
      if packed_on is not null then
        if selections is not null then
          raise exception using errcode='P0001',message='Paketlenmiş satışın ambalaj seçimi değiştirilemez.',detail='409';
        end if;
        -- Other allowed edits cannot change an actual cost or create another payer entry.
        p_data := p_data || jsonb_build_object('packing',sale.packing,'packingPayerId',null);
      elsif sale.status<>'pending' or (not tracked and exists(
        select 1 from squishy_shop.cash where kind='receipt' and entity_id=order_key
      )) then
        raise exception using errcode='P0001',message='Yalnızca tahsil edilmemiş eski bekleyen satışa yeni ambalaj planı eklenebilir.',detail='409';
      end if;
    end if;
    if tracked or selections is not null then
      p_data := p_data || jsonb_build_object('packingPayerId',null);
    end if;
    result := squishy_shop.shop_write_before_packaging_cost(p_actor,p_action,p_data);
    if selections is not null then
      order_key := (result->>'id')::integer;
      insert into squishy_shop.order_packaging_plans(order_id) values(order_key) on conflict do nothing;
      delete from squishy_shop.order_packaging_selection where order_id=order_key;
      insert into squishy_shop.order_packaging_selection(order_id,material_id,quantity)
        select order_key,(value->>'materialId')::integer,(value->>'quantity')::integer from jsonb_array_elements(selections);
    end if;
    return result;
  end if;

  if p_action='order-status' and p_data->>'status'='packed' then
    if not tracked then
      -- Legacy status remains quantity-only. It cannot silently consume priced
      -- inventory. Pending legacy sale can instead receive an explicit plan.
      for material in select * from squishy_shop.packaging_materials where per_order>0 order by id for update loop
        select material.quantity-coalesce(sum(l.remaining),0) into unpriced
          from squishy_shop.packaging_purchase_lots l where l.material_id=material.id;
        if material.per_order>unpriced and exists(select 1 from squishy_shop.packaging_purchase_lots where material_id=material.id and remaining>0) then
          raise exception using errcode='P0001',message='Bu eski bekleyen satışta fiyatlı ambalaj kullanılacaksa önce satışa ambalaj planı ekleyin.',detail='409';
        end if;
      end loop;
      return squishy_shop.shop_write_before_packaging_cost(p_actor,p_action,p_data);
    end if;
    select * into sale from squishy_shop.orders where id=order_key for update;
    if not found or sale.status<>'pending' or packed_on is not null or day is null or day<sale.date then
      raise exception using errcode='P0001',message='Geçerli bir bekleyen satış ve paketleme tarihi seçin.',detail='409';
    end if;
    for entry in select s.material_id,s.quantity from squishy_shop.order_packaging_selection s where s.order_id=order_key order by s.material_id loop
      select * into material from squishy_shop.packaging_materials where id=entry.material_id for update;
      if material.quantity<entry.quantity or (select coalesce(sum(l.remaining),0) from squishy_shop.packaging_purchase_lots l
        where l.material_id=entry.material_id and l.date<=day)<entry.quantity then
        raise exception using errcode='P0001',message=format('%s için seçilen tarihte yeterli fiyatlı ambalaj stoğu yok. Alış kaydı veya ambalaj seçimini kontrol edin.',material.name),detail='409';
      end if;
    end loop;

    -- Older packing implementation deducts global per_order quantities. For a
    -- new explicit plan, atomically suppress only that legacy loop, preserving
    -- all other status/stock/permission logic. All writes use this advisory lock;
    -- intermediate configuration is never committed or externally visible.
    perform 1 from squishy_shop.packaging_materials order by id for update;
    select coalesce(jsonb_agg(jsonb_build_object('id',id,'perOrder',per_order)),'[]'::jsonb)
      into saved_defaults from squishy_shop.packaging_materials where per_order>0;
    update squishy_shop.packaging_materials set per_order=0 where per_order>0;
    result := squishy_shop.shop_write_before_packaging_cost(p_actor,p_action,p_data);
    update squishy_shop.packaging_materials m set per_order=(x->>'perOrder')::integer
      from jsonb_array_elements(saved_defaults) x where m.id=(x->>'id')::integer;

    for entry in select s.material_id,s.quantity from squishy_shop.order_packaging_selection s where s.order_id=order_key order by s.material_id loop
      needed := entry.quantity;
      for lot in select * from squishy_shop.packaging_purchase_lots where material_id=entry.material_id and date<=day and remaining>0 order by date,id for update loop
        taken := least(needed,lot.remaining);
        allocated := round(lot.remaining_cost::numeric*taken/lot.remaining)::integer;
        update squishy_shop.packaging_purchase_lots set remaining=remaining-taken,remaining_cost=remaining_cost-allocated where id=lot.id;
        insert into squishy_shop.order_packaging_allocations(order_id,lot_id,quantity,cost) values(order_key,lot.id,taken,allocated);
        total_allocated := total_allocated+allocated;
        needed := needed-taken;
        exit when needed=0;
      end loop;
      if needed>0 then raise exception using errcode='P0001',message='Ambalaj stoğu değişti; yeniden deneyin.',detail='409'; end if;
      update squishy_shop.packaging_materials set quantity=quantity-entry.quantity where id=entry.material_id;
      insert into squishy_shop.packaging_movements(material_id,date,quantity,order_id,note,actor_id)
        values(entry.material_id,day,-entry.quantity,order_key,'Sipariş paketlendi · fiyatlı FIFO',p_actor);
    end loop;
    if total_allocated>2147483647 then raise exception using errcode='P0001',message='Ambalaj maliyeti sınırı aşıldı.',detail='400'; end if;
    update squishy_shop.order_packaging_plans set packed_date=day where order_id=order_key;
    update squishy_shop.orders set packing=total_allocated::integer,packing_payer_id=null,revision=revision+1 where id=order_key;
    return result;
  end if;
  return squishy_shop.shop_write_before_packaging_cost(p_actor,p_action,p_data);
end $$;
revoke all on function squishy_shop.shop_write_before_packaging_cost(integer,text,jsonb),public.shop_write(integer,text,jsonb) from public,anon,authenticated;
grant execute on function squishy_shop.shop_write_before_packaging_cost(integer,text,jsonb),public.shop_write(integer,text,jsonb) to service_role;

-- Protect settlement and any attempted receipt repair until actual packaging
-- consumption is finalized for tracked sales. Legacy receipts are untouched.
alter function public.shop_cash_write(integer,text,jsonb) rename to shop_cash_before_packaging_cost;
alter function public.shop_cash_before_packaging_cost(integer,text,jsonb) set schema squishy_shop;
create function public.shop_cash_write(p_actor integer,p_action text,p_data jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
begin
  perform pg_advisory_xact_lock(149313,1);
  if p_action='cash-edit' and p_data->>'kind'='receipt' and exists(
    select 1 from squishy_shop.order_packaging_plans where order_id=(p_data->>'id')::integer and packed_date is null
  ) then raise exception using errcode='P0001',message='Önce siparişi paketleyin.',detail='409'; end if;
  return squishy_shop.shop_cash_before_packaging_cost(p_actor,p_action,p_data);
end $$;
revoke all on function squishy_shop.shop_cash_before_packaging_cost(integer,text,jsonb),public.shop_cash_write(integer,text,jsonb) from public,anon,authenticated;
grant execute on function squishy_shop.shop_cash_before_packaging_cost(integer,text,jsonb),public.shop_cash_write(integer,text,jsonb) to service_role;

alter function public.shop_partnership_write(integer,text,jsonb) rename to shop_partnership_before_packaging_cost;
alter function public.shop_partnership_before_packaging_cost(integer,text,jsonb) set schema squishy_shop;
create function public.shop_partnership_write(p_actor integer,p_action text,p_data jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
begin
  perform pg_advisory_xact_lock(149313,1);
  if p_action in ('partner-transfer','partner-transfer-allocate') and exists(
    select 1 from jsonb_array_elements(coalesce(p_data->'allocations','[]'::jsonb)) x
    join squishy_shop.order_packaging_plans p on p.order_id=(x->>'orderId')::integer where p.packed_date is null
  ) then raise exception using errcode='P0001',message='Ambalaj kullanımı tamamlanmadan satışa ödeme eşleştirilemez.',detail='409'; end if;
  return squishy_shop.shop_partnership_before_packaging_cost(p_actor,p_action,p_data);
end $$;
revoke all on function squishy_shop.shop_partnership_before_packaging_cost(integer,text,jsonb),public.shop_partnership_write(integer,text,jsonb) from public,anon,authenticated;
grant execute on function squishy_shop.shop_partnership_before_packaging_cost(integer,text,jsonb),public.shop_partnership_write(integer,text,jsonb) to service_role;

-- Existing delete logic already restores material counts based on movement
-- rows. Return only the precise priced allocation here; underlying guarded
-- delete removes the order/plan rows or rolls back everything if prohibited.
alter function public.shop_order_delete(integer,text,jsonb) rename to shop_order_delete_before_packaging_cost;
alter function public.shop_order_delete_before_packaging_cost(integer,text,jsonb) set schema squishy_shop;
create function public.shop_order_delete(p_actor integer,p_action text,p_data jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
begin
  perform pg_advisory_xact_lock(149313,1);
  update squishy_shop.packaging_purchase_lots l set remaining=l.remaining+a.quantity,remaining_cost=l.remaining_cost+a.cost
    from squishy_shop.order_packaging_allocations a where a.order_id=(p_data->>'id')::integer and l.id=a.lot_id;
  return squishy_shop.shop_order_delete_before_packaging_cost(p_actor,p_action,p_data);
end $$;
revoke all on function squishy_shop.shop_order_delete_before_packaging_cost(integer,text,jsonb),public.shop_order_delete(integer,text,jsonb) from public,anon,authenticated;
grant execute on function squishy_shop.shop_order_delete_before_packaging_cost(integer,text,jsonb),public.shop_order_delete(integer,text,jsonb) to service_role;

alter function public.shop_read(text,jsonb) rename to shop_read_before_packaging_cost;
alter function public.shop_read_before_packaging_cost(text,jsonb) set schema squishy_shop;
create function public.shop_read(p_action text,p_data jsonb)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare
  state jsonb := squishy_shop.shop_read_before_packaging_cost(p_action,p_data);
  orders jsonb;
  lots jsonb;
  movements jsonb;
  total_paid bigint;
  default_plan jsonb;
  closed_packing_total bigint;
  cost_estimate bigint;
begin
  if p_action<>'state' then return state; end if;
  select coalesce(jsonb_agg(case when p.order_id is null then item.value else item.value ||
    jsonb_build_object('packagingPackedDate',p.packed_date,
      'profit',(item.value->>'profit')::bigint-case when p.packed_date is not null and (
        item.value->>'status'='cancelled' or (item.value->>'status'='returned' and jsonb_array_length(coalesce(item.value->'refunds','[]'::jsonb))=0)
      ) then (select coalesce(sum(a.cost),0) from squishy_shop.order_packaging_allocations a where a.order_id=p.order_id) else 0 end,
      'packagingSelection',coalesce((
      select jsonb_agg(jsonb_build_object('materialId',s.material_id,'quantity',s.quantity) order by s.material_id)
      from squishy_shop.order_packaging_selection s where s.order_id=p.order_id
    ),'[]'::jsonb),'packagingAllocations',coalesce((
      select jsonb_agg(jsonb_build_object('materialId',l.material_id,'lotId',l.id,'quantity',a.quantity,
        'cost',a.cost,'payerId',l.payer_id,'date',p.packed_date) order by l.date,l.id)
      from squishy_shop.order_packaging_allocations a join squishy_shop.packaging_purchase_lots l on l.id=a.lot_id
      where a.order_id=p.order_id
    ),'[]'::jsonb)) end order by item.position),'[]'::jsonb)
    into orders from jsonb_array_elements(state->'orders') with ordinality item(value,position)
    left join squishy_shop.order_packaging_plans p on p.order_id=(item.value->>'id')::integer;

  select coalesce(jsonb_agg(jsonb_build_object('id',l.id,'materialId',l.material_id,'date',l.date,'quantity',l.quantity,
      'remaining',l.remaining,'totalCost',l.total_cost,'remainingCost',l.remaining_cost,'payerId',l.payer_id,'note',l.note) order by l.date,l.id),'[]'::jsonb),
    coalesce(sum(l.total_cost::bigint),0),
    coalesce(jsonb_agg(jsonb_build_object('kind','packaging-purchase','id',l.id,'date',l.date,'amount',-l.total_cost,
      'memberId',l.payer_id,'actorId',l.actor_id,'description','Ambalaj alımı · '||m.name||' · #'||l.id) order by l.date desc,l.id desc),'[]'::jsonb)
    into lots,total_paid,movements from squishy_shop.packaging_purchase_lots l join squishy_shop.packaging_materials m on m.id=l.material_id;
  select coalesce(jsonb_agg(jsonb_build_object('materialId',id,'quantity',per_order) order by id),'[]'::jsonb)
    into default_plan from squishy_shop.packaging_materials where per_order>0;
  cost_estimate := squishy_shop.packaging_estimate(default_plan,(now() at time zone 'Europe/Istanbul')::date);
  select coalesce(sum(a.cost::bigint),0) into closed_packing_total
    from squishy_shop.order_packaging_allocations a join squishy_shop.order_packaging_plans p on p.order_id=a.order_id
    join squishy_shop.orders o on o.id=p.order_id
    where to_char(p.packed_date,'YYYY-MM')=state->'summary'->>'month' and (
      o.status='cancelled' or (o.status='returned' and not exists(
        select 1 from squishy_shop.order_refunds r join squishy_shop.order_lines ol on ol.id=r.order_line_id where ol.order_id=o.id
      ))
    );
  return state || jsonb_build_object('orders',orders,'packagingPurchases',lots,'cash',state->'cash'||movements,
    'settings',state->'settings'||jsonb_build_object('dynamicPacking',cost_estimate),
    'summary',state->'summary'||jsonb_build_object('cashBalance',(state->'summary'->>'cashBalance')::bigint-total_paid,'profit',(state->'summary'->>'profit')::bigint-closed_packing_total));
end $$;
revoke all on function squishy_shop.shop_read_before_packaging_cost(text,jsonb),public.shop_read(text,jsonb) from public,anon,authenticated;
grant execute on function squishy_shop.shop_read_before_packaging_cost(text,jsonb),public.shop_read(text,jsonb) to service_role;

notify pgrst,'reload schema';
commit;
