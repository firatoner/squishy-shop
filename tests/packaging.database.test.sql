-- Disposable PostgreSQL fixture: real RPC calls, rolled back; never run on production.
begin;
set local plpgsql.check_asserts=on;
do $packaging$
declare
  firat integer; mert integer; product integer; box integer; mix integer; unknown integer;
  sale integer; delete_sale integer; mix_sale integer; no_pack integer; insufficient integer; legacy_sale integer; converted_sale integer;
  lot_one integer; lot_two integer; buy integer; rev integer; state jsonb; entry jsonb; payload jsonb;
  err text; cash_before bigint; cash_after_purchase bigint; day date := current_date;
begin
  firat := (public.shop_auth('setup','{"users":[{"username":"qa_pack_f","name":"F","salt":"fixture","passwordHash":"fixture"},{"username":"qa_pack_m","name":"M","salt":"fixture","passwordHash":"fixture"}],"tokenHash":"fixture","expiresAt":4102444800}')->>'id')::int;
  mert := (public.shop_auth('credentials','{"username":"qa_pack_m"}')->>'id')::int;
  product := (public.shop_write(firat,'product','{"name":"Pack fixture","dolapListPrice":60000,"gardropsListPrice":60000,"lowThreshold":0}')->>'id')::int;
  perform public.shop_write(firat,'purchase-by-owner',jsonb_build_object('name','Stock','date',day,'total',120000,'openingPayerId',firat,
    'lines',jsonb_build_array(jsonb_build_object('productId',product,'quantity',12,'unitCost',10000,'firstPartnerShare',50,'ownerId',null))));
  box := (public.shop_inventory_write(firat,'packaging-material',jsonb_build_object('name','Kutu','lowThreshold',2,'perOrder',1,'date',day))->>'id')::int;
  mix := (public.shop_inventory_write(firat,'packaging-material',jsonb_build_object('name','Mixed','lowThreshold',0,'perOrder',0,'date',day))->>'id')::int;
  unknown := (public.shop_inventory_write(firat,'packaging-material',jsonb_build_object('name','Unpriced','lowThreshold',0,'perOrder',0,'date',day))->>'id')::int;
  cash_before := (public.shop_read('state','{}')->'summary'->>'cashBalance')::bigint;
  buy := (public.shop_inventory_write(firat,'packaging-purchase',jsonb_build_object('materialId',box,'quantity',100,'totalCost',80000,'payerId',mert,'date',day,'note','100 boxes at 8 TL'))->>'id')::int;
  lot_one := (public.shop_inventory_write(firat,'packaging-purchase',jsonb_build_object('materialId',mix,'quantity',3,'totalCost',1000,'payerId',mert,'date',day))->>'id')::int;
  lot_two := (public.shop_inventory_write(mert,'packaging-purchase',jsonb_build_object('materialId',mix,'quantity',2,'totalCost',900,'payerId',firat,'date',day))->>'id')::int;
  assert (select quantity from squishy_shop.packaging_materials where id=box)=100;
  assert (select quantity from squishy_shop.packaging_materials where id=mix)=5;
  cash_after_purchase := (public.shop_read('state','{}')->'summary'->>'cashBalance')::bigint;
  assert cash_after_purchase=cash_before-81900,'packaging acquisition must be a single actual cash expense';

  payload := jsonb_build_object('platform','Dolap','date',day,'reference','Pack QA first','platformFee',0,'shipping',0,'packing',0,
    'lines',jsonb_build_array(jsonb_build_object('productId',product,'quantity',1,'agreedPrice',20000)),'sellerId',firat);
  sale := (public.shop_write(firat,'order-by-seller',payload||jsonb_build_object('packagingSelection',jsonb_build_array(jsonb_build_object('materialId',box,'quantity',1))))->>'id')::int;
  assert (select quantity from squishy_shop.packaging_materials where id=box)=100,'sale planning cannot consume boxes';
  perform public.shop_write(firat,'order-status',jsonb_build_object('id',sale,'status','packed','date',day));
  assert (select quantity from squishy_shop.packaging_materials where id=box)=99;
  state := public.shop_read('state','{}');
  select value into entry from jsonb_array_elements(state->'orders') where (value->>'id')::int=sale;
  assert (entry->'packagingAllocations') @> jsonb_build_array(jsonb_build_object('materialId',box,'lotId',buy,'quantity',1,'cost',800,'payerId',mert,'date',day));
  assert (entry->>'packing')::int=800,'actual snapshot replaces manual packing estimate';
  assert (entry->>'packagingPackedDate')::date=day;
  assert (state->'summary'->>'cashBalance')::bigint=cash_after_purchase,'packing must not create a second cash expense';
  assert (state->'packagingPurchases') @> jsonb_build_array(jsonb_build_object('id',buy,'remaining',99,'remainingCost',79200));
  begin
    perform public.shop_write(firat,'order-status',jsonb_build_object('id',sale,'status','packed','date',day));
    raise exception 'Packed twice';
  exception when sqlstate 'P0001' then get stacked diagnostics err=pg_exception_detail; assert err='409'; end;
  perform public.shop_write(firat,'order-status',jsonb_build_object('id',sale,'status','cancelled','date',day));
  assert (select quantity from squishy_shop.packaging_materials where id=box)=99,'cancel after packing must retain used packaging';
  select value into entry from jsonb_array_elements(public.shop_read('state','{}')->'orders') where (value->>'id')::int=sale;
  assert jsonb_array_length(entry->'packagingAllocations')=1;
  assert (entry->>'profit')::bigint=-800,'consumed packaging of cancelled sale becomes loss once';
  assert (public.shop_read('state','{}')->'summary'->>'profit')::bigint=-800,'monthly realized closed packaging loss counted once';

  mix_sale := (public.shop_write(firat,'order-by-seller',payload||jsonb_build_object('reference','Pack QA mixed','packagingSelection',jsonb_build_array(jsonb_build_object('materialId',mix,'quantity',4))))->>'id')::int;
  perform public.shop_write(firat,'order-status',jsonb_build_object('id',mix_sale,'status','packed','date',day));
  state := public.shop_read('state','{}');
  select value into entry from jsonb_array_elements(state->'orders') where (value->>'id')::int=mix_sale;
  assert (entry->'packagingAllocations') @> jsonb_build_array(jsonb_build_object('materialId',mix,'lotId',lot_one,'quantity',3,'cost',1000,'payerId',mert),jsonb_build_object('materialId',mix,'lotId',lot_two,'quantity',1,'cost',450,'payerId',firat));
  assert (entry->>'packing')::int=1450;
  assert (select quantity from squishy_shop.packaging_materials where id=mix)=1;
  select revision into rev from squishy_shop.orders where id=mix_sale;
  perform public.shop_order_delete(firat,'order-delete',jsonb_build_object('id',mix_sale,'revision',rev,'correctionReason','Synthetic regression correction'));
  assert not exists(select 1 from squishy_shop.orders where id=mix_sale);
  assert (select quantity from squishy_shop.packaging_materials where id=mix)=5;
  assert (public.shop_read('state','{}')->'packagingPurchases') @> jsonb_build_array(jsonb_build_object('id',lot_one,'remaining',3,'remainingCost',1000),jsonb_build_object('id',lot_two,'remaining',2,'remainingCost',900));

  no_pack := (public.shop_write(firat,'order-by-seller',payload||jsonb_build_object('reference','Pack QA empty','packagingSelection','[]'::jsonb))->>'id')::int;
  perform public.shop_write(firat,'order-status',jsonb_build_object('id',no_pack,'status','packed','date',day));
  assert (select quantity from squishy_shop.packaging_materials where id=box)=99,'explicit no-pack must not auto-consume default box';
  select value into entry from jsonb_array_elements(public.shop_read('state','{}')->'orders') where (value->>'id')::int=no_pack;
  assert jsonb_array_length(entry->'packagingAllocations')=0;

  insufficient := (public.shop_write(firat,'order-by-seller',payload||jsonb_build_object('reference','Pack QA insufficient','packagingSelection',jsonb_build_array(jsonb_build_object('materialId',mix,'quantity',6))))->>'id')::int;
  begin
    perform public.shop_write(firat,'order-status',jsonb_build_object('id',insufficient,'status','packed','date',day));
    raise exception 'Insufficient stock pack accepted';
  exception when sqlstate 'P0001' then get stacked diagnostics err=pg_exception_detail; assert err='409'; end;
  assert (select status from squishy_shop.orders where id=insufficient)='pending';
  assert (select quantity from squishy_shop.packaging_materials where id=mix)=5;

  perform public.shop_inventory_write(firat,'packaging-move',jsonb_build_object('id',unknown,'direction','in','quantity',2,'date',day));
  legacy_sale := (public.shop_write(firat,'order-by-seller',payload||jsonb_build_object('reference','Pack QA unknown','packagingSelection',jsonb_build_array(jsonb_build_object('materialId',unknown,'quantity',1))))->>'id')::int;
  begin
    perform public.shop_write(firat,'order-status',jsonb_build_object('id',legacy_sale,'status','packed','date',day));
    raise exception 'Unpriced stock used in priced plan';
  exception when sqlstate 'P0001' then get stacked diagnostics err=pg_exception_detail; assert err='409'; end;
  assert (select quantity from squishy_shop.packaging_materials where id=unknown)=2;
  begin
    perform public.shop_inventory_write(firat,'packaging-move',jsonb_build_object('id',mix,'direction','out','quantity',1,'date',day));
    raise exception 'Priced stock manually reduced';
  exception when sqlstate 'P0001' then get stacked diagnostics err=pg_exception_detail; assert err='409'; end;
  assert (select quantity from squishy_shop.packaging_materials where id=mix)=5;
  -- An older pending order cannot silently consume priced defaults; explicit edit converts it.
  converted_sale := (public.shop_write(firat,'order-by-seller',payload||jsonb_build_object('reference','Pack QA converted'))->>'id')::int;
  begin
    perform public.shop_write(firat,'order-status',jsonb_build_object('id',converted_sale,'status','packed','date',day));
    raise exception 'Old implicit plan consumed priced defaults';
  exception when sqlstate 'P0001' then get stacked diagnostics err=pg_exception_detail; assert err='409'; end;
  select revision into rev from squishy_shop.orders where id=converted_sale;
  perform public.shop_write(firat,'order-edit',payload||jsonb_build_object('id',converted_sale,'revision',rev,'reference','Pack QA converted','packagingSelection',jsonb_build_array(jsonb_build_object('materialId',box,'quantity',1))));
  begin
    perform public.shop_write(firat,'receipt',jsonb_build_object('id',converted_sale,'amount',20000,'recipientId',firat,'date',day));
    raise exception 'Receipt accepted without actual packaging snapshot';
  exception when sqlstate 'P0001' then get stacked diagnostics err=pg_exception_detail; assert err='409'; end;
  perform public.shop_write(firat,'order-status',jsonb_build_object('id',converted_sale,'status','packed','date',day));
  assert (select quantity from squishy_shop.packaging_materials where id=box)=98;
  perform public.shop_write(firat,'order-status',jsonb_build_object('id',converted_sale,'status','returned','date',day,'sellable',true));
  assert (select quantity from squishy_shop.packaging_materials where id=box)=98,'return after packing cannot restore used packaging';
  select revision into rev from squishy_shop.orders where id=converted_sale;
  begin
    perform public.shop_order_delete(firat,'order-delete',jsonb_build_object('id',converted_sale,'revision',rev,'correctionReason','Synthetic regression correction'));
    raise exception 'Returned sale with packaging use deleted';
  exception when sqlstate 'P0001' then get stacked diagnostics err=pg_exception_detail; assert err='409'; end;
  assert (select quantity from squishy_shop.packaging_materials where id=box)=98,'protected delete rolled back packaging changes';
  assert (public.shop_read('state','{}')->'summary'->>'cashBalance')::bigint=cash_after_purchase,'all packaging consumption/restoration merely allocates paid inventory';
end
$packaging$;
rollback;
