---
name: verify-arito
description: Verify ReleaseKit (ai-arito/releasekit) after UI, permissions, email or API changes. Drive Account, li1, Banner, Logset and Clip through Chromium and local workerd with isolated D1.
---

# ReleaseKit の実機検証

Windows の専用 worktree で PowerShell 7、Node 24、npm、Playwright の Chromium を使う。別タスクと dist、プロセス、D1 を共有しない。以下のブロックは同じシェルで順に実行する。失敗時も Cleanup を行う。

## Launch

ルートで `npm.cmd ci --no-audit --no-fund --prefer-offline` を実行する。Chromium 未導入時は `npx.cmd --no-install playwright install chromium`。秘密情報や .dev.vars をコピーしない。Wrangler はローカル限定。

Vite で Worker とクライアントをビルドする。追跡設定は変換時だけ無効化する。空の文字列を URL に変換しないよう clipTelemetry 呼び出しも外す。計測機能そのものの検証には使えない。成果物をデプロイしない。

```powershell
$ErrorActionPreference='Stop'
$env:WRANGLER_SEND_METRICS='false'
npm.cmd run build:shared
if ($LASTEXITCODE) { throw 'shared build' }
Set-Location apps/account
@'
import { createBuilder } from 'vite'
const seen = new Set()
const builder = await createBuilder({build:{sourcemap:false},plugins:[{
  name:'verify-local', enforce:'pre',
  transform(code,id) {
    if (id.endsWith('/account/shared/tracking.ts')) {
      const result = code.replace(/export const CLIP_DSN = "[^"]+";/,'export const CLIP_DSN = "";')
        .replace('clipTelemetry(CLIP_DSN)', '{ enabled:false }')
      if (!result.includes('CLIP_DSN = "";') || result.includes('clipTelemetry(CLIP_DSN)')) throw Error(id)
      seen.add('dsn')
      return result
    }
    if (id.endsWith('/account/src/lib/analytics.ts')) {
      const result = code.replace('const ENABLED = import.meta.env.PROD;', 'const ENABLED = false;')
      if (result === code) throw Error(id)
      seen.add('analytics')
      return result
    }
  }
}]})
await builder.buildApp()
if(seen.size !== 2) throw Error('telemetry guard')
console.log('local build: DSN empty, analytics disabled')
'@ | node --input-type=module
if ($LASTEXITCODE) { throw 'local build' }
$tracking=Get-Content shared/tracking.ts -Raw
if ($tracking -notmatch 'CLIP_DSN = "([^"]+)"') { throw 'check telemetry source' }
$dsn=$Matches[1]
if (Get-ChildItem dist -Recurse -Filter *.js | Select-String -SimpleMatch $dsn -List) { throw 'unsafe build' }
```

次のブロックで新しい出力先を作り、HTTP と Inspector に別々の空きポートを割り当てる。実行前に [機能表](features/README.md) から対象を選び、必要に応じて $filter のみを置換する。1 回の起動に Doctor、Drive、停止を含む。再試行は apps/account でこのブロックの先頭から。既存の E2E_OUTPUT_DIR を渡さない。global-setup.ts は起動時にその中身を削除する。

```powershell
$ErrorActionPreference='Stop'
$env:E2E_APP_ROOT=$PWD.Path
Remove-Item Env:LOGSET_SHARE_SCREENSHOT -ErrorAction SilentlyContinue
$env:WRANGLER_SEND_METRICS='false'
$proof=Join-Path (Split-Path (git rev-parse --show-toplevel)) 'verify-arito-proof'
$run=Join-Path $proof ([guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $run | Out-Null
$env:E2E_OUTPUT_DIR=Join-Path $run 'scratch'
$ports=1..2 | ForEach-Object { [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,0) }
try {
  foreach ($listener in $ports) { $listener.Start() }
  $env:E2E_PORT=$ports[0].LocalEndpoint.Port
  $env:E2E_INSPECTOR_PORT=$ports[1].LocalEndpoint.Port
} finally { foreach ($listener in $ports) { $listener.Stop() } }
$env:E2E_BASE_URL="http://localhost:$env:E2E_PORT"
$run
git rev-parse HEAD | Set-Content "$run/head.txt"
$filter='ダイアログの閉じる|owner edit action|all account emails|li1 hides other'
npx.cmd --no-install playwright test -c ../../.agents/skills/verify-arito/scripts/playwright.config.ts -g $filter 2>&1 | Tee-Object "$run/drive.log"
$code=$LASTEXITCODE
```

tests/e2e/global-setup.ts は各 migrations の SQL を名前順に連結する。Clip は database/migrations。releasekit-account、releasekit-logset、releasekit-banner、releasekit-li1、releasekit-clip に順に `wrangler d1 execute` を `--local --persist-to` と出力先直下の state で実行する。dist/releasekit_account/wrangler.e2e.json と tests/e2e/sister-services/wrangler.jsonc を使い、同じ state で `wrangler dev --local` を起動する。ヘルス待ちは最大 180 秒。Ready ログだけでは合格にしない。

## Doctor

scripts/doctor.ts はセットアップ後、Drive 前に読み取り専用で次を確認する。

- 両ポートのリスナーが今回の Playwright の子孫。APP_ORIGIN と RP_ID が localhost に一致する。
- GET /api/health が releasekit、status が ok。匿名の /api/v1/circles は 401。/login の JS ファイル名と配信バイト列が dist/client と一致する。
- 今回の state に users、links、banners、changelog_outputs、error_issues が存在する。

drive.log の `Doctor OK` を確認する。ログイン後の認証確認は [Account](features/account.md) の fixture が担う。異常時は worker.log を確認し、Cleanup 後に新規起動して同じチェックを通す。

## Drive

ローカル検証ビルドは `src/lib/analytics.ts` の `ENABLED = false` で計測を無効にする。`window.dataLayer` を検証する landing-stories.spec.ts の GA4 テストと account-hardening.spec.ts は `$filter` に含めない。

1 worker、再試行なし。ログインが必要な spec は support/fixtures.ts で使い捨ての owner、サークル、作品、鍵を用意する。support/passkey.ts の仮想認証器で実際のログイン画面を通す。localhost を IP に置き換えない。

- [Account](features/account.md) の作品作成・権限・メールと [li1](features/li1.md) の 403/404 を既定で実行する。[Banner](features/banner.md)、[Logset](features/logset.md)、[Clip](features/clip.md) は表のフィルターを使う。
- 共通 UI は `$filter='公開LP全ルート|owner edit action|統合サイドバー'`。LP は 1440、768、390、320 px の明暗で横溢れとモバイル操作高 44 px を確認する。管理画面も各サービスの trace で同じ階層の見出しと本文の左端を比較する。意図したアイコン分の字下げは区別する。LP の判定を管理画面に流用しない。
- 個別の追加操作は対象 spec の同じ page と認証済み fixture で行う。必要なデータがなければ到達できなかった経路と理由を記録する。

## Evidence

worktree の隣の verify-arito-proof に実行ごとの $run を残す。head.txt、drive.log、scratch 内の worker.log、migrations.log、results.json、report/index.html、artifacts 配下の PNG と trace.zip を照合する。trace には認証情報が含まれ得るためローカル限定。

操作前、クリックや入力、結果、再読込後を trace で追う。POST の成功に加え、保存後の GET または DB の対象行を確認する。画面だけで配信・送信を断定しない。Account の service binding は sister-services/worker.js の代替応答。実際の外部配信や外部サービスへの送信は対象外。

## Cleanup

Playwright が終了時に global-setup の stop を呼ぶ。Windows では起動した Wrangler の PID ツリーだけを停止する。中断時は worker.log と今回の state、ポートをコマンドラインで照合し、自分のプロセスだけを停止する。名前で一括停止しない。以下で残存を確認してから、一時状態だけを削除する。証跡を含む scratch 自体は残す。最後に専用 worktree の差分を確認し、不要になった作業環境を破棄する。

```powershell
$scratch=Join-Path $run 'scratch'
if ((Split-Path $run) -ne $proof -or (Split-Path $run -Leaf) -notmatch '^[0-9a-f]{32}$' -or
    (Resolve-Path -LiteralPath $scratch).Path -ne $scratch -or
    (Get-Item $scratch).LinkType) { throw 'unexpected scratch path' }
$owners=Select-String -Path "$run/drive.log" -Pattern '^port=(\d+) pid=(\d+)'
foreach ($owner in $owners) {
  $workerId=[int]$owner.Matches[0].Groups[2].Value
  if (Get-Process -Id $workerId -ErrorAction SilentlyContinue) { throw "check PID $workerId" }
}
foreach ($port in $env:E2E_PORT,$env:E2E_INSPECTOR_PORT) {
  if (Get-NetTCPConnection -State Listen | Where-Object LocalPort -eq $port) { throw "busy $port" }
  "released $port" | Tee-Object "$run/cleanup.log" -Append
}
foreach ($name in 'state','li1-access','config','registry','tmp','schema.sql','banner-schema.sql','clip-schema.sql','logset-schema.sql','li1-schema.sql') {
  $item=Join-Path $scratch $name
  if (Test-Path -LiteralPath $item) {
    if ((Get-Item -LiteralPath $item).LinkType -or (Split-Path (Resolve-Path -LiteralPath $item).Path) -ne $scratch) { throw $item }
    Remove-Item -LiteralPath $item -Recurse -Force
  }
}
$files=Get-ChildItem $scratch -File -Recurse
$files | Group-Object Extension | Select-Object Name,Count | Out-String | Tee-Object "$run/cleanup.log" -Append
if ($code -ne 0 -or !(Test-Path "$scratch/results.json") -or !(Test-Path "$scratch/worker.log") -or
    !($files | Where-Object Extension -eq '.png') -or !($files | Where-Object Extension -eq '.zip')) { throw "check $run" }
```

## Helpers

Launch の `-c` で scripts/playwright.config.ts を指定する。既存のレポーターとテスト設定を継承し、globalSetup に scripts/doctor.ts を指定する。単独実行は不要。機能やセレクタを変更したら `$pstack-maintain-verification-skill` で機能表と実画面を照合する。
