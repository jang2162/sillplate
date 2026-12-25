-- 이미 데이터가 있는 서비스가 core를 들일 때 쓰는 권한 도우미(ADR-0010 「데이터가 있는 테이블을 바꾸는 순서」, 「앱 전용 DB 로그인」).
-- 두 함수 모두 호출자 권한으로 실행된다. search_path를 고정하는 까닭은 0001의 core.enable_tenant_rls와 같다.

-- RLS를 켜기 전에 withTenant·withSystem이 테이블을 쓸 수 있게 app_user·app_system에 권한만 준다. 두 번 불러도 된다.
-- 정책은 만들지 않으므로 core.enable_tenant_rls를 부르기 전에는 조직끼리 격리되지 않는다.
-- single 모드에는 역할이 없어 아무것도 하지 않는다.
CREATE FUNCTION core.grant_tenant_access(tbl regclass) RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  db_mode text := (SELECT m.mode FROM core.db_mode m);
  seq regclass;
BEGIN
  IF db_mode IS NULL THEN
    RAISE EXCEPTION 'core.db_mode가 없습니다. core 마이그레이션을 먼저 실행하세요.';
  END IF;
  -- 로그인 테이블처럼 조직과 무관한 테이블을 통째로 열면 비밀번호 해시까지 읽힌다. 그런 테이블은 열 단위로 GRANT한다.
  IF NOT EXISTS (SELECT FROM pg_attribute a WHERE a.attrelid = tbl AND a.attname = 'org_id' AND NOT a.attisdropped) THEN
    RAISE EXCEPTION '%에 org_id 열이 없습니다. 조직과 무관한 테이블은 필요한 열만 GRANT SELECT (열, …)로 여세요.', tbl;
  END IF;
  IF db_mode <> 'roles' THEN
    RETURN;
  END IF;
  EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %s TO app_user, app_system', tbl);
  FOR seq IN
    SELECT d.objid::regclass FROM pg_depend d JOIN pg_class s ON s.oid = d.objid
    WHERE d.classid = 'pg_class'::regclass AND d.refclassid = 'pg_class'::regclass
      AND d.refobjid = tbl AND d.deptype IN ('a', 'i') AND s.relkind = 'S'
  LOOP
    EXECUTE format('GRANT USAGE ON SEQUENCE %s TO app_user, app_system', seq);
  END LOOP;
END
$$;

-- 이미 만든 로그인을 앱(serve) 전용으로 쓸 수 있게 한다. 마이그레이션을 실행한 로그인으로 부른다.
-- INHERIT FALSE라 withTenant·withSystem 밖에서 조직 테이블을 부르면 권한 오류가 난다.
CREATE FUNCTION core.grant_app_login(login regrole) RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF (SELECT m.mode FROM core.db_mode m) IS DISTINCT FROM 'roles' THEN
    RAISE EXCEPTION '앱 로그인 분리는 DB 모드가 roles 모드일 때만 할 수 있습니다.';
  END IF;
  IF (SELECT r.rolsuper OR r.rolbypassrls FROM pg_roles r WHERE r.oid = login) THEN
    RAISE EXCEPTION '%은(는) RLS를 우회하는 역할(SUPERUSER 또는 BYPASSRLS)입니다.', login;
  END IF;
  EXECUTE format('GRANT app_user, app_system TO %s WITH INHERIT FALSE, SET TRUE', login);
  EXECUTE format('GRANT USAGE ON SCHEMA core TO %s', login);
  -- serve가 DB 모드와 미적용 마이그레이션을 확인할 때 읽는다.
  EXECUTE format('GRANT SELECT ON core.db_mode, core.schema_migrations TO %s', login);
END
$$;
