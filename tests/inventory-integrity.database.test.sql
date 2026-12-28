-- Disposable empty test database only. Fixture rows roll back.
begin;
set local plpgsql.check_asserts=on;
do $test$
declare
  first_member integer; second_member integer; personal_product integer; shared_product integer; dated_product integer;
  purchase_key integer; lot_key integer; sale_key integer; loss_key integer; payload jsonb; purchase_payload jsonb;
  error_status text; revision integer; purchase_data jsonb;
begin
  first_member := (public.shop_auth('setup','{"users":[{"username":"inventory_a","name":"A","salt":"fixture","passwordHash":"fixture"},{"username":"inventory_b","name":"B","salt":"fixture","passwordHash":"fixture"}],"tokenHash":"fixture","expiresAt":4102444800}')->>'id')::int;
  second_member := (public.shop_auth('credentials','{"username":"inventory_b"}')->>'id')::int;
  personal_product := (public.shop_write(first_member,'product','{"name":"Personal","dolapListPrice":20000,"gardropsListPrice":20000,"lowThreshold":0}')->>'id')::int;
  shared_product := (public.shop_write(first_member,'product','{"name":"Shared","dolapListPrice":20000,"gardropsListPrice":20000,"lowThreshold":0}')->>'id')::int;
  dated_product := (public.shop_write(first_member,'product','{"name":"Dated","dolapListPrice":20000,"gardropsListPrice":20000,"lowThreshold":0}')->>'id')::int;
  purchase_payload := jsonb_build_object('name','QA stock','date','2026-12-10','total',40000,'openingPayerId',first_member,
    'lines',jsonb_build_array(
      jsonb_build_object('productId',personal_product,'quantity',2,'unitCost',10000,'ownerId',first_member),
      jsonb_build_object('productId',shared_product,'quantity',1,'unitCost',10000,'ownerId',null,'firstPartnerShare',35),
      jsonb_build_object('productId',dated_product,'quantity',1,'unitCost',10000,'firstPartnerShare',50)));
  purchase_key := (public.shop_write(first_member,'purchase-by-owner',purchase_payload)->>'id')::int;
  select id into lot_key from squishy_shop.lots where purchase_id=purchase_key and product_id=dated_product;
  purchase_data := public.shop_read('state','{}')->'purchases';
  assert purchase_data @> jsonb_build_array(jsonb_build_object('id',purchase_key,'lines',jsonb_build_array(
    jsonb_build_object('productId',personal_product,'ownershipKind','personal'),
    jsonb_build_object('productId',shared_product,'ownershipKind','shared'),
    jsonb_build_object('productId',dated_product,'ownershipKind','legacy'))));

  loss_key := (public.shop_inventory_write(second_member,'stock-loss',jsonb_build_object('productId',personal_product,'quantity',1,'date','2026-12-11','reason','damaged','note','fixture'))->>'id')::int;
  assert (select first_partner_share from squishy_shop.stock_loss_lines where loss_id=loss_key)=100;
  loss_key := (public.shop_inventory_write(second_member,'stock-loss',jsonb_build_object('productId',shared_product,'quantity',1,'date','2026-12-11','reason','lost','note','fixture'))->>'id')::int;
  assert (select first_partner_share from squishy_shop.stock_loss_lines where loss_id=loss_key)=35;

  payload := jsonb_build_object('sellerId',first_member,'platform','Dolap','date','2026-12-09','reference','QA dated order','platformFee',0,'shipping',0,'packing',0,
    'lines',jsonb_build_array(jsonb_build_object('productId',dated_product,'lotId',lot_key,'quantity',1,'agreedPrice',20000)));
  begin
    perform public.shop_write(first_member,'order-by-seller',payload);
    raise exception 'Order accepted before purchase date';
  exception when sqlstate 'P0001' then
    get stacked diagnostics error_status=pg_exception_detail; assert error_status='409';
  end;
  begin
    perform public.shop_inventory_write(first_member,'stock-loss',jsonb_build_object('productId',dated_product,'quantity',1,'date','2026-12-09','reason','lost'));
    raise exception 'Loss accepted before purchase date';
  exception when sqlstate 'P0001' then
    get stacked diagnostics error_status=pg_exception_detail; assert error_status='409';
  end;
  assert (select remaining from squishy_shop.lots where id=lot_key)=1;

  sale_key := (public.shop_write(first_member,'order-by-seller',payload||'{"date":"2026-12-12"}')->>'id')::int;
  perform public.shop_write(first_member,'order-status',jsonb_build_object('id',sale_key,'status','packed','date','2026-12-12'));
  perform public.shop_write(first_member,'receipt',jsonb_build_object('id',sale_key,'amount',20000,'date','2026-12-12','recipientId',second_member));
  select o.revision into revision from squishy_shop.orders o where o.id=sale_key;
  perform public.shop_write(first_member,'order-refund',jsonb_build_object('id',sale_key,'revision',revision,'date','2026-12-14','lines',
    jsonb_build_array(jsonb_build_object('productId',dated_product,'quantity',1,'restocked',1,'amount',20000))));
  assert (select remaining from squishy_shop.lots where id=lot_key)=1;
  assert squishy_shop.lot_available_on(lot_key,'2026-12-11')=1;
  assert squishy_shop.lot_minimum_available_onward(lot_key,'2026-12-11')=0;
  begin
    perform public.shop_write(first_member,'order-by-seller',payload || '{"date":"2026-12-11","reference":"QA backdated order"}');
    raise exception 'Backdated sale relied on future return';
  exception when sqlstate 'P0001' then
    get stacked diagnostics error_status=pg_exception_detail; assert error_status='409';
  end;
  begin
    perform public.shop_inventory_write(first_member,'stock-loss',jsonb_build_object('productId',dated_product,'quantity',1,'date','2026-12-11','reason','lost'));
    raise exception 'Backdated loss relied on future return';
  exception when sqlstate 'P0001' then
    get stacked diagnostics error_status=pg_exception_detail; assert error_status='409';
  end;
  begin
    update squishy_shop.purchases set date='2026-12-13' where id=purchase_key;
    raise exception 'Purchase date moved after stock use';
  exception when sqlstate 'P0001' then
    get stacked diagnostics error_status=pg_exception_detail; assert error_status='409';
  end;
  begin
    perform public.shop_order_delete(first_member,'order-delete',jsonb_build_object('id',sale_key,'revision',revision+1,'correctionReason','Synthetic regression correction'));
    raise exception 'Refunded order was deleted';
  exception when sqlstate 'P0001' then
    get stacked diagnostics error_status=pg_exception_detail; assert error_status='409';
  end;
  assert exists(select 1 from squishy_shop.orders where id=sale_key);
  assert exists(select 1 from squishy_shop.cash where kind='receipt' and entity_id=sale_key);
  assert (select remaining from squishy_shop.lots where id=lot_key)=1;

  sale_key := (public.shop_write(first_member,'order-by-seller',payload || '{"date":"2026-12-15","reference":"QA after refund"}')->>'id')::int;
  assert (select remaining from squishy_shop.lots where id=lot_key)=0;
  perform public.shop_order_delete(first_member,'order-delete',jsonb_build_object('id',sale_key,'revision',0,'correctionReason','Synthetic regression correction'));
  assert (select remaining from squishy_shop.lots where id=lot_key)=1;
end
$test$;
rollback;
