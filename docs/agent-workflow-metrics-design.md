# Agent workflow metrics — 설계 문서

- 상태: 자동 갱신 중. 이 문서는 규칙 v12 기준이다
- 작성일: 2026-12-06
- 대상 저장소: `GraffitoRyu/GraffitoRyu` (공개), `GraffitoRyu/profile-activity-data` (비공개)

## 1. 목적

프로필의 `Agent-Driven Development` 섹션이 말하는 **Plan → Execute → Verify → Decide** 흐름을 실제 작업 기록으로 보여준다. "AI를 얼마나 많이 쓰는가"가 아니라 **AI에게 어떻게 일을 맡기고, 어떻게 검증하고, 어디서 사람이 판단하는가**를 드러내는 것이 목표다.

### 비목적

- 토큰 사용량이나 비용 자체를 성과로 내세우지 않는다. 토큰은 효율 지표의 분모로만 쓴다.
- 점수나 순위를 매기지 않는다. 지표는 일하는 방식의 구성비로 보여준다.
- 개별 작업, 프로젝트, 회사 업무의 내용을 공개하지 않는다.

## 2. 설계 원칙

1. **결과와 규율이 투입량보다 먼저다.** 대시보드 상단은 결과와 검증 지표가 차지한다.
2. **사람의 판단이 보여야 한다.** 질문, 승인, 중단, 교정은 실패가 아니라 협업의 증거로 표시한다.
3. **도구에 묶이지 않는다.** Codex와 Claude Code를 같은 정의로 측정한다. 집계는 도구별(`codex`, `claude-code`)로 보존하고, 공개 화면에서는 합계를 기본으로 하되 플랫폼별 범례 구분 표현은 시안을 보고 정한다.
4. **분모를 함께 공개한다.** 모든 비율은 `n`과 함께 보인다. 표본이 적으면(`n < 20`) 비율 대신 "표본 부족"을 표시한다. 대표 지표는 비율이 아니라 건수로 보인다(v12).
5. **판정 규칙을 공개한다.** 무엇을 "검증"으로 셌는지 이 문서 7절에 명시한다. 추정치임을 숨기지 않는다.
6. **실패하면 닫힌다(fail-closed).** 수집, 검증, 스키마 중 하나라도 실패하면 기존 공개 파일을 그대로 둔다.

## 3. 측정 단위

| 용어 | 정의 |
|---|---|
| **작업 턴** | 사람의 요청 1건에서 에이전트가 응답을 끝낼 때까지. Claude Code는 사용자 프롬프트(도구 결과·메타 메시지 제외) 1건, Codex는 `task_started`~`task_complete` 1쌍. 서브에이전트 내부 턴은 부모 턴에 포함한다. |
| **변경 턴** | 파일을 바꾼 작업 턴. Claude Code `Edit`·`Write`·`NotebookEdit`, Codex `apply_patch`, 또는 파일을 쓰는 셸 명령(7절)이 하나 이상 있는 턴. 기록 경로와 문서(`.md` 등)만 쓴 턴은 제외한다(v11). |
| **검증 행동** | 7절의 검증 규칙에 맞는 도구 호출. |
| **닫은 작업** (v12) | 사용자가 완료 상태로 옮긴 이슈 1건. Jira 전환 응답에서 도착 상태 이름이 `완료`나 `Done`이거나 `배포완료`로 끝나는 것만 센다. 여러 번 닫았어도 1건이다. |
| **검사 결과** (v12) | 테스트, 타입·린트, 빌드가 통과했는지 실패했는지. 실행했는지가 아니라 결과다. |
| **에이전트 PR** | 작업 턴 안에서 생성되었거나 연결된 PR. Claude Code `pr-link` 기록, Codex의 `gh pr create` 실행 결과에서 얻는다. |

날짜는 KST 기준이며, 작업 턴은 시작 시각의 날짜에, 닫은 작업은 닫은 날짜에 속한다.

## 4. 지표 정의

### 4.1 Plan — 맥락을 먼저 파악하는가

| 지표 | 계산 | 공개 |
|---|---|---|
| 맥락 우선률 | 첫 파일 변경 전에 읽기·검색 행동이 있었던 변경 턴 ÷ 변경 턴 | 비율 + n |
| 계획 수립 턴 | 변경 턴 중, 그 턴이나 같은 세션의 앞선 턴에 계획 신호가 있는 턴 ÷ 변경 턴 (v10) | 비율 |

### 4.2 Execute — 어떻게 위임하는가

| 지표 | 계산 | 공개 |
|---|---|---|
| 맡긴 작업 (v12) | 다른 에이전트나 세션을 새로 띄워 일을 맡긴 횟수. `Agent`, Codex `spawn_agent`·`create_thread`, 성공한 Orca 작업자 시작을 센다 | 건수 |
| 통과한 작업에 든 것 (v12) | 맡긴 작업 가운데, 검사를 통과한 닫은 작업에 들어간 것 | 건수 |
| 변경 규모 | 추가·삭제한 줄 수의 30일 합계 | 합계 (보조 지표) |

### 4.3 Verify — 완료를 선언하기 전에 확인하는가 (핵심 지표)

| 지표 | 계산 | 공개 |
|---|---|---|
| **검사를 통과한 닫은 작업** (v12) | 닫은 작업 가운데 마지막 코드 변경 뒤의 검사가 통과한 것 ÷ 제품을 바꾼 닫은 작업. 결과는 모두 통과, 기존 실패 남김, 실패, 검사 안 함으로 나눈다(7.0절) | 건수, **대시보드 대표 지표** |
| 빌드까지 통과 (v12) | 위 작업 가운데 마지막 변경 뒤 빌드도 통과한 것 | 건수 |
| 검증 종류 구성 | 검증 행동을 테스트, 타입·린트, 빌드, 런타임(브라우저·시뮬레이터)으로 나눈 비율 | 구성비 막대 |
| 자기 교정 루프 | 검증이 실패한 뒤 다시 변경하고 재검증해 통과한 횟수 | 횟수 (v1.1, 실패·통과 판정이 안정된 뒤) |

### 4.4 Decide — 사람이 어디서 판단하는가

| 지표 | 계산 | 공개 |
|---|---|---|
| 판단 지점 | 에이전트가 사람에게 묻거나 승인을 받은 횟수(`AskUserQuestion`, 계획 승인, 권한 결정) ÷ 작업 턴 × 10 | "10턴당 n회" |
| 개입 | 사람이 중단·거부한 횟수(Claude Code 중단 기록·권한 거부, Codex `turn_aborted`) | 횟수 |

해석 원칙: 판단 지점이 0에 가까운 것은 좋은 신호가 아니다. 대시보드 문구는 "사람이 결정한 지점"으로 표현하고, 높고 낮음에 가치 판단을 붙이지 않는다.

### 4.5 Outcome — 결과로 이어졌는가

| 지표 | 계산 | 공개 |
|---|---|---|
| 에이전트 PR 병합 수 | 30일 안에 병합된 에이전트 PR 수 | 개수 |
| 병합률 | 병합 ÷ (병합 + 닫힘), 열린 PR 제외 | 비율 |
| 리드타임 | PR 생성부터 병합까지 걸린 시간의 중앙값 | 시간 |
| 되돌림률 | 병합 후 14일 안에 revert된 에이전트 PR ÷ 병합 | 비율 |

GitHub API로 PR 상태를 조회한다. 저장소 이름과 PR 번호는 비공개 저장소에만 남기고 공개 화면에는 개수와 비율만 나간다.

### 4.6 Efficiency — 보조 지표

| 지표 | 계산 | 공개 |
|---|---|---|
| 캐시 재사용률 | 캐시 읽기 토큰 ÷ 전체 입력 토큰 | 비율 |
| 병합 PR당 토큰 | 30일 토큰 ÷ 30일 병합 에이전트 PR | 값 (하단 작게) |

Codex 토큰은 기존처럼 계정 단위 공식 API(`account/usage/read`)를 쓰고, Claude Code 토큰은 로그의 `usage` 필드를 합산한다.

## 5. 공개·비공개 경계

| 데이터 | 기기 로컬 | 비공개 저장소 | 공개 프로필 |
|---|---|---|---|
| 닫은 이슈 (v12) | 캐시에는 SHA-256 값만 | HMAC 값과 결과 낱말만 (기기 사이 중복 제거용) | 결과별 건수만 |
| 명령 출력 (v12) | 읽어서 통과·실패와 테스트 수만 남김 | ✗ | ✗ |
| 원본 로그, 프롬프트, 응답, 명령 원문 | 원래 위치에만 | ✗ | ✗ |
| 경로, 저장소명, 브랜치, 이슈 키 | 읽기만 함 | ✗ | ✗ |
| 세션 ID | 읽기만 함 | HMAC 해시만 (중복 제거용) | ✗ |
| PR 저장소·번호 | — | ✓ (결과 조회용) | ✗ |
| 기기 식별 | — | 무작위 슬롯 ID | ✗ |
| 날짜별 개수·합계 | — | ✓ | 30일 집계·비율만 |

HMAC 키는 기기의 로컬 설정에만 두며 어떤 저장소에도 커밋하지 않는다. 이슈 번호는 짧아서 단순 해시로는 되돌릴 수 있으므로 비공개 저장소에도 HMAC 값만 둔다. 두 기기에서 닫힌 같은 이슈를 한 건으로 세려면 두 기기의 키가 같아야 한다(v12).

## 6. 구조

```
[기기 A: MacBook]                        [기기 B: Mac mini]
 Claude Code 로그 ─┐                      Claude Code 로그 ─┐
 Codex 로그 ───────┼→ device collector     Codex 로그 ───────┼→ device collector
                   │   (증분 파싱, 정규화)                   │
                   └→ devices/<slot>/YYYY-MM-DD.json          └→ devices/<slot>/YYYY-MM-DD.json
                                  │                                   │
                                  └──────→ profile-activity-data (private) ←──┘
                                                       │
                                  [MacBook, 매일 09:00 KST]
                                   merge → GitHub PR 결과 조회 → 검증 → 렌더
                                                       │
                                  GraffitoRyu/GraffitoRyu (public)
                                   metrics/agent-workflow.json
                                   assets/agent-workflow.svg, assets/agent-workflow-ko.svg
```

### 6.1 기기 수집기 (device collector)

- 두 기기 모두 같은 코드를 실행한다. 실행 시각은 08:00 KST이며, 기기가 잠들어 있었다면 깨어난 뒤 launchd가 실행한다.
- **증분 파싱:** 파일별 커서(경로 해시, inode, 크기, 마지막 오프셋)를 로컬 상태 디렉터리에 둔다. Codex 로그만 7.7GB라 전체 재파싱은 하지 않는다.
- **재계산 창:** 자정을 넘긴 세션과 늦게 기록된 이벤트를 위해 최근 3일은 매번 다시 계산해 덮어쓴다.
- **압축 로그:** Codex는 며칠 지난 세션을 같은 폴더에서 `.jsonl.zst`로 압축한다. 수집기는 Node 내장 zstd로 압축본도 읽고, 같은 세션의 원본 `.jsonl`이 있으면 원본만 센다.
- **보존 기간:** Claude Code는 기본 설정에서 오래된 대화 기록을 정리한다(`cleanupPeriodDays`). 매일 요약을 비공개 저장소에 남기므로 원본이 지워져도 집계는 유지된다.
- **어댑터 분리:** `claude-code` 어댑터와 `codex` 어댑터가 각자 로그를 읽어 공통 이벤트(`turn`, `read`, `edit`, `verify`, `plan`, `delegate`, `ask`, `interrupt`, `pr`, `usage`)로 바꾼다. 로그 형식이 바뀌어 알 수 없는 구조가 일정 비율을 넘으면 그 날짜를 업로드하지 않고 실패로 기록한다.
- **네트워크 재시도:** 깨어난 직후 네트워크가 없을 수 있어 clone·fetch·push는 30초, 90초 뒤 두 번 더 시도한다.
- **되돌아 읽기(v12):** 닫은 날보다 앞선 작업을 찾으려고 창보다 14일 앞의 로그까지 읽는다. 게시하는 날짜는 창 안의 날뿐이다.
- **못 읽은 결과(v12):** 닫은 작업의 검사 결과를 하나라도 읽지 못하면 수집기의 오류로 보고 그 날짜의 요약 전체를 올리지 않는다. 실행은 실패로 끝나고, 다음 실행이 그 날짜부터 다시 모은다.
- **규칙 변경:** 수집 상태에 `rulesVersion`을 기록한다. 규칙 버전이 바뀌면 다음 실행에서 30일 전체를 다시 집계한다. 게시기는 현재 규칙과 다른 버전의 요약을 건너뛰고, 그 기기는 누락으로 처리한다.
- 비공개 저장소에 push할 때는 기기 전용 경로(`devices/<slot>/`)만 바꾼다. 충돌이 나면 rebase 후 1회 재시도하고, 강제 push는 하지 않는다.

### 6.2 합산·게시기 (MacBook)

게시 위치는 2026-12-07에 Mac mini에서 MacBook으로 바꿨다. Mac mini는 수집만 한다. 게시기는 한 대만 둔다.


1. 비공개 저장소를 가져와 기기별 일일 요약을 검증한다.
2. 세션 해시로 중복을 제거하고 날짜별로 합산한다.
3. 에이전트 PR 목록으로 GitHub API를 조회해 병합 여부, 리드타임, revert를 계산한다. 조회 결과는 비공개 저장소의 `outcomes/`에 캐시한다.
4. 닫은 작업은 이슈마다 한 건으로 합친다. 판정된 결과가 "제품 변경 아님"보다 앞서고, 그다음은 더 늦게 닫은 날, 같은 날이면 더 나쁜 결과를 쓴다(v12).
5. 공개 스키마로 줄이고 검증한 뒤 SVG를 렌더한다.
6. 기존 게시 절차(격리 worktree, 허용 경로 검사, hook 검증, 강제 push 금지)로 공개 저장소에 반영한다.

**기기 누락 처리:** 예상한 기기 가운데 하나라도 창의 어느 날을 보고하지 않았으면 그대로 게시하되 공개 JSON의 `coverage`를 `partial`로 표시한다(v12, 그전에는 최근 2일만 보았다). 일이 없던 날도 빈 요약을 올리므로, 빠진 날은 아직 못 모았거나 못 읽은 날이다. 기기 수는 공개하지 않는다.

## 7. 판정 규칙

Claude Code는 도구 이름과 Bash 명령, Codex는 `exec_command` 인자 문자열을 기준으로 판정한다.

### 7.0 닫은 작업의 결과 (v12)

| 결과 | 조건 |
|---|---|
| 모두 통과 | 마지막 코드 변경 뒤에 돌린 검사가 종류마다 마지막 결과에서 모두 통과했다 |
| 기존 실패 남김 | 실패가 남았고, 작업 기록에 그 실패가 변경 전부터 있었다는 설명이 있다. 좁은 테스트만 다시 통과시켰어도 가장 넓은 테스트에 이런 실패가 남아 있으면 여기에 넣는다 |
| 실패 | 실패가 남았고 그런 설명이 없다 |
| 검사 안 함 | 마지막 코드 변경 뒤에 검사가 없다 |
| 제품 변경 아님 | 고친 코드도, 닫은 세션이 돌린 검사도 없다. 분모에서 뺀다 |
| 못 읽음 | 검사 종류 가운데 하나라도 끝내 결과를 읽지 못했다. 다른 종류가 통과했어도 통과로 확정하지 않는다. 공개하는 결과가 아니라 수집기의 오류다(6.1절) |

- **결과 읽기:** 종료 코드를 먼저 본다. 명령이 검사의 종료 코드를 직접 찍었으면(`echo "exit=$?"`) 그 숫자를 읽는다. 파이프나 이어 붙인 명령이 종료 코드를 가리면 검사 종류마다 출력 문구로 읽는다. 타입·린트는 통과하면 조용하므로 문구가 없으면 통과로 보고, 테스트와 빌드는 문구가 없으면 못 읽음이다.
- **통과로 세지 않는 것:** 공백 검사(`git diff --check`), 리뷰, 브라우저 확인. 이것만 있으면 검사 안 함이다. 스크립트에 넘긴 글에 검사 이름이 적힌 것도 검사가 아니다. 스크립트가 다른 명령을 실행했으면 출력에 검사 결과가 있을 때만 센다.
- **작업의 범위:** 닫은 세션과 하위 에이전트, 이슈 이름이 붙은 worktree에서 닫기 전 14일 안에 바꾼 저장소다. 여러 저장소를 바꿨으면 가장 나쁜 결과를 쓴다. 같은 세션이 닫은 다른 이슈의 worktree는 뺀다. 다만 두 이슈를 함께 닫았거나, 그 이슈를 닫은 뒤에도 거기서 계속 고쳤으면 누구의 작업인지 기록만으로는 알 수 없어 양쪽에 모두 센다. 다른 이슈의 worktree에서 일하며 이 이슈를 언급만 한 세션은 작업 세션으로 보지 않는다. 다른 곳에 커밋한 작업에서 커밋 없이 시험만 한 폴더는 뺀다.
- **다른 기기에서 바꾼 작업:** 고친 기록이 이 기기에 없으면 닫은 세션이 직접 돌린 검사로 판정한다.
- **빌드:** 전체 검사 스크립트(`check`)는 빌드를 포함하므로 빌드로도 센다. `check:pre-push`에는 빌드가 없으므로 세지 않는다.

### 7.1 명령 분류

| 분류 | 규칙 (요약) |
|---|---|
| 읽기·검색 | `Read`, `Grep`, `Glob`, `cat`·`sed -n`·`rg`·`grep`·`find`·`ls`·`git log/diff/show/status`, 웹 검색(Claude `WebSearch`·`WebFetch`, Codex `web.search`, v5) |
| 파일 변경 | `Edit`, `Write`, `NotebookEdit`, `apply_patch`, 셸 리다이렉션으로 파일 쓰기, `sed -i`, python·node 스크립트의 파일 쓰기(`write_text`, `open(..., 'w')`, `writeFileSync` 등, v5) |
| 검증: 테스트 | 패키지 매니저 `test` 스크립트, `vitest`, `jest`, `pytest`, `playwright test`, `node --test`, `go test`, `cargo test`, **인라인 단언 스크립트**(python/node heredoc·`-c`·`-e` 안의 `assert`, 파일을 쓰는 스크립트는 제외) |
| 검증: 타입·린트 | `tsc`, `typecheck`, `eslint`, `lint`, `biome`, `ruff`, `mypy`, `prettier --check`(경로 실행 포함), `git diff --check`, 저장소 점검 스크립트(`check`, `check:*`, `format:check`, `gate`, `verify`, `validate`, v5) |
| 검증: 빌드 | `build` 스크립트, `next build`, `vite build`, `xcodebuild` |
| 검증: 런타임 | 브라우저 도구(`Claude_Browser`, `claude-in-chrome`, Codex 브라우저 자동화 `cua_repl`, v5), iOS 시뮬레이터(`xcrun simctl` 포함), `playwright screenshot` 등, `curl`로 로컬 서버 확인. 브라우저는 로컬 주소를 연 턴에서만 센다. |
| 계획 (v2부터) | 계획 도구(`update_plan`, `TodoWrite`, `ExitPlanMode`), Codex 앱 진행 체크리스트(`update_running_summary`)·목표(`create_goal`, `thread_goal_updated`), 프롬프트의 계획 요청(계획·플랜·plan), 번호 3단계 이상에 계획·단계·순서 표현이 있는 답변, plan·spec·design 이름이거나 plans·specs 폴더의 문서 작성, Jira 이슈 읽기(`getJiraIssue`, v10), 계획 단계가 있는 작업 스킬 불러오기(v10). 글 내용은 로컬에서 참·거짓으로만 판정하고 밖으로 내보내지 않는다. |
| 검증: 리뷰 (v3) | 리뷰 에이전트 위임(Claude Code `subagent_type`, Codex `task_name`에 review·reviewer·verif·qa·audit·검토·검증), 리뷰·검증 스킬 실행(같은 이름 규칙, 한 턴에 같은 스킬은 1회) |
| 스킬 기반 (v3) | 세션에서 작업 스킬을 처음 불러온 턴부터 그 세션의 이후 모든 턴. 불러오기는 `Skill` 도구, 슬래시 명령(내장 명령 제외), `SKILL.md` 읽기(도구·셸 명령)로 판정한다. 답변 말투만 바꾸는 스킬(caveman, ultracave)은 제외한다. 스킬 이름은 수집기 밖으로 내보내지 않고 개수만 센다. 분모는 전체 턴이다. |
| 위임 | `Agent`, Claude Code `SendMessage`(다른 세션·에이전트에 작업 전달, v5), Codex `spawn_agent`, `followup_task`, 다른 스레드에 작업 전달(`create_thread`, `send_message_to_thread`, v5) |
| 판단 지점 | Claude Code `AskUserQuestion`, 계획 승인. Codex(v4) `request_user_input`, Desktop `request_user_input_async`: `call_id`당 1회, 질문이 실제로 전달된 경우(`AgentMessage`의 `delivery: async`와 `questions`, 또는 `accepted: true` 결과)만 센다. |
| 개입 | 사용자 중단 기록, 권한 거부, Codex `turn_aborted` |

규칙은 코드의 단일 표(`workflow-classify.mjs`)로 관리하고, 표가 바뀌면 공개 JSON의 `rulesVersion`을 올린다. 규칙 변경 전후의 값은 같은 기준으로 비교하지 않는다.

추가 판정 원칙:

- **서브에이전트 귀속:** 서브에이전트 세션(Codex `source.subagent.thread_spawn.parent_thread_id`, Claude Code sidechain 전용 transcript)의 작업은 시각 기준으로 부모 세션의 해당 턴에 합친다. 서브에이전트 안의 질문·중단은 에이전트 간 상호작용이므로 판단 지점·개입에서 제외한다. 부모가 없는 서브에이전트(Codex 승인 검토 guardian 등)는 토큰 사용량만 집계한다.
- **사람의 개입만 센다:** Claude Code `toolDenialKind`가 `user-rejected`, `interrupted`, `cancelled`인 경우만 개입으로 센다. `automode-blocked`, `permission-rule`처럼 규칙이나 분류기가 막은 경우는 제외한다.

**v5 전수 점검(2026-12-07):** 30일 로그의 모든 기록 종류·도구 이름을 세어 미분류 항목을 대조했다. 남긴 것: 원격 주소 확인(`curl`, 브라우저)은 세지 않는다. Codex 이미지 보기(`ImageView`)는 검증인지 참고 자료 보기인지 구분할 수 없어 세지 않는다. 파일을 쓰면서 `assert`가 있는 스크립트는 패치 스크립트로 보고 테스트가 아니라 변경으로 센다.

**v6 검증 판정 보정(2026-12-07):** 사용자 지적("검증 없이 종결하지 않는데 64%·45%는 낮다")으로 미검증 턴을 전수 확인해 세 가지 오판을 고쳤다.
- 스크립트 본문의 `=>`, `a > b`, HTML 태그를 셸 리다이렉션(파일 쓰기)으로 잘못 읽었다. 따옴표·heredoc 본문은 셸 판정에서 뺀다.
- 검증 뒤 결과 기록(로그, 보고서, 증거, 영수증·체크포인트·마감 기록, `CONTEXT-*.md`, `.codex/context`, 캐시·상태, 임시 경로)을 쓴 것을 마지막 변경으로 보았다. 기록 쓰기는 변경이 아니다.
- 임시 폴더(`/tmp`, `/private/tmp`, `$TMPDIR`)로 이동해 만든 시안·분석 스크립트는 결과물 변경이 아니다.
- 검증이 다음 턴에 이어지는 경우를 놓쳤다. 같은 세션의 다음 턴이 다시 고치기 전에 검증으로 시작하면 이전 변경 턴도 검증한 것으로 센다.
- 결과(MacBook 30일): Codex 검증 64% → 96%, Claude Code 45% → 90%. 변경 턴은 Codex 636 → 429, Claude Code 96 → 52로 줄었다(기록·임시 작업 제외).

**v7(2026-12-07):** Mac mini Claude Code 미검증 14턴을 분류한 결과 11턴이 오판이었다.
- 명령 안에서 임시 경로를 담은 변수(`S=/tmp/…`, `F=$(mktemp)`, `$TMPDIR`)로 쓴 파일은 변경이 아니다.
- Orca 내장 브라우저(`orca eval`·`snapshot`·`click`·`goto` 등)와 `orca computer` 조작은 브라우저 확인이다. 로컬 주소가 있으면 로컬 미리보기로 센다.
- 같은 세션에서 앞서 로컬 미리보기를 열었다면 이후 턴의 브라우저 확인도 런타임 검증으로 센다.
- 설명(description)이 리뷰·검토인 일반 서브에이전트도 리뷰 검증으로 센다.

**v8(2026-12-07):** v7 뒤 Mac mini에 남은 미검증 4턴 중 3턴의 규칙 공백을 메웠다.
- 변수에 담아 부른 Orca(`O=…/orca; $O eval …`)도 Orca 브라우저 확인으로 센다.
- `sed -i`·`perl -pi`의 대상 파일(명령의 마지막 인자)이 임시·기록 경로면 변경이 아니다. `apply_patch`는 항상 변경이다.

**v9(2026-12-07, 검증 종류 점검):** Verify 카드의 종류별 비중을 실제 명령과 대조했다.
- 검사 이름은 실제로 실행한 명령에서만 센다. 읽기 명령(`cat vitest.config`, `tail …/.bin/tsc`, `rg eslint`)과 heredoc 본문의 글자, 줄을 넘는 일치는 검사가 아니다. `git diff --check`는 계속 Lint로 센다.
- python·node 스크립트의 `assert` 중 결과 기록(로그·영수증·manifest·체크포인트) 경로를 다루거나 git 상태만 보는 것은 Test가 아니다(사용자 결정: 결과물 확인만 Test).
- `git commit`·`git push` 출력에 husky·lint-staged·`check:pre-*` hook 실행이 보이면 Lint 검사로 센다(사용자의 lint 루틴은 hook과 `check:pre-push`로 돈다). `--no-verify`는 제외한다.
- `pnpm buildcheck`는 Build로 센다.
- MacBook 결과: Codex Test 3,238 → 1,476, 검증 후 종료 96% → 93%(기록 확인만 하고 끝낸 턴이 미검증으로 바뀜). Claude Code 검증 후 종료 87%.

**v10(2026-12-08, 계획 지표 점검):** 게시 수치 17%가 낮다는 사용자 지적으로 Plan 지표를 실제 로그와 대조했다.
- 분모가 전체 턴이었다. 전체 턴의 77%는 파일을 바꾸지 않은 질문·상태 확인·세션 지시 턴이다. 분모를 변경 턴으로 바꿨다(사용자 결정, 검증·맥락 먼저와 같은 분모).
- 계획은 바로 다음 턴까지만 이어졌다. 같은 세션에서 세운 계획은 세션 끝까지 이어지는 것으로 본다(사용자 결정).
- Jira 이슈를 읽고 한 작업은 이슈를 작업 명세로 본다(사용자 결정).
- 계획 단계가 있는 작업 스킬(이슈 워크플로, 작업 하네스, 계획 작성·실행, OpenSpec 제안·적용 등)을 불러오면 계획 신호다(사용자 결정). 이름 목록은 수집기 안에만 둔다.
- 첫 답변의 짧은 실행 선언("A 대조하고 B 확인합니다")은 계획으로 세지 않는다(사용자 결정).
- MacBook 결과(변경 턴 기준): Codex 38% → 95%, Claude Code 60% → 100%. 증가분 대부분은 세션 이어받기다(이어받기 없이 60%). 스킬·Jira 신호의 추가 기여는 Codex 16턴·4턴이다.

**v11(2026-12-23, 검증률 점검):** 게시 수치가 75%로 떨어졌다는 사용자 지적으로 미검증 턴을 실제 로그와 대조했다.
- 문서(`.md`·`.mdx`·`.txt`·`.rst`)만 쓴 턴은 변경 턴이 아니다. 문의서·조사 기록·설계 문서에는 돌릴 테스트·린트·빌드가 없다. 코드와 문서를 함께 바꾼 턴은 계속 변경 턴이다. 검사 뒤에 문서만 기록해도 미검증으로 되돌아가지 않는다.
- 여러 턴에 걸쳐 고치고 커밋 전에 한 번 검사하면 그 사이의 변경 턴을 모두 검증한 것으로 센다. 표준검증(`check:pre-push`)을 마지막에 돌리는 루틴에 맞춘 것이다. 검사 없이 먼저 커밋했으면 인정하지 않는다. 실패한 커밋은 커밋으로 보지 않는다.
- 이렇게 뒤 턴에서 인정하는 검사는 테스트·타입/린트·빌드·실행 확인뿐이다. 리뷰만 한 것은 인정하지 않는다. 그 검사가 해당 변경을 다뤘는지까지는 알 수 없다.
- 변경 턴이 분모인 맥락 우선률·계획 수립률과 일별 막대도 함께 바뀐다.
- 비중이 0보다 크고 1% 미만인 검증 종류는 `<1%`로 표시한다.

**v12(2026-12-26, 대표 지표 교체):** 사용자 지적("검증 통과되고 완료된 것만 닫았다")으로 대표 지표가 엉뚱한 것을 잰다는 것을 확인했다.
- v11까지는 턴마다 검사를 실행했는지를 셌다. 통과했는지는 보지 않았고, 작업이 끝난 것인지도 보지 않았다. 닫은 작업의 검사 결과로 바꿨다.
- 비율 대신 건수로 보인다. 결과를 모르는 작업은 값으로 게시하지 않는다.
- 위임률(위임한 턴의 비율)을 없애고 맡긴 건수와, 그 가운데 검사를 통과한 작업에 든 건수를 보인다. Orca로 맡긴 일도 센다. 메시지만 보낸 것은 맡긴 것으로 세지 않는다.

### 7.2 알려진 한계

- **이슈 없는 작업(v12):** 이슈 없이 한 작업은 닫은 신호가 일정하지 않아 세지 않는다. 화면에 그렇게 적는다.
- **기존 실패의 근거(v12):** 변경 전부터 있던 실패인지는 작업 기록의 설명으로 판정한다. 수집기가 이전 커밋에서 테스트를 다시 돌려 확인하지는 않는다.
- **두 기기로 나뉜 작업(v12):** 한 기기에서 고치고 다른 기기에서 다른 이슈 번호로 닫으면 두 기록을 잇지 못한다. 이런 작업은 제품 변경 아님으로 남아 분모에서 빠진다.
- **검사의 범위(v12):** 통과한 검사가 그 변경을 실제로 다뤘는지는 알 수 없다.

- **Codex 판단 지점:** v3까지는 `request_user_input`만 찾아 0건이 나와 "측정 불가"로 표시했다. Codex Desktop은 `request_user_input_async`로 질문하므로 v4(2026-12-07)부터 센다. 일반 답변 글로 묻는 질문은 세지 않는다.
- **Codex PR 연결:** 최근 30일 Codex 세션에서 `gh pr create` 결과로 연결된 PR이 0건이었다. 다른 경로(GitHub 앱·MCP 등)로 PR을 만든 경우를 찾는 규칙은 결과 지표 구현 단계에서 보강한다.
- **런타임 검증:** 브라우저 도구는 같은 턴에 로컬 미리보기가 있을 때만 검증으로 센다. 원격 스테이징 확인은 v1에서 세지 않는다.
- **변경 줄 수:** Codex는 `FileChange`(apply_patch) 기록만 줄 수를 알 수 있다. 셸로 파일을 고친 턴은 변경 턴으로는 세지만 줄 수는 0으로 남는다. 줄 수는 보조 지표로만 쓴다.
- **단계 카드의 검증 종류 구성:** 실행한 횟수다. 통과한 횟수가 아니다. 통과 여부는 대표 지표에서만 본다.

## 8. 스키마

### 8.1 기기 일일 요약 (비공개)

```json
{
  "schemaVersion": 2,
  "deviceSlot": "d-7f3a0000",
  "date": "2026-12-05",
  "rulesVersion": 12,
  "sources": { "codex": { "...": "아래와 같은 구조" }, "claude-code": { "...": "아래와 같은 구조" } },
  "closed": [{ "id": "<hmac>", "outcome": "passed", "built": false }]
}
```

`sources`의 각 항목 구조:

```json
{
  "sessions": ["<hmac>", "..."],
  "turns": { "total": 0, "change": 0, "contextFirst": 0, "planned": 0, "skillGuided": 0 },
  "handoffs": { "made": 0, "checked": 0 },
  "verify": { "test": 0, "typeLint": 0, "build": 0, "runtime": 0, "review": 0 },
  "decide": { "asks": 0, "interventions": 0 },
  "lines": { "added": 0, "removed": 0 },
  "usage": { "input": 0, "cacheRead": 0, "output": 0, "source": "local-log" },
  "prs": [{ "repoHmac": "<hmac>", "ref": "<private: owner/name#n>" }],
  "parse": { "unknownRecords": 0, "totalRecords": 0 }
}
```

### 8.2 공개 지표 (`metrics/agent-workflow.json`)

```json
{
  "schemaVersion": 2,
  "metricScope": "agent-workflow",
  "rulesVersion": 12,
  "timezone": "Asia/Seoul",
  "window": { "from": "2026-11-06", "to": "2026-12-05" },
  "coverage": "complete",
  "closedTasks": { "passed": 0, "knownFailures": 0, "failed": 0, "unchecked": 0, "noProductChange": 0, "built": 0 },
  "summary": {
    "turns": 0,
    "changeTurns": 0,
    "contextFirst": { "rate": null, "n": 0 },
    "planned": { "rate": null, "n": 0 },
    "skillGuided": { "rate": null, "n": 0 },
    "handoffs": { "made": 0, "checked": 0 },
    "decisionPoints": { "per10Turns": null, "n": 0, "sources": ["claude-code", "codex"] },
    "interventions": 0,
    "agentPrs": { "merged": 0, "closed": 0, "open": 0 },
    "mergeRate": { "rate": null, "n": 0 },
    "medianLeadTimeHours": null,
    "revertRate": { "rate": null, "n": 0 },
    "tokensPerMergedPr": null
  },
  "verifyMix": { "n": 0, "test": null, "typeLint": null, "build": null, "runtime": null, "review": null },
  "bySource": { "codex": { "...": "도구별 같은 값과 토큰" }, "claude-code": { "...": "도구별 같은 값과 토큰" } },
  "days": [{ "date": "2026-11-06", "turns": 0, "changeTurns": 0, "bySource": { "codex": { "change": 0 }, "claude-code": { "change": 0 } } }]
}
```

검증 규칙: 정확한 키 집합, 30일 연속 날짜, 모든 비율은 0~1, `n < 20`이면 `rate`는 `null`. 빌드까지 통과한 수는 제품을 바꾼 닫은 작업 수를 넘을 수 없다.

## 9. 대시보드 시안 (텍스트)

```
Agent workflow · last 30 days                                   rules v12

  CLOSED AFTER CHECKS PASSED  MERGED AGENT PRs        HUMAN DECISION POINTS
  57 / 60                     23  · 91% merge rate    3.1 / 10 turns
  all passed 40 · known failures 17 · failed 2 · unchecked 1 · build passed too 8

  Plan ── Execute ── Verify ── Decide
  context-first 78%   handed off 120   test 52 · type/lint 21 · runtime 18 · build 9   asks · interventions

  [30일 막대: 일별 변경 턴, Codex(아래)·Claude Code(위)를 플랫폼 색으로 쌓음]

  lead time 6.2h median · revert 0% · cache reuse 89% · tokens/merged PR 41M
```

README의 Plan, Execute, Verify, Decide 흐름도와 같은 순서와 색을 쓴다. 숫자는 예시다.

실제 게시본은 요약·단계·일별 세 장의 SVG로 나뉘고, 각각 데스크톱용과 좁은 화면용(`<picture>`, `max-width: 1279px`)이 있다. 제목·기간·캡션·주석 같은 단순 텍스트만 README 마크다운에 둔다. 일별 막대에는 검증 여부를 나누어 표시하지 않는다. 검증은 요약의 닫은 작업 결과로만 보여 준다.

## 10. 기존 시스템 변경

- `scripts/profile-activity/`에 `adapters/claude-code.mjs`, `adapters/codex.mjs`, `classify.mjs`, `device-collect.mjs`, `merge.mjs`, `outcomes.mjs`, `render-workflow.mjs`를 추가한다.
- `publish.mjs`의 `GENERATED_PATHS`에 새 공개 파일 3개를 추가한다. 기존 Codex 파일을 유지할지는 열린 질문 2에 따른다.
- 설정 스키마를 `schemaVersion: 3`으로 올리고, 기기 역할(`collector` / `collector+publisher`), 데이터 저장소, HMAC 키 경로를 추가한다.
- 설치 영수증과 런타임 manifest 검증 방식은 그대로 쓴다.
- `AGENTS.md`의 허용 경로 목록과 `docs/profile-activity.md`를 갱신한다.
- README 변경은 자동 실행이 아니라 사람이 승인한 1회성 커밋으로 한다.

## 11. 검증 계획

- 어댑터: 실제 로그에서 구조만 남긴 합성 fixture로 단위 테스트. 원본 로그는 fixture로 쓰지 않는다.
- 분류 규칙: 규칙 표의 각 행에 대해 맞는 예와 틀린 예 테스트.
- 공개 스키마: 금지 필드(경로, 저장소명, 기기 ID)가 들어가면 실패하는 테스트.
- 합산: 두 기기 중복 세션, 누락 기기, 자정 경계, 규칙 버전 변경 시나리오.
- 게시: 기존 테스트 유지, dry-run으로 생성 파일 diff 확인.
- 실제 데이터 dry-run 결과(SVG)를 승인받은 뒤 첫 게시.

## 12. 구현 순서

1. 분류 규칙과 어댑터 2종, 단위 테스트
2. 기기 수집기와 비공개 저장소 업로드 (이 Mac에서 dry-run)
3. 합산기, GitHub 결과 조회, 공개 스키마
4. SVG 렌더러 2종, 실제 데이터 시안 공유
5. 이 Mac 설치 → Mac mini 설치 → 1주일 병행 확인 → README 반영

## 13. 결정 사항 (2026-12-06)

1. **회사 저장소 PR:** 보류. 결정 전까지 결과 지표는 개인 저장소 PR만 집계하고, 회사 조직 저장소 PR은 수집 단계에서 제외한다.
2. **기존 Codex 대시보드:** 이 섹션으로 통합한다. README에서 별도 그림은 빼고, Codex 토큰은 계정 API 수치로 주석에 넣는다. 기존 게시기가 갱신하는 파일은 자동 갱신 연동 전까지 그대로 둔다.
3. **Claude Code 토큰:** 출처 명시를 전제로 승인. 합산 방식과 플랫폼별 범례 구분 표현은 시안을 보고 결정한다. 이를 위해 사용량과 행동 지표를 도구별로 나눠 집계한다.
4. **대표 지표:** "완료 전 검증률"을 대시보드 맨 앞에 둔다. → v12(2026-12-26)에서 "검사를 통과한 닫은 작업"으로 바꿨다.
5. **일별 차트:** 최근 30일 변경 턴을 플랫폼별로 쌓은 막대. 히트맵은 데이터가 충분히 쌓인 뒤에 다시 검토한다. 작업 시간·검증 통과율은 v1에서 차트에 넣지 않는다.
