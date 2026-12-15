import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { appendFileSync, closeSync, existsSync, openSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export default async function setup() {
  const root = path.resolve(process.env.E2E_APP_ROOT ?? '.');
  const output = path.resolve(process.env.E2E_OUTPUT_DIR ?? 'e2e-results');
  const port = process.env.E2E_PORT ?? '8797';
  const inspectorPort = process.env.E2E_INSPECTOR_PORT ?? '9797';
  const state = path.join(output, 'state');
  const env = { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false',
    TMPDIR: path.join(output, 'tmp'),
    XDG_CONFIG_HOME: path.join(output, 'config'),
    WRANGLER_REGISTRY_PATH: path.join(output, 'registry') };
  rmSync(output, { recursive: true, force: true });
  mkdirSync(path.join(output, 'tmp'), { recursive: true });
  const localWrangler = path.resolve('node_modules/wrangler/bin/wrangler.js');
  const wrangler = existsSync(localWrangler) ? localWrangler : path.resolve('../../node_modules/wrangler/bin/wrangler.js');
  const files = readdirSync(path.join(root, 'migrations')).filter(file => file.endsWith('.sql')).sort();
  const schema = path.join(output, 'schema.sql');
  writeFileSync(schema, files.map(file => `-- ${file}\n${readFileSync(path.join(root, 'migrations', file), 'utf8')}`).join('\n\n'));
  const migrations = execFileSync(process.execPath, [wrangler, 'd1', 'execute', 'releasekit-account', '--local', '--persist-to', state, '--file', schema], { cwd: root, env, stdio: 'pipe', encoding: 'utf8' });
  const logsetMigrationsDir = path.resolve(root, '../logset/migrations');
  if (existsSync(logsetMigrationsDir)) {
    const logsetFiles = readdirSync(logsetMigrationsDir).filter(file => file.endsWith('.sql')).sort();
    const logsetSchema = path.join(output, 'logset-schema.sql');
    writeFileSync(logsetSchema, logsetFiles.map(file => `-- ${file}\n${readFileSync(path.join(logsetMigrationsDir, file), 'utf8')}`).join('\n\n'));
    execFileSync(process.execPath, [wrangler, 'd1', 'execute', 'releasekit-logset', '--local', '--persist-to', state, '--file', logsetSchema], { cwd: root, env, stdio: 'pipe', encoding: 'utf8' });
  }
  const bannerMigrationsDir = path.resolve(root, '../banner/migrations');
  if (existsSync(bannerMigrationsDir)) {
    const bannerFiles = readdirSync(bannerMigrationsDir).filter(file => file.endsWith('.sql')).sort();
    const bannerSchema = path.join(output, 'banner-schema.sql');
    writeFileSync(bannerSchema, bannerFiles.map(file => `-- ${file}\n${readFileSync(path.join(bannerMigrationsDir, file), 'utf8')}`).join('\n\n'));
    execFileSync(process.execPath, [wrangler, 'd1', 'execute', 'releasekit-banner', '--local', '--persist-to', state, '--file', bannerSchema], { cwd: root, env, stdio: 'pipe', encoding: 'utf8' });
  }
  const li1MigrationsDir = path.resolve(root, '../li1/migrations');
  if (existsSync(li1MigrationsDir)) {
    const li1Files = readdirSync(li1MigrationsDir).filter(file => file.endsWith('.sql')).sort();
    const li1Schema = path.join(output, 'li1-schema.sql');
    writeFileSync(li1Schema, li1Files.map(file => `-- ${file}\n${readFileSync(path.join(li1MigrationsDir, file), 'utf8')}`).join('\n\n'));
    execFileSync(process.execPath, [wrangler, 'd1', 'execute', 'releasekit-li1', '--local', '--persist-to', state, '--file', li1Schema], { cwd: root, env, stdio: 'pipe', encoding: 'utf8' });
  }
  const clipMigrationsDir = path.resolve(root, '../clip/database/migrations');
  if (existsSync(clipMigrationsDir)) {
    const clipFiles = readdirSync(clipMigrationsDir).filter(file => file.endsWith('.sql')).sort();
    const clipSchema = path.join(output, 'clip-schema.sql');
    writeFileSync(clipSchema, clipFiles.map(file => `-- ${file}\n${readFileSync(path.join(clipMigrationsDir, file), 'utf8')}`).join('\n\n'));
    execFileSync(process.execPath, [wrangler, 'd1', 'execute', 'releasekit-clip', '--local', '--persist-to', state, '--file', clipSchema], { cwd: root, env, stdio: 'pipe', encoding: 'utf8' });
  }
  writeFileSync(path.join(output, 'migrations.log'), `${files.length} migration files\n${migrations}`);
  const built = path.join(root, 'dist/releasekit_account/wrangler.json');
  const config = JSON.parse(readFileSync(built, 'utf8'));
  config.services = config.services.map(({ binding }: { binding: string }) => ({ binding, service: 'account-e2e-sister-services', entrypoint: 'AccountHubInternalApi' }));
  config.vars = { ...config.vars, APP_ORIGIN: `http://localhost:${port}`, RP_ID: 'localhost', INTENT_NAVIGATION_ENABLED: 'false' };
  config.cache = { enabled: false };
  config.observability = { enabled: false };
  for (const entry of Object.values(config.exports ?? {}) as Array<{ cache?: { enabled: boolean } }>) entry.cache = { enabled: false };
  delete config.ai;
  const filename = path.join(path.dirname(built), 'wrangler.e2e.json');
  writeFileSync(filename, JSON.stringify(config));
  const children: ChildProcess[] = [];
  function start(args: string[], logname: string) {
    const logfile = path.join(output, logname);
    const descriptor = openSync(logfile, 'w');
    const child = spawn(process.execPath, [wrangler, 'dev', '--local', ...args], { cwd: root, env, detached: true, stdio: ['ignore', descriptor, descriptor] });
    closeSync(descriptor);
    child.on('exit', (code, signal) => appendFileSync(logfile, `\nWorker exit: code=${code} signal=${signal}\n`));
    children.push(child);
  }
  const stop = () => { for (const child of children) {
    if (child.pid === undefined || child.exitCode !== null) continue;
    if (process.platform === 'win32') {
      // Windows cannot signal a process group; kill the tree so workerd goes too.
      try { execFileSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { }
      continue;
    }
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
    }
  } };
  process.once('exit', stop);
  start(['-c', filename, '-c', path.resolve('tests/e2e/sister-services/wrangler.jsonc'), '--port', port, '--local-upstream', `localhost:${port}`, '--inspector-port', inspectorPort, '--persist-to', state], 'worker.log');
  try {
    const deadline = Date.now() + 180_000;
    while (Date.now() < deadline) {
      if (children.some(child => child.exitCode !== null)) throw new Error('ローカル Worker が終了しました。e2e-results/*.log を確認してください。');
      const health = await fetch(`http://localhost:${port}/api/health`, { redirect: 'error' }).catch(() => null);
      if (health?.ok) return async () => { stop(); };
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    throw new Error('ローカル Worker の起動がタイムアウトしました。e2e-results/*.log を確認してください。');
  } catch (error) { stop(); throw error; }
}
