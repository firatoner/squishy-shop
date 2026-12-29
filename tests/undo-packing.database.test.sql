begin;
set local plpgsql.check_asserts=on;
do $test$
declare f integer; m integer; product integer; box integer; lot integer; sale integer; other integer; rev integer; d date := current_date; payload jsonb; stock_before integer; cash_before bigint; err text;
begin
 f := (public.shop_auth('setup','{"users":[{"username":"undo_f","name":"F","salt":"fixture","passwordHash":"fixture"},{"username":"undo_m","name":"M","salt":"fixture","passwordHash":"fixture"}],"tokenHash":"fixture","expiresAt":4102444800}')->>'id')::integer;
 m := (public.shop_auth('credentials','{"username":"undo_m"}')->>'id')::integer;
 product := (public.shop_write(f,'product','{"name":"Undo fixture","dolapListPrice":60000,"gardropsListPrice":60000,"lowThreshold":0}')->>'id')::integer;
 perform public.shop_write(f,'purchase-by-owner',jsonb_build_object('name','Stock','date',d,'total',100000,'openingPayerId',f,'lines',jsonb_build_array(jsonb_build_object('productId',product,'quantity',10,'unitCost',10000,'firstPartnerShare',50,'ownerId',null))));
 box := (public.shop_inventory_write(f,'packaging-material',jsonb_build_object('name','Kutu','lowThreshold',0,'perOrder',1,'date',d))->>'id')::integer;
 lot := (public.shop_inventory_write(f,'packaging-purchase',jsonb_build_object('materialId',box,'quantity',3,'totalCost',1000,'payerId',m,'date',d))->>'id')::integer;
 payload := jsonb_build_object('platform','Gardrops','date',d,'reference','Undo fixture 1','platformFee',0,'shipping',0,'packing',0,'sellerId',f,'lines',jsonb_build_array(jsonb_build_object('productId',product,'quantity',1,'agreedPrice',20000)),'packagingSelection',jsonb_build_array(jsonb_build_object('materialId',box,'quantity',1)));
 sale := (public.shop_write(f,'order-by-seller',payload)->>'id')::integer;
 other := (public.shop_write(m,'order-by-seller',payload||jsonb_build_object('reference','Undo fixture 2'))->>'id')::integer;
 select sum(remaining) into stock_before from squishy_shop.lots where product_id=product;
 cash_before := (public.shop_read('state','{}')->'summary'->>'cashBalance')::bigint;
 perform public.shop_write(f,'order-status',jsonb_build_object('id',sale,'status','packed','date',d));
 perform public.shop_write(m,'order-status',jsonb_build_object('id',other,'status','packed','date',d));
 select revision into rev from squishy_shop.orders where id=sale;
 perform public.shop_write(f,'order-status',jsonb_build_object('id',sale,'revision',rev,'status','pending','date',d));
 assert (select status='pending' and packing=0 and revision=rev+1 from squishy_shop.orders where id=sale);
 assert (select packed_date is null from squishy_shop.order_packaging_plans where order_id=sale);
 assert not exists(select 1 from squishy_shop.order_packaging_allocations where order_id=sale);
 assert (select quantity from squishy_shop.packaging_materials where id=box)=2;
 assert (select remaining=2 and remaining_cost=666 from squishy_shop.packaging_purchase_lots where id=lot);
 assert (select sum(quantity)=0 from squishy_shop.packaging_movements where order_id=sale);
 assert (select sum(remaining) from squishy_shop.lots where product_id=product)=stock_before;
 assert (public.shop_read('state','{}')->'summary'->>'cashBalance')::bigint=cash_before;
 assert squishy_shop.known_packed_day(sale) is null;
 assert exists(select 1 from squishy_shop.financial_corrections where entity_id=sale and action='order-status');
 begin
   perform public.shop_write(f,'order-status',jsonb_build_object('id',sale,'revision',rev,'status','pending','date',d));
   raise exception 'duplicate undo accepted';
 exception when sqlstate 'P0001' then get stacked diagnostics err=pg_exception_detail; assert err='409'; end;
 perform public.shop_write(f,'order-status',jsonb_build_object('id',sale,'status','packed','date',d));
 assert (select quantity from squishy_shop.packaging_materials where id=box)=1;
 assert (select sum(quantity)=-1 from squishy_shop.packaging_movements where order_id=sale);
 perform public.shop_write(f,'receipt',jsonb_build_object('id',sale,'amount',20000,'recipientId',f,'date',d));
 select revision into rev from squishy_shop.orders where id=sale;
 begin
   perform public.shop_write(f,'order-status',jsonb_build_object('id',sale,'revision',rev,'status','pending','date',d));
   raise exception 'collected undo accepted';
 exception when sqlstate 'P0001' then get stacked diagnostics err=pg_exception_detail; assert err='409'; end;
 assert (select quantity from squishy_shop.packaging_materials where id=box)=1;
end $test$;
rollback;
