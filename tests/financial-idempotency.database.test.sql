-- Disposable test database only. All fixture mutations roll back.
begin;
set local plpgsql.check_asserts=on;
do $test$
declare
  actor integer; partner integer; product integer; box integer; payload jsonb; wrapped jsonb; result jsonb; result2 jsonb;
  order_id integer; error_status text; before_stock integer;
begin
  actor := (public.shop_auth('setup','{"users":[{"username":"idem_a","name":"A","salt":"fixture","passwordHash":"fixture"},{"username":"idem_b","name":"B","salt":"fixture","passwordHash":"fixture"}],"tokenHash":"fixture-idem","expiresAt":4102444800}')->>'id')::integer;
  partner := (public.shop_auth('credentials','{"username":"idem_b"}')->>'id')::integer;
  assert not has_function_privilege('anon','public.shop_idempotent_write(integer,text,jsonb)','execute');
  assert not has_function_privilege('authenticated','public.shop_idempotency_replay(integer,text,jsonb)','execute');
  assert not has_table_privilege('anon','squishy_shop.financial_request_results','select');
  product := (public.shop_write(actor,'product','{"name":"Idempotency item","dolapListPrice":25000,"gardropsListPrice":25000,"lowThreshold":0}')->>'id')::int;
  perform public.shop_write(actor,'purchase',jsonb_build_object('name','Fixture','date','2026-12-01','total',100000,
    'lines',jsonb_build_array(jsonb_build_object('productId',product,'quantity',10,'unitCost',10000,'firstPartnerShare',50))));
  payload:=jsonb_build_object('platform','Dolap','date','2026-12-01','reference','QA-duplicate','platformFee',0,'shipping',0,'packing',0,
    'lines',jsonb_build_array(jsonb_build_object('productId',product,'quantity',1,'agreedPrice',20000)));
  wrapped:=jsonb_build_object('requestId','00000000-0000-4000-8000-000000000001','payloadHash',repeat('a',64),'group','write','payload',payload);
  result:=public.shop_idempotent_write(actor,'order',wrapped);
  result2:=public.shop_idempotent_write(actor,'order',wrapped);
  assert result=result2;
  order_id:=(result->>'id')::int;
  assert (select count(*) from squishy_shop.orders where reference='QA-duplicate')=1;
  assert (select sum(remaining) from squishy_shop.lots where product_id=product)=9;
  assert public.shop_idempotency_replay(actor,'order',wrapped) @> jsonb_build_object('found',true,'result',result);
  assert public.shop_idempotency_replay(partner,'order',wrapped) = '{"found":false}'::jsonb;
  begin
    perform public.shop_idempotent_write(actor,'order',wrapped||jsonb_build_object('payloadHash',repeat('b',64)));
    raise exception 'Idempotency key payload mismatch accepted';
  exception when sqlstate 'P0001' then
    get stacked diagnostics error_status=pg_exception_detail; assert error_status='409';
  end;
  begin
    perform public.shop_idempotent_write(actor,'order',wrapped||jsonb_build_object('requestId','00000000-0000-4000-8000-000000000002','payloadHash',repeat('b',64),
      'payload',payload||'{"reference":" qa-DUPLICATE "}'::jsonb));
    raise exception 'Same normalized platform reference was recorded twice';
  exception when sqlstate 'P0001' then
    get stacked diagnostics error_status=pg_exception_detail; assert error_status='409';
  end;
  assert not (public.shop_idempotency_replay(actor,'order',wrapped||jsonb_build_object('requestId','00000000-0000-4000-8000-000000000002','payloadHash',repeat('b',64)))->>'found')::boolean;
  assert (select sum(remaining) from squishy_shop.lots where product_id=product)=9;
  perform public.shop_idempotent_write(actor,'order',wrapped||jsonb_build_object('requestId','00000000-0000-4000-8000-000000000002','payloadHash',repeat('c',64),
      'payload',payload||'{"platform":"Gardrops"}'::jsonb));
  perform public.shop_idempotent_write(actor,'order',wrapped||jsonb_build_object('requestId','00000000-0000-4000-8000-000000000003','payloadHash',repeat('d',64),
      'payload',payload||'{"reference":""}'::jsonb));
  perform public.shop_idempotent_write(actor,'order',wrapped||jsonb_build_object('requestId','00000000-0000-4000-8000-000000000004','payloadHash',repeat('d',64),
      'payload',payload||'{"reference":""}'::jsonb));
  assert (select count(*) from squishy_shop.orders where reference='')=2;
  assert (select sum(remaining) from squishy_shop.lots where product_id=product)=6;

  box := (public.shop_inventory_write(actor,'packaging-material',jsonb_build_object('name','Kutu','lowThreshold',0,'perOrder',1,'date','2026-12-01'))->>'id')::int;
  wrapped:=jsonb_build_object('requestId','00000000-0000-4000-8000-000000000005','payloadHash',repeat('e',64),'group','inventory_write',
    'payload',jsonb_build_object('materialId',box,'quantity',10,'totalCost',8000,'payerId',actor,'date','2026-12-01','note','Fixture'));
  result:=public.shop_idempotent_write(actor,'packaging-purchase',wrapped);
  assert public.shop_idempotent_write(actor,'packaging-purchase',wrapped)=result;
  assert (select quantity from squishy_shop.packaging_materials where id=box)=10;
  assert (select count(*) from squishy_shop.packaging_purchase_lots where material_id=box)=1;
  wrapped:=jsonb_build_object('requestId','00000000-0000-4000-8000-000000000006','payloadHash',repeat('f',64),'group','partnership_write',
    'payload',jsonb_build_object('senderId',actor,'recipientId',partner,'date','2026-12-01','amount',1000,'note','Fixture transfer'));
  result:=public.shop_idempotent_write(actor,'partner-transfer',wrapped);
  assert public.shop_idempotent_write(actor,'partner-transfer',wrapped)=result;
  assert (select count(*) from squishy_shop.partner_transfers)=1;
  assert (select count(*) from squishy_shop.financial_request_results)=6;
end
$test$;
rollback;
