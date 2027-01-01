-- 2단계 인증과 패스키(ADR-0012). 권한은 0001과 같다: app_user와 app_system에 주지 않고, 앱 로그인에는 authGrants로 준다.

-- 비밀번호만으로는 들어올 수 없는 계정. 켜져 있는 동안 core.account.password의 앞에 `second-factor:`를 붙여 둔다.
-- 이 열을 모르는 앞 버전으로 되돌려도 그 계정의 비밀번호가 맞지 않게 된다.
ALTER TABLE core."user" ADD COLUMN second_factor boolean NOT NULL DEFAULT false;

ALTER TABLE core.session
  -- 2단계 인증을 거쳐 만든 세션. 거쳐야 하는 사람의 세션이 아니면 없는 것으로 본다. 앞 버전이 만든 세션은 false다.
  ADD COLUMN second_factor boolean NOT NULL DEFAULT false,
  -- 비밀번호와 2단계 인증을 마지막으로 확인한 때. 보안 설정을 바꾸려면 10분 안이어야 한다. 옛 쿠키에서 옮겨 온 세션은 NULL이다.
  ADD COLUMN confirmed_at timestamptz;

CREATE TABLE core.totp (
  user_id uuid PRIMARY KEY REFERENCES core."user" (id) ON DELETE CASCADE,
  -- SECRET_ENCRYPTION_KEYS로 암호화한 값(ADR-0004 「DB에 저장하는 비밀값」).
  secret text NOT NULL,
  -- 마지막에 받은 코드의 30초 번호. 같거나 앞선 코드는 받지 않는다.
  last_step bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 쓰면 줄을 지운다. 원문은 만들 때 한 번만 보인다.
CREATE TABLE core.recovery_code (
  user_id uuid NOT NULL REFERENCES core."user" (id) ON DELETE CASCADE,
  code_hash bytea NOT NULL CHECK (length(code_hash) = 32),
  PRIMARY KEY (user_id, code_hash)
);

CREATE TABLE core.passkey (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES core."user" (id) ON DELETE CASCADE,
  credential_id text NOT NULL UNIQUE,
  public_key bytea NOT NULL,
  counter bigint NOT NULL,
  transports text[] NOT NULL DEFAULT '{}',
  -- 등록한 주소의 호스트. PUBLIC_URL의 호스트가 바뀌면 쓸 수 없다.
  rp_id text NOT NULL,
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz
);
CREATE INDEX passkey_user_id_idx ON core.passkey (user_id);

-- 이미 로그인에 쓴 패스키 challenge. 같은 서명을 두 번 받지 않는다. 기한이 지난 줄은 새 줄을 넣을 때 지운다.
CREATE TABLE core.used_challenge (
  challenge text PRIMARY KEY,
  expires_at timestamptz NOT NULL
);

-- 링크를 쓸 때 2단계 인증까지 지운다(`admin reset-link --reset-2fa`).
ALTER TABLE core.one_time_link ADD COLUMN reset_second_factor boolean NOT NULL DEFAULT false;
