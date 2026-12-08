-- core 스키마 권한과 테넌트 RLS 도우미(ADR-0002 「행 수준 보안」, ADR-0005 「RLS와 DB 역할」, ADR-0008 「DB 모드」).
-- roles 모드에서는 실행기가 SET ROLE app_owner로 이 파일을 실행하므로 함수 소유자는 app_owner다.

DO $$
BEGIN
  IF (SELECT mode FROM core.db_mode) = 'roles' THEN
    GRANT USAGE ON SCHEMA core TO app_user, app_system;
  END IF;
END
$$;

-- 테넌트 테이블에 RLS를 켜고 정책 tenant_isolation을 (다시) 만든다. 두 번 불러도 된다.
-- 호출자 권한으로 실행되므로 테이블 소유자만 부를 수 있다.
-- app.org_id는 set_config(..., true)가 트랜잭션 끝에 빈 문자열로 남기므로 NULLIF로 NULL(아무 행도 안 보임)로 바꾼다.
-- search_path를 고정해 정책 식의 함수·연산자가 pg_catalog로 해석되고, %s로 넣는 regclass가 항상 스키마를 붙여 출력되게 한다.
CREATE OR REPLACE FUNCTION core.enable_tenant_rls(tbl regclass) RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  db_mode text := (SELECT m.mode FROM core.db_mode m);
  cond text := $c$org_id = NULLIF(current_setting('app.org_id', true), '')::uuid$c$;
  seq regclass;
BEGIN
  IF db_mode IS NULL THEN
    RAISE EXCEPTION 'core.db_mode가 없습니다. core 마이그레이션을 먼저 실행하세요.';
  END IF;
  -- app.system 우회는 single 모드에서만 둔다. roles 모드는 app_system 역할(BYPASSRLS)로 우회한다.
  IF db_mode = 'single' THEN
    cond := '(' || cond || $c$) OR current_setting('app.system', true) = 'on'$c$;
  END IF;
  EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', tbl);
  EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', tbl);
  EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %s', tbl);
  EXECUTE format('CREATE POLICY tenant_isolation ON %s USING (%s) WITH CHECK (%s)', tbl, cond, cond);
  IF db_mode = 'roles' THEN
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %s TO app_user, app_system', tbl);
    -- serial·identity 열의 시퀀스(테이블 열에 묶인 시퀀스)도 써야 INSERT가 된다.
    FOR seq IN
      SELECT d.objid::regclass FROM pg_depend d JOIN pg_class s ON s.oid = d.objid
      WHERE d.classid = 'pg_class'::regclass AND d.refclassid = 'pg_class'::regclass
        AND d.refobjid = tbl AND d.deptype IN ('a', 'i') AND s.relkind = 'S'
    LOOP
      EXECUTE format('GRANT USAGE ON SEQUENCE %s TO app_user, app_system', seq);
    END LOOP;
  END IF;
END
$$;
