-- Phase 1 financial guard regressions. Empty disposable PostgreSQL only.
-- Use Turkey business dates and roll back all synthetic records.
begin;
set local plpgsql.check_asserts=on;
do $phase_one$
declare
  f integer; m integer; prod integer; paid_prod integer; purchase integer; lot integer;
  sale integer; invalid_sale integer; peak_sale integer; refund_sale integer;
  rev integer; old_rev integer; payload jsonb; st jsonb; detail text;
  today date := (now() at time zone 'Europe/Istanbul')::date;
  bought date := (now() at time zone 'Europe/Istanbul')::date - 10;
  sold date := (now() at time zone 'Europe/Istanbul')::date - 8;
  packed date := (now() at time zone 'Europe/Istanbul')::date - 6;
  received date := (now() at time zone 'Europe/Istanbul')::date - 4;
  returned date := (now() at time zone 'Europe/Istanbul')::date - 2;
begin
  f := (public.shop_auth('setup','{"users":[{"username":"phase_f","name":"F","salt":"fixture","passwordHash":"fixture"},{"username":"phase_m","name":"M","salt":"fixture","passwordHash":"fixture"}],"tokenHash":"fixture","expiresAt":4102444800}')->>'id')::int;
  m := (public.shop_auth('credentials','{"username":"phase_m"}')->>'id')::int;
  prod := (public.shop_write(f,'product','{"name":"Phase 1 stock","dolapListPrice":60000,"gardropsListPrice":60000,"lowThreshold":0}')->>'id')::int;
  perform public.shop_write(f,'purchase-by-owner',jsonb_build_object('name','Stock','date',bought,'total',120000,'openingPayerId',f,
    'lines',jsonb_build_array(jsonb_build_object('productId',prod,'quantity',12,'unitCost',10000,'firstPartnerShare',50,'ownerId',null))));
  payload := jsonb_build_object('platform','Dolap','date',sold,'reference','Phase 1 sale','platformFee',0,'shipping',0,'packing',0,
    'lines',jsonb_build_array(jsonb_build_object('productId',prod,'quantity',1,'agreedPrice',20000)),'sellerId',f);
  sale := (public.shop_write(f,'order-by-seller',payload)->>'id')::int;
  select revision into old_rev from squishy_shop.orders where id=sale;
  begin
    perform public.shop_write(f,'order-status',jsonb_build_object('id',sale,'revision',old_rev,'status','cancelled','date',bought));
    raise exception 'Before-sale cancellation was accepted';
  exception when sqlstate 'P0001' then if SQLERRM='Before-sale cancellation was accepted' then raise; end if; end;
  assert (select status from squishy_shop.orders where id=sale)='pending';
  perform public.shop_write(f,'order-status',jsonb_build_object('id',sale,'revision',old_rev,'status','packed','date',packed));
  select revision into rev from squishy_shop.orders where id=sale;
  assert rev>old_rev,'legacy pack must advance optimistic version';
  begin
    perform public.shop_write(m,'receipt',jsonb_build_object('id',sale,'revision',old_rev,'recipientId',m,'date',received,'amount',20000));
    raise exception 'Stale receipt was accepted';
  exception when sqlstate 'P0001' then if SQLERRM='Stale receipt was accepted' then raise; end if; end;
  begin
    perform public.shop_write(f,'receipt',jsonb_build_object('id',sale,'revision',rev,'recipientId',m,'date',bought,'amount',20000));
    raise exception 'Before-sale receipt was accepted';
  exception when sqlstate 'P0001' then if SQLERRM='Before-sale receipt was accepted' then raise; end if; end;
  begin
    perform public.shop_write(f,'receipt',jsonb_build_object('id',sale,'revision',rev,'recipientId',m,'date',today+1,'amount',20000));
    raise exception 'Future actual receipt was accepted';
  exception when sqlstate 'P0001' then if SQLERRM='Future actual receipt was accepted' then raise; end if; end;
  assert not exists(select 1 from squishy_shop.cash where kind='receipt' and entity_id=sale);
  perform public.shop_write(m,'receipt',jsonb_build_object('id',sale,'revision',rev,'recipientId',m,'date',received,'amount',20000));
  select revision into old_rev from squishy_shop.orders where id=sale;
  assert old_rev>rev,'receipt must advance order optimistic version';
  begin
    perform public.shop_write(f,'order-edit',payload||jsonb_build_object('id',sale,'revision',rev,'date',returned));
    raise exception 'Stale edit after receipt was accepted';
  exception when sqlstate 'P0001' then if SQLERRM='Stale edit after receipt was accepted' then raise; end if; end;
  begin
    perform public.shop_write(f,'order-edit',payload||jsonb_build_object('id',sale,'revision',old_rev,'date',returned));
    raise exception 'Sale date was moved beyond the receipt';
  exception when sqlstate 'P0001' then if SQLERRM='Sale date was moved beyond the receipt' then raise; end if; end;
  begin
    perform public.shop_write(f,'order-status',jsonb_build_object('id',sale,'revision',old_rev,'status','cancelled','date',returned));
    raise exception 'Collected sale was cancelled without reversal';
  exception when sqlstate 'P0001' then if SQLERRM='Collected sale was cancelled without reversal' then raise; end if; end;
  begin
    perform public.shop_write(f,'order-status',jsonb_build_object('id',sale,'revision',old_rev,'status','returned','date',returned,'sellable',true));
    raise exception 'Collected sale was legacy-returned without refund evidence';
  exception when sqlstate 'P0001' then if SQLERRM='Collected sale was legacy-returned without refund evidence' then raise; end if; end;
  assert (select status from squishy_shop.orders where id=sale)='packed';
  assert (select amount from squishy_shop.cash where kind='receipt' and entity_id=sale)=20000;
  begin
    perform public.shop_write(f,'order-refund',jsonb_build_object('id',sale,'revision',old_rev,'date',packed-1,
      'lines',jsonb_build_array(jsonb_build_object('productId',prod,'quantity',1,'restocked',1,'amount',20000))));
    raise exception 'Before-pack/receipt refund was accepted';
  exception when sqlstate 'P0001' then if SQLERRM='Before-pack/receipt refund was accepted' then raise; end if; end;
  perform public.shop_write(f,'order-refund',jsonb_build_object('id',sale,'revision',old_rev,'date',returned,
    'lines',jsonb_build_array(jsonb_build_object('productId',prod,'quantity',1,'restocked',1,'amount',20000))));
  assert (select status from squishy_shop.orders where id=sale)='returned';
  st:=public.shop_read('state','{}');
  assert (select sum((value->>'amount')::bigint) from jsonb_array_elements(st->'cash') where (value->>'id')::int=sale and value->>'kind' in ('receipt','refund'))=0,'actual refund and receipt must net to zero';

  -- Historical peak and original bank payment survived the earlier cancellation.
  paid_prod := (public.shop_write(f,'product','{"name":"Paid historical stock","dolapListPrice":60000,"gardropsListPrice":60000,"lowThreshold":0}')->>'id')::int;
  purchase := (public.shop_write(f,'purchase-by-owner',jsonb_build_object('name','Paid','date',bought,'total',20000,
    'payment',jsonb_build_object('payerId',m,'date',bought),
    'lines',jsonb_build_array(jsonb_build_object('productId',paid_prod,'quantity',2,'unitCost',10000,'firstPartnerShare',50,'ownerId',null))))->>'id')::int;
  select id into lot from squishy_shop.lots where purchase_id=purchase;
  peak_sale := (public.shop_write(f,'order-by-seller',payload||jsonb_build_object('reference','Phase paid peak',
    'lines',jsonb_build_array(jsonb_build_object('productId',paid_prod,'quantity',2,'agreedPrice',20000))))->>'id')::int;
  select revision into rev from squishy_shop.orders where id=peak_sale;
  perform public.shop_write(f,'order-status',jsonb_build_object('id',peak_sale,'revision',rev,'status','cancelled','date',returned));
  assert (select remaining from squishy_shop.lots where id=lot)=2;
  select revision into rev from squishy_shop.purchases where id=purchase;
  begin
    perform public.shop_write(f,'purchase-edit-by-owner',jsonb_build_object('id',purchase,'revision',rev,'name','Paid','date',bought,'total',10000,
      'lines',jsonb_build_array(jsonb_build_object('lotId',lot,'productId',paid_prod,'quantity',1,'unitCost',10000,'firstPartnerShare',50,'ownerId',null))));
    raise exception 'Paid historical purchase and actual cash were rewritten';
  exception when sqlstate 'P0001' then if SQLERRM='Paid historical purchase and actual cash were rewritten' then raise; end if; end;
  assert (select quantity from squishy_shop.lots where id=lot)=2;
  assert (select amount from squishy_shop.cash where kind='purchase' and entity_id=purchase)=-20000;
end
$phase_one$;
rollback;