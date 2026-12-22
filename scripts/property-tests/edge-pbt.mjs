import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import { buildSync } from 'esbuild';

export const root = fileURLToPath(new URL('../../', import.meta.url));

export function core(path, expose = '') {
  const file = root + 'packages/' + path + '.ts';
  const result = buildSync({
    stdin: { contents: readFileSync(file, 'utf8') + '\n' + expose, loader: 'ts',
      resolveDir: dirname(file), sourcefile: file },
    bundle: true, write: false, platform: 'node', format: 'cjs',
  });
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', result.outputFiles[0].text)(mod, mod.exports, createRequire(file));
  return mod.exports;
}

const rawSeed = process.env.PBT_SEED;
const seed = rawSeed === undefined ? 880017 : (/^-?\d+$/u.test(rawSeed.trim()) ? Number(rawSeed.trim()) : NaN);
if (!Number.isSafeInteger(seed)) throw RangeError('PBT_SEED must be an integer');

function random(state) {
  return limit => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 2 ** 32) * limit);
  };
}

export const text = (r, size, alphabet = 'abcXYZ09_-/ .+%&=あ雲') =>
  Array.from({ length: size }, () => alphabet[r(alphabet.length)]).join('');

async function shrink(input, check, error) {
  let best = input;
  async function fails(candidate) {
    try { await check(candidate); }
    catch (next) {
      if (next.name === error.name && next.code === error.code && next.stack.split('\n').find(l => l.includes('.test.mjs:')) ===
          error.stack.split('\n').find(l => l.includes('.test.mjs:'))) {
        best = candidate;
        error = next;
        return true;
      }
    }
    return false;
  }
  for (const key of Object.keys(input)) {
    const value = best[key];
    if (typeof value === 'number') {
      for (let step = value; step >= 1; step = Math.floor(step / 2)) {
        while (best[key] >= step && await fails({ ...best, [key]: best[key] - step })) {}
      }
    } else if (typeof value === 'string' || Array.isArray(value)) {
      for (let size = value.length; size; size = Math.floor(size / 2)) {
        for (let i = 0; i + size <= best[key].length;) {
          const current = best[key];
          if (!await fails({ ...best, [key]: current.slice(0, i).concat(current.slice(i + size)) })) i++;
        }
      }
    }
  }
  return { best, error };
}

export function forAll(name, generate, check) {
  test(name + ' (150 cases)', async () => {
    const r = random(seed);
    for (let i = 0; i < 150; i++) {
      const input = generate(r);
      try { await check(input); }
      catch (failure) {
        const { best, error } = await shrink(input, check, failure);
        throw Error('PBT_SEED=' + seed + ' case=' + i + ' shrunk=' + JSON.stringify(best), { cause: error });
      }
    }
  });
}
