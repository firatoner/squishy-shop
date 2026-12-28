-- Run as the migration owner on an empty Squishy Shop test database.
-- All fixture rows roll back. PostgreSQL identity sequence values may advance.
begin;
set local plpgsql.check_asserts = on;

do $fixture$
declare
  actor integer;
  partner integer;
  product integer;
  purchase integer;
  first_order integer;
  second_order integer;
  receipt_order integer;
  error_status text;
  result jsonb;
  order_payload jsonb;
  stock_payload jsonb;
  payment_payload jsonb;
begin
  assert (public.shop_auth('session', '{}')->>'needsSetup')::boolean;
  assert not has_function_privilege('anon', 'public.shop_write(integer,text,jsonb)', 'execute');
  assert not has_function_privilege('authenticated', 'public.shop_read(text,jsonb)', 'execute');
  assert not has_function_privilege('anon', 'public.shop_inventory_write(integer,text,jsonb)', 'execute');
  assert not has_function_privilege('anon', 'public.shop_order_delete(integer,text,jsonb)', 'execute');

  actor := (public.shop_auth('setup', '{
    "users": [
      {"username":"qa_first","name":"QA First","salt":"fixture","passwordHash":"fixture"},
      {"username":"qa_second","name":"QA Second","salt":"fixture","passwordHash":"fixture"}
    ],
    "tokenHash":"fixture-first",
    "expiresAt":4102444800
  }')->>'id')::integer;
  partner := (public.shop_auth('credentials', '{"username":"qa_second"}')->>'id')::integer;
  assert actor <> partner;
  perform public.shop_auth('login', jsonb_build_object('id',partner,'tokenHash','fixture-second','expiresAt',4102444800));
  assert (public.shop_auth('session','{"tokenHash":"fixture-first"}')->'user'->>'id')::integer = actor;
  assert (public.shop_auth('session','{"tokenHash":"fixture-second"}')->'user'->>'id')::integer = partner;

  product := (public.shop_write(actor,'product','{"name":"Peach","dolapListPrice":60000,"gardropsListPrice":64000,"lowThreshold":1}')->>'id')::integer;
  result := public.shop_read('state','{}')->'products'->0;
  assert (result->>'dolapListPrice')::integer = 60000;
  assert (result->>'gardropsListPrice')::integer = 64000;
  purchase := (public.shop_write(actor,'purchase',jsonb_build_object(
    'date','2026-09-15','total',20000,'name','QA wholesale',
    'lines',jsonb_build_array(jsonb_build_object('productId',product,'quantity',1,'unitCost',20000))
  ))->>'id')::integer;
  assert jsonb_array_length(public.shop_read('state','{}')->'cash') = 0;

  order_payload := jsonb_build_object(
    'date','2026-09-15','platform','Dolap','reference','QA-1','platformFee',4000,'shipping',0,'packing',1000,
    'lines',jsonb_build_array(jsonb_build_object('productId',product,'quantity',1,'agreedPrice',55000))
  );
  first_order := (public.shop_write(actor,'order',order_payload)->>'id')::integer;
  assert (public.shop_read('state','{}')->'products'->0->>'stock')::integer = 0;
  begin
    perform public.shop_write(partner,'order',order_payload || '{"reference":"QA-conflict"}');
    raise exception 'A second order reserved the same inventory';
  exception when sqlstate 'P0001' then
    get stacked diagnostics error_status = pg_exception_detail;
    assert error_status = '409';
  end;
  assert jsonb_array_length(public.shop_read('state','{}')->'orders') = 1;

  perform public.shop_write(actor,'product',jsonb_build_object(
    'id',product,'name','Peach','dolapListPrice',65000,'gardropsListPrice',70000,'lowThreshold',1
  ));
  result := public.shop_read('state','{}')->'orders'->0;
  assert (result->'lines'->0->>'listPrice')::integer = 60000;
  assert (result->>'discount')::integer = 5000;
  assert (result->>'expectedReceipt')::integer = 51000;
  assert (result->>'profit')::integer = 30000;

  stock_payload := jsonb_build_object('id',first_order,'status','cancelled','date','2026-09-16');
  perform public.shop_write(partner,'order-status',stock_payload);
  begin
    perform public.shop_write(partner,'order-status',stock_payload);
    raise exception 'Cancelled order restored inventory twice';
  exception when sqlstate 'P0001' then
    get stacked diagnostics error_status = pg_exception_detail;
    assert error_status = '409';
  end;
  assert (public.shop_read('state','{}')->'products'->0->>'stock')::integer = 1;

  second_order := (public.shop_write(actor,'order',order_payload || '{"platform":"Gardrops","reference":"QA-2","date":"2026-09-16"}')->>'id')::integer;
  select value into result from jsonb_array_elements(public.shop_read('state','{}')->'orders') where (value->>'id')::integer = second_order;
  assert (result->'lines'->0->>'listPrice')::integer = 70000;
  assert (result->>'discount')::integer = 15000;
  stock_payload := jsonb_build_object('id',second_order,'date','2026-09-16');
  perform public.shop_write(actor,'order-status',stock_payload || '{"status":"packed"}');
  perform public.shop_write(partner,'order-status',stock_payload || '{"status":"returned","sellable":true}');
  begin
    perform public.shop_write(partner,'order-status',stock_payload || '{"status":"returned","sellable":true}');
    raise exception 'Returned order restored inventory twice';
  exception when sqlstate 'P0001' then
    get stacked diagnostics error_status = pg_exception_detail;
    assert error_status = '409';
  end;
  assert (public.shop_read('state','{}')->'products'->0->>'stock')::integer = 1;

  receipt_order := (public.shop_write(actor,'order',order_payload || '{"reference":"QA-receipt","date":"2026-09-16"}')->>'id')::integer;
  stock_payload := jsonb_build_object('id',receipt_order,'date','2026-09-16');
  perform public.shop_write(actor,'order-status',stock_payload || '{"status":"packed"}');
  assert jsonb_array_length(public.shop_read('state','{}')->'cash') = 0;
  perform public.shop_write(partner,'receipt',stock_payload || jsonb_build_object('amount',51000,'recipientId',actor));

  payment_payload := jsonb_build_object('id',purchase,'date','2026-09-16','payerId',actor);
  perform public.shop_write(partner,'purchase-payment',payment_payload);
  begin
    perform public.shop_write(partner,'purchase-payment',payment_payload);
    raise exception 'Supplier invoice was paid twice';
  exception when sqlstate 'P0001' then
    get stacked diagnostics error_status = pg_exception_detail;
    assert error_status = '409';
  end;
  perform public.shop_write(actor,'expense',jsonb_build_object(
    'date','2026-09-16','payerId',partner,'amount',260,'category','Supplies','note','Tape'
  ));

  result := public.shop_read('state','{}');
  assert jsonb_array_length(result->'cash') = 3;
  assert (result->'summary'->>'cashBalance')::integer = 30740;
  assert result->'cash' @> jsonb_build_array(jsonb_build_object(
    'kind','receipt','amount',51000,'memberId',actor,'actorId',partner
  ));
  assert result->'cash' @> jsonb_build_array(jsonb_build_object(
    'kind','purchase','amount',-20000,'memberId',actor,'actorId',partner
  ));
  assert result->'cash' @> jsonb_build_array(jsonb_build_object(
    'kind','expense','amount',-260,'memberId',partner,'actorId',actor
  ));

  perform public.shop_auth('logout','{"tokenHash":"fixture-first"}');
  assert public.shop_auth('session','{"tokenHash":"fixture-first"}')->'user' = 'null'::jsonb;
  assert (public.shop_auth('session','{"tokenHash":"fixture-second"}')->'user'->>'id')::integer = partner;
end;
$fixture$;

do $planning$
declare
  actor integer := (select min(id) from squishy_shop.members);
  partner integer := (select max(id) from squishy_shop.members);
  balance bigint := (public.shop_read('state','{}')->'summary'->>'cashBalance')::bigint;
  product integer;
  purchase integer;
  lot integer;
  sale integer;
  undo_id integer;
  result jsonb;
  key text;
  payload jsonb;
  error_status text;
begin
  product := (public.shop_write(actor,'product','{"name":"Catalog item","dolapListPrice":9000,"gardropsListPrice":8000,"lowThreshold":1}')->>'id')::integer;
  payload := jsonb_build_object('date','2026-10-01','name','Older stock','total',1000,'lines',
    jsonb_build_array(jsonb_build_object('productId',product,'quantity',1,'unitCost',1000,'firstPartnerShare',100)));
  perform public.shop_write(actor,'purchase',payload);

  purchase := (public.shop_write(actor,'purchase',payload || jsonb_build_object('date','2026-10-05','name','Opening stock',
    'openingPayerId',partner,'supplier','Sample supplier','orderedOn','2026-10-02','rejectedUnits',2))->>'id')::integer;
  select id into lot from squishy_shop.lots where purchase_id=purchase;
  result := public.shop_read('state','{}');
  assert (result->'summary'->>'cashBalance')::bigint = balance;
  assert result->'purchases' @> jsonb_build_array(jsonb_build_object('id',purchase,'openingPayerId',partner,
    'supplier','Sample supplier','orderedOn','2026-10-02','rejectedUnits',2,'paymentDate',null)),
    format('Opening inventory fields: %s',result->'purchases');
  begin
    perform public.shop_inventory_write(actor,'purchase-payment',jsonb_build_object('id',purchase,'date','2026-10-06','payerId',actor));
    raise exception 'Opening inventory created new cash expense';
  exception when sqlstate 'P0001' then
    get stacked diagnostics error_status = pg_exception_detail;
    assert error_status = '409';
  end;

  payload := jsonb_build_object('date','2026-10-06','platform','Dolap','reference','QA-planning','platformFee',0,'shipping',700,'packing',300,
    'shippingPayerId',partner,'packingPayerId',actor,'netAfterShipping',7000,'saleTotal',9000,'lines',
    jsonb_build_array(jsonb_build_object('productId',product,'quantity',1,'lotId',lot)));
  sale := (public.shop_write(actor,'order',payload)->>'id')::integer;
  result := public.shop_read('state','{}');
  assert result->'orders' @> jsonb_build_array(jsonb_build_object('id',sale,'profit',5700,'expectedReceipt',7700,
    'lines',jsonb_build_array(jsonb_build_object('lotId',lot,'purchaseId',purchase))));
  assert (result->'summary'->>'cashBalance')::bigint = balance-1000;

  begin
    perform public.shop_write(actor,'order',payload||'{"reference":"QA-planning-conflict"}');
    raise exception 'Explicit lot silently fell back to older stock';
  exception when sqlstate 'P0001' then
    get stacked diagnostics error_status = pg_exception_detail;
    assert error_status = '409';
  end;
  select max(id) into undo_id from squishy_shop.audit;
  begin
    perform public.shop_write(partner,'undo',jsonb_build_object('auditId',undo_id));
    raise exception 'Undo accepted a different actor';
  exception when sqlstate 'P0001' then
    get stacked diagnostics error_status = pg_exception_detail;
    assert error_status = '409';
  end;
  perform public.shop_write(actor,'undo',jsonb_build_object('auditId',undo_id));
  assert (select remaining from squishy_shop.lots where id=lot) = 1;
  assert (public.shop_read('state','{}')->'summary'->>'cashBalance')::bigint = balance;
  begin
    perform public.shop_write(actor,'undo',jsonb_build_object('auditId',undo_id));
    raise exception 'Undo accepted a stale audit revision';
  exception when sqlstate 'P0001' then
    get stacked diagnostics error_status = pg_exception_detail;
    assert error_status = '409';
  end;

  perform public.shop_write(actor,'catalog-settings','{"enabled":true}');
  key := public.shop_read('state','{}')->>'catalogKey';
  assert public.shop_read('catalog',jsonb_build_object('key',key)) @> jsonb_build_array(
    jsonb_build_object('id',product,'name','Catalog item','dolapListPrice',9000,'gardropsListPrice',8000,'hasPhoto',false));
  assert public.shop_read('catalog','{"key":"incorrect"}') is null;
  perform public.shop_write(actor,'catalog-settings','{"enabled":false}');
  assert public.shop_read('catalog',jsonb_build_object('key',key)) is null;
end;
$planning$;

do $refund_and_transfer$
declare
  actor integer := (select min(id) from squishy_shop.members);
  partner integer := (select max(id) from squishy_shop.members);
  product integer;
  purchase integer;
  sale integer;
  movement integer;
  result jsonb;
  payload jsonb;
  revision integer;
  error_status text;
begin
  product := (public.shop_write(actor,'product','{"name":"Refund item","listPrice":6000,"lowThreshold":1}')->>'id')::integer;
  purchase := (public.shop_write(actor,'purchase',jsonb_build_object('date','2026-11-01','total',4000,'name','Refund lot',
    'lines',jsonb_build_array(jsonb_build_object('productId',product,'quantity',2,'unitCost',2000,'firstPartnerShare',50)),
    'payment',jsonb_build_object('date','2026-11-01','payerId',partner)))->>'id')::integer;
  sale := (public.shop_write(actor,'order',jsonb_build_object('date','2026-11-02','platform','Dolap','reference','QA-refund',
    'platformFee',0,'shipping',0,'packing',0,
    'lines',jsonb_build_array(jsonb_build_object('productId',product,'quantity',2,'agreedPrice',6000))))->>'id')::integer;
  perform public.shop_write(actor,'order-status',jsonb_build_object('id',sale,'status','packed','date','2026-11-02'));
  perform public.shop_write(actor,'receipt',jsonb_build_object('id',sale,'amount',12000,'date','2026-11-03','recipientId',actor));
  select o.revision into revision from squishy_shop.orders o where id=sale;
  payload := jsonb_build_object('id',sale,'revision',revision,'date','2026-11-04',
    'lines',jsonb_build_array(jsonb_build_object('productId',product,'quantity',1,'restocked',1,'amount',6000)));
  perform public.shop_write(actor,'order-refund',payload);
  assert (select remaining from squishy_shop.lots where purchase_id=purchase)=1;
  assert (select status from squishy_shop.orders where id=sale)='packed';
  result := public.shop_read('state','{}');
  assert (result->'orders') @> jsonb_build_array(jsonb_build_object('id',sale,'refunds',jsonb_build_array(
    jsonb_build_object('productId',product,'date','2026-11-04','restocked',1,'quantity',1,'amount',6000))));
  assert (result->'cash') @> jsonb_build_array(jsonb_build_object('kind','refund','id',sale,'amount',-6000,'memberId',actor));
  begin
    perform public.shop_write(actor,'order-refund',payload);
    raise exception 'Stale refund repeated';
  exception when sqlstate 'P0001' then
    get stacked diagnostics error_status = pg_exception_detail;
    assert error_status='409';
  end;
  movement := (public.shop_partnership_write(actor,'partner-transfer',jsonb_build_object('senderId',actor,'recipientId',partner,
    'date','2026-11-05','amount',2000,'allocationSnapshot',public.shop_read('state','{}'),'allocationLimits',jsonb_build_array(jsonb_build_object('orderId',sale,'total',-4000,'eligibleDate','2026-11-03')),'allocations',jsonb_build_array(jsonb_build_object('orderId',sale,'amount',1250))))->>'id')::integer;
  assert (public.shop_read('state','{}')->'partnerTransfers') @> jsonb_build_array(jsonb_build_object('id',movement,
    'allocations',jsonb_build_array(jsonb_build_object('orderId',sale,'amount',1250))));
  perform public.shop_write(actor,'minimum-profit','{"amount":1500}');
  assert (public.shop_read('state','{}')->'settings'->>'minimumSaleProfit')::integer=1500;
  begin
    perform public.shop_order_delete(actor,'order-delete',jsonb_build_object('id',sale,'revision',revision+1,'correctionReason','Synthetic regression correction'));
    raise exception 'Settled and refunded sale was deleted';
  exception when sqlstate 'P0001' then
    get stacked diagnostics error_status = pg_exception_detail;
    assert error_status='409';
  end;
  assert (select remaining from squishy_shop.lots where purchase_id=purchase)=1;
  assert exists(select 1 from squishy_shop.transfer_orders where transfer_id=movement);
  assert exists(select 1 from squishy_shop.partner_transfers where id=movement);
  assert exists(select 1 from squishy_shop.order_refunds r join squishy_shop.order_lines l on l.id=r.order_line_id where l.order_id=sale);
end;
$refund_and_transfer$;

rollback;
select 'Squishy Shop database fixture passed; fixture rows rolled back.' as result;
