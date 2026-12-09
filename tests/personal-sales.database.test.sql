-- Run only on an empty test database after all migrations. Fixture rolls back.
begin;
set local plpgsql.check_asserts = on;

do $fixture$
declare
  first_id integer;
  second_id integer;
  product_id integer;
  order_id integer;
  reverse_order_id integer;
  normal_order_id integer;
  payload jsonb;
  state jsonb;
begin
  first_id := (public.shop_auth('setup', '{"users":[{"username":"qa_one","name":"QA One","salt":"fixture","passwordHash":"fixture"},{"username":"qa_two","name":"QA Two","salt":"fixture","passwordHash":"fixture"}],"tokenHash":"fixture","expiresAt":4102444800}')->>'id')::integer;
  second_id := (public.shop_auth('credentials','{"username":"qa_two"}')->>'id')::integer;
  product_id := (public.shop_write(first_id,'product','{"name":"Personal QA","dolapListPrice":60000,"gardropsListPrice":64000,"lowThreshold":0}')->>'id')::integer;
  perform public.shop_write(first_id,'purchase',jsonb_build_object('name','QA lot','date','2026-12-09','total',60000,'openingPayerId',first_id,
    'lines',jsonb_build_array(jsonb_build_object('productId',product_id,'quantity',3,'unitCost',20000,'firstPartnerShare',50))));
  payload := jsonb_build_object('platform','Dolap','date','2026-12-09','reference','personal-qa','platformFee',4000,'shipping',0,'packing',1000,
    'lines',jsonb_build_array(jsonb_build_object('productId',product_id,'quantity',1,'agreedPrice',55000)));
  normal_order_id := (public.shop_write(second_id,'order',payload||'{"reference":"normal-qa"}')->>'id')::integer;
  order_id := (public.shop_write(first_id,'order-personal',payload)->>'id')::integer;
  reverse_order_id := (public.shop_write(second_id,'order-personal',payload||'{"reference":"reverse-qa"}')->>'id')::integer;
  perform public.shop_write(second_id,'order-edit',payload||jsonb_build_object('id',order_id,'revision',0));
  state := public.shop_read('state','{}');
  assert exists(select 1 from jsonb_array_elements(state->'orders') r where (r->>'id')::int=order_id
    and (r->>'personalSellerId')::int=first_id and (r->'lines'->0->>'firstPartnerShare')::int=100
    and (r->>'cost')::int=20000 and (r->>'profit')::int=30000);
  assert exists(select 1 from jsonb_array_elements(state->'orders') r where (r->>'id')::int=reverse_order_id
    and (r->>'personalSellerId')::int=second_id and (r->'lines'->0->>'firstPartnerShare')::int=0);
  assert exists(select 1 from jsonb_array_elements(state->'orders') r where (r->>'id')::int=normal_order_id
    and not (r ? 'personalSellerId') and (r->'lines'->0->>'firstPartnerShare')::int=50);
  assert (state->'purchases'->0->'lines'->0->>'firstPartnerShare')::int=50;
  assert (state->'products'->0->>'stock')::int=0;
end
$fixture$;
rollback;
