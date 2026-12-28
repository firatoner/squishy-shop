-- Run only against disposable database; no production mutations.
begin;
set local plpgsql.check_asserts=on;
do $corrections$
declare
  firat integer; mert integer; product integer; buy integer; sale integer; other_sale integer; refunded_sale integer;
  transfer integer; expense integer; revision integer; payload jsonb; state jsonb; previous jsonb; current_cash jsonb;
  err text; day date := current_date;
begin
  firat := (public.shop_auth('setup','{"users":[{"username":"qa_f","name":"F","salt":"fixture","passwordHash":"fixture"},{"username":"qa_m","name":"M","salt":"fixture","passwordHash":"fixture"}],"tokenHash":"fixture","expiresAt":4102444800}')->>'id')::int;
  mert := (public.shop_auth('credentials','{"username":"qa_m"}')->>'id')::int;
  product := (public.shop_write(firat,'product','{"name":"Fixture","dolapListPrice":60000,"gardropsListPrice":60000,"lowThreshold":0}')->>'id')::int;
  buy := (public.shop_write(firat,'purchase-by-owner',jsonb_build_object('name','Stock','date',day,'total',100000,
    'lines',jsonb_build_array(jsonb_build_object('productId',product,'quantity',10,'unitCost',10000,'firstPartnerShare',50,'ownerId',null))))->>'id')::int;
  select p.revision into revision from squishy_shop.purchases p where id=buy;
  perform public.shop_inventory_write(firat,'purchase-payment',jsonb_build_object('id',buy,'revision',revision,'date',day,'payerId',mert));
  select p.revision into revision from squishy_shop.purchases p where id=buy;
  perform public.shop_inventory_write(firat,'purchase-payment-edit',jsonb_build_object('id',buy,'revision',revision,'date',day,'payerId',firat,
    'expectedPayments',jsonb_build_array(jsonb_build_object('payerId',mert,'amount',100000,'date',day)),'correctionReason','Ödemeyi F gerçekten yaptı.'));
  assert (select before_state->'cash'->>'member_id' from squishy_shop.financial_corrections where entity_type='purchase' and entity_id=buy)::int=mert;
  assert (select after_state->'cash'->>'member_id' from squishy_shop.financial_corrections where entity_type='purchase' and entity_id=buy)::int=firat;

  payload := jsonb_build_object('platform','Dolap','date',day,'reference','QA-correction','netAfterShipping',19000,'platformFee',0,'shipping',0,'packing',0,
    'sellerId',firat,'lines',jsonb_build_array(jsonb_build_object('productId',product,'quantity',1,'agreedPrice',20000)));
  sale := (public.shop_write(firat,'order-by-seller',payload)->>'id')::int;
  select o.revision into revision from squishy_shop.orders o where id=sale;
  perform public.shop_write(firat,'order-status',jsonb_build_object('id',sale,'revision',revision,'status','packed','date',day));
  select o.revision into revision from squishy_shop.orders o where id=sale;
  perform public.shop_write(firat,'receipt',jsonb_build_object('id',sale,'revision',revision,'date',day,'recipientId',mert,'amount',19000));
  select o.revision into revision from squishy_shop.orders o where id=sale;
  current_cash := jsonb_build_object('amount',19000,'date',day,'memberId',mert);
  begin
    perform public.shop_cash_write(firat,'cash-edit',jsonb_build_object('id',sale,'kind','receipt','revision',revision,'correctionReason','Gerçek kayıt düzeltildi','expectedCash',current_cash||'{"amount":100}'::jsonb,'amount',18000,'date',day,'memberId',mert));
    raise exception 'Stale cash snapshot accepted';
  exception when sqlstate 'P0001' then get stacked diagnostics err=pg_exception_detail; assert err='409'; end;
  begin
    perform public.shop_write(firat,'order-edit',payload||jsonb_build_object('id',sale,'revision',revision));
    raise exception 'Paid order edit without reason accepted';
  exception when sqlstate 'P0001' then get stacked diagnostics err=pg_exception_detail; assert err='400'; end;
  begin
    perform public.shop_cash_write(firat,'cash-delete',jsonb_build_object('id',sale,'kind','receipt','revision',revision,'expectedCash',current_cash));
    raise exception 'Receipt deletion without explicit reason accepted';
  exception when sqlstate 'P0001' then get stacked diagnostics err=pg_exception_detail; assert err='400'; end;
  -- An incorrectly entered nonexistent receipt can be corrected but never erased from history.
  perform public.shop_cash_write(firat,'cash-delete',jsonb_build_object('id',sale,'kind','receipt','revision',revision,'expectedCash',current_cash,'correctionReason','Bu tahsilat gerçekte hiç gerçekleşmedi.'));
  assert not exists(select 1 from squishy_shop.cash where kind='receipt' and entity_id=sale);
  assert (select before_state->'cash'->>'amount' from squishy_shop.financial_corrections where entity_type='receipt' and entity_id=sale)::int=19000;
  assert (select after_state->'cash' from squishy_shop.financial_corrections where entity_type='receipt' and entity_id=sale)='null'::jsonb;
  select o.revision into revision from squishy_shop.orders o where id=sale;
  begin
    perform public.shop_order_delete(firat,'order-delete',jsonb_build_object('id',sale,'revision',revision,'correctionReason','Silme denemesi'));
    raise exception 'Receipt correction allowed sale history deletion';
  exception when sqlstate 'P0001' then get stacked diagnostics err=pg_exception_detail; assert err='409'; end;
  begin
    perform public.shop_write(firat,'order-status',jsonb_build_object('id',sale,'revision',revision,'status','cancelled','date',day));
    raise exception 'Receipt correction allowed direct cancellation';
  exception when sqlstate 'P0001' then get stacked diagnostics err=pg_exception_detail; assert err='409'; end;

  other_sale := (public.shop_write(firat,'order-by-seller',payload||'{"reference":"QA-delete-uncollected"}')->>'id')::int;
  select o.revision into revision from squishy_shop.orders o where id=other_sale;
  perform public.shop_order_delete(firat,'order-delete',jsonb_build_object('id',other_sale,'revision',revision,'correctionReason','Yanlış sipariş girişi.'));
  assert not exists(select 1 from squishy_shop.orders where id=other_sale);
  assert exists(select 1 from squishy_shop.financial_corrections where entity_type='order' and entity_id=other_sale and before_state->'order'->>'id'=other_sale::text and after_state is null);

  -- Even a zero-money return is an immutable dependent financial/stock event.
  refunded_sale := (public.shop_write(firat,'order-by-seller',payload||'{"reference":"QA-refunded"}')->>'id')::int;
  select o.revision into revision from squishy_shop.orders o where id=refunded_sale;
  perform public.shop_write(firat,'order-status',jsonb_build_object('id',refunded_sale,'revision',revision,'status','packed','date',day));
  select o.revision into revision from squishy_shop.orders o where id=refunded_sale;
  perform public.shop_write(firat,'receipt',jsonb_build_object('id',refunded_sale,'revision',revision,'date',day,'recipientId',mert,'amount',19000));
  select o.revision into revision from squishy_shop.orders o where id=refunded_sale;
  perform public.shop_write(firat,'order-refund',jsonb_build_object('id',refunded_sale,'revision',revision,'date',day,
    'lines',jsonb_build_array(jsonb_build_object('productId',product,'quantity',1,'restocked',1,'amount',0))));
  select o.revision into revision from squishy_shop.orders o where id=refunded_sale;
  begin
    perform public.shop_cash_write(firat,'cash-delete',jsonb_build_object('id',refunded_sale,'kind','receipt','revision',revision,'expectedCash',current_cash,'correctionReason','Hatalı giriş denemesi.'));
    raise exception 'Refund history allowed receipt deletion';
  exception when sqlstate 'P0001' then get stacked diagnostics err=pg_exception_detail; assert err='409'; end;

  transfer := (public.shop_partnership_write(firat,'partner-transfer',jsonb_build_object('senderId',mert,'recipientId',firat,'amount',5000,'date',day,'note','Fixture transfer'))->>'id')::int;
  perform public.shop_partnership_write(firat,'partner-transfer-delete',jsonb_build_object('id',transfer,'expectedTransfer',jsonb_build_object('senderId',mert,'recipientId',firat,'amount',5000,'date',day,'note','Fixture transfer'),
    'expectedAllocations','[]'::jsonb,'correctionReason','Para transferi gerçekte yapılmamış.'));
  assert exists(select 1 from squishy_shop.financial_corrections where entity_type='partner-transfer' and entity_id=transfer and before_state->'transfer'->>'amount'='5000' and after_state is null);

  expense := (public.shop_write(firat,'expense',jsonb_build_object('date',day,'category','Test','amount',2000,'payerId',mert,'firstPartnerShare',50,'note',''))->>'id')::int;
  perform public.shop_cash_write(firat,'cash-edit',jsonb_build_object('id',expense,'kind','expense','expectedCash',jsonb_build_object('amount',-2000,'date',day,'memberId',mert),
    'amount',2100,'date',day,'memberId',mert,'category','Test','firstPartnerShare',50,'note','','correctionReason','Gerçek tutar düzeltildi.'));
  assert exists(select 1 from squishy_shop.financial_corrections where entity_type='expense' and entity_id=expense and before_state->'cash'->>'amount'='-2000' and after_state->'cash'->>'amount'='-2100');

  state:=public.shop_read('state','{}');
  assert jsonb_array_length(state->'financialCorrections')>=5;
  assert not has_table_privilege('service_role','squishy_shop.financial_corrections','UPDATE');
  assert not has_table_privilege('service_role','squishy_shop.financial_corrections','DELETE');
  assert not has_table_privilege('anon','squishy_shop.financial_corrections','SELECT');
end
$corrections$;
rollback;
