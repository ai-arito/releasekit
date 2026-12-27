import { readdirSync } from 'node:fs';
import path from 'node:path';

export function workerModules(directory = 'dist/releasekit_account') {
  const modulesRoot = path.resolve(directory);
  const chunks = readdirSync(modulesRoot, { recursive: true, encoding: 'utf8' })
    .filter(file => file !== 'index.js' && file.endsWith('.js'));
  const modules = ['index.js', ...chunks].map(file => ({
    type: 'ESModule' as const, path: path.resolve(modulesRoot, file),
  }));
  return { modulesRoot, modules };
}
