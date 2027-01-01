-- 사람의 로그인, 기본 조직, 첫 설정(ADR-0011). roles 모드에서는 app_owner가 주인이다.
--
-- 이 표들에는 RLS를 걸지 않는다(ADR-0002 「행 수준 보안(RLS)」). 한 사람이 여러 조직에 속하고, 조직을 정하기 전에 읽는다.
-- 대신 app_user·app_system에 아무 권한도 주지 않는다. withTenant 안의 질의가 비밀번호 해시와 세션을 읽지 못한다.
-- 앱 전용 DB 로그인의 권한은 @sillplate/auth의 authGrants로 준다.
--
-- user, session, account, verification은 Better Auth가 읽고 쓴다. 열을 바꾸면 src/engine.ts의 이름 표도 함께 고친다.

CREATE TABLE core."user" (
  id uuid PRIMARY KEY,
  username text NOT NULL UNIQUE CHECK (username ~ '^[a-z0-9][a-z0-9_.-]{2,31}$'),
  name text NOT NULL,
  -- 이메일이 없는 계정은 <id>@noemail.invalid다. Better Auth가 이메일을 필수로 둔다.
  email text NOT NULL UNIQUE CHECK (email = lower(email)),
  -- 이 사람의 것임을 실제로 확인했다. 외부 계정 연결과 초대는 이것만 본다.
  email_verified boolean NOT NULL DEFAULT false,
  -- 옮겨 온 계정이 로그인에 쓰던 이메일이다. 확인한 적은 없다. 로그인 이름으로만 쓴다.
  email_sign_in boolean NOT NULL DEFAULT false,
  image text,
  role text NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE core.session (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES core."user" (id) ON DELETE CASCADE,
  -- 이 값만으로는 들어올 수 없다. AUTH_SECRET으로 서명한 쿠키만 받는다.
  token text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  ip_address text,
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX session_user_id_idx ON core.session (user_id);

-- 로그인 수단. 비밀번호는 provider_id가 credential이고 account_id가 user_id다. 외부 계정도 여기에 줄이 는다.
CREATE TABLE core.account (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES core."user" (id) ON DELETE CASCADE,
  provider_id text NOT NULL,
  account_id text NOT NULL,
  password text,
  access_token text,
  refresh_token text,
  id_token text,
  access_token_expires_at timestamptz,
  refresh_token_expires_at timestamptz,
  scope text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider_id, account_id)
);
CREATE INDEX account_user_id_idx ON core.account (user_id);

CREATE TABLE core.verification (
  id uuid PRIMARY KEY,
  identifier text NOT NULL,
  value text NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX verification_identifier_idx ON core.verification (identifier);

-- 기본 조직의 줄은 첫 설정이나 옮기기가 넣는다(ADR-0010 「기본 조직」). 여기서 넣지 않는다.
CREATE TABLE core.organization (
  id uuid PRIMARY KEY,
  slug text NOT NULL UNIQUE,
  name text NOT NULL,
  kind text NOT NULL DEFAULT 'team' CHECK (kind IN ('personal', 'team')),
  logo text,
  metadata text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE core.member (
  id uuid PRIMARY KEY,
  org_id uuid NOT NULL REFERENCES core.organization (id),
  user_id uuid NOT NULL REFERENCES core."user" (id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('owner', 'admin', 'member', 'guest')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, user_id)
);
CREATE INDEX member_user_id_idx ON core.member (user_id);

-- 한 번 쓰는 링크. 쓰면 줄을 지운다. 키의 원문은 어디에도 저장하지 않는다.
CREATE TABLE core.one_time_link (
  id uuid PRIMARY KEY,
  purpose text NOT NULL CHECK (purpose IN ('recovery')),
  user_id uuid NOT NULL REFERENCES core."user" (id) ON DELETE CASCADE,
  key_hash bytea NOT NULL UNIQUE CHECK (length(key_hash) = 32),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- 마지막에 낸 링크만 통한다.
  UNIQUE (purpose, user_id)
);

-- 이 설치의 상태. 늘 한 줄이다.
CREATE TABLE core.instance (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  -- 한 번 적히면 지우지 않는다. 관리자를 모두 지워도 첫 설정이 다시 열리지 않는다.
  setup_completed_at timestamptz,
  setup_key_hash bytea CHECK (length(setup_key_hash) = 32),
  setup_key_expires_at timestamptz,
  -- core의 로그인을 들이기 전부터 쓰던 서버다. 계정을 만들기 전에도 서비스의 토큰을 받는다.
  adopted_at timestamptz,
  sign_in_policy text NOT NULL DEFAULT 'password' CHECK (sign_in_policy IN ('password', 'password_and_second_factor')),
  CHECK ((setup_key_hash IS NULL) = (setup_key_expires_at IS NULL)),
  CHECK (setup_completed_at IS NULL OR setup_key_hash IS NULL)
);
-- core의 파일은 서비스의 마이그레이션보다 먼저 돈다. 지금 public에 표가 있으면 새로 설치한 서버가 아니다.
INSERT INTO core.instance (adopted_at)
SELECT CASE WHEN EXISTS (SELECT FROM pg_catalog.pg_tables WHERE schemaname = 'public') THEN now() END;
