begin;

-- Session expiry and stale rate-limit cleanup do not touch financial data.
create index if not exists rate_limits_updated_at_idx on squishy_shop.rate_limits(updated_at);

create or replace function public.shop_auth(p_action text, p_data jsonb)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  member squishy_shop.members%rowtype;
  input_user jsonb;
  bucket_number bigint;
  attempt_count integer;
begin
  case p_action
    when 'session' then
      select m.* into member
      from squishy_shop.sessions s join squishy_shop.members m on m.id = s.member_id
      where s.token_hash = p_data->>'tokenHash' and s.expires_at > now();
      return jsonb_build_object(
        'user', case when member.id is not null then jsonb_build_object('id',member.id,'username',member.username,'name',member.name) end,
        'needsSetup', not exists (select 1 from squishy_shop.members)
      );
    when 'limit' then
      -- Bound cleanup and skip rows another request is modifying.
      delete from squishy_shop.rate_limits where key in (
        select key from squishy_shop.rate_limits where updated_at < now() - interval '1 hour'
        order by updated_at limit 100 for update skip locked
      );
      delete from squishy_shop.sessions where token_hash in (
        select token_hash from squishy_shop.sessions where expires_at <= now()
        order by expires_at limit 100 for update skip locked
      );
      bucket_number := case when (p_data->>'rolling')::boolean is true
        then floor(extract(epoch from clock_timestamp()))::bigint else (p_data->>'window')::bigint end;
      insert into squishy_shop.rate_limits as limits (key,bucket,attempts)
      values (p_data->>'key',bucket_number,1)
      on conflict (key) do update set
        bucket = case when (p_data->>'rolling')::boolean is true then
          case when excluded.bucket >= limits.bucket + 900 then excluded.bucket else limits.bucket end
          else greatest(excluded.bucket,limits.bucket) end,
        attempts = case when (p_data->>'rolling')::boolean is true then
          case when excluded.bucket >= limits.bucket + 900 then 1 else least(limits.attempts,1000000) + 1 end
          else case when excluded.bucket > limits.bucket then 1 else least(limits.attempts,1000000) + 1 end end,
        updated_at = now()
      returning attempts into attempt_count;
      return jsonb_build_object('allowed', attempt_count <= (p_data->>'maximum')::integer);
    when 'clear-limit' then
      delete from squishy_shop.rate_limits where key = p_data->>'key';
      return '{}'::jsonb;
    when 'setup' then
      lock table squishy_shop.members in share row exclusive mode;
      if exists (select 1 from squishy_shop.members) then
        raise exception using errcode='P0001', message='Kurulum zaten tamamlandı.', detail='409';
      end if;
      if jsonb_array_length(p_data->'users') <> 2 then
        raise exception using errcode='P0001', message='Kurulum için iki kullanıcı gerekli.', detail='400';
      end if;
      for input_user in select value from jsonb_array_elements(p_data->'users')
      loop
        insert into squishy_shop.members (username,name,salt,password_hash)
        values (input_user->>'username',input_user->>'name',input_user->>'salt',input_user->>'passwordHash')
        returning * into member;
      end loop;
      select * into member from squishy_shop.members order by id limit 1;
      insert into squishy_shop.sessions (token_hash, member_id, expires_at)
      values (p_data->>'tokenHash', member.id, to_timestamp((p_data->>'expiresAt')::double precision));
    when 'credentials' then
      select * into member from squishy_shop.members where username = p_data->>'username';
      if member.id is null then return null; end if;
      return jsonb_build_object('id',member.id,'username',member.username,'name',member.name,'salt',member.salt,'passwordHash',member.password_hash);
    when 'login' then
      select * into member from squishy_shop.members where id = (p_data->>'id')::integer for update;
      if p_data ? 'expectedPasswordHash' and member.password_hash is distinct from p_data->>'expectedPasswordHash' then
        raise exception using errcode='P0001', message='Oturum değişti. Yeniden giriş yapın.', detail='409';
      end if;
      if member.id is null then
        raise exception using errcode='P0001', message='Kullanıcı bulunamadı.', detail='404';
      end if;
      delete from squishy_shop.sessions where expires_at <= now();
      insert into squishy_shop.sessions (token_hash, member_id, expires_at)
      values (p_data->>'tokenHash', member.id, to_timestamp((p_data->>'expiresAt')::double precision));
    when 'password-change' then
      -- Derive identity from the currently valid session, never client-provided member id.
      -- Login takes the same member lock: a stale credential check cannot mint a new session.
      select m.* into member from squishy_shop.members m
      where m.id = (select s.member_id from squishy_shop.sessions s
        where s.token_hash=p_data->>'oldTokenHash' and s.expires_at>now()) for update;
      if member.id is null or member.password_hash is distinct from p_data->>'expectedPasswordHash'
        or not exists(select 1 from squishy_shop.sessions s where s.token_hash=p_data->>'oldTokenHash'
          and s.member_id=member.id and s.expires_at>now()) then
        return jsonb_build_object('changed',false);
      end if;
      if coalesce(p_data->>'salt','') !~ '^[0-9a-f]{32}$'
        or coalesce(p_data->>'passwordHash','') !~ '^[0-9a-f]{64}$'
        or coalesce(p_data->>'tokenHash','') !~ '^[0-9a-f]{64}$' then
        raise exception using errcode='P0001', message='Geçersiz işlem.', detail='400';
      end if;
      update squishy_shop.members set salt=p_data->>'salt', password_hash=p_data->>'passwordHash' where id=member.id;
      delete from squishy_shop.sessions where member_id=member.id;
      insert into squishy_shop.sessions(token_hash,member_id,expires_at)
        values(p_data->>'tokenHash',member.id,to_timestamp((p_data->>'expiresAt')::double precision));
      return jsonb_build_object('changed',true);
    when 'logout-all' then
      select m.* into member from squishy_shop.members m
      where m.id=(select s.member_id from squishy_shop.sessions s where s.token_hash=p_data->>'tokenHash'
        and s.expires_at>now()) for update;
      if member.id is not null and exists(select 1 from squishy_shop.sessions s
        where s.token_hash=p_data->>'tokenHash' and s.member_id=member.id and s.expires_at>now()) then
        delete from squishy_shop.sessions where member_id=member.id;
      end if;
      return '{}'::jsonb;
    when 'logout' then
      delete from squishy_shop.sessions where token_hash = p_data->>'tokenHash';
      return '{}'::jsonb;
    else
      raise exception using errcode='P0001', message='Geçersiz işlem.', detail='400';
  end case;
  return jsonb_build_object('id',member.id,'username',member.username,'name',member.name);
end $$;

revoke all on function public.shop_auth(text,jsonb) from public, anon, authenticated;
grant execute on function public.shop_auth(text,jsonb) to service_role;

commit;
