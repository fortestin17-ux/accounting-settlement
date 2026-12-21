-- 0001: Settlement schema: members, records, settings, profiles, access requests, RLS

set check_function_bodies = off;
set search_path = public, extensions;



--
-- Name: _account(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public._account(p_id uuid) RETURNS TABLE(id uuid, email text, username text, display_name text, is_active boolean, role text)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select p.id, p.email, p.username, p.display_name, p.is_active, 'STAFF'::text
    from public.profiles p where p.id = p_id
  union all
  -- a login with no profile yet (new Google or sign-up login): still answers, so it can file a request
  select u.id, u.email,
         coalesce(nullif(u.raw_user_meta_data->>'username_requested', ''), split_part(u.email, '@', 1)),
         coalesce(u.raw_user_meta_data->>'display_name', u.raw_user_meta_data->>'full_name', u.email),
         true, 'STAFF'::text
    from auth.users u
   where u.id = p_id and not exists (select 1 from public.profiles p2 where p2.id = p_id)
  limit 1;
$$;


--
-- Name: _ensure_profile(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public._ensure_profile(p_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare u auth.users%rowtype; v_base text; v_user text; v_name text; n int := 0;
begin
  if exists (select 1 from public.profiles where id = p_id) then return; end if;
  select * into u from auth.users where id = p_id;
  if not found then return; end if;
  v_base := coalesce(nullif(trim(u.raw_user_meta_data->>'username_requested'), ''),
                     nullif(regexp_replace(split_part(lower(coalesce(u.email, '')), '@', 1), '[^a-z0-9._-]', '', 'g'), ''),
                     'user');
  v_user := left(v_base, 32);
  while exists (select 1 from public.profiles where lower(username) = lower(v_user)) loop
    n := n + 1;
    v_user := left(v_base, 28) || n::text;
  end loop;
  v_name := coalesce(nullif(trim(u.raw_user_meta_data->>'full_name'), ''), nullif(trim(u.raw_user_meta_data->>'name'), ''), v_user);
  insert into public.profiles (id, email, username, display_name, is_active)
  values (p_id, lower(u.email), v_user, v_name, true);
end $$;


--
-- Name: _find_user(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public._find_user(p_login text) RETURNS uuid
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare v_id uuid; v text := lower(trim(coalesce(p_login, '')));
begin
  select id into v_id from public.profiles where lower(username) = v or lower(email) = v limit 1;
  if v_id is null then select id into v_id from auth.users where lower(email) = v limit 1; end if;
  if v_id is null then
    select user_id into v_id from public.access_requests where lower(username) = v and status = 'pending' limit 1;
  end if;
  return v_id;
end $$;


--
-- Name: _members_profile_trg(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public._members_profile_trg() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  perform public._ensure_profile(new.user_id);
  return new;
end $$;


--
-- Name: _other_admins(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public._other_admins(p_id uuid) RETURNS integer
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select count(*)::int from public.members m
    join public.profiles p on p.id = m.user_id
   where m.is_admin and p.is_active and m.user_id <> p_id;
$$;


--
-- Name: deny_access_request(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.deny_access_request(p_user_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  update public.access_requests
     set status = 'rejected', reviewed_by = auth.uid(), reviewed_at = now()
   where user_id = p_user_id and status = 'pending';
end $$;


--
-- Name: get_my_access(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_my_access() RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select jsonb_build_object(
    'id', a.id, 'email', a.email, 'username', a.username, 'displayName', a.display_name,
    'role', a.role, 'isActive', a.is_active,
    'isAdmin', public.is_admin(),
    'isMember', public.is_member(),
    'employeeId', m.employee_id, 'employeeCode', m.employee_code)
  from public._account(auth.uid()) a
  left join public.members m on m.user_id = a.id;
$$;


--
-- Name: is_admin(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.is_admin() RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select exists (select 1 from public.members m
                   join public.profiles p on p.id = m.user_id
                  where m.user_id = auth.uid() and m.is_admin and p.is_active);
$$;


--
-- Name: is_member(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.is_member() RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select exists (select 1 from public.members m
                   join public.profiles p on p.id = m.user_id
                  where m.user_id = auth.uid() and p.is_active);
$$;


--
-- Name: list_access_requests(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.list_access_requests() RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select case when public.is_admin() then
    coalesce((select jsonb_agg(jsonb_build_object(
        'userId', r.user_id,
        'email', case when coalesce(r.email, a.email) like '%@users.noemail.invalid' then null else coalesce(r.email, a.email) end,
        'username', case when coalesce(r.email, a.email) like '%@users.noemail.invalid' then coalesce(r.username, a.username) else null end,
        'displayName', coalesce(r.full_name, a.display_name),
        'requestedAt', r.requested_at) order by r.requested_at)
      from public.access_requests r
      join public._account(r.user_id) a on true
      where r.status = 'pending'), '[]'::jsonb)
  else '[]'::jsonb end;
$$;


--
-- Name: list_members(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.list_members() RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select case when public.is_admin() then
    coalesce((
      select jsonb_agg(jsonb_build_object(
          'email', a.email, 'username', a.username, 'displayName', a.display_name,
          'isAdmin', coalesce(m.is_admin, false),
          'employeeId', m.employee_id, 'employeeCode', m.employee_code) order by a.username)
      from public.members m
      join public._account(m.user_id) a on true
      where a.is_active
    ), '[]'::jsonb)
  else '[]'::jsonb end;
$$;


--
-- Name: login_email(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.login_email(p_login text) RETURNS text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select email from public.profiles where lower(username) = lower(trim(p_login)) and is_active limit 1;
$$;


--
-- Name: my_code(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.my_code() RETURNS text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select m.employee_code from public.members m
    join public.profiles p on p.id = m.user_id
   where m.user_id = auth.uid() and p.is_active;
$$;


--
-- Name: remove_member(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.remove_member(p_login text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare v_id uuid;
begin
  if auth.uid() is not null and not public.is_admin() then raise exception 'admin only'; end if;
  v_id := public._find_user(p_login);
  if v_id is null then raise exception 'no account %', p_login; end if;
  if exists (select 1 from public.members where user_id = v_id and is_admin)
     and public._other_admins(v_id) = 0 then
    raise exception 'last_admin_protected';
  end if;
  delete from public.members where user_id = v_id;
end $$;


--
-- Name: request_access(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.request_access() RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare v_email text; v_name text; v_username text;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  perform public._ensure_profile(auth.uid());
  select lower(u.email),
         coalesce(u.raw_user_meta_data->>'full_name', u.raw_user_meta_data->>'name'),
         nullif(trim(u.raw_user_meta_data->>'username_requested'), '')
    into v_email, v_name, v_username
    from auth.users u where u.id = auth.uid();
  if v_email like '%@users.noemail.invalid' then v_email := null; else v_username := null; end if;
  insert into public.access_requests (user_id, email, full_name, username, requested_at, status, reviewed_by, reviewed_at)
  values (auth.uid(), v_email, v_name, v_username, now(), 'pending', null, null)
  on conflict (user_id) do update
    set email = excluded.email, full_name = excluded.full_name, username = excluded.username,
        requested_at = now(), status = 'pending', reviewed_by = null, reviewed_at = null
    where public.access_requests.status <> 'approved';
end $$;


--
-- Name: set_member(text, integer, text, boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.set_member(p_login text, p_employee_id integer, p_code text, p_admin boolean DEFAULT false) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare v_id uuid;
begin
  if auth.uid() is not null and not public.is_admin() then raise exception 'admin only'; end if;
  v_id := public._find_user(p_login);
  if v_id is null then raise exception 'no account %', p_login; end if;
  if not coalesce(p_admin, false)
     and exists (select 1 from public.members where user_id = v_id and is_admin)
     and public._other_admins(v_id) = 0 then
    raise exception 'last_admin_protected';
  end if;
  insert into public.members (user_id, employee_id, employee_code, is_admin)
  values (v_id, p_employee_id, p_code, coalesce(p_admin, false))
  on conflict (user_id) do update
    set employee_id = excluded.employee_id, employee_code = excluded.employee_code, is_admin = excluded.is_admin;
  update public.access_requests
     set status = 'approved', reviewed_by = auth.uid(), reviewed_at = now()
   where user_id = v_id and status = 'pending';
end $$;


--
-- Name: touch(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.touch() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
begin
  new.updated_at := clock_timestamp();
  new.updated_by := auth.uid();
  return new;
end $$;


--
-- Name: username_available(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.username_available(p_username text) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select not (exists (select 1 from public.profiles where lower(username) = lower(trim(p_username)))
           or exists (select 1 from public.access_requests
                       where status = 'pending' and lower(username) = lower(trim(p_username))));
$$;




--
-- Name: access_requests; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.access_requests (
    user_id uuid NOT NULL,
    requested_at timestamp with time zone DEFAULT now() NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    reviewed_by uuid,
    reviewed_at timestamp with time zone,
    email text,
    full_name text,
    username text,
    CONSTRAINT access_requests_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'approved'::text, 'rejected'::text])))
);


--
-- Name: app_settings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.app_settings (
    key text NOT NULL,
    value jsonb NOT NULL,
    admin_only boolean DEFAULT true NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_by uuid DEFAULT auth.uid()
);


--
-- Name: members; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.members (
    user_id uuid NOT NULL,
    employee_id integer,
    employee_code text,
    is_admin boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: profiles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.profiles (
    id uuid NOT NULL,
    email text,
    username text NOT NULL,
    display_name text NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: records; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.records (
    collection text NOT NULL,
    id bigint NOT NULL,
    employee_codes text[] DEFAULT '{}'::text[] NOT NULL,
    data jsonb NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_by uuid DEFAULT auth.uid(),
    deleted_at timestamp with time zone,
    CONSTRAINT records_collection_check CHECK ((collection = ANY (ARRAY['employees'::text, 'incentives'::text, 'fbSettlements'::text, 'personalPayments'::text, 'bookingFees'::text, 'drivers'::text, 'sydneyJobs'::text, 'sydLedger'::text, 'externalSystems'::text, 'linkedDashboards'::text])))
);


--
-- Name: access_requests access_requests_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.access_requests
    ADD CONSTRAINT access_requests_pkey PRIMARY KEY (user_id);


--
-- Name: app_settings app_settings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.app_settings
    ADD CONSTRAINT app_settings_pkey PRIMARY KEY (key);


--
-- Name: members members_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.members
    ADD CONSTRAINT members_pkey PRIMARY KEY (user_id);


--
-- Name: profiles profiles_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.profiles
    ADD CONSTRAINT profiles_pkey PRIMARY KEY (id);


--
-- Name: records records_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.records
    ADD CONSTRAINT records_pkey PRIMARY KEY (collection, id);


--
-- Name: access_requests_username_pending_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX access_requests_username_pending_uq ON public.access_requests USING btree (lower(username)) WHERE ((username IS NOT NULL) AND (status = 'pending'::text));


--
-- Name: ix_records_codes; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_records_codes ON public.records USING gin (employee_codes);


--
-- Name: profiles_username_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX profiles_username_uq ON public.profiles USING btree (lower(username));


--
-- Name: ux_members_employee; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX ux_members_employee ON public.members USING btree (employee_id) WHERE (employee_id IS NOT NULL);


--
-- Name: app_settings app_settings_touch; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER app_settings_touch BEFORE UPDATE ON public.app_settings FOR EACH ROW EXECUTE FUNCTION public.touch();


--
-- Name: members members_profile; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER members_profile BEFORE INSERT ON public.members FOR EACH ROW EXECUTE FUNCTION public._members_profile_trg();


--
-- Name: records records_touch; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER records_touch BEFORE UPDATE ON public.records FOR EACH ROW EXECUTE FUNCTION public.touch();


--
-- Name: access_requests access_requests_reviewed_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.access_requests
    ADD CONSTRAINT access_requests_reviewed_by_fkey FOREIGN KEY (reviewed_by) REFERENCES auth.users(id);


--
-- Name: access_requests access_requests_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.access_requests
    ADD CONSTRAINT access_requests_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;


--
-- Name: members members_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.members
    ADD CONSTRAINT members_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;


--
-- Name: profiles profiles_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.profiles
    ADD CONSTRAINT profiles_id_fkey FOREIGN KEY (id) REFERENCES auth.users(id) ON DELETE CASCADE;


--
-- Name: access_requests; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.access_requests ENABLE ROW LEVEL SECURITY;

--
-- Name: app_settings; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.app_settings ENABLE ROW LEVEL SECURITY;

--
-- Name: app_settings app_settings_anon_brand_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY app_settings_anon_brand_read ON public.app_settings FOR SELECT TO anon USING (((key = 'brand'::text) AND (NOT admin_only)));


--
-- Name: app_settings app_settings_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY app_settings_insert ON public.app_settings FOR INSERT TO authenticated WITH CHECK (( SELECT public.is_admin() AS is_admin));


--
-- Name: app_settings app_settings_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY app_settings_read ON public.app_settings FOR SELECT TO authenticated USING ((( SELECT public.is_admin() AS is_admin) OR ((NOT admin_only) AND ( SELECT public.is_member() AS is_member))));


--
-- Name: app_settings app_settings_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY app_settings_update ON public.app_settings FOR UPDATE TO authenticated USING (( SELECT public.is_admin() AS is_admin)) WITH CHECK (( SELECT public.is_admin() AS is_admin));


--
-- Name: members; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.members ENABLE ROW LEVEL SECURITY;

--
-- Name: members members_self_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY members_self_read ON public.members FOR SELECT TO authenticated USING ((user_id = ( SELECT auth.uid() AS uid)));


--
-- Name: profiles; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

--
-- Name: records; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.records ENABLE ROW LEVEL SECURITY;

--
-- Name: records records_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY records_insert ON public.records FOR INSERT TO authenticated WITH CHECK ((( SELECT public.is_admin() AS is_admin) OR ((collection = ANY (ARRAY['incentives'::text, 'fbSettlements'::text, 'personalPayments'::text, 'bookingFees'::text])) AND (( SELECT public.my_code() AS my_code) = ANY (employee_codes)) AND (COALESCE((data ->> 'status'::text), 'pending'::text) <> 'approved'::text) AND (COALESCE((data ->> 'manager1Check'::text), ''::text) = ''::text) AND (COALESCE((data ->> 'completionCheck'::text), ''::text) = ''::text) AND (COALESCE((data ->> 'manager2Check'::text), ''::text) = ''::text))));


--
-- Name: records records_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY records_read ON public.records FOR SELECT TO authenticated USING ((( SELECT public.is_admin() AS is_admin) OR ((collection = ANY (ARRAY['employees'::text, 'incentives'::text, 'fbSettlements'::text, 'personalPayments'::text, 'bookingFees'::text])) AND (( SELECT public.my_code() AS my_code) = ANY (employee_codes)))));


--
-- Name: records records_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY records_update ON public.records FOR UPDATE TO authenticated USING ((( SELECT public.is_admin() AS is_admin) OR ((collection = ANY (ARRAY['incentives'::text, 'fbSettlements'::text, 'personalPayments'::text, 'bookingFees'::text])) AND (( SELECT public.my_code() AS my_code) = ANY (employee_codes)) AND (COALESCE((data ->> 'status'::text), 'pending'::text) <> 'approved'::text) AND (COALESCE((data ->> 'manager1Check'::text), ''::text) = ''::text) AND (COALESCE((data ->> 'completionCheck'::text), ''::text) = ''::text) AND (COALESCE((data ->> 'manager2Check'::text), ''::text) = ''::text)))) WITH CHECK ((( SELECT public.is_admin() AS is_admin) OR ((collection = ANY (ARRAY['incentives'::text, 'fbSettlements'::text, 'personalPayments'::text, 'bookingFees'::text])) AND (( SELECT public.my_code() AS my_code) = ANY (employee_codes)) AND (COALESCE((data ->> 'status'::text), 'pending'::text) <> 'approved'::text) AND (COALESCE((data ->> 'manager1Check'::text), ''::text) = ''::text) AND (COALESCE((data ->> 'completionCheck'::text), ''::text) = ''::text) AND (COALESCE((data ->> 'manager2Check'::text), ''::text) = ''::text))));


--
-- Name: SCHEMA public; Type: ACL; Schema: -; Owner: -
--



--
-- Name: FUNCTION _account(p_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public._account(p_id uuid) FROM PUBLIC;


--
-- Name: FUNCTION _ensure_profile(p_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public._ensure_profile(p_id uuid) FROM PUBLIC;


--
-- Name: FUNCTION _find_user(p_login text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public._find_user(p_login text) FROM PUBLIC;


--
-- Name: FUNCTION _members_profile_trg(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public._members_profile_trg() FROM PUBLIC;


--
-- Name: FUNCTION _other_admins(p_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public._other_admins(p_id uuid) FROM PUBLIC;


--
-- Name: FUNCTION deny_access_request(p_user_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.deny_access_request(p_user_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.deny_access_request(p_user_id uuid) TO authenticated;


--
-- Name: FUNCTION get_my_access(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.get_my_access() FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_my_access() TO authenticated;


--
-- Name: FUNCTION is_admin(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.is_admin() FROM PUBLIC;
GRANT ALL ON FUNCTION public.is_admin() TO authenticated;


--
-- Name: FUNCTION is_member(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.is_member() FROM PUBLIC;
GRANT ALL ON FUNCTION public.is_member() TO authenticated;


--
-- Name: FUNCTION list_access_requests(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.list_access_requests() FROM PUBLIC;
GRANT ALL ON FUNCTION public.list_access_requests() TO authenticated;


--
-- Name: FUNCTION list_members(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.list_members() FROM PUBLIC;
GRANT ALL ON FUNCTION public.list_members() TO authenticated;


--
-- Name: FUNCTION login_email(p_login text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.login_email(p_login text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.login_email(p_login text) TO anon;
GRANT ALL ON FUNCTION public.login_email(p_login text) TO authenticated;


--
-- Name: FUNCTION my_code(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.my_code() FROM PUBLIC;
GRANT ALL ON FUNCTION public.my_code() TO authenticated;


--
-- Name: FUNCTION remove_member(p_login text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.remove_member(p_login text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.remove_member(p_login text) TO authenticated;


--
-- Name: FUNCTION request_access(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.request_access() FROM PUBLIC;
GRANT ALL ON FUNCTION public.request_access() TO authenticated;


--
-- Name: FUNCTION set_member(p_login text, p_employee_id integer, p_code text, p_admin boolean); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.set_member(p_login text, p_employee_id integer, p_code text, p_admin boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION public.set_member(p_login text, p_employee_id integer, p_code text, p_admin boolean) TO authenticated;


--
-- Name: FUNCTION touch(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.touch() FROM PUBLIC;


--
-- Name: FUNCTION username_available(p_username text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.username_available(p_username text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.username_available(p_username text) TO anon;
GRANT ALL ON FUNCTION public.username_available(p_username text) TO authenticated;


--
-- Name: TABLE app_settings; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,UPDATE ON TABLE public.app_settings TO authenticated;
GRANT SELECT ON TABLE public.app_settings TO anon;


--
-- Name: TABLE members; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT ON TABLE public.members TO authenticated;


--
-- Name: TABLE records; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,UPDATE ON TABLE public.records TO authenticated;


--
-- PostgreSQL database dump complete
--


