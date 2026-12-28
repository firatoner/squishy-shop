-- Synthetic auth lifecycle and permissions fixture. Empty disposable DB only.
-- Password hashes and token hashes below are fabricated, not credentials.
begin;
set local plpgsql.check_asserts=on;
do $auth_hardening$
declare
  f integer; m integer; old_hash text:=repeat('a',64); other_hash text:=repeat('b',64);
  new_hash text:=repeat('c',64); salt text:=repeat('d',32); old_token text:=repeat('1',64);
  f_other text:=repeat('2',64); m_token text:=repeat('3',64); replacement text:=repeat('4',64);
  later_login text:=repeat('5',64); expired_token text:=repeat('6',64); future bigint:=extract(epoch from now()+interval '1 day')::bigint;
  response jsonb; relation record; rpc record;
begin
  -- RPC access from browser-facing DB roles must remain denied; app service only.
  for relation in select c.oid,c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where n.nspname='squishy_shop' and c.relkind='r' loop
    assert not has_table_privilege('anon',relation.oid,'SELECT,INSERT,UPDATE,DELETE'),format('anon table access %s',relation.relname);
    assert not has_table_privilege('authenticated',relation.oid,'SELECT,INSERT,UPDATE,DELETE'),format('authenticated table access %s',relation.relname);
  end loop;
  for rpc in select p.oid,n.nspname,p.proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname in ('squishy_shop','public') and p.proname like 'shop_%' loop
    assert not has_function_privilege('anon',rpc.oid,'EXECUTE'),format('anon RPC access %s.%s',rpc.nspname,rpc.proname);
    assert not has_function_privilege('authenticated',rpc.oid,'EXECUTE'),format('authenticated RPC access %s.%s',rpc.nspname,rpc.proname);
  end loop;

  f := (public.shop_auth('setup',jsonb_build_object('users',jsonb_build_array(
    jsonb_build_object('username','security_f','name','F','salt',salt,'passwordHash',old_hash),
    jsonb_build_object('username','security_m','name','M','salt',salt,'passwordHash',other_hash)),
    'tokenHash',old_token,'expiresAt',future))->>'id')::int;
  m := (public.shop_auth('credentials','{"username":"security_m"}')->>'id')::int;
  perform public.shop_auth('login',jsonb_build_object('id',f,'expectedPasswordHash',old_hash,'tokenHash',f_other,'expiresAt',future));
  perform public.shop_auth('login',jsonb_build_object('id',m,'expectedPasswordHash',other_hash,'tokenHash',m_token,'expiresAt',future));
  assert (public.shop_auth('session',jsonb_build_object('tokenHash',old_token))->'user'->>'id')::int=f;
  assert (public.shop_auth('session',jsonb_build_object('tokenHash',f_other))->'user'->>'id')::int=f;
  assert (public.shop_auth('session',jsonb_build_object('tokenHash',m_token))->'user'->>'id')::int=m;
  -- Password change uses verified current identity and stale hash is rejected.
  response:=public.shop_auth('password-change',jsonb_build_object('oldTokenHash',old_token,'expectedPasswordHash',other_hash,
    'salt',salt,'passwordHash',new_hash,'tokenHash',replacement,'expiresAt',future));
  assert response->>'changed'='false';
  response:=public.shop_auth('password-change',jsonb_build_object('oldTokenHash',old_token,'expectedPasswordHash',old_hash,
    'salt',salt,'passwordHash',new_hash,'tokenHash',replacement,'expiresAt',future));
  assert response->>'changed'='true';
  assert public.shop_auth('session',jsonb_build_object('tokenHash',old_token))->'user'='null'::jsonb;
  assert public.shop_auth('session',jsonb_build_object('tokenHash',f_other))->'user'='null'::jsonb;
  assert (public.shop_auth('session',jsonb_build_object('tokenHash',replacement))->'user'->>'id')::int=f;
  assert (public.shop_auth('session',jsonb_build_object('tokenHash',m_token))->'user'->>'id')::int=m;
  begin
    perform public.shop_auth('login',jsonb_build_object('id',f,'expectedPasswordHash',old_hash,'tokenHash',later_login,'expiresAt',future));
    raise exception 'Stale login minted a session after password change';
  exception when sqlstate 'P0001' then if SQLERRM='Stale login minted a session after password change' then raise; end if; end;
  perform public.shop_auth('login',jsonb_build_object('id',f,'expectedPasswordHash',new_hash,'tokenHash',later_login,'expiresAt',future));
  perform public.shop_auth('logout-all',jsonb_build_object('tokenHash',replacement));
  assert public.shop_auth('session',jsonb_build_object('tokenHash',replacement))->'user'='null'::jsonb;
  assert public.shop_auth('session',jsonb_build_object('tokenHash',later_login))->'user'='null'::jsonb;
  assert (public.shop_auth('session',jsonb_build_object('tokenHash',m_token))->'user'->>'id')::int=m;

  -- Rolling limiter ignores caller-supplied wall-clock buckets; no bucket reset bypass.
  assert (public.shop_auth('limit','{"key":"fixture-rolling","rolling":true,"window":1,"maximum":2}')->>'allowed')::boolean;
  assert (public.shop_auth('limit','{"key":"fixture-rolling","rolling":true,"window":999999999,"maximum":2}')->>'allowed')::boolean;
  assert not (public.shop_auth('limit','{"key":"fixture-rolling","rolling":true,"window":0,"maximum":2}')->>'allowed')::boolean;
  assert (select attempts from squishy_shop.rate_limits where key='fixture-rolling')=3;
  -- Force an aged bucket solely within disposable fixture and verify reset of real rolling window.
  update squishy_shop.rate_limits set bucket=extract(epoch from clock_timestamp()-interval '901 seconds')::bigint where key='fixture-rolling';
  assert (public.shop_auth('limit','{"key":"fixture-rolling","rolling":true,"maximum":2}')->>'allowed')::boolean;
  assert (select attempts from squishy_shop.rate_limits where key='fixture-rolling')=1;
  assert (public.shop_auth('limit','{"key":"fixture-legacy","window":10,"maximum":1}')->>'allowed')::boolean;
  assert not (public.shop_auth('limit','{"key":"fixture-legacy","window":9,"maximum":1}')->>'allowed')::boolean;
  assert (public.shop_auth('limit','{"key":"fixture-legacy","window":11,"maximum":1}')->>'allowed')::boolean;
  insert into squishy_shop.sessions(token_hash,member_id,expires_at) values(expired_token,m,now()-interval '1 day');
  insert into squishy_shop.rate_limits(key,bucket,attempts,updated_at) values('fixture-expired-limit',1,1,now()-interval '2 hours');
  assert public.shop_auth('session',jsonb_build_object('tokenHash',expired_token))->'user'='null'::jsonb;
  perform public.shop_auth('limit','{"key":"fixture-cleaner","rolling":true,"maximum":2}');
  assert not exists(select 1 from squishy_shop.sessions where token_hash=expired_token);
  assert not exists(select 1 from squishy_shop.rate_limits where key='fixture-expired-limit');
end
$auth_hardening$;
rollback;