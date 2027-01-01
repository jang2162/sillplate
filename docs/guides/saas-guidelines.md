# SaaS 배포 지침

- 결정과 미정 항목의 목록은 「결정 사항과 미결정 사항」의 「요약」에 있다.
- 미정: 「엣지: CloudFront vs Cloudflare」, 「DB 구성 (RDS vs Aurora)」, 「클라우드 선택」, 서비스별 가격 숫자

---

## 0. 핵심 원칙

1. **오픈소스 + 셀프호스팅 지원.** 모든 앱은 공개 저장소에서 빌드해 단독으로 운영할 수 있어야 한다.
2. **셀프호스팅에서 기능 제한 없음.** 코드에서 기능을 막지 않는다. 과금 대상은 *운영자(우리)가 비용을 부담하는 자원*뿐이다.
3. **라이선스 구분 없음, 과금 단위는 앱 유형으로 정한다.** 개인/단체 라이선스를 나누지 않는다. 대신 앱마다 과금 단위를 하나 정한다.
   - **팀 모델**(협업 도구): 기본 인원 + 추가 seat → 「가격·결제」
   - **개인 모델**(협업이 필요 없는 단순 도구): 사용자 1명 단위 정액 + 자원 한도 → 「개인 단위 모델」
4. **조직 관리 기능은 기본 제공.** SSO(SAML/OIDC), SCIM, 2FA, 패스키를 상위 플랜 전용으로 묶지 않는다("SSO tax" 없음).
5. **외부 SaaS 연동은 모두 선택 의존성.** Stripe, PostHog, Sentry 등이 없어도 앱은 정상 동작해야 한다. 셀프호스트에서는 no-op 어댑터를 쓴다.
6. **서비스마다 독립 브랜드.** 도메인, 계정·조직, 이메일 발송 도메인, 공개 저장소, 상표가 서비스별로 따로다. 구독·결제 화면도 각 서비스 안에서 제공한다(「UI 배치」). 결제·플랜·인프라 같은 내부 운영(`platform`)만 공용이다(「브랜드별로 나뉘는 것과 공용인 것」). 서비스 간 번들은 없다.
7. **사이드 프로젝트 규모로 시작.** 고정 비용을 최소화하고, 인프라 확장(Multi-AZ, Aurora, EKS, 추가 리전 등)은 실제 규모와 정해 둔 기준에 따라 결정한다.

---

## 1. 라이선스·오픈소스 정책

| 항목 | 결정 | 상태 |
|---|---|---|
| 코드 라이선스 | **MIT** — 저장소 전체에 단일 라이선스. 사용 제한을 두지 않는다 | 결정됨 |
| 기여 정책 | **DCO** — 외부 기여자의 커밋에 `Signed-off-by` (`git commit -s`), DCO 봇으로 PR 검사. 저장소 멤버의 커밋은 면제 | 결정됨 |
| 상표 정책 | 서비스마다 `TRADEMARK.md`. 제품명·로고로 하는 상업 호스팅과 공식 서비스 오인 사용 금지. 출원은 하지 않음 | 결정됨 (「셀프호스트판 이름·상표」) |
| 저장소 구성 | 공개 `sillplate`(공통 패키지, 문서에서는 역할 이름 core로 부름) + 서비스별 공개 저장소 + 비공개 `platform` (「저장소 구성」) | 결정됨 |

- MIT이므로 SDK·클라이언트 라이브러리에 별도 라이선스를 둘 필요가 없다.
- 경쟁 호스팅을 막는 수단은 **상표뿐**이다. 상표 정책과 셀프호스트판 이름(「셀프호스트판 이름·상표」)을 첫 공개 릴리스 전에 확정한다.
- MIT 코드는 저작권 표시만 남기면 다른 라이선스로 재배포할 수 있으므로, 향후 방향을 바꿔도 기존 기여 코드를 쓸 수 있다. CLA 없이 DCO로 충분한 이유다.
- **의존성 라이선스 확인:** 앱에 포함하는 라이브러리는 MIT·Apache·BSD 등 허용형을 우선한다. AGPL·소스 공개형·유료 라이선스 구성 요소는 셀프호스트 필수 의존성으로 넣지 않는다.

---

## 2. 과금 경계 판단 기준

새 기능을 추가할 때 아래 질문으로 과금 여부를 정한다.

```
Q1. 셀프호스트 운영자가 자기 인프라만으로 이 기능을 돌릴 수 있는가?
    └─ 예 → 셀프호스트에서 제한 없음. 클라우드에서는 seat 요금에 포함
    └─ 아니오 → Q2
Q2. 우리가 외부 비용(트래픽, API, 저장 공간, 발송)을 부담하는가?
    └─ 예 → 클라우드에서 사용량 한도 또는 종량 과금
         셀프호스트에서는 운영자가 자기 키/인프라를 연결하면 동작
```

| 자원 | 셀프호스트 | 클라우드 |
|---|---|---|
| 이메일·SMS·푸시 발송 | 운영자의 SMTP/공급자 키 사용 | 플랜별 한도, 초과분 종량 |
| LLM/AI 호출 | 운영자 API 키(BYOK) | 크레딧 또는 BYOK |
| 파일 스토리지 | 운영자의 S3 호환 스토리지 | seat당 기본 용량 + 추가 |
| 외부 연동 릴레이(웹훅 프록시 등) | 직접 실행 | 포함 |
| 백업·보존 기간 | 운영자 책임 | 플랜별 보존 기간 |

---

## 3. 가격·결제

### 3.1 seat 정의 (결정: 활성 멤버 기준)

| 대상 | seat 포함 여부 |
|---|---|
| 활성 멤버 | 포함 |
| 초대 후 미가입 | 미포함 |
| N일 이상 비활성 / SCIM 비활성화 | 미포함 (fair billing) |
| 게스트·외부 협업자 | 미포함 또는 별도 저가 seat |
| 봇·서비스 계정·API 토큰 | 미포함, 개수 한도 |

- 비활성 기준 일수 N `[미정]`

### 3.2 플랜 구조 (결정: 원가 구조 기반)

**요금 공식**

```
월 요금 = 플랜 기본 요금 + max(0, 활성 멤버 수 − 플랜 포함 seat) × 플랜별 seat 단가
```

**원가에 따라 요금 구성을 정한다**

| 원가 성격 | 예시 | 회수하는 곳 |
|---|---|---|
| 조직 공용 자원 | 공유 저장 공간, 워크스페이스 단위 처리(인덱싱·동기화·백업), 감사 로그 보관, 연동 실행 | 기본 요금 |
| seat 비례 자원 | 사용자별 처리량, 개인 저장 공간, 사용자별 알림·이메일 | seat 단가 |

| 앱의 원가 구조 | 기본 요금 | seat 단가 |
|---|---|---|
| 공용 자원 비중이 큼 | 높게 | 낮게 |
| seat 비례 비중이 큼 | 없거나 낮게 | 높게 |

앱마다 어느 쪽인지는 「앱별 과금 모델 분류」의 표에서 정한다.

**플랜별 포함 seat 차등 (예시 구조)**

| 플랜 | 기본 요금 | 포함 seat | 추가 seat 단가 | 공용 자원 한도 |
|---|---|---|---|---|
| Starter | 낮음 | 적음 | 기준 단가 | 작음 |
| Team | 중간 | 중간 | 기준보다 조금 낮게 | 중간 |
| Business | 높음 | 많음 | 더 낮게 | 큼 |

**규칙**
1. 플랜 차이는 **포함 seat 수, seat 단가, 공용 자원 한도** 세 가지뿐이다. 기능으로 차등을 두지 않는다.
2. 플랜 사이의 교차점(하위 플랜 + 추가 seat가 상위 플랜보다 비싸지는 인원)에서는 상위 플랜을 자동으로 제안한다.
3. seat는 그대로인데 공용 자원만 넘치면 seat가 아니라 **상위 플랜 전환 또는 자원 애드온**(저장 공간 추가 팩 등)으로 처리한다.
4. 활성 멤버가 포함 seat보다 적어도 기본 요금은 그대로다. 추가 seat 요금만 활성 인원으로 계산한다.
5. 셀프서비스 플랜은 3개 이내로 둔다. 그 이상은 엔터프라이즈 견적으로 넘긴다.
6. 월간 / 연간 결제(연간 할인).

**미정:** 플랜별 기본 포함 인원, 셀프서비스 결제 상한 인원, 가격 숫자 `[미정]`

### 3.2A 무료·체험 (결정, 팀 모델)

- **상시 무료 플랜 없음.** 무료로 쓰려는 팀은 셀프호스트로 안내한다.
- **카드 없는 14일 체험**을 Team 플랜으로 제공한다.
- 체험이 끝나면 **읽기 전용**으로 전환하고, 이후 일정은 「결제 실패 라이프사이클」의 일정(D+14 이후)과 같다.
- 데이터 내보내기는 어느 단계에서든 항상 가능하다.
- 오픈소스·비영리·교육 특별 프로그램은 두지 않는다.
- 개인 모델(「개인 단위 모델」)은 상시 Free 플랜을 둔다. 팀 모델과 정책이 다르다.

### 3.3 인원 증감 정산

- **증가**: 즉시 반영하고 남은 기간만큼 일할 청구
- **감소**: 다음 결제 주기부터 반영
- **연간 계약**: 분기별 또는 연말에 실제 인원으로 정산(true-up) `[미정]`

### 3.4 결제 실패 라이프사이클

```mermaid
stateDiagram-v2
    [*] --> Active
    Active --> PastDue: 결제 실패
    PastDue --> Active: 재시도 성공
    PastDue --> Grace: 재시도 N회 실패 (D+7)
    Grace --> ReadOnly: D+14
    ReadOnly --> Suspended: D+30
    Suspended --> Deleted: D+90 (사전 고지 후)
    Grace --> Active: 결제
    ReadOnly --> Active: 결제
    Suspended --> Active: 결제
    Deleted --> [*]
```

각 단계로 넘어갈 때 조직 소유자와 결제 담당자에게 이메일로 알린다.

**단계별 기간 (결정)**

| 단계 | 기간 | 고객이 겪는 일 |
|---|---|---|
| 재결제 시도 | D+0 ~ D+7 | 정상 사용, 결제 수단 확인 배너 |
| 유예 | D+7 ~ D+14 | 정상 사용, 배너 강조, 관리자 이메일 |
| 읽기 전용 | D+14 ~ D+30 | 조회·내보내기만 가능 |
| 정지 | D+30 ~ D+90 | 로그인 시 결제 화면과 데이터 내보내기만 노출 |
| 삭제 | D+90 이후 | 삭제 30일 전, 7일 전 이메일 알림 |

- 어느 단계에서든 결제하면 즉시 정상으로 돌아간다.
- 카드 재결제 시도와 결제 실패 이메일은 MoR이 처리하고, 우리는 MoR 웹훅을 받아 `platform`에서 접근 단계를 진행한다.
- 팀 모델 체험 종료는 "읽기 전용" 단계부터 같은 일정을 따른다(「무료·체험」).
- 개인 모델은 정지·삭제 대신 **Free로 강등**하고, 한도를 넘는 데이터는 읽기 전용으로 둔다(「개인 모델 결제 세부」).

### 3.5 결제 경로·세금 (결정: 해외 MoR로 시작)

- **한국 법인은 Stripe 계정을 직접 열 수 없다.** MoR은 한국 사업자도 정산받을 수 있다(예: Polar는 Stripe Connect Express로 한국 정산 지원).
- **1단계:** 해외 MoR(Polar 또는 Paddle) 하나로 해외·국내 결제를 모두 받는다. MoR 선택은 결제 연동 구현 시 수수료·심사 조건을 비교해 정한다 `[미정]`.
- **2단계(국내 기업 수요가 생기면):** 국내 PG(카드)·계좌이체 + 전자세금계산서 경로를 어댑터로 추가한다.
- **구조:** 구독 상태의 기준은 `platform` 컨트롤 플레인이 갖고, 결제 서비스(MoR, 국내 PG, AWS Marketplace)는 어댑터로 붙인다.
- 해외 법인 + Stripe는 해외 매출이 커진 뒤 검토한다.
- 사업자 등록, 통신판매업 신고, 부가세(해외 매출 영세율 등) 처리 → **세무사 확인 필요**
- 청약철회·환불 정책 명시(전자상거래법)

---

## 3B. 개인 단위 모델 (협업이 필요 없는 단순 도구)

### 3B.1 적용 기준

서비스를 기획할 때 아래 질문으로 과금 모델을 정한다.

| 질문 | 예 → | 아니오 → |
|---|---|---|
| 여러 사용자가 같은 데이터를 함께 보거나 편집하는가? | 팀 모델 | 다음 질문 |
| 공유 링크나 댓글 정도의 가벼운 공유만 있는가? | 개인 모델 + 공유 기능 무료 | 개인 모델 |

- 개인 모델 서비스도 **다른 조직에 초대받아** 쓸 수 있다(「조직에서 쓰는 경우와 데이터 소유권」). 개인·조직 라이선스 구분은 없다.
- 나중에 협업 기능이 생기면 팀 모델로 바꾸지 않고 `팀 애드온`을 붙인다. 기존 개인 구독자의 가격을 지키기 위해서다.

### 3B.2 개인 모델 플랜 구조 (결정)

| 플랜 | 내용 | 가격 |
|---|---|---|
| Free | 모든 기능 + 자원 한도(저장 공간, 처리량, 보존 기간) | 0 |
| Pro | 모든 기능 + 높은 자원 한도 | 월 / 연 정액 `[미정]` |
| 크레딧(선택) | 원가 변동이 큰 서비스만. Pro 포함분 초과 시 구매 또는 BYOK | 종량 `[미정]` |

**Free·체험 방식은 서비스 특징에 따라 둘 중 하나를 고른다** (「앱별 과금 모델 분류」의 표에 기록)

| 방식 | 내용 | 맞는 서비스 |
|---|---|---|
| A. 넉넉한 상시 Free | Free 한도를 넉넉히. 체험 없음 | 사용자당 원가가 낮은 단순 도구 |
| B. 적은 상시 Free + Pro 체험 | Free 한도는 작게, Pro를 카드 없이 일정 기간 체험. 끝나면 Free로 복귀 | 사용자당 원가가 큰 도구(AI, 대용량 처리 등), 많이 써 봐야 가치가 보이는 도구 |

**가격 규칙**
- **Free 한도:** 원가에서 거꾸로 계산한다. Free 사용자 1명의 월 원가가 무시할 수 있는 수준이 되게 한다. 한도에 닿으면 기능을 막지 않고 "이번 달 사용량 소진" 안내 후 다음 달 대기 또는 Pro 전환.
- **Pro 가격:** Pro 사용자 1명 월 원가(결제 수수료 포함) × 배수를 하한선으로 두고, 비슷한 도구의 시장 가격대에 맞춘다. **달러 기준**, 현지 통화 표시는 MoR 기능을 쓴다.
- **연간 할인:** 약 2개월 무료(약 17%).
- **크레딧:** 원가 변동이 큰 서비스에만 둔다. Pro 포함분은 매월 초기화, 추가 구매분은 12개월 유효, BYOK 시 차감 없음.

**원칙**
- 기능으로 등급을 나누지 않고 **자원 한도로만 차등**을 둔다.
- Free 사용자도 데이터 내보내기는 항상 가능하다.
- 번들 상품은 두지 않는다. 서비스는 서로 독립된 브랜드다(「핵심 원칙」의 "서비스마다 독립 브랜드").
- 평생 라이선스는 기본 상품으로 두지 않는다.
- 셀프호스트 사용자를 위한 후원 채널을 둔다(GitHub Sponsors, Polar 등).

### 3B.3 개인 모델 결제 세부

- **소액 결제 수수료.** 건당 고정 수수료 비중이 커지므로 연간 결제를 기본 노출한다.
- **학생 할인, 지역별 가격(PPP): 고려하지 않는다.**
- **다운그레이드.** 한도를 넘는 데이터는 삭제하지 않고 읽기 전용으로 둔다. 새로 생성하는 것만 막는다.
- **모바일 앱이 있다면.** 앱스토어 결제 정책과 수수료 때문에 웹 결제와 가격·정책을 따로 검토한다.
- **어뷰징.** Free 다중 계정 → 자원 한도와 rate limit으로 대응하고, 기능을 잠그지 않는다.

### 3B.4 조직에서 쓰는 경우와 데이터 소유권 (결정)

개인·조직 라이선스 구분이 없으므로, 서비스를 쓰는 방법은 두 가지다.

| 이용 방식 | 설명 | 데이터 소유자 |
|---|---|---|
| 개인 조직 | 가입 시 자동으로 생기는 자기 조직(seat 1)에서 사용 | 본인 |
| 초대받은 조직 | 다른 조직(회사 등)에 초대받아 그 조직에서 사용. 조직이 비용을 냄 | **그 조직의 소유자** |

- **데이터 소유권은 데이터가 있는 조직의 소유자가 가진다.**
- 조직 사이에 데이터를 옮기는 기능은 **만들지 않는다.**
- 조직 데이터를 내보낸 뒤 개인 조직으로 가져가는 것은 기술적으로 가능하다. **그 작업의 책임은 작업자에게 있다.** 이용약관에 명시한다(법률 검토).
- 이를 뒷받침하기 위해
  - 내보내기 작업은 **감사 로그**에 남긴다(누가, 언제, 무엇을).
  - 내보내기 권한은 **역할로 제어**한다. 기본값은 멤버 허용, 조직 소유자가 관리자 전용으로 바꿀 수 있다.
- 조직 관리 기본 기능(SSO, SCIM, 2FA 강제, 감사 로그)은 팀 모델과 동일하게 제공한다. 조직이라고 추가 요금을 받지 않는다.
- 조직 요금 = Pro 단가 × 조직 멤버 수.

### 3B.5 계정 구조: "모든 사용자는 개인 조직을 가진다"

계정과 조직은 **서비스마다 독립**이다(「핵심 원칙」의 "서비스마다 독립 브랜드"). 아래 구조는 서비스 하나 안에서의 모습이다.

```mermaid
flowchart TB
    U[사용자 계정<br/>서비스 X] --> P[개인 조직<br/>seat 1 고정]
    U --> O1[회사 조직 A<br/>초대받음]
    P --> PD[(개인 데이터)]
    O1 --> OD1[(조직 A 데이터)]
```

- 가입하면 seat가 1개로 고정된 **개인 조직**을 자동으로 만든다. 팀 모델 서비스는 개인 조직을 만들지 않고, 온보딩에서 첫 팀 조직을 만든다(ADR-0002).
- 모든 데이터와 구독은 사용자가 아니라 **조직**에 붙는다 → 팀 모델과 개인 모델이 같은 결제·entitlements 코드를 쓴다.
- 개인 플랜 = "seat 1 고정 + 개인 한도"인 플랜 하나일 뿐이다. 별도 코드 경로를 만들지 않는다.
- UI에서는 개인 조직이라는 개념을 드러내지 않는다(조직 전환 메뉴는 조직이 2개 이상일 때만 표시). 지금 어느 조직에서 작업 중인지는 분명히 보여 준다.

### 3B.6 인증 (개인 모델 서비스)

- 기본 로그인: 사용자명 또는 이메일 + 비밀번호, 패스키. 2차 인증은 TOTP (ADR-0007)
- 매직 링크, 소셜 로그인(Google, GitHub, Apple)은 확장 수단으로, 서비스·설치 환경에 따라 켠다
- 2FA는 개인이 선택. 조직에 초대받은 계정은 조직 정책에 따라 강제
- SAML/OIDC SSO와 SCIM은 조직 설정에서 노출

### 3B.7 셀프호스트 (개인 모델 서비스)

- **단일 사용자 모드**를 제공한다: 서버 로그에 나오는 설정 키로 첫 설정을 하고, 그때 만든 관리자 계정 하나로 사용(ADR-0011 「첫 설정」). 조직·초대 UI 숨김
- 필요하면 다중 사용자 모드로 전환 가능
- 기능 제한 없음. 클라우드와 같은 이미지 사용

### 3B.8 지표

- Free → Pro 전환율, 월간 / 연간 결제 비율, 해지율(churn), 사용자당 자원 원가
- 자원 원가가 Pro 가격의 일정 비율을 넘는 사용자 비중 → 한도를 조정하는 근거

---

## 4. 아키텍처

### 4.1 컨트롤 플레인 / 데이터 플레인

```mermaid
flowchart LR
    subgraph Users[사용자]
        U[팀 멤버]
        A[조직 관리자]
    end

    subgraph CustomerIdP[고객사 IdP]
        IDP[SAML / OIDC]
        SCIM[SCIM 디렉터리]
    end

    subgraph Cloud[클라우드 - 우리가 운영]
        EDGE[Edge / WAF / Rate limit]

        subgraph CP[컨트롤 플레인 - 클라우드 전용, 앱 공통]
            ACC[계정·조직·테넌트]
            BILL[결제·플랜]
            ENT[Entitlements / 한도]
            METER[사용량 미터링]
            BO[백오피스]
        end

        subgraph DP[데이터 플레인 - 오픈소스 앱]
            APPA[App A]
            APPB[App B]
            APPC[App C]
        end

        DB[(Postgres + RLS)]
        OBJ[(Object Storage)]
    end

    subgraph Ext[외부 서비스]
        PAY[결제: Polar / Stripe / 국내 PG]
        MAIL[이메일 발송]
    end

    subgraph Ops[공통 운영 플랫폼]
        OBS[관측: OTel / Grafana / Sentry]
        SEC[시크릿]
        CICD[CI/CD · 이미지 서명]
        STAT[상태 페이지]
    end

    subgraph Self[셀프호스트 - 고객이 운영]
        SAPP[같은 앱 이미지 + no-op 어댑터]
        SDB[(고객 DB / 스토리지)]
        SIDP[고객 IdP]
    end

    U --> EDGE
    A --> EDGE
    EDGE --> DP
    EDGE --> CP
    IDP --> DP
    SCIM --> DP
    DP --> ENT
    METER --> BILL
    DP --> METER
    BILL <--> PAY
    DP --> DB
    DP --> OBJ
    DP --> MAIL
    CICD -. 같은 이미지 .-> SAPP
    SAPP --> SDB
    SIDP --> SAPP
```

### 4.2 배포 모드

| 모드 | 설명 |
|---|---|
| `selfhost` | 앱 단독 실행. 인증 내장, 모든 기능 활성, entitlements는 항상 허용, 결제 모듈은 no-op |
| `cloud` | 멀티테넌트. 컨트롤 플레인에서 플랜과 한도를 조회 |
| `dedicated` (선택) | 대형 고객용 단일 테넌트 클라우드. 전용 DB 사용 |

### 4.3 테넌트 격리

- 기본: 공유 Postgres + `org_id` 컬럼 + Row Level Security. 세부 규칙은 `adr/0002-tenant-and-permission-model.md`
- 대형 고객: 전용 DB 또는 전용 스키마로 옮길 수 있는 경로를 유지
- 모든 테넌트 테이블은 `org_id` 컬럼으로, 캐시 키·스토리지 경로는 조직 ID가 든 접두어로 구분한다(ADR-0002 「저장소별 테넌트 격리 규칙」)
- 데이터 리전 필드를 테넌트에 처음부터 둔다(초기값은 서울). 테넌트를 다른 리전으로 옮기는 기능을 `data-portability`로 구현한다(「리전과 개인정보」)

### 4.4 Entitlements

- **기능 플래그**(롤아웃·실험용)와 **플랜 한도**(과금용)를 분리한다
- 앱은 `allows(org, feature)`, `limit(org, resource)` 인터페이스만 호출한다. 권한 확인(`authorize()`)과는 별개다(ADR-0002)
- 셀프호스트 구현은 항상 `true` / 무제한을 반환한다

---

## 5. 인증·조직 관리 기본 기능

### 인증
> 기본 수단의 규칙은 `adr/0007-authentication-methods.md`, 첫 설정과 로그인은 `adr/0011-first-setup-and-sign-in.md`. 기본 수단은 외부 자원 없이 동작하고, 나머지는 확장 수단으로 켠다.

- [ ] 사용자명 또는 이메일 + 비밀번호 (기본)
- [ ] 패스키(WebAuthn) (기본, 패스키 로그인은 2FA 충족)
- [ ] TOTP 2FA, 복구 코드 (기본)
- [ ] 최초 관리자: 로그의 설정 키로 생성, 복구 링크와 CLI
- [ ] 매직 링크·이메일 인증·재설정 메일 (확장, SMTP 필요)
- [ ] 소셜 로그인 (확장, 공급자 OAuth 앱 필요)
- [ ] SAML 2.0 / OIDC SSO (조직별 IdP 연결)
- [ ] SCIM 2.0 프로비저닝 (사용자·그룹 생성/비활성화)
- [ ] 도메인 소유 검증 (DNS TXT)
- [ ] 검증된 도메인 사용자 자동 가입 / SSO 강제
- [ ] SSO 강제 시 비상(break-glass) 소유자 계정
- [ ] 2FA 분실 복구 절차 (본인 확인 기준 문서화)

### 조직
- [ ] 조직 생성·초대·탈퇴, 한 사용자의 여러 조직 소속
- [ ] 역할 기반 권한(RBAC): 기본 역할 owner / admin / member / guest. 커스텀 역할은 첫 버전 미제공(ADR-0002)
- [ ] 소유권 이전
- [ ] 조직 정책: 2FA·패스키 강제, 세션 만료, 강제 로그아웃, IP 허용 목록
- [ ] API 토큰, 서비스 계정
- [ ] 감사 로그: 조회, 내보내기(CSV·JSON Lines), SIEM 연동(웹훅 / syslog). 보존 365일, 변경 불가(ADR-0003)
- [ ] 고객 웹훅: CloudEvents 형식, Standard Webhooks 서명(ADR-0003)

---

## 6. 보안·컴플라이언스·법무

- [ ] 이용약관, 개인정보처리방침, AUP (감사 로그의 IP·브라우저 정보 수집과 보존 기간 명시, ADR-0003)
- [ ] DPA, 하위 수탁자 목록
- [ ] 개인정보 국외 이전 고지 (해외 리전 사용 시)
- [ ] 데이터 내보내기 (클라우드 → 셀프호스트 이전 경로 포함)
- [ ] 탈퇴·해지 시 데이터 삭제 및 보존 기간
- [ ] 저장 데이터 암호화, 시크릿 로테이션
- [ ] 백업·DR 목표: **RPO 15분, RTO 4시간** (내부 목표), 분기마다 복원 훈련
- [ ] `security.txt`, 취약점 신고 정책, 보안 권고(GitHub Security Advisories)
- [ ] 상태 페이지 + **목표 가용성 99.9% 공개**. 셀프서비스 플랜은 SLA 없음, 엔터프라이즈 계약에서 요구 시 SLA·서비스 크레딧
- [ ] 백오피스 대리 접속: 고객 동의 + 감사 로그

---

## 7. 셀프호스트 배포·릴리스 정책

- 배포물: 컨테이너 이미지(GHCR), Docker Compose, Helm 차트
- 버전: SemVer. 지원 기간 `[미정]`
- 업그레이드: DB 마이그레이션은 앞으로만 진행(ADR-0005). **같은 메이저 안에서는 어느 버전에서든 최신으로 바로 업그레이드 가능, 메이저는 건너뛸 수 없음**(이전 메이저의 마지막 버전을 거쳐야 함)
- 마이그레이션 실행: 앱보다 먼저 `<서비스> migrate`(Compose `migrate` 서비스, Helm 업그레이드 전 Job). 단순 구성은 `MIGRATE_ON_START=true`
- 클라우드와 같은 이미지를 사용하고, 클라우드에 먼저 배포한 뒤 릴리스
- 셀프호스트 지원은 커뮤니티 채널(GitHub Discussions)로만 받는다. 유료 지원 상품은 두지 않는다

### 7.1 텔레메트리 (결정)

| 구분 | 기본값 | 내용 |
|---|---|---|
| 최소 익명 항목 | **opt-out** (기본 켜짐) | 앱 버전, 인스턴스 ID(무작위 값의 해시), 사용자 수 구간, 운영체제·배포 방식 |
| 기능 사용 통계 | **opt-in** (기본 꺼짐) | 화면·기능별 사용량 |

원칙:
1. 사용자 이메일, 데이터 내용, 도메인 이름은 보내지 않는다. **IP는 저장하지 않는다.**
2. 수집 항목을 문서에 공개하고, 관리자 화면에서 "보낼 데이터 미리 보기"를 제공한다.
3. 환경 변수 하나(예: `TELEMETRY_DISABLED=true`)로 끈다.
4. 첫 실행 로그와 관리자 화면에 켜져 있다는 사실과 끄는 방법을 표시한다.
5. 업데이트 확인(새 버전 알림)과 묶어서 보낸다.
6. 개인정보 처리 방침에 반영한다.

---

## 8. 운영 (클라우드)

- 내부 백오피스: 테넌트 조회, 플랜 변경, 크레딧 지급, 대리 접속
- 어뷰징 방지: 가입 스팸 차단, rate limit, 무료 플랜 자원 한도
- 지원 채널: 커뮤니티(GitHub Discussions) / 유료 고객 이메일·채팅
- 장애 대응: 온콜, 상태 페이지 공지, 사후 리뷰(postmortem)

---

## 9. 공통 플랫폼 도구

> 클라우드는 AWS에 배포한다. AWS 서비스로 대체되는 항목(스토리지, 이메일, 시크릿, 관측, 배포)은 「서비스 매핑」을 우선한다. 이 표는 셀프호스트 기본값과 AWS 외 도구 선택에 쓴다.

| 영역 | 후보 | 비고 |
|---|---|---|
| 인증 라이브러리 | Better Auth | organization / SSO(SAML·OIDC) / SCIM 플러그인. 2FA와 패스키는 core가 만든다(ADR-0012). 셀프서비스 SSO 설정 범위 확인 필요 |
| SAML·SCIM 브리지 | Ory Polis (구 BoxyHQ Jackson) | 언어 무관, 별도 서비스로 운영 |
| 독립 IdP | Keycloak / Zitadel / Authentik | 앱 간 SSO가 필요할 때 |
| 결제 | Polar / Paddle (MoR), Stripe Billing, 국내 PG | seat 기반 상품 지원 여부 확인 |
| 사용량 미터링 | Lago (AGPL) | 종량 과금이 커질 때. `platform` 내부 전용(앱에 포함하지 않음) |
| 기능 플래그 | OpenFeature + Unleash / Flagsmith / GrowthBook | |
| 이메일·알림 | Resend / Postmark / SES, react-email, Novu | |
| 웹훅 발신 | Svix | |
| 관측 | OpenTelemetry → Grafana(LGTM) / SigNoz, Sentry / GlitchTip | |
| 제품 분석 | PostHog, Plausible / Umami | |
| 상태 페이지 | Uptime Kuma / Gatus / OpenStatus | |
| 시크릿 | Infisical / SOPS / OpenBao | |
| 배포·IaC | Kamal / Coolify / Dokploy → Kubernetes + Helm + Argo CD, OpenTofu | 규모에 따라 단계적으로 |
| 오브젝트 스토리지 | S3 / R2 (클라우드), Garage / SeaweedFS / RustFS (셀프호스트 기본값) | MinIO 커뮤니티판은 2025-12부터 유지보수 모드 |
| DB 백업 | pgBackRest / WAL-G | |
| 릴리스·공급망 | GitHub Actions, Renovate, release-please / changesets, cosign, syft(SBOM) | |
| 문서·지원 | Starlight / Docusaurus, GitHub Discussions, Chatwoot | |

---

## 10. 공통 패키지

> 요약표다. 전체 목록과 공개 / platform 배치는 「공통 기능 배치」를 따른다.

| 패키지 | 역할 | 셀프호스트 동작 |
|---|---|---|
| `@sillplate/auth` | 인증·조직·SSO·SCIM·2FA·패스키 | 그대로 동작 |
| `@sillplate/entitlements` | `allows()` / `limit()` 인터페이스 | 항상 허용 |
| `@sillplate/billing-client` | 플랜 조회, 사용량 보고 | no-op |
| `@sillplate/audit-log` | 감사 이벤트 기록·내보내기 | 그대로 동작 |
| `@sillplate/telemetry` | OTel 설정, 텔레메트리 동의 처리 | 설정에 따름 |
| `@sillplate/mailer` | 이메일 템플릿, 발송 어댑터 | 운영자의 SMTP |
| `@sillplate/storage` | S3 호환 스토리지 어댑터 | 운영자의 스토리지 |
| `@sillplate/ui` | 공통 UI 컴포넌트 | 그대로 동작 |

---

## 11. 저장소·코드 분리 정책

### 11.1 방식 비교

| 방식 | 설명 | 사례 | 판단 |
|---|---|---|---|
| 단일 저장소 + 디렉터리 분리 | 유료·클라우드 코드를 `ee/`, `extra/` 같은 디렉터리에 모으고 오픈소스 빌드에서 뺀다 | GitLab(`ee/` + FOSS 미러), PostHog(`ee/` + posthog-foss), Plausible(`extra/lib`을 CE 빌드에서 뺌) | 클라우드 전용 기능이 커지면 사용 |
| 공개 코어 + 비공개 래퍼 | 비공개 저장소가 공개 패키지·이미지를 가져다 쓴다 | — | **기본 채택** |
| 브랜치 분리 | 오픈소스 / 클라우드 브랜치를 따로 유지 | GitLab이 CE/EE 병합 비용 때문에 포기 | **사용 금지** |

**결론:** 기능 제한이 없으므로 클라우드 전용 코드는 얇다. 공통 패키지는 공개 `core` 저장소, 각 서비스는 브랜드별 공개 저장소에 두고, 컨트롤 플레인과 인프라만 비공개 `platform` 저장소로 분리한다(「저장소 구성」).

### 11.2 저장소 구성 (결정: 공통 패키지 저장소 + 서비스별 저장소)

서비스마다 독립 브랜드이므로(「핵심 원칙」의 "서비스마다 독립 브랜드"), 공개 저장소도 서비스별로 나눈다. 공통 코드는 중립적인 이름의 저장소에서 패키지로 배포한다.

**공통 패키지 이름 (결정, 2026-12-08): `sillplate`**

| 항목 | 값 |
|---|---|
| 저장소 | `github.com/jang2162/sillplate` (공개, MIT) |
| npm 스코프 | `@sillplate/*` (예: `@sillplate/config`, `@sillplate/db`, `@sillplate/auth`, `@sillplate/saas`) |
| 문서 속 표기 | 이 문서와 ADR의 "core"는 **역할 이름**(공개 공통 패키지)이며 `sillplate` 저장소·패키지를 가리킨다 |
| 바뀌지 않는 이름 | PostgreSQL 스키마 `core`, 기록 테이블 `core.schema_migrations`, SQL 함수 `core.enable_tenant_rls` (ADR-0005). 패키지 이름과 별개로 고정 |

- 뜻: sill plate는 집의 토대가 되는 깔도리. 여러 서비스를 받쳐 주는 바탕이라는 의미.
- npm 스코프는 npmjs.com의 조직 `sillplate`가 갖고 있다.

```
github.com/jang2162/sillplate       (공개, MIT)  — 공통 패키지 저장소 (core)
├── packages/                        auth, org, auth-enterprise, entitlements,
│                                    billing-client, audit-log, mailer, storage ... (「공통 기능 배치」)
├── templates/                       새 서비스용 시작 템플릿 (Compose, Helm, CI)
└── .github/workflows/               패키지 빌드·npm 배포

github.com/<서비스 X 브랜드>/<서비스 X>  (공개, MIT)  — 서비스별 저장소
├── app/                             서비스 본체 (인증 내장 모드, 「인증 배포 구조」)
├── deploy/
│   ├── compose/                     셀프호스트
│   └── helm/
├── TRADEMARK.md                     상표 정책 (「셀프호스트판 이름·상표」)
└── .github/workflows/

github.com/<서비스 Y 브랜드>/<서비스 Y>  (공개, MIT)
└── ...

github.com/<운영 계정>/platform      (비공개)
├── control-plane/                   테넌트·결제·플랜·미터링·백오피스 (「platform (비공개)」)
├── gateways/                        관리형 자원 프록시 (LLM, 이메일 등)
├── infra/                           OpenTofu, 클러스터, 시크릿 참조
└── deploy/cloud/                    서비스별 배포 설정, 대시보드·알림 규칙
```

- 서비스마다 GitHub 조직을 따로 둘 수 있다. 브랜드끼리 연결돼 보이지 않게 하려면 따로 둔다.
- 공통 패키지 변경은 버전을 올려 배포하고, 각 서비스 저장소에는 Renovate로 업데이트 PR을 자동 생성한다.
- 같은 브랜드 안에 앱이 여러 개가 되면, 그 브랜드 저장소를 모노레포로 바꾸고 brand 전용 identity 서비스를 추가한다(「인증 배포 구조」).

### 11.3 규칙

1. **이미지는 하나.** 클라우드와 셀프호스트가 같은 앱 이미지를 쓴다. `DEPLOYMENT_MODE=selfhost|cloud`로 어댑터를 고른다.
2. **의존 방향은 한쪽으로.** `platform` → 공개 저장소(`core` 패키지, 서비스 이미지, API 스키마)만 허용한다. 공개 저장소는 `platform`을 참조하지 않는다.
3. **인터페이스는 공개 저장소에서 정의한다.** entitlements, billing-client, 사용량 보고 API 스키마(OpenAPI)는 `core`에 두고, `platform`이 그 스키마를 구현한다.
4. **플래그는 세 종류로 나눈다.**
   - 배포 모드: 환경 변수
   - 기능 플래그: 롤아웃·실험 전용. **과금 잠금에 쓰지 않는다**
   - Entitlements: 플랜 한도. 컨트롤 플레인이 결정한다
5. **trunk 기반 브랜치.** `main` 하나를 쓴다. 클라우드는 `main`을 지속 배포하고, 셀프호스트는 태그 릴리스만 받는다. 릴리스 브랜치는 보안 패치를 예전 버전에 옮겨 적용할 때만 만든다.
6. **셀프호스트 단독 빌드를 CI에서 매번 검증한다.** `platform` 없이 공개 저장소만으로 빌드·테스트·E2E가 통과해야 한다.
7. **이슈와 기여는 공개 저장소에서 받는다.** `platform` 이슈는 내부 운영용으로만 쓴다. 외부 기여는 DCO(`Signed-off-by`)로 받는다.
8. **비밀 정보는 공개 저장소에 두지 않는다.** 가격표, 원가, 어뷰징 탐지 규칙, 인프라 구성은 `platform`에만 둔다.

### 11.4 확장 시

클라우드에만 있는 큰 기능(예: 관리형 AI 파이프라인)이 생기면 그 기능만 `apps/cloud/` 디렉터리로 분리하고, 셀프호스트 빌드에서 뺀다(GitLab·Plausible 방식). 처음부터 만들지는 않는다.

---

## 12. 공통 기능 배치: 공개 vs platform

### 12.1 판단 기준

> **"여러 앱이 공유한다" ≠ "platform에 둔다".**
> 공통 기능은 대부분 공개 `packages/`에 둔다. `platform`은 **우리 클라우드를 운영하는 데만 필요한 것**이다.

| 순서 | 질문 | 예 → |
|---|---|---|
| 1 | 셀프호스트 사용자가 앱을 완전하게 쓰려면 이 코드가 필요한가? | **공개** |
| 2 | 우리 계정·API 키·가격·원가·어뷰징 규칙·인프라 구성을 아는 코드인가? | **platform** |
| 3 | 1과 2에 모두 해당하는가? | **인터페이스 + 범용 구현은 공개, 우리 전용 구현은 platform** |

### 12.2 공개 (`sillplate` 저장소의 공통 패키지, `@sillplate/*`)

| 패키지 | 내용 |
|---|---|
| `auth` | 첫 설정과 계정 복구, 기본 수단(사용자명·이메일 + 비밀번호, TOTP 2FA·복구 코드, 패스키), 확장 수단 등록 구조(매직 링크·소셜 등), 세션, 비밀번호 정책, `setup`·`admin` CLI. 내장 모드 / 외부 OIDC 모드 지원 (ADR-0007, ADR-0011, ADR-0012) |
| `auth-enterprise` | SAML·OIDC SSO, SCIM 2.0, 도메인 검증, SSO 강제, break-glass 계정 |
| `org` | 조직·멤버·초대·역할(RBAC)·소유권 이전, 개인 조직(seat 1), 조직 보안 정책(2FA 강제, 세션 만료, IP 허용 목록) |
| `api-tokens` | 개인 토큰, 서비스 계정, 스코프 |
| `audit-log` | 이벤트 기록·조회·내보내기, SIEM 전송(웹훅·syslog) |
| `entitlements` | `allows()` / `limit()` 인터페이스, selfhost 구현(항상 허용), cloud 클라이언트(컨트롤 플레인 API 호출만) |
| `billing-client` | 서버용 인터페이스, selfhost 구현("결제 기능 없음"), cloud 클라이언트(플랜·seat·청구서 조회, 플랜 변경, MoR 결제 세션·고객 포털 링크 요청, 사용량 보고) |
| `saas` | **SaaS 전용 headless 컴포넌트 라이브러리**(「`saas` headless 라이브러리」). 구독·플랜·seat·체험·결제 상태·entitlements·한도·크레딧·청구서의 상태·로직·접근성만 제공하고, 스타일과 문구는 서비스가 정한다. 서버 라우트(`/api/v1/orgs/{orgSlug}/billing/*`) 포함. 셀프호스트에서는 자동으로 비활성 |
| `usage` | 사용량 이벤트 발생 지점 계측. 셀프호스트에서는 로컬 통계로만 사용 |
| `mailer` | 템플릿, SMTP·범용 공급자 어댑터 |
| `storage` | S3 호환 어댑터, 로컬 디스크 어댑터 |
| `llm` (필요 시) | 공급자 어댑터, BYOK |
| `webhooks` | 아웃바운드 웹훅(서명·재시도) |
| `telemetry` | OpenTelemetry 계측, 익명 텔레메트리(동의 처리 포함) |
| `data-portability` | 테넌트 데이터 내보내기·가져오기(클라우드 ↔ 셀프호스트 이전) |
| `instance-admin` | 셀프호스트 인스턴스 관리자 화면(SMTP·스토리지·SSO 설정, 단일 사용자 모드), 사용자 생성·복구 링크 발급 (ADR-0007) |
| `config` | 설정 스키마 합치기·검증, `_FILE`·별칭·오타 경고, 시크릿 가림, `config check` 명령, `.env.example`·설정 문서 생성, DB 비밀값 암호화(ADR-0004) |
| `db` | `pg` + Kysely 기반 DB 접근, core SQL 마이그레이션 실행기(체크섬·잠금·메이저 검사), `migrate`·`migrate status` 명령, 서비스 마이그레이션 도구 연결 훅, `enable_tenant_rls`, DB 역할 생성·단일 계정 모드(ADR-0005) |
| `ui`, `i18n` | 공통 UI, 다국어 |
| `ratelimit` | 기본 rate limit |
| `identity` 템플릿 | 위 `auth`·`org` 패키지로 만드는 독립 인증 서비스(OIDC 공급자). 같은 브랜드에 앱이 2개 이상일 때만 사용 (「인증 배포 구조」) |

### 12.3 platform (비공개)

| 모듈 | 내용 |
|---|---|
| 테넌트 레지스트리 | `(서비스, 조직)` ↔ 리전 매핑, 서비스별 테넌트 프로비저닝·삭제 |
| 플랜 카탈로그 | 플랜 정의, 가격, 한도표, 할인·프로모션 |
| 구독·결제 | MoR(Polar 또는 Paddle) 연동, 이후 국내 PG 어댑터, 웹훅 처리, seat 정산, 환불 |
| 미터링·청구 | 사용량 집계, 초과분 계산, 크레딧 잔액 |
| Entitlements 결정 엔진 | 플랜 + 구독 상태 + 사용량 → 허용 여부·한도 계산 (공개 `entitlements`의 cloud 클라이언트가 호출) |
| 결제 실패 라이프사이클 | 재시도, 유예, 읽기 전용, 정지, 삭제 잡 |
| 구독 API | 서비스 서버만 호출하는 내부 API: 플랜·seat·청구서 조회, 플랜 변경, MoR 결제 세션·고객 포털 링크 생성. **화면은 두지 않는다**(「UI 배치」) |
| 백오피스 | 테넌트 조회, 플랜 수동 변경, 크레딧 지급, 대리 접속(감사 로그 기록) |
| 관리형 자원 게이트웨이 | 우리 키로 돌리는 LLM·이메일·SMS 프록시, 원가 추적, 공급자 키 관리 |
| 어뷰징 대응 | 가입 스팸·다중 계정 탐지 규칙, 차단 목록 |
| 데이터 리전 라우팅 | 리전별 엔드포인트 배정 |
| 운영 | IaC, 배포 설정, 시크릿 참조, 대시보드·알림 규칙, 백업 오케스트레이션 |
| 내부 분석 연동 | 제품 분석·CRM·지원 도구 연동 |

### 12.4 경계 영역 (두 쪽으로 나뉘는 기능)

| 기능 | 공개 | platform |
|---|---|---|
| 인증·조직 | 코드 전체 | 클라우드 배포 구성(도메인, 키 관리, 스케일링) |
| Entitlements | 인터페이스, selfhost 구현, cloud 클라이언트 | 결정 엔진, 플랜·한도 데이터 |
| 결제 | `billing-client`, `saas`(headless 구독·한도 UI 로직) | 결제 연동, 가격·플랜 정의, 판단 로직, MoR 키 |
| 이메일 | 템플릿, SMTP 어댑터 | 발송 도메인 평판 관리, 반송·수신 거부 처리 |
| LLM | 어댑터, BYOK | 관리형 키 풀, 원가 제어, 크레딧 차감 |
| Rate limit·어뷰징 | 기본 rate limit | 탐지 휴리스틱(공개하면 우회 방법이 드러남) |
| 사용량 | 계측 지점, 보고 API 스키마 | 수집·집계·과금 |
| 백업 | 셀프호스트 백업·복원 CLI | 클라우드 백업 스케줄·보존·DR |
| 텔레메트리 | 계측 코드, 동의 처리 | 수집 엔드포인트, 분석 대시보드 |
| 감사 로그 | 기록·조회·내보내기 | 백오피스 대리 접속 기록을 고객 감사 로그에 남기는 연동 |

### 12.5 인증 배포 구조 (결정: 서비스마다 독립, 내장 모드 기본)

서비스마다 독립 브랜드이므로 **계정·조직은 서비스끼리 공유하지 않는다.** 같은 사람도 서비스마다 따로 가입한다.

`auth`와 `org` 패키지는 두 가지 모드를 지원한다.

| 모드 | 사용처 | 동작 |
|---|---|---|
| 내장(embedded) | **기본값.** 클라우드와 셀프호스트 모두 | 서비스 안에서 로그인·조직 관리까지 처리 |
| 외부 OIDC | 같은 브랜드에 앱이 2개 이상일 때 | 그 브랜드 전용 identity 서비스가 계정·조직을 관리하고, 앱은 OIDC 클라이언트로 붙어 `org_id`·역할 클레임을 받음 |

```mermaid
flowchart LR
    subgraph Cloud[클라우드]
        subgraph SX[서비스 X 브랜드]
            X[서비스 X<br/>인증 내장]
        end
        subgraph SY[서비스 Y 브랜드]
            Y[서비스 Y<br/>인증 내장]
        end
        CP[control-plane<br/>platform, 공용]
    end
    X -- entitlements 조회 · 멤버 변경 이벤트 --> CP
    Y -- entitlements 조회 · 멤버 변경 이벤트 --> CP

    subgraph Self[셀프호스트]
        SX2[서비스 X<br/>인증 내장]
    end
```

- 클라우드와 셀프호스트의 구성이 같아진다(서비스 하나 = 프로세스 하나).
- seat 수는 서비스가 보내는 멤버 변경 이벤트를 컨트롤 플레인이 받아 계산한다.
- 컨트롤 플레인은 내부적으로 공용이지만, 테넌트는 항상 `(서비스, 조직)` 쌍으로 구분한다.
- 같은 브랜드에 앱이 2개 이상 생기면, 같은 `auth` 패키지로 그 브랜드 전용 identity 서비스를 띄우고 외부 OIDC 모드로 바꾼다. 코드는 바뀌지 않는다.

### 12.6 UI 배치

| 화면 | 위치 |
|---|---|
| 로그인, 2FA·패스키 설정, 조직·멤버·역할, SSO·SCIM 설정, 감사 로그 | 공개 (각 서비스 안) |
| 셀프호스트 인스턴스 관리자 화면 | 공개 (`instance-admin`) |
| 구독 현황, 플랜 변경, seat 구매, 청구서 목록 | **서비스 안** (`/{orgSlug}/settings/billing`). 화면 모양은 서비스가 만들고, 상태·로직은 core `saas`(headless)가 제공. cloud 모드에서만 노출. 데이터는 서비스 서버를 거쳐 platform API에서 받는다 |
| 카드 입력, 결제 수단 변경, 청구서 다운로드 | **MoR 호스팅 화면**(결제창 오버레이 또는 이동, 고객 포털). 카드 정보는 우리 서버를 거치지 않는다 |
| 한도 도달 안내, 체험·결제 상태 배너 | 서비스가 그리고, 상태와 메시지 키는 `saas`의 `EntitlementGate`·`LimitGuard`·`BillingStatus`가 제공 (셀프호스트에서는 표시되지 않음) |

**서비스 안 결제 흐름 (결정, 2026-12-03: 별도 계정 콘솔을 두지 않음)**

1. 관리자가 `설정 > 결제`에서 플랜과 인원을 고른다.
2. 서비스 서버가 `billing:manage` 권한을 확인하고 platform에 결제 세션을 요청한다.
3. platform이 MoR 결제 세션을 만들어 돌려주고, 앱이 MoR 결제창을 연다.
4. MoR 웹훅이 platform으로 와서 구독이 활성화되고, 앱은 갱신된 상태를 보여 준다.
5. 결제 수단 변경·청구서 다운로드는 platform이 만든 MoR 고객 포털 링크로 보낸다.

- 셀프호스트: `billing-client`가 "결제 기능 없음"을 반환하므로 메뉴·라우트를 등록하지 않는다. MoR 스크립트와 해당 CSP 허용도 cloud 모드에서만 넣는다.
- 결제 화면을 고치면 core 패키지를 올리고 각 서비스를 다시 배포해야 한다(Renovate로 업데이트 PR 자동 생성).

### 12.7 브랜드별로 나뉘는 것과 공용인 것

| 브랜드별 | 공용(내부) |
|---|---|
| 도메인, 로그인, 계정·조직 | control-plane(결제·플랜·entitlements·백오피스) |
| 구독·한도 화면의 모양과 문구(서비스 디자인 시스템) | `saas` headless 라이브러리, 구독 API |
| 이메일 발송 도메인(SES에 도메인별 등록) | 이메일 게이트웨이 |
| 이용약관·개인정보 처리 방침 | 법무 문서 템플릿 |
| 상표 정책(`TRADEMARK.md`) | 공통 패키지 |
| 공개 저장소, (선택) GitHub 조직 | AWS 인프라, 관측, CI. 비용은 서비스별 태그로 구분 |

**법적으로는 같은 회사다.** 전자상거래법상 각 서비스 사이트에 운영 사업자 정보(상호, 대표자, 사업자등록번호 등)를 표시해야 하므로, 고객이 운영 회사가 같다는 것을 알 수 있다.

### 12.8 `saas` headless 라이브러리 (결정, 2026-12-03)

클라우드에서만 의미가 있는 UI 로직을 스타일 없는 headless 라이브러리로 제공한다. 서비스마다 브랜드·디자인이 다르므로 라이브러리는 **상태·로직·접근성**만, 서비스는 **모양·문구**만 맡는다. 로그인·조직·멤버 화면은 셀프호스트에서도 쓰므로 여기에 넣지 않는다.

**패키지 구성 (`@sillplate/saas`)**

```
contract/   API 요청·응답 Zod 스키마
server/     /api/v1/orgs/{orgSlug}/billing/* 처리 로직(프레임워크 중립) + fastify.ts, hono.ts 어댑터
client/     의존성 없는 상태 저장소 (React 비의존, 데이터 패칭 라이브러리 강제 안 함)
react/      Provider, 훅, headless 컴포넌트 (useSyncExternalStore로 연결)
checkout/   MoR 결제창 열기 (cloud에서만 동적 로딩)
testing/    가짜 platform 응답, 구독 상태별 고정 데이터
```

**서버 API (`/api/v1/orgs/{orgSlug}/billing/*`, 오류는 ADR-0006: 결제·한도 거부는 402)**

| 경로 | 하는 일 | 권한 |
|---|---|---|
| `GET capabilities` | 결제 기능 사용 여부. 셀프호스트는 `{ enabled: false }` | 로그인 |
| `GET summary` | 플랜, 구독 상태, 체험 남은 기간, 활성 멤버 / 포함 seat, 다음 청구 예상액 | `billing:read` |
| `GET plans` | 선택 가능한 플랜과 가격 | `billing:read` |
| `POST preview` | 플랜·인원 변경 시 금액 미리 계산(일할 정산 포함) | `billing:manage` |
| `POST checkout` | MoR 결제 세션 생성 | `billing:manage` |
| `POST portal` | MoR 고객 포털 링크 | `billing:manage` |
| `GET invoices` | 청구서 목록 | `billing:read` |

**훅**

| 훅 | 반환 |
|---|---|
| `useSaas()` | `enabled`, 로딩 상태 |
| `useSubscription()` | 플랜, 상태(`trialing`, `active`, `past_due`, `grace`, `read_only`, `suspended`, `canceled`), 체험 남은 일수, 다음 청구일·예상액 |
| `useSeats()` | 활성 멤버, 포함 seat, 추가 seat, 비활성 제외 인원 |
| `usePlanChange()` | 선택 상태, `preview()`, `confirm()`, 진행 단계, 오류 |
| `useEntitlement(feature)` | `allowed`, 막힌 이유(`plan` \| `billing_status` \| `limit`) |
| `useLimit(resource)` | 사용량, 한도, 비율, 도달 여부 |
| `useCredits()` | 잔액, 포함분, 초기화 날짜 |
| `useInvoices()` | 목록, `openPortal()` |
| `useBillingPermissions()` | `canRead`, `canManage` |

**headless 컴포넌트** (`asChild` 또는 render prop, 스타일 없음)

| 컴포넌트 | 하는 일 |
|---|---|
| `PlanPicker.Root / Plan / SeatInput / Preview / Confirm` | 플랜 선택(라디오 그룹 접근성), 인원 입력, 금액 미리 보기, 확인 → 결제창 |
| `EntitlementGate` | 허용 시 자식, 막히면 `fallback`. 셀프호스트에서는 항상 자식 |
| `LimitGuard` | 동작 전 한도 확인, 도달 시 `onBlocked` 호출 |
| `BillingStatus` | 상태와 메시지 키·값 전달. 배너 모양은 서비스가 정함 |
| `TrialCountdown` | 남은 일수, 종료일 |
| `PortalLink` | MoR 포털 링크를 받아 이동 |

**원칙**
1. 셀프호스트(`enabled: false`)에서는 상태 컴포넌트가 아무것도 그리지 않고, `EntitlementGate`·`LimitGuard`는 항상 통과한다. 서비스 코드에 클라우드 분기를 두지 않는다.
2. 가격·금액·미리 보기·상위 플랜 제안은 모두 platform 응답을 그대로 쓴다. 라이브러리에 사업 정보를 두지 않는다.
3. 문구는 메시지 키(`billing.status.grace` 등)와 값으로만 넘긴다. 번역은 서비스 i18n. 기본 영어 문구 세트는 선택 제공.
4. 접근성(라디오 그룹, `aria-busy`, `role="status"`/`alert`)은 라이브러리가 맡는다.
5. 테스트는 `testing`의 상태별 고정 데이터로 한다.

---

## 13. AWS 인프라 (클라우드 배포)

### 13.1 원칙

1. **앱 코드는 AWS에 종속되지 않는다.** 셀프호스트가 있으므로 앱은 표준 인터페이스만 쓴다. AWS 전용 코드는 어댑터 구현과 `platform`에만 둔다.

   | 앱이 쓰는 표준 | AWS 구현 | 셀프호스트 구현 |
   |---|---|---|
   | PostgreSQL | RDS / Aurora PostgreSQL | Postgres |
   | S3 API | S3 | Garage, SeaweedFS 등 S3 호환 스토리지 |
   | SMTP | SES | 운영자 SMTP |
   | OpenTelemetry | ADOT Collector → CloudWatch / Grafana | 운영자 선택 |
   | 환경 변수 / 파일 시크릿 | Secrets Manager → 태스크에 주입 | `.env`, Docker secrets |

2. **잡 큐는 Postgres 기반을 기본으로 한다**(pg-boss, ADR-0001). SQS·EventBridge는 `platform` 내부에서만 쓴다. 이렇게 해야 셀프호스트에 메시지 브로커를 추가로 요구하지 않는다.
3. **관리형 서비스로 대체할 수 있는 운영 부담은 넘긴다.** DB, 백업, 인증서, DNS, WAF가 해당한다. 단, 대체해도 앱 인터페이스는 바뀌지 않아야 한다.
4. **장기 액세스 키를 쓰지 않는다.** 사람은 IAM Identity Center로 접속하고, CI는 GitHub Actions OIDC → IAM 역할, 워크로드는 태스크 역할·Pod Identity를 쓴다.

### 13.2 계정 구조 (AWS Organizations)

```
Root (management)                  결제·Organizations만. 워크로드 금지
├── Security OU
│   ├── security-tooling           GuardDuty·Security Hub 위임 관리자
│   └── log-archive                CloudTrail 조직 트레일, 로그 장기 보관
├── Infrastructure OU
│   └── shared-services            ECR, Route 53 루트 도메인, CI 배포 역할
├── Workloads OU
│   ├── prod-apne2                 운영 (서울)
│   ├── staging-apne2
│   └── dev
└── Sandbox OU                     개인 실험, 예산 한도
```

- SCP 가드레일: 허용 리전 제한, CloudTrail·GuardDuty 비활성화 금지, 루트 사용자 사용 금지
- 대형 고객 전용(dedicated) 배포는 고객별 계정을 Workloads OU 아래에 추가한다

### 13.3 리전과 개인정보

- 기본 리전: **서울(ap-northeast-2)** (결정). 주요 고객 지역이 정해지지 않은 상태에서 운영 편의와 법적 단순성을 우선했다
  - EU 개인정보는 EU의 한국 적정성 결정(2021, 2026년 첫 재검토에서 유지)에 따라 별도 절차 없이 서울에 저장할 수 있다
- 처음부터 할 일
  - CDN(「엣지: CloudFront vs Cloudflare」에서 고른 것)으로 정적 파일을 전 세계에 분산
  - 가입·유료 고객 국가, 지역별 API 응답 시간(RUM) 수집
  - 테넌트 리전 이전 기능(「테넌트 격리」)
- **두 번째 리전 추가 기준** (하나라도 해당하면 검토)
  - 특정 지역 유료 매출 비중이 일정 수준(예: 30%)을 넘을 때
  - 그 지역 사용자의 API 응답 시간이 목표치를 계속 넘을 때
  - 데이터 위치를 계약 조건으로 요구하는 고객이 생길 때
- 해외 리전 추가 시 리전별 독립 셀(cell)로 배포한다. 테넌트의 리전 필드(「테넌트 격리」)로 라우팅
- 백업을 어디에 두는지는 「백업 위치」 참고
- 데이터를 서울에 저장해도 해외 사업자(MoR 결제, 에러 추적 SaaS, 이메일 공급자 등)로 개인정보가 넘어가면 국외 이전 고지가 필요할 수 있다 → 하위 수탁자 목록과 함께 법률 검토

### 13.4 서비스 매핑

| 영역 | 기본 선택 | 대안·비고 |
|---|---|---|
| 컨테이너 실행 | **ECS on Fargate** | 시작 단계에서는 ECS Express Mode로 빠르게 시작 가능. 앱이 많아지거나 Helm 동등성이 필요하면 EKS Auto Mode |
| App Runner | **사용하지 않음** | 2026-04-30부터 신규 고객을 받지 않음. AWS도 ECS Express Mode로 이전을 권장 |
| DB | PostgreSQL. 구성은 출시 후 규모에 따라 결정 (「DB 구성 (RDS vs Aurora)」) | 잠정: RDS 소형·단일 AZ, 인스턴스 하나에 서비스별 DB. 개발은 로컬 Docker |
| 커넥션 풀 | RDS Proxy | 또는 사이드카 PgBouncer |
| 캐시 | ElastiCache (Valkey) | 앱은 Redis 프로토콜만 사용. 필수 의존성으로 만들지 않는 것을 권장 |
| 오브젝트 스토리지 | S3 | 버전 관리 + 수명 주기 규칙 |
| 엣지 | Cloudflare Free 또는 CloudFront 정액 요금제 Free `[미정]` (「엣지: CloudFront vs Cloudflare」) | |
| DNS·인증서 | Route 53, ACM | 고객 커스텀 도메인이 필요하면 ACM + CloudFront 다중 인증서 |
| 이메일 | SES (서울), 브랜드별 발송 도메인 | 발송 평판·반송 처리는 `platform`의 이메일 게이트웨이 |
| 시크릿·암호화 | Secrets Manager, KMS | 설정값은 Parameter Store |
| 컨테이너 레지스트리 | ECR (클라우드 배포용) | 공개 이미지는 GHCR. 서명된 같은 다이제스트를 ECR로 복제 |
| 관측 | ADOT Collector → CloudWatch, Amazon Managed Grafana | 에러는 Sentry(외부 SaaS 또는 자체 호스팅) |
| 로그 | CloudWatch Logs → S3 보관 | 보존 기간을 짧게, 장기 보관은 S3로 |
| 백업 | RDS 자동 백업(14일) + AWS Backup Vault Lock, S3 버전 관리 | 해외 리전 복사 안 함 (「백업 위치」) |
| 보안 | GuardDuty, Security Hub, Config, CloudTrail, IAM Access Analyzer | 조직 단위로 활성화 |
| 비용 | Budgets, Cost Anomaly Detection | 사용량이 안정되면 Compute Savings Plans |
| LLM | `platform` LLM 게이트웨이 → Bedrock 또는 외부 공급자 | 원가는 테넌트별로 태깅 |
| IaC | OpenTofu (Terraform) | `platform/infra`에 둔다 |
| CI/CD | GitHub Actions + OIDC | ECS 배포 또는 Argo CD(EKS) |

### 13.5 ECS vs EKS

| 기준 | ECS (Fargate) | EKS (Auto Mode) |
|---|---|---|
| 운영 부담 | 낮음 | 중간 (Kubernetes 지식 필요) |
| 셀프호스트 Helm 차트와의 동등성 | 없음 (별도 정의) | 같은 차트로 클라우드 운영 가능 |
| 고정 비용 | 없음 | 클러스터당 컨트롤 플레인 요금 + Auto Mode 관리 요금 |
| 적합한 시점 | 앱 1~3개, 소규모 팀 | 앱이 많아지거나, 사이드카·오퍼레이터 등 K8s 생태계가 필요할 때 |

**결정:** ECS Fargate로 시작한다. Helm 차트는 CI에서 kind 또는 k3d로 매 릴리스마다 설치 테스트를 해서 검증한다. 클라우드에서 EKS를 쓰지 않아도 셀프호스트 차트 품질을 유지할 수 있다.

### 13.6 네트워크

- 환경별 VPC, 3개 AZ, 퍼블릭(ALB 전용) / 프라이빗(태스크) / 격리(DB) 서브넷
- **ALB 하나를 여러 앱이 공유**하고 호스트 기반으로 라우팅한다(앱마다 ALB를 두지 않음)
- NAT Gateway 비용을 줄이기 위해 S3·ECR·Secrets Manager·CloudWatch는 VPC 엔드포인트로 연결
- 컨트롤 플레인은 외부에 공개하지 않는다. 내부 ALB 또는 Service Connect로 서비스 서버만 호출한다(브라우저는 직접 호출하지 않음). 외부에서 들어오는 것은 MoR 웹훅 수신 경로뿐이다

### 13.7 멀티테넌시 배치

| 단계 | 구성 |
|---|---|
| 기본 | 앱별 ECS 서비스 + 공유 RDS(앱별 DB, 테넌트는 RLS로 격리) |
| 대형 고객 | 같은 계정 안의 전용 RDS 인스턴스로 이전 |
| 전용(dedicated) | 고객별 AWS 계정에 전체 스택 배포 (같은 OpenTofu 모듈 재사용) |

### 13.8 전체 구성도

「엣지: CloudFront vs Cloudflare」와 「DB 구성 (RDS vs Aurora)」은 출시 후 규모에 따라 정한다. 아래는 현재 기준 구성이다.

```mermaid
flowchart TB
    UX[서비스 X 사용자] --> EDGE[엣지<br/>Cloudflare 또는 CloudFront · 미정]
    UY[서비스 Y 사용자] --> EDGE
    EDGE --> ALB[공유 ALB<br/>호스트 기반 라우팅]

    subgraph VPC[prod-apne2 VPC]
        ALB --> X[서비스 X<br/>ECS · 인증 내장]
        ALB --> Y[서비스 Y<br/>ECS · 인증 내장]
        X & Y -- 내부 --> CP[control-plane<br/>ECS]
        X & Y --> DB[(PostgreSQL<br/>서비스별 DB · 구성 미정)]
        CP --> DB
        X & Y --> S3[(S3)]
        CP --> GW[게이트웨이<br/>LLM·이메일]
    end

    GW --> SES[SES<br/>브랜드별 발송 도메인]
    GW --> LLM[Bedrock / 외부 LLM]
    CP <--> PAY[MoR<br/>Polar 또는 Paddle]
    VPC -. OTel .-> OBS[CloudWatch / Grafana]
    GHA[GitHub Actions] -- OIDC --> ECR[ECR]
    ECR --> VPC
    DB -. 매일 스냅샷 .-> VAULT[AWS Backup<br/>Vault Lock]
```

### 13.9 확장 채널

- **AWS Marketplace: 고려하지 않는다**(「AWS Marketplace」). 결제 서비스는 어댑터 구조이므로 필요해지면 추가한다.

---

## 13A. Cloudflare 엣지 구성 (Cloudflare를 고를 경우)

「엣지: CloudFront vs Cloudflare」 결정에서 Cloudflare를 고르면 이 구성을 쓴다.

서비스 도메인의 DNS를 Cloudflare에 맡기고, 모든 요청이 Cloudflare를 먼저 거쳐 오리진(서울의 서버)으로 가게 하는 구조다. 오리진이 AWS, GCP, Vultr 중 어디든 같은 방식으로 쓴다.

### 13A.1 요청 흐름

```
사용자 브라우저
   │  https://서비스X.com
   ▼
Cloudflare 엣지 (사용자와 가까운 데이터 센터)
   ├─ TLS 처리 (인증서 자동 발급)
   ├─ DDoS 방어, WAF 관리형 규칙, rate limit
   ├─ 정적 파일(JS, CSS, 이미지)은 캐시에서 응답
   └─ 나머지 요청만 오리진으로 전달
          │
          ▼
오리진 (서울): AWS ECS / GCP Cloud Run / Vultr 서버
```

Free 요금제에 사용량 제한 없는 DDoS 방어, Universal SSL, 전 세계 CDN, 무료 관리형 WAF 규칙이 포함된다.

### 13A.2 서비스 도메인 연결 순서 (브랜드마다 반복)

1. **도메인 추가:** 도메인 등록 업체에서 네임서버를 Cloudflare로 변경. 브랜드 도메인마다 Free 요금제 하나.
2. **DNS 레코드 프록시 모드:** 주황색 구름이 켜져 있어야 트래픽이 Cloudflare를 거친다.
3. **SSL 모드 Full (strict):** 사용자 ↔ Cloudflare, Cloudflare ↔ 오리진 구간 모두 암호화. 오리진에는 Cloudflare Origin 인증서 또는 클라우드의 관리형 인증서.
4. **캐시 규칙:** 정적 파일은 길게 캐시, API 경로(`/api/*`)는 캐시 제외.
5. **보안 규칙:** 관리형 WAF 규칙 활성화, 로그인·가입 경로에 rate limit.
6. **오리진 잠그기:** Cloudflare를 우회한 직접 접속을 막는다(「오리진 보호」).

### 13A.3 오리진 보호

| 방법 | 방식 | 비고 |
|---|---|---|
| IP 허용 목록 | 방화벽(AWS 보안 그룹 등)에서 Cloudflare IP 대역만 허용 | 가장 간단. Cloudflare IP 목록 변경 시 갱신 필요 |
| Authenticated Origin Pulls | Cloudflare가 클라이언트 인증서를 제시하고 오리진이 확인(mTLS) | IP 목록과 함께 쓰면 더 안전 |
| **Cloudflare Tunnel** | 오리진 쪽 `cloudflared`가 Cloudflare로 바깥쪽 연결을 맺음. **오리진에 공개 포트가 없음** | 사이드 프로젝트에 유리. AWS에서는 공개 ALB 없이 운영 가능 → ALB 고정 비용 제거 |

### 13A.4 함께 쓰는 Cloudflare 기능

| 기능 | 용도 | 관련 |
|---|---|---|
| Turnstile | 무료 CAPTCHA 대체. 가입·로그인 스팸 방지 | 「운영 (클라우드)」의 어뷰징 방지 |
| Email Routing | `support@<브랜드 도메인>` 수신 메일을 개인 메일함으로 전달. 브랜드마다 메일 서버 불필요 | 「핵심 원칙」의 "서비스마다 독립 브랜드" |
| Cloudflare for SaaS | 고객 커스텀 도메인 연결. Free·Pro·Business에서 100개 무료, 이후 개당 0.10달러 | 「엣지: CloudFront vs Cloudflare」 |
| Workers | 엣지 코드. 리디렉션, 헤더 추가, 두 번째 리전이 생기면 테넌트 리전별 라우팅 | 「리전과 개인정보」 |

### 13A.5 주의할 점

- **하위 수탁자:** TLS가 Cloudflare에서 풀리므로 Cloudflare는 요청 내용에 접근할 수 있는 위치에 있다. 하위 수탁자 목록과 개인정보 처리 방침에 추가한다.
- **업로드 크기:** Free 요금제는 요청 본문 크기 제한(100MB)이 있다. 대용량 파일은 스토리지 사전 서명 URL로 직접 업로드한다.
- **WAF 커스텀 규칙:** 직접 만든 규칙 20개와 계속 업데이트되는 관리형 규칙은 Pro(연간 결제 월 20달러, 월간 결제 월 25달러)부터. 초기에는 무료 규칙 + rate limit으로 충분하다.
- **오리진별 연결 방식:**
  - AWS: ALB + IP 허용 목록, 또는 Tunnel(`cloudflared`를 ECS 서비스로 실행)로 ALB 제거
  - GCP Cloud Run: 연결 방식(커스텀 도메인 매핑, 외부 부하 분산기, Tunnel, 호스트 헤더 처리)을 구현 단계에서 검증한다 `[미정]`
  - Vultr VM: Tunnel로 공개 포트 없이 운영

---

## 13B. 대안 클라우드

앱 코드는 클라우드에 묶이지 않으므로(「AWS 인프라」의 「원칙」), 클라우드를 바꾸면 `platform`의 인프라 코드와 아래 매핑만 바뀐다.

### 13B.1 후보 비교

| 후보 | 서울 리전 | 초기 고정 비용 | 운영 부담 | 이 프로젝트와의 궁합 |
|---|---|---|---|---|
| AWS (ECS Fargate) | ○ | 중간 (ALB 등) | 중간 | 확장 이후 가장 무난. 현재 「AWS 인프라」 기준 |
| **GCP (Cloud Run)** | ○ | **매우 낮음** (요청 없으면 0으로 축소) | 낮음 | **사이드 프로젝트 초기에 가장 잘 맞음** |
| Azure (Container Apps) | ○ (한국 중부) | 낮음 | 낮음 | 무난, 참고 자료는 적은 편 |
| Vultr (VM + 관리형 DB) | ○ | 낮음, 예측 쉬움 | 높음 (서버 직접 관리) | 셀프호스트 Docker Compose를 그대로 운영에 사용 가능 |
| Oracle Cloud (상시 무료) | ○ (서울, 춘천) | 0 | 높음 + 무료 용량 부족 위험 | 개발·테스트용 |
| Cloudflare (Workers + Containers) | 리전 지정 불가 (전 세계 배포) | 낮음 | 낮음 | 서울 결정과 맞지 않음 → 엣지 용도(「Cloudflare 엣지 구성」) |
| Render / Railway / Fly.io / DigitalOcean | × | 낮음 | 가장 낮음 | 서울 리전 없음 → 「데이터 리전」 결정과 충돌 |
| 국내 클라우드 (NHN, 네이버, KT) | ○ | 중간 | 중간 | 국내 공공·금융 고객이 필요할 때만 |

참고 사항
- Oracle 상시 무료: Ampere A1 월 3,000 OCPU시간·18,000GB시간, 홈 리전에서만 생성 가능. 2026-08-18부터 무료 한도가 2 OCPU·12GB로 줄었다는 사용자 보고가 있다. 재고가 없으면 "용량 부족"으로 생성 불가.
- PaaS 안정성: Railway는 2026년 5월 상위 클라우드의 계정 정지로 약 8시간 전체 장애, Fly.io는 수치 SLA를 공개하지 않는다.

### 13B.2 GCP (Cloud Run) 구성

**왜 후보인가**
- Cloud Run은 서울(asia-northeast3) 리전에서 쓸 수 있다.
- 사용한 자원만 100밀리초 단위로 과금하고, 요청이 없으면 인스턴스가 0으로 줄어든다.
- 요청 기반 과금의 무료 구간: 매월 18만 vCPU초, 36만 GiB초, 요청 200만 건(결제 계정 단위로 합산).
- 서비스가 여러 개여도 트래픽이 적은 초기에는 컴퓨팅 비용이 거의 0에 가깝다. 고정 비용은 주로 DB에서 나온다.

**AWS ↔ GCP 서비스 매핑**

| 영역 | AWS (「서비스 매핑」) | GCP |
|---|---|---|
| 조직·계정 구조 | AWS Organizations, 환경별 계정 | 조직 → 폴더 → 환경별 프로젝트 |
| 컨테이너 실행 | ECS Fargate | **Cloud Run** (서비스별 Cloud Run 서비스) |
| DB | RDS for PostgreSQL | Cloud SQL for PostgreSQL (구성은 「DB 구성 (RDS vs Aurora)」과 같은 원칙: 출시 후 규모에 따라) |
| 오브젝트 스토리지 | S3 | Cloud Storage. 앱은 S3 API를 쓰므로 **상호 운용(HMAC 키) 모드**로 연결하고, 쓰는 S3 기능이 모두 동작하는지 테스트 |
| 이메일 | SES | GCP에는 대응 서비스가 없음 → 외부 발송 서비스(Resend, Postmark 등) 또는 SES를 그대로 사용 |
| 시크릿·암호화 | Secrets Manager, KMS | Secret Manager, Cloud KMS |
| 컨테이너 레지스트리 | ECR | Artifact Registry |
| 관측 | ADOT → CloudWatch / Grafana | OpenTelemetry → Cloud Logging·Monitoring·Trace, 또는 Grafana |
| CI/CD 인증 | GitHub Actions OIDC → IAM 역할 | GitHub Actions → **Workload Identity Federation** (키 없이 인증) |
| 백업 | RDS 자동 백업 + AWS Backup Vault Lock | Cloud SQL 자동 백업·시점 복구 + Cloud Storage 버전 관리·보존 잠금(Bucket Lock)으로 삭제 방지 사본 보관 |
| 엣지 | CloudFront 또는 Cloudflare | Cloudflare(「Cloudflare 엣지 구성」) 권장. Cloud Run 연결 방식은 구현 시 검증 |
| 잡 큐 | Postgres 기반 (「AWS 인프라」의 「원칙」) | 동일. `platform` 내부 전용으로 Cloud Tasks·Pub/Sub 사용 가능 |
| IaC | OpenTofu (AWS provider) | OpenTofu (Google provider) |
| 비용 구분 | 서비스별 태그 | 서비스별 라벨, 필요하면 서비스별 프로젝트 |

**GCP로 갈 때 「AWS 인프라」에서 바뀌는 것**
- 「계정 구조 (AWS Organizations)」 → 프로젝트 구조
- 「ECS vs EKS」 → Cloud Run 유지. 같은 기준(「EKS 전환 기준」)으로 GKE 전환 검토
- 「네트워크」 → Cloud Run에서 Cloud SQL 연결은 커넥터 또는 Direct VPC egress. NAT·ALB 구성이 단순해짐
- 「백업 위치」 → Vault Lock 대신 Cloud SQL 백업 + Bucket Lock
- 이메일 → 외부 발송 서비스 추가(하위 수탁자 목록에 반영)

### 13B.3 결정

- 클라우드 선택: **AWS 기준으로 문서를 유지하고, GCP Cloud Run을 1순위 대안으로 둔다** `[미정]`
- 판단 기준: 출시 시점의 서비스 수와 예상 트래픽으로 월 비용(AWS vs GCP vs Vultr)을 비교해 정한다.

---

## 14. 결정 사항과 미결정 사항

> 「엣지: CloudFront vs Cloudflare」, 「DB 구성 (RDS vs Aurora)」, 「클라우드 선택」이 미정이다. 「앱별 과금 모델 분류」는 판정 규칙만 결정했다.
> 세무·법률 확인이 필요한 항목: 「결제 경로 — 결정」, 「텔레메트리 — 결정」, 「데이터 소유권 — 결정」, 「백업 위치」, 「엣지: CloudFront vs Cloudflare」.

### 14.0 요약

| # | 항목 | 결정 / 잠정 추천 | 상태 |
|---|---|---|---|
| 1 | 코드 라이선스 | MIT, 저장소 전체 단일 라이선스 | **결정됨** |
| 2 | 기여 정책 | DCO | **결정됨** |
| 3 | seat·요금 구조 | 활성 멤버 기준, 원가 구조 기반 요금 공식, 플랜별 포함 seat 차등 | **결정됨** (인원·가격 숫자는 미정) |
| 4 | 무료 / 체험 (팀) | 상시 무료 없음, 카드 없는 14일 체험, 종료 후 읽기 전용, 특별 프로그램 없음 | **결정됨** |
| 5 | 결제 경로 | 해외 MoR로 시작, 국내 기업 수요 시 국내 PG + 세금계산서 추가 | **결정됨** (MoR 선택은 구현 시) |
| 6 | 결제 실패 기간 | 7 / 14 / 30 / 90일 | **결정됨** |
| 7 | 데이터 리전 | 서울로 시작, 리전 추가 기준 정의 | **결정됨** |
| 8 | 인증 구현체 | TypeScript + Better Auth (ADR-0001) | **결정됨** |
| 9 | 텔레메트리 | 최소 익명 항목 opt-out, 기능 통계 opt-in | **결정됨** |
| 10 | SLA, RPO/RTO | SLA 없음(엔터프라이즈만), 목표 99.9% 공개, RPO 15분·RTO 4시간 | **결정됨** |
| 11 | 셀프호스트 유료 지원 | 고려하지 않음 | **결정됨** |
| 12 | 앱별 과금 모델 분류 | 판정 규칙 결정, 앱별 분류는 기획 시 | **규칙 결정** |
| 13 | 개인 모델 가격 | 원가 기반 Free 한도, 원가 × 배수 하한의 달러 기준 Pro, 연간 약 2개월 할인, 번들 없음 | **결정됨** (가격 숫자는 서비스별) |
| 14 | 개인 Free·체험·할인 | 서비스 특징에 따라 A(넉넉한 Free) / B(적은 Free + Pro 체험). 학생·지역 가격 없음 | **결정됨** |
| 15 | 데이터 소유권 | 데이터가 있는 조직의 소유자. 이동 기능 없음, 내보내기 후 이동은 작업자 책임 | **결정됨** |
| 16 | CLA vs DCO | → 「기여 정책」으로 통합 | — |
| 17 | identity 구성 | 서비스마다 독립, 인증 내장 모드 기본. 저장소는 core(`sillplate`) + 서비스별 | **결정됨** |
| 18 | 셀프호스트판 이름·상표 | 출원 안 함, `TRADEMARK.md`, 같은 이름, 이름 확정 전 상표 검색 | **결정됨** |
| 19 | 백업 위치 | RDS 시점 복구 14일 + Vault Lock 볼트, S3 버전 관리, 해외 리전 복사 안 함 | **결정됨** |
| 20 | 엣지 | Cloudflare Free vs CloudFront Free | 미정 |
| 21 | DB 구성 | 출시 후 규모에 따라 (잠정: RDS 소형·단일 AZ) | 미정 |
| 22 | EKS 전환 기준 | ECS 유지, 신호 2개 이상이면 검토 | **결정됨** |
| 23 | AWS Marketplace | 고려하지 않음 | **결정됨** |
| 24 | 클라우드 선택 | AWS 기준 유지, GCP Cloud Run을 1순위 대안 (「대안 클라우드」) | 미정 |

---

### 1. 코드 라이선스 — 결정: MIT

- 저장소 전체에 MIT 하나를 적용한다. 사용 제한을 두지 않는다.
- 검토한 선택지: AGPL-3.0(경쟁 호스팅 억제, 일부 기업이 사용 금지), FSL·BSL(OSI 오픈소스 아님), MIT·Apache-2.0(제약 없음).
- 결과
  - SDK·클라이언트 라이브러리에 별도 라이선스를 둘 필요가 없다.
  - 경쟁 호스팅을 막는 수단은 상표뿐이다 → 「셀프호스트판 이름·상표」의 중요도 상승.
  - 의존성은 허용형 라이선스를 우선하고, AGPL·유료 구성 요소를 셀프호스트 필수 의존성으로 넣지 않는다(「라이선스·오픈소스 정책」).
- 참고: MIT에는 특허 사용 허락 조항이 명시돼 있지 않다. 특허 위험이 있는 기술 영역이 생기면 Apache-2.0 전환을 검토한다.

### 2. 기여 정책 — 결정: DCO

- 외부 기여자는 PR의 모든 커밋에 `Signed-off-by`를 붙인다(`git commit -s`). DCO 봇으로 PR마다 검사한다. 저장소 멤버의 커밋은 서명을 요구하지 않는다.
- MIT 코드는 다른 라이선스로 재배포할 수 있으므로, 라이선스 변경을 위한 CLA가 필요 없다.

### 3. seat·요금 구조 — 결정

- 세부: 「seat 정의」, 「플랜 구조」
- seat 기준: **활성 멤버**(fair billing). 초대 미가입, 장기 비활성, SCIM 비활성, 게스트, 봇은 제외.
- 요금 공식: `플랜 기본 요금 + max(0, 활성 멤버 − 포함 seat) × 플랜별 seat 단가`
- 원가 구조에 따라 구성: 공용 자원 중심 앱은 기본 요금↑·seat 단가↓, seat 비례 중심 앱은 기본 요금↓(또는 0)·seat 단가↑.
- 플랜별로 기본 요금과 포함 seat를 차등. 플랜 차이는 포함 seat, seat 단가, 공용 자원 한도뿐.
- 공용 자원 초과는 상위 플랜 또는 자원 애드온으로 처리.
- **남은 결정:** 비활성 기준 일수, 플랜별 포함 인원, 셀프서비스 결제 상한 인원, 가격 숫자.

### 4. 무료 / 체험 (팀 모델) — 결정

- 세부: 「무료·체험」
- 상시 무료 플랜 없음. 무료 사용은 셀프호스트로 안내.
- 카드 없는 14일 체험(Team 플랜).
- 종료 후 읽기 전용 → 「결제 실패 라이프사이클」의 일정.
- 오픈소스·비영리·교육 특별 프로그램 없음.

### 5. 결제 경로 — 결정: 해외 MoR로 시작

- 세부: 「결제 경로·세금」
- 주 고객: 해외·개인 위주로 가정.
- 한국 법인은 Stripe 계정을 직접 열 수 없으므로 MoR을 쓴다.
- 국내 기업 고객 수요가 생기면 국내 PG·계좌이체 + 전자세금계산서를 어댑터로 추가.
- **남은 결정:** Polar vs Paddle (결제 연동 구현 시), 세무 처리(세무사 확인).

### 6. 결제 실패 기간 — 결정: 7 / 14 / 30 / 90일

- 세부: 「결제 실패 라이프사이클」
- 재결제 시도 7일 → 유예 D+14 → 읽기 전용 D+30 → 정지 D+90 → 삭제(30일 전, 7일 전 통지).
- 팀 체험 종료는 읽기 전용부터 같은 일정, 개인 모델은 Free로 강등.

### 7. 데이터 리전 — 결정: 서울로 시작

- 세부: 「리전과 개인정보」
- 주요 고객 지역이 정해지지 않아 운영 편의와 법적 단순성을 우선.
- 처음부터: CDN, 지역별 지표 수집, 테넌트 리전 이전 기능.
- 두 번째 리전은 매출 비중·응답 시간·계약 요구 기준으로 추가.

### 8. 인증 구현체 — 결정: 라이브러리 방식

- 내장 모드(셀프호스트 단일 앱)와 MIT 원칙에 맞추어 라이브러리 방식을 쓴다.
- TypeScript 스택이면 **Better Auth**(MIT)로 `auth`·`org`·`auth-enterprise` 패키지와 identity 서비스를 만든다.
  - 고객 관리자가 직접 SSO를 연결하는 설정 화면은 Better Auth 유료 제품에 포함되므로 **직접 구현**한다(`auth-enterprise`).
- 다른 스택이면 해당 언어의 SSO·SCIM 지원 라이브러리를 찾고, 없으면 Keycloak(Apache-2.0)을 identity 서비스로 쓴다.
- 독립 IdP 중 Zitadel(AGPL-3.0), authentik(일부 기능 별도 라이선스)은 MIT 원칙과 맞지 않아 기본 후보에서 제외.
- **확정(2026-12-03):** 기술 스택 TypeScript, 인증 구현체 Better Auth. 세부 스택은 `adr/0001-tech-stack.md`.

### 9. 텔레메트리 — 결정

- 세부: 「텔레메트리 (결정)」
- 최소 익명 항목 opt-out, 기능 사용 통계 opt-in.
- IP 미저장, 수집 항목 공개, 환경 변수 하나로 끄기, 첫 실행 시 고지, 업데이트 확인과 결합.

### 10. SLA, RPO / RTO — 결정

- 세부: 「보안·컴플라이언스·법무」
- 셀프서비스 플랜: SLA 없음, 목표 가용성 99.9%와 상태 페이지 공개.
- 엔터프라이즈 계약: 요구 시 SLA + 서비스 크레딧.
- 내부 목표: RPO 15분, RTO 4시간. 분기마다 복원 훈련.

### 11. 셀프호스트 유료 지원 — 결정: 고려하지 않음

- 유료 지원 상품과 문의 창구를 두지 않는다. 셀프호스트 지원은 커뮤니티 채널로만 받는다.
- 셀프호스트 관련 수익 경로는 후원(「개인 모델 플랜 구조」)만 둔다.

### 12. 앱별 과금 모델 분류 — 규칙 결정

앱을 기획할 때 아래 순서로 판정하고 표에 추가한다.

1. **협업 여부**(「적용 기준」): 함께 보거나 편집 → 팀 모델 / 없거나 가벼운 공유 → 개인 모델
2. **원가 구조**(「플랜 구조」): 공용 자원 중심 / seat 비례 중심
3. **Free·체험 방식**(개인 모델만, 「개인 모델 플랜 구조」): A 넉넉한 상시 Free / B 적은 상시 Free + Pro 체험
4. **한도로 관리할 자원**: 저장 공간, 처리량, 보존 기간, AI 크레딧 등

| 서비스 | 하는 일 | 협업 여부 | 과금 모델 | 원가 구조 | Free·체험 방식 (개인 모델) | 한도로 관리할 자원 |
|---|---|---|---|---|---|---|
| (기획 시 추가) | | | | | | |

### 13. 개인 모델 가격 — 결정: 규칙

- 세부: 「개인 모델 플랜 구조」
- Free 한도: 원가 기준 계산, 모든 기능 사용 가능, 양만 제한.
- Pro 가격: 원가 × 배수를 하한선으로 두고 시장 가격대에 맞춤. 달러 기준.
- 연간 할인: 약 2개월 무료.
- 크레딧: 원가 변동이 큰 서비스에만. 포함분은 월 초기화, 구매분은 12개월 유효, BYOK 시 차감 없음.
- **번들 없음.** 서비스는 서로 독립된 브랜드다.
- **남은 결정:** 서비스별 가격 숫자.

### 14. 개인 모델 체험·학생 할인·지역별 가격 — 결정

- 세부: 「개인 모델 플랜 구조」, 「개인 모델 결제 세부」
- Free·체험 방식은 **서비스 특징에 따라** A(넉넉한 상시 Free) 또는 B(적은 상시 Free + Pro 체험) 중 하나를 고른다. 한 서비스 안에서 운영 중에 바꾸는 개념이 아니다.
- 학생 할인, 지역별 가격: 고려하지 않음.

### 15. 데이터 소유권 — 결정

- 세부: 「조직에서 쓰는 경우와 데이터 소유권」
- 이용 방식은 개인 조직 또는 초대받은 조직 두 가지. 개인·조직 라이선스 구분 없음.
- **데이터가 있는 조직의 소유자가 소유권을 가진다.**
- 조직 간 데이터 이동 기능은 만들지 않는다.
- 내보내기 후 다른 조직으로 가져가는 것은 가능하나, 책임은 작업자에게 있다. 이용약관에 명시(법률 검토).
- 내보내기는 감사 로그에 남기고, 내보내기 권한은 역할로 제어한다.

### 16. CLA vs DCO

→ 「기여 정책」에 통합돼 있다.

### 17. identity 구성 — 결정: 서비스마다 독립, 내장 모드 기본

- 세부: 「인증 배포 구조」
- 서비스마다 독립 브랜드이므로 계정·조직은 서비스끼리 공유하지 않는다.
- 클라우드와 셀프호스트 모두 **인증 내장 모드**가 기본이다.
- 같은 브랜드에 앱이 2개 이상 생기면 그 브랜드 전용 identity 서비스로 분리한다(같은 `auth` 패키지 사용).
- 저장소는 공통 패키지 저장소 + 서비스별 저장소로 나눈다(「저장소 구성」).

### 18. 셀프호스트판 이름·상표 — 결정

- 사이드 프로젝트 단계이므로 **상표 출원은 하지 않는다.**
- 서비스마다 짧은 `TRADEMARK.md`를 둔다(비용 없음, 나중에 출원할 때 사용 근거가 됨).
- 셀프호스트판은 **같은 이름**을 쓴다.
- 서비스 이름을 확정하기 전에 같은 이름의 등록 상표가 있는지 검색한다.

### 19. 백업 위치 — 결정

- RDS 자동 백업 + 시점 복구, 보존 14일.
- 하루 한 번 스냅샷을 **AWS Backup Vault Lock**(삭제 잠금) 볼트에 보관한다. 계정 침해에 대비한다.
- S3 버전 관리 + 수명 주기 규칙.
- 다른 계정으로의 복사는 유료 고객이 늘면 추가한다. **해외 리전 복사는 하지 않는다**(국외 이전 문제).
- 분기마다 복원 훈련(「SLA, RPO / RTO」).

### 20. 엣지: CloudFront vs Cloudflare — 미정

> Cloudflare를 고를 경우의 구성 방법은 「Cloudflare 엣지 구성」에 정리했다.

| 기준 | CloudFront 정액 요금제 Free | Cloudflare Free |
|---|---|---|
| 월 비용 | 0달러. 월 100만 요청·100GB 한도, 초과 시 Pro(월 15달러) | 0달러. 요청 한도 없음 |
| 포함 기능 | CDN, WAF·DDoS, 봇 관리, Route 53 DNS, CloudWatch Logs, TLS, 엣지 컴퓨팅, S3 크레딧 | CDN, 무제한 DDoS 방어, Universal SSL, 무료 관리형 WAF 규칙 |
| 서비스 여러 개 | AWS 계정당 Free 요금제 3개까지 | 도메인 수 제한 없음 |
| 고객 커스텀 도메인 | 직접 구성 | Cloudflare for SaaS로 100개까지 무료, 이후 개당 0.10달러 |
| AWS 통합 | 청구서·권한 통합, ALB 비공개 연결 가능 | DNS 이전 필요, ALB를 Cloudflare 요청만 받게 설정 |
| 하위 수탁자 | AWS(기존) | Cloudflare 추가 |
| 제약 | AWS 프리 티어 계정은 정액 요금제 사용 불가 | WAF 커스텀 규칙은 Pro(월 20~25달러)부터 |

- 서비스 수가 늘고 비용을 0으로 유지하려면 Cloudflare Free, AWS 안에서 관리하고 서비스가 3개 이하면 CloudFront Free.
- **결정 시점:** 출시 전 또는 출시 직후. 고객 커스텀 도메인 기능 필요 여부와 함께 결정.

### 21. DB 구성 (RDS vs Aurora) — 미정, 출시 후 규모에 따라

검토한 내용:
- **RDS for PostgreSQL:** 소형 Graviton 인스턴스로 고정 비용이 가장 낮다.
- **Aurora PostgreSQL:** 저장 공간 자동 확장, 빠른 장애 조치, 읽기 복제본. 작은 규모에선 비쌈.
- **Aurora Serverless v2 자동 일시 중지:** 쉬는 동안 저장 비용만. 운영보다 개발 환경에 맞음.
- **Multi-AZ:** 비용 약 2배. RTO 4시간(「SLA, RPO / RTO」)이면 단일 AZ + 백업 복원으로도 목표 충족 가능.
- **비용 절감 방법:** 인스턴스 하나를 모든 서비스가 공유하고 DB는 서비스별로 분리. 개발 환경은 로컬 Docker Postgres, 스테이징은 필요할 때.
- 잠정 방향: RDS PostgreSQL 소형·단일 AZ로 시작 → 유료 고객이 생기면 Multi-AZ → 부하가 커지면 서비스 분리 또는 Aurora.
- **결정 시점:** 출시 후 실제 규모 확인 시.

### 22. EKS 전환 기준 — 결정

- ECS Fargate에 머문다(고정 비용 없음). 셀프호스트 Helm 차트는 CI에서 kind로 검증한다.
- 아래 신호 중 **2개 이상**이면 EKS 전환을 검토한다.
  - 서비스가 많아져 ECS 서비스 정의 관리가 버거움
  - Kubernetes 운영 경험자 합류
  - 사이드카·오퍼레이터 등 Kubernetes 생태계 도구가 필요
  - 셀프호스트 고객 환경과 같은 구성으로 클라우드를 운영해야 할 이유가 생김

### 23. AWS Marketplace — 결정: 고려하지 않음

- 주 고객(해외 개인·소규모 팀)과 맞지 않는다. 결제 어댑터 구조이므로 필요해지면 추가한다.

### 24. 클라우드 선택 — 미정

- 세부: 「대안 클라우드」
- 문서는 AWS 기준으로 유지한다. 앱 코드는 클라우드에 묶이지 않으므로 전환 시 `platform` 인프라만 바뀐다.
- 1순위 대안: **GCP Cloud Run** (서울 리전, 요청 없으면 0으로 축소, 무료 구간). 저가 대안: Vultr 서울 + Docker Compose.
- 엣지는 클라우드와 별개로 Cloudflare를 앞에 둘 수 있다(「Cloudflare 엣지 구성」).
- **결정 시점:** 출시 전. 서비스 수와 예상 트래픽으로 월 비용을 비교해 정한다.

---

## 15. 구현 로드맵 (서비스 오픈 전 공통 기능)

### 15.1 진행 원칙

1. **기준 앱(reference app)과 함께 만든다.** 첫 서비스가 정해져 있으면 그 서비스, 아니면 `core` 저장소 `examples/`의 단순한 샘플 서비스. 공통 패키지는 항상 기준 앱에 붙여 보며 구현한다.
2. **인터페이스 먼저, 구현은 나중에.** 타입·API 스키마·데이터 모델·이벤트를 먼저 확정한다.
3. **셀프호스트 기준으로 먼저 완성한다.** 클라우드는 어댑터 추가로 처리한다. `platform`은 출시 직전에 만든다.
4. **미정 사항에 의존하는 기능은 미룬다.** MoR, 가격, 클라우드 결정(「클라우드 선택」)이 필요한 작업은 뒤로.

### 15.2 공통 설계 기준 (구현 전 결정, ADR로 기록)

| 항목 | 정할 내용 |
|---|---|
| 기술 스택 | 결정(ADR-0001): TypeScript, Node 24, Better Auth, Zod, pg-boss, oxc 등. 백엔드·프론트엔드 프레임워크와 DB 접근 라이브러리는 서비스가 고르고, core는 중립(Fastify·Hono 어댑터, React 기준 UI, 내부 `pg` + Kysely) |
| 테넌트 모델 | 결정(ADR-0002): 앱 DB는 `org_id`, platform은 `(서비스, 조직)`. RLS + 트랜잭션 단위 `app.org_id`, URL 경로의 조직 slug. core는 PostgreSQL 필수, DB 밖 데이터는 `orgId` 접두어 규칙과 `registerTenantData` 등록 |
| 권한 모델 | 결정(ADR-0002): owner / admin / member / guest, `resource:action` 권한 이름, 조직 정책, 커스텀 역할 첫 버전 미제공 |
| 이벤트·감사 로그 형식 | 결정(ADR-0003): CloudEvents 1.0, `resource.과거형_동사`, 같은 트랜잭션 기록 + 아웃박스, 감사 로그 변경 불가·365일 보존, 고객 웹훅 |
| 설정 규칙 | 결정(ADR-0004): 배포 설정은 환경 변수(+`_FILE`), 운영 설정은 DB + 관리자 화면(환경 변수 우선). core 공통 변수는 접두어 없이 기능 영역 이름, 서비스 고유는 `<서비스>_`. 시작 시 전체 검증, DB 비밀값은 `SECRET_ENCRYPTION_KEYS` 암호화, 프론트엔드는 `/api/config` |
| DB 마이그레이션 | 결정(ADR-0005): core는 `core` 스키마 + ORM 무관 SQL 파일(먼저 실행), 서비스는 자기 도구로 `public` 스키마만. 앞으로만, N-1 호환, 메이저마다 합치기 |
| 인증 수단 | 결정(ADR-0007): 기본은 사용자명·이메일 + 비밀번호, TOTP, 패스키. 이메일·소셜·SSO는 확장 수단으로 등록 |
| 첫 설정과 로그인 | 결정(ADR-0011): 최초 관리자는 로그의 설정 키로(24시간, 한 번), 세션은 서명한 쿠키로만, 사람의 로그인과 기계의 토큰을 나눔, 복구는 24시간 링크 |
| API·오류 규칙 | 결정(ADR-0006): `/api/v1/orgs/{orgSlug}/...`, v1은 추가만, RFC 9457 + 고정 `code`, 결제·한도 거부 402, 커서 페이지네이션, 멱등 키·ETag |
| 버전·릴리스 | `core` 패키지 SemVer, 첫 서비스 출시 전까지 0.x, changesets |

ADR: 결정 하나당 한 페이지. "무엇을, 왜"만 기록한다.

### 15.3 단계

| 단계 | 내용 | 완료 기준 | 시작 가능 |
|---|---|---|---|
| 0. 기반 | `sillplate` 모노레포, 린트·테스트·CI, changesets, DCO 봇, Renovate, 설정 로더, DB·마이그레이션, OpenTelemetry 기본, 서비스 시작 템플릿(Compose·Helm 뼈대), 기준 앱 | 빈 기준 앱이 로컬 Docker Compose로 실행 | 끝남 (CI의 `smoke` 잡이 완료 기준을 확인) |
| 1. 인증·조직 | `auth`(로그인·패스키·2FA), `org`(조직·멤버·초대·역할·개인 조직), `api-tokens`, `audit-log` | 기준 앱에서 가입 → 조직 → 초대 → 권한 확인 | **지금 가능** |
| 2. 엔터프라이즈 인증 | `auth-enterprise`: SAML·OIDC SSO, SCIM, 도메인 검증, SSO 강제, 비상 계정, 고객용 SSO 설정 화면 | 테스트 IdP(Keycloak 컨테이너)로 SSO·SCIM 통합 테스트 통과 | 1단계 후 |
| 3. 셀프호스트 기반 | `mailer`, `storage`, `data-portability`, `telemetry`(업데이트 확인), `instance-admin`(단일 사용자 모드), Helm 차트 kind 검증 CI | 문서대로 설치·업그레이드 동작 | 1단계 후 (2와 병행 가능) |
| 4. 과금 인터페이스 | `entitlements`·`billing-client` 인터페이스 + no-op, `saas` headless 라이브러리(platform 없이 `testing`의 가짜 응답으로 개발), 사용량 계측 지점, 한도 안내 UI 컴포넌트 | 셀프호스트에서 제한 없이 동작 | 1단계 후 |
| 5. platform | 테넌트 레지스트리, 플랜 카탈로그, MoR 연동(테스트 모드), entitlements 결정 엔진, 결제 실패 상태 처리, 구독 API | 테스트 결제로 체험 → 결제 → 실패 → 복구 흐름 확인 | MoR·가격 결정 후 |
| 6. 인프라 | IaC, 「엣지: CloudFront vs Cloudflare」, 「DB 구성 (RDS vs Aurora)」, 백업·복원 훈련 | 스테이징 배포 | 「클라우드 선택」 결정 후 |

### 15.4 패키지 설계 문서 양식

```
# <패키지 이름> 설계
1. 목적과 범위: 하는 것 / 하지 않는 것
2. 공개 인터페이스: 함수·타입·HTTP API (코드로 작성)
3. 데이터 모델: 테이블, 관계, 인덱스, RLS 정책
4. 이벤트·감사 로그: 발생시키는 이벤트 목록
5. 권한: 필요한 권한 이름과 기본 역할 매핑
6. 셀프호스트 / 클라우드 동작 차이
7. 보안 고려 사항: 공격 시나리오와 대응
8. 테스트 계획: 단위, 통합(테스트 IdP 등), E2E
9. 미정 사항
```

### 15.5 지금 하지 않는 것

- `platform`, 결제 연동 (MoR·가격 결정 후)
- 멀티 리전, EKS, 별도 identity 서비스 (정해 둔 기준에 해당할 때)
- 기준 앱에서 쓰지 않는 기능 (쓰는 곳이 생기면 공통 패키지로 올림)

---

## 참고 링크

- Better Auth SSO: https://better-auth.com/docs/plugins/sso
- Better Auth SCIM: https://better-auth.com/docs/plugins/scim
- Ory Polis: https://github.com/ory/polis
- Polar seat 기반 가격: https://polar.sh/docs/features/seat-based-pricing
- Lago: https://github.com/getlago/lago
- MinIO 유지보수 모드 관련: https://infoq.com/news/2025/12/minio-s3-api-alternatives/
- GitLab 단일 코드베이스: https://about.gitlab.com/blog/a-single-codebase-for-gitlab-community-and-enterprise-edition/
- GitLab FOSS 미러: https://about.gitlab.com/gitlab-community-edition/
- PostHog 프로젝트 구조: https://posthog.com/handbook/engineering/project-structure
- Plausible Community Edition: https://plausible.io/blog/community-edition
- Amazon ECS Express Mode: https://docs.aws.amazon.com/AmazonECS/latest/developerguide/express-service-overview.html
- AWS App Runner 신규 고객 중단: https://docs.aws.amazon.com/apprunner/latest/dg/apprunner-availability-change.html
- Aurora Serverless v2 자동 일시 중지: https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/aurora-serverless-v2-auto-pause.html
- Amazon EKS 요금: https://aws.amazon.com/eks/pricing/
- Polar 정산 지원 국가: https://polar.sh/docs/merchant-of-record/supported-countries
- EU의 한국 적정성 결정 첫 재검토(2026-07): https://commission.europa.eu/news-and-media/news/commission-finds-republic-korea-continues-provide-adequate-level-protection-personal-data-2026-07-23_nl
- Better Auth 요금(셀프서비스 SSO 포함 범위): https://better-auth.com/pricing
- Zitadel 라이선스 변경: https://zitadel.com/blog/apache-to-agpl
- Google Cloud Run 요금: https://cloud.google.com/run/pricing
- Cloudflare 요금제(Free·Pro 기능): https://www.cloudflare.com/plans/
- Cloudflare for SaaS 요금: https://developers.cloudflare.com/cloudflare-for-platforms/cloudflare-for-saas/plans/
- Cloudflare Containers 요금: https://developers.cloudflare.com/containers/pricing/
- Vultr 관리형 DB 지원 지역: https://www.vultr.com/products/managed-databases/
- Oracle Cloud 상시 무료 자원: https://docs.oracle.com/iaas/Content/FreeTier/resourceref.htm
- Render 리전: https://render.com/docs/regions
