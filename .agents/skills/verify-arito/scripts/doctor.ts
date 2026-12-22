import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import setup from '../../../../apps/account/tests/e2e/global-setup'

export default async function launch() {
  const { E2E_OUTPUT_DIR: dir, E2E_BASE_URL: url, E2E_PORT: port, E2E_INSPECTOR_PORT: inspector } = process.env
  assert(dir && path.isAbsolute(dir) && path.basename(dir) === 'scratch' && !existsSync(dir))
  assert(/^[0-9a-f]{32}$/.test(path.basename(path.dirname(dir))))
  assert(port && inspector && port !== inspector && [port, inspector].every(p => /^\d{4,5}$/.test(p)))
  assert.equal(url, 'http://localhost:' + port)
  assert.equal(process.env.E2E_APP_ROOT, process.cwd())
  const stop = await setup()
  try {
    const owners = execFileSync('pwsh', ['-NoProfile', '-Command', `
      $ErrorActionPreference = 'Stop'
      foreach ($port in ${port},${inspector}) {
        $listeners = Get-NetTCPConnection -State Listen -LocalPort $port
        foreach ($owner in ($listeners.OwningProcess | Sort-Object -Unique)) {
          $id = $owner
          for ($i=0; $i -lt 12 -and $id -ne ${process.pid}; $i++) {
            $id = (Get-CimInstance Win32_Process -Filter "ProcessId=$id").ParentProcessId
          }
          if ($id -ne ${process.pid}) { throw "foreign listener $owner" }
          "port=$port pid=$owner"
        }
      }`], {encoding:'utf8'}).trim()
    console.log(owners)
    const config = JSON.parse(readFileSync('dist/releasekit_account/wrangler.e2e.json','utf8'))
    assert.equal(config.vars.APP_ORIGIN, url)
    assert.equal(config.vars.RP_ID, 'localhost')
    const get = (route: string) => fetch(url + route, {redirect:'error', signal:AbortSignal.timeout(10000)})
    assert.deepEqual(await (await get('/api/health')).json(), {status:'ok',service:'releasekit'})
    assert.equal((await get('/api/v1/circles')).status, 401)
    const asset = readFileSync('dist/client/index.html','utf8').match(/src="(\/assets\/index-[\w-]+\.js)"/)?.[1]
    assert(asset && (await (await get('/login')).text()).includes(asset))
    assert(readFileSync('dist/client' + asset).equals(Buffer.from(await (await get(asset)).arrayBuffer())))
    const folder = path.join(dir,'state/v3/d1/miniflare-D1DatabaseObject')
    const tables = new Set(['users','links','banners','changelog_outputs','error_issues'])
    for (const file of readdirSync(folder).filter(f => f.endsWith('.sqlite') && f !== 'metadata.sqlite')) {
      const db = new DatabaseSync(path.join(folder,file), {readOnly:true})
      try {
        for (const {name} of db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all()) tables.delete(String(name))
      } finally { db.close() }
    }
    assert.equal(tables.size, 0, [...tables].join(','))
    console.log('Doctor OK', url, asset, 'anonymous 401', folder)
    return stop
  } catch (error) {
    await stop()
    throw error
  }
}
