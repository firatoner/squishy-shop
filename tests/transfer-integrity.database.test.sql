-- Synthetic only: transfer allocations are bookkeeping links, not a second payment.
begin;
set local plpgsql.check_asserts=on;
do $test$
declare
  f integer; m integer; prod integer; sale integer; t integer; second_t integer;
  snap jsonb; proof jsonb; links jsonb; old_links jsonb; payload jsonb; n integer;
  amount_before bigint; cash_before bigint; rev integer;
begin
  f := (public.shop_auth('setup','{"users":[{"username":"alloc_f","name":"Firat","salt":"fixture","passwordHash":"fixture"},{"username":"alloc_m","name":"Mert","salt":"fixture","passwordHash":"fixture"}],"tokenHash":"fixture","expiresAt":4102444800}')->>'id')::integer;
  m := (public.shop_auth('credentials','{"username":"alloc_m"}')->>'id')::integer;
  prod := (public.shop_write(f,'product','{"name":"Fixture Stock","dolapListPrice":20000,"gardropsListPrice":20000,"lowThreshold":0}')->>'id')::integer;
  perform public.shop_write(f,'purchase-by-owner',jsonb_build_object('name','Fixture','date','2026-12-01','total',10000,'openingPayerId',f,'lines',jsonb_build_array(jsonb_build_object('productId',prod,'quantity',1,'unitCost',10000,'firstPartnerShare',50,'ownerId',f))));
  sale := (public.shop_write(m,'order-by-seller',jsonb_build_object('sellerId',m,'platform','Dolap','date','2026-12-02','reference','Fixture','platformFee',0,'shipping',0,'packing',0,'lines',jsonb_build_array(jsonb_build_object('productId',prod,'quantity',1,'agreedPrice',20000))))->>'id')::integer;
  perform public.shop_write(m,'order-status',jsonb_build_object('id',sale,'status','packed','date','2026-12-02'));
  perform public.shop_write(m,'receipt',jsonb_build_object('id',sale,'amount',20000,'date','2026-12-03','recipientId',m));
  t := (public.shop_partnership_write(m,'partner-transfer',jsonb_build_object('senderId',m,'recipientId',f,'date','2026-12-04','amount',16000,'note','Fixture existing'))->>'id')::integer;
  second_t := (public.shop_partnership_write(m,'partner-transfer',jsonb_build_object('senderId',m,'recipientId',f,'date','2026-12-04','amount',4000,'note','Second'))->>'id')::integer;
  select sum(amount) into amount_before from squishy_shop.partner_transfers;
  select sum(amount) into cash_before from squishy_shop.cash;
  links:=jsonb_build_array(jsonb_build_object('orderId',sale,'amount',12000));
  proof:=jsonb_build_array(jsonb_build_object('orderId',sale,'total',15000,'eligibleDate','2026-12-03'));
  snap:=public.shop_read('state','{}');
  payload:=jsonb_build_object('id',t,'allocations',links,'expectedAllocations','[]'::jsonb,'allocationSnapshot',snap,'allocationLimits',proof);
  perform public.shop_partnership_write(f,'partner-transfer-allocate',payload);
  assert (select amount from squishy_shop.transfer_orders where transfer_id=t and order_id=sale)=12000;
  assert (select sum(amount) from squishy_shop.partner_transfers)=amount_before;
  assert (select sum(amount) from squishy_shop.cash)=cash_before;
  begin
    perform public.shop_partnership_write(f,'partner-transfer-allocate',payload);
    raise exception 'stale allocation unexpectedly succeeded';
  exception when sqlstate 'P0001' then if SQLERRM='stale allocation unexpectedly succeeded' then raise; end if;
  end;
  snap:=public.shop_read('state','{}');
  begin
    perform public.shop_partnership_write(f,'partner-transfer-allocate',jsonb_build_object('id',second_t,'allocations',jsonb_build_array(jsonb_build_object('orderId',sale,'amount',3001)),'expectedAllocations','[]'::jsonb,'allocationSnapshot',snap,'allocationLimits',proof));
    raise exception 'overallocation unexpectedly succeeded';
  exception when sqlstate 'P0001' then if SQLERRM='overallocation unexpectedly succeeded' then raise; end if;
  end;
  perform public.shop_partnership_write(f,'partner-transfer-allocate',jsonb_build_object('id',second_t,'allocations',jsonb_build_array(jsonb_build_object('orderId',sale,'amount',3000)),'expectedAllocations','[]'::jsonb,'allocationSnapshot',snap,'allocationLimits',proof));
  assert (select sum(amount) from squishy_shop.transfer_orders where order_id=sale)=15000;
  select revision into rev from squishy_shop.orders where id=sale;
  begin
    perform public.shop_write(m,'order-refund',jsonb_build_object('id',sale,'revision',rev,'date','2026-12-05','lines',jsonb_build_array(jsonb_build_object('productId',prod,'quantity',1,'restocked',0,'amount',1000))));
    raise exception 'linked refund unexpectedly succeeded';
  exception when sqlstate 'P0001' then if SQLERRM='linked refund unexpectedly succeeded' then raise; end if;
  end;
  perform public.shop_partnership_write(f,'partner-transfer-allocate',jsonb_build_object('id',t,'allocations','[]'::jsonb,'expectedAllocations',links,'allocationSnapshot',public.shop_read('state','{}'),'allocationLimits','[]'::jsonb));
  assert (select count(*) from squishy_shop.transfer_orders where transfer_id=t)=0;
  assert (select sum(amount) from squishy_shop.partner_transfers)=amount_before;
  assert (select sum(amount) from squishy_shop.cash)=cash_before;
end
$test$;
rollback;
