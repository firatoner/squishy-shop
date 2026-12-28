-- Run only on an empty test database; all changes roll back.
begin;
set local plpgsql.check_asserts=on;
do $test$
declare
  firat integer; mert integer; owner_product integer; second_product integer; shared_product integer;
  buy_id integer; lot_key integer; sale_id integer; other_sale integer; owner_mode_sale integer;
  payload jsonb; sale jsonb; first_lot jsonb; purchase_payload jsonb;
begin
  firat := (public.shop_auth('setup','{"users":[{"username":"qa_firat","name":"Firat","salt":"fixture","passwordHash":"fixture"},{"username":"qa_mert","name":"Mert","salt":"fixture","passwordHash":"fixture"}],"tokenHash":"fixture","expiresAt":4102444800}')->>'id')::integer;
  mert := (public.shop_auth('credentials','{"username":"qa_mert"}')->>'id')::integer;
  owner_product := (public.shop_write(firat,'product','{"name":"F product","dolapListPrice":60000,"gardropsListPrice":60000,"lowThreshold":0}')->>'id')::integer;
  second_product := (public.shop_write(firat,'product','{"name":"M product","dolapListPrice":60000,"gardropsListPrice":60000,"lowThreshold":0}')->>'id')::integer;
  shared_product := (public.shop_write(firat,'product','{"name":"Shared","dolapListPrice":60000,"gardropsListPrice":60000,"lowThreshold":0}')->>'id')::integer;
  purchase_payload := jsonb_build_object('name','QA stock','date','2026-12-09','total',180000,'openingPayerId',firat,
    'lines',jsonb_build_array(
      jsonb_build_object('productId',owner_product,'quantity',3,'unitCost',20000,'firstPartnerShare',35,'ownerId',firat),
      jsonb_build_object('productId',second_product,'quantity',3,'unitCost',20000,'firstPartnerShare',35,'ownerId',mert),
      jsonb_build_object('productId',shared_product,'quantity',3,'unitCost',20000,'firstPartnerShare',35,'ownerId',null)));
  buy_id := (public.shop_write(firat,'purchase-by-owner',purchase_payload)->>'id')::integer;
  select value into first_lot from jsonb_array_elements(public.shop_read('state','{}')->'purchases'->0->'lines') where (value->>'productId')::int=owner_product;
  lot_key := (first_lot->>'lotId')::integer;
  assert (first_lot->>'ownerId')::integer=firat and (first_lot->>'firstPartnerShare')::integer=35;

  payload := jsonb_build_object('platform','Dolap','date','2026-12-09','reference','QA-first','platformFee',4000,'shipping',0,'packing',1000,
    'lines',jsonb_build_array(
      jsonb_build_object('productId',owner_product,'quantity',1,'agreedPrice',55000),
      jsonb_build_object('productId',second_product,'quantity',1,'agreedPrice',55000),
      jsonb_build_object('productId',shared_product,'quantity',1,'agreedPrice',55000)));
  -- The person recording the sale isn't necessarily the seller.
  sale_id := (public.shop_write(mert,'order-by-seller',payload||jsonb_build_object('sellerId',firat))->>'id')::integer;
  other_sale := (public.shop_write(firat,'order-by-seller',payload||jsonb_build_object('sellerId',mert,'reference','QA-second'))->>'id')::integer;
  select value into sale from jsonb_array_elements(public.shop_read('state','{}')->'orders') where (value->>'id')::int=sale_id;
  assert (sale->>'sellerId')::int=firat and (sale->>'actorId')::int=mert;
  assert (sale->'lines'->0->>'firstPartnerShare')::int=100;
  assert (sale->'lines'->1->>'firstPartnerShare')::int=50;
  assert (sale->'lines'->2->>'firstPartnerShare')::int=35;
  assert (sale->>'cost')::int=60000;
  select value into sale from jsonb_array_elements(public.shop_read('state','{}')->'orders') where (value->>'id')::int=other_sale;
  assert (sale->'lines'->0->>'firstPartnerShare')::int=50;
  assert (sale->'lines'->1->>'firstPartnerShare')::int=0;
  assert (sale->'lines'->2->>'firstPartnerShare')::int=35;

  owner_mode_sale := (public.shop_write(mert,'order-by-seller-owner-profit',payload||jsonb_build_object('sellerId',firat,'reference','QA-owner-mode'))->>'id')::integer;
  perform public.shop_write(mert,'order-edit',payload||jsonb_build_object('id',owner_mode_sale,'revision',0,'reference','QA-owner-mode'));
  select value into sale from jsonb_array_elements(public.shop_read('state','{}')->'orders') where (value->>'id')::int=owner_mode_sale;
  assert (sale->>'sellerId')::int=firat and (sale->>'otherOwnerGetsProfit')::boolean;
  assert (sale->'lines'->0->>'firstPartnerShare')::int=100;
  assert (sale->'lines'->1->>'firstPartnerShare')::int=0;
  assert (sale->'lines'->2->>'firstPartnerShare')::int=35;
  assert (sale->>'cost')::int=60000;

  -- Existing lots can be tagged without making historical shares follow that tag.
  select jsonb_agg(x || jsonb_build_object('lotId',l.id) ||
    case when l.id=lot_key then jsonb_build_object('ownerId',mert) else '{}'::jsonb end)
    into first_lot from jsonb_array_elements(purchase_payload->'lines') x
    join squishy_shop.lots l on l.purchase_id=buy_id and l.product_id=(x->>'productId')::int;
  perform public.shop_write(firat,'purchase-edit-by-owner',purchase_payload||jsonb_build_object('id',buy_id,'revision',0,'lines',first_lot));
  perform public.shop_write(mert,'order-edit',payload||jsonb_build_object('id',sale_id,'revision',0));
  select value into sale from jsonb_array_elements(public.shop_read('state','{}')->'orders') where (value->>'id')::int=sale_id;
  assert (sale->>'sellerId')::int=firat and (sale->'lines'->0->>'firstPartnerShare')::int=100;
  assert (select owner_id from squishy_shop.lots where id=lot_key)=mert;
end
$test$;
rollback;
