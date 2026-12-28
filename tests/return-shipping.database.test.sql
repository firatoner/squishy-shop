-- Test only on an empty disposable database. All writes roll back.
begin;
set local plpgsql.check_asserts=on;
do $return_shipping$
declare
  firat integer; mert integer; product integer; sale_m integer; sale_f integer; partial_sale integer;
  payload jsonb; state jsonb; snapshot jsonb; revision integer; previous_cash bigint; day date := current_date;
begin
  firat := (public.shop_auth('setup','{"users":[{"username":"qa_f","name":"F","salt":"fixture","passwordHash":"fixture"},{"username":"qa_m","name":"M","salt":"fixture","passwordHash":"fixture"}],"tokenHash":"fixture","expiresAt":4102444800}')->>'id')::int;
  mert := (public.shop_auth('credentials','{"username":"qa_m"}')->>'id')::int;
  product := (public.shop_write(firat,'product','{"name":"Shared","dolapListPrice":60000,"gardropsListPrice":60000,"lowThreshold":0}')->>'id')::int;
  perform public.shop_write(firat,'purchase-by-owner',jsonb_build_object('name','Shared stock','date',day,'total',60000,'openingPayerId',firat,
    'lines',jsonb_build_array(jsonb_build_object('productId',product,'quantity',6,'unitCost',10000,'firstPartnerShare',50,'ownerId',null))));
  payload := jsonb_build_object('platform','Dolap','date',day,'reference','QA-return-Mert','netAfterShipping',19000,'platformFee',0,'shipping',0,'packing',0,
    'lines',jsonb_build_array(jsonb_build_object('productId',product,'quantity',1,'agreedPrice',20000)));
  sale_m := (public.shop_write(firat,'order-by-seller',payload||jsonb_build_object('sellerId',mert))->>'id')::int;
  sale_f := (public.shop_write(mert,'order-by-seller',payload||jsonb_build_object('sellerId',firat,'reference','QA-return-Firat'))->>'id')::int;
  previous_cash := (public.shop_read('state','{}')->'summary'->>'cashBalance')::bigint;
  -- Shared item sold by Mert, but Fırat paid: seller responsibility defaults Mert.
  perform public.shop_write(firat,'order-status',jsonb_build_object('id',sale_m,'date',day,'status','cancelled','returnShippingAmount',5099,'returnShippingPayerId',firat));
  assert (select first_partner_share from squishy_shop.return_shipping_costs where order_id=sale_m)=0;
  assert (select payer_id from squishy_shop.return_shipping_costs where order_id=sale_m)=firat;
  -- Fırat is actual seller even though Mert created the sale.
  perform public.shop_write(mert,'order-status',jsonb_build_object('id',sale_f,'date',day,'status','cancelled','returnShippingAmount',1000,'returnShippingPayerId',firat));
  assert (select first_partner_share from squishy_shop.return_shipping_costs where order_id=sale_f)=100;
  -- An explicit shared adjustment is independent from seller or payer.
  select o.revision into revision from squishy_shop.orders o where id=sale_m;
  perform public.shop_write(firat,'order-return-shipping',jsonb_build_object('id',sale_m,'revision',revision,'date',day,'returnShippingAmount',501,'returnShippingPayerId',mert,'returnShippingShare',50));
  assert exists(select 1 from squishy_shop.return_shipping_costs where order_id=sale_m and first_partner_share=50 and amount=501);
  begin
    perform public.shop_write(firat,'order-return-shipping',jsonb_build_object('id',sale_m,'revision',revision,'date',day,'returnShippingAmount',501,'returnShippingPayerId',mert,'returnShippingShare',50));
    raise exception 'stale revision accepted';
  exception when sqlstate 'P0001' then
    if sqlerrm='stale revision accepted' then raise; end if;
  end;
  assert (select count(*) from squishy_shop.return_shipping_costs)=3;
  state := public.shop_read('state','{}');
  assert (state->'summary'->>'cashBalance')::bigint=previous_cash-6600;
  assert (select sum((value->>'amount')::int) from jsonb_array_elements(state->'cash') where value->>'kind'='sale-cost')=-6600;
  select value into snapshot from jsonb_array_elements(state->'orders') where (value->>'id')::int=sale_m;
  assert jsonb_array_length(snapshot->'returnShippingCosts')=2;
  assert (snapshot->>'profit')::int=-5600;

  -- A partial refund adds a fee; neither original order.shipping nor refund is replaced.
  partial_sale := (public.shop_write(firat,'order-by-seller',payload||jsonb_build_object('sellerId',mert,'reference','QA-return-partial','netAfterShipping',38000,
    'lines',jsonb_build_array(jsonb_build_object('productId',product,'quantity',2,'agreedPrice',20000))))->>'id')::int;
  perform public.shop_write(firat,'order-status',jsonb_build_object('id',partial_sale,'date',day,'status','packed'));
  perform public.shop_write(firat,'receipt',jsonb_build_object('id',partial_sale,'date',day,'recipientId',mert,'amount',38000));
  select o.revision into revision from squishy_shop.orders o where id=partial_sale;
  perform public.shop_write(firat,'order-refund',jsonb_build_object('id',partial_sale,'revision',revision,'date',day,'returnShippingAmount',1500,'returnShippingPayerId',firat,
    'lines',jsonb_build_array(jsonb_build_object('productId',product,'quantity',1,'restocked',1,'amount',19000))));
  assert (select status from squishy_shop.orders where id=partial_sale)='packed';
  assert (select first_partner_share from squishy_shop.return_shipping_costs where order_id=partial_sale)=0;
  assert (select shipping from squishy_shop.orders where id=partial_sale)=0;
  assert (select sum(amount) from squishy_shop.order_refunds r join squishy_shop.order_lines l on l.id=r.order_line_id where l.order_id=partial_sale)=19000;
end
$return_shipping$;
rollback;
