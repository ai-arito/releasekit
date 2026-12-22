import { inspect, isDeepStrictEqual } from "node:util";

export function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let x = Math.imul(state ^ (state >>> 15), state | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

export function defaultSeed() {
  const raw = process.env.PBT_SEED;
  if (raw === undefined) return 20261220;
  const trimmed = raw.trim();
  if (!/^-?\d+$/u.test(trimmed)) throw new RangeError("Invalid PBT_SEED");
  const seed = Number(trimmed);
  if (!Number.isSafeInteger(seed)) throw new RangeError("Invalid PBT_SEED");
  return seed;
}

// Keep the input tree behind each mapped value, even for non-invertible maps.
const leaf = value => ({ value, children: () => [] });
function arbitrary(draw) {
  let latest;
  return {
    draw,
    generate(random) {
      latest = draw(random);
      return latest.value;
    },
    *shrink(value) {
      if (latest && isDeepStrictEqual(value, latest.value))
        for (const child of latest.children()) yield child.value;
    },
  };
}

export const constant = value => arbitrary(() => leaf(value));
export function integer(min = -2147483648, max = 2147483647) {
  if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max) || min > max || !Number.isSafeInteger(max - min))
    throw new RangeError("Invalid integer range");
  const target = Math.max(min, Math.min(0, max));
  function node(value) {
    return { value, *children() {
      for (let step = value - target; step; step = Math.trunc(step / 2)) yield node(value - step);
    } };
  }
  return arbitrary(random => node(min + Math.floor(random() * (max - min + 1))));
}
export const nat = (max = 2147483647) => integer(0, max);
export function oneOf(...choices) {
  if (!choices.length) throw new RangeError("Empty choice");
  return arbitrary(random => choices[Math.floor(random() * choices.length)].draw(random));
}
export function constantFrom(...values) {
  if (!values.length) throw new RangeError("Empty choice");
  return map(nat(values.length - 1), i => values[i]);
}
export const boolean = () => constantFrom(false, true);

export function map(source, fn) {
  function transform(node) {
    return { value: fn(node.value), *children() {
      for (const child of node.children()) yield transform(child);
    } };
  }
  return arbitrary(random => transform(source.draw(random)));
}
export function filter(source, pred) {
  function retain(node) {
    return { value: node.value, *children() {
      for (const child of node.children()) if (pred(child.value)) yield retain(child);
    } };
  }
  return arbitrary(random => {
    for (let i = 0; i < 1000; i++) {
      const node = source.draw(random);
      if (pred(node.value)) return retain(node);
    }
    throw new Error("Filter exhausted after 1000 attempts");
  });
}

function sequence(nodes, minimum) {
  return { value: nodes.map(n => n.value), *children() {
    for (let size = nodes.length - minimum; size; size = Math.floor(size / 2)) {
      for (let i = 0; i + size <= nodes.length; i += size)
        yield sequence(nodes.toSpliced(i, size), minimum);
    }
    for (const [i, node] of nodes.entries())
      for (const child of node.children()) yield sequence(nodes.with(i, child), minimum);
  } };
}
export function array(source, { minLength = 0, maxLength = 32 } = {}) {
  if (minLength < 0) throw new RangeError("Negative length");
  const length = integer(minLength, maxLength);
  return arbitrary(random => sequence(Array.from({ length: length.generate(random) }, () => source.draw(random)), minLength));
}
export const tuple = (...sources) => arbitrary(random => sequence(sources.map(s => s.draw(random)), sources.length));
export function record(shape) {
  const keys = Object.keys(shape);
  return map(tuple(...Object.values(shape)), values => Object.fromEntries(keys.map((k, i) => [k, values[i]])));
}
export function string({ chars = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789", ...length } = {}) {
  return map(array(constantFrom(...chars), length), list => list.join(""));
}
export function unicodeString(options = {}) {
  const scalar = map(integer(0, 0x10ffff - 0x800), n => String.fromCodePoint(n < 0xd800 ? n : n + 0x800));
  return map(array(scalar, options), list => list.join(""));
}
export const bytes = options => map(array(nat(255), options), values => Uint8Array.from(values));
export const uuid = () => map(bytes({ minLength: 16, maxLength: 16 }), data => {
  const copy = Buffer.from(data);
  copy[6] = (copy[6] & 15) | 64;
  copy[8] = (copy[8] & 63) | 128;
  return copy.toString("hex").replace(/^(........)(....)(....)(....)/, "$1-$2-$3-$4-");
});
const segment = () => string({ minLength: 1, maxLength: 16 });
export const email = () => map(tuple(segment(), segment()), ([user, host]) => user + "@" + host + ".test");
export const urlPath = () => map(array(segment(), { maxLength: 5 }), parts => "/" + parts.join("/"));

export async function forAll(source, predicate, { runs = 200, seed = defaultSeed(), maxShrinks = 200 } = {}) {
  if (!Number.isSafeInteger(runs) || runs < 1 || !Number.isSafeInteger(maxShrinks) || maxShrinks < 0 ||
      !Number.isSafeInteger(seed)) throw new RangeError("Invalid property options");
  const random = mulberry32(seed);
  async function failure(value) {
    try {
      if (await predicate(structuredClone(value)) === false) return new Error("Predicate returned false");
    } catch (error) {
      return error instanceof Error ? error : new Error(String(error));
    }
  }
  for (let run = 1; run <= runs; run++) {
    let node = source.draw(random);
    let error = await failure(node.value);
    if (!error) continue;
    const original = node.value;
    let attempts = 0;
    shrink: while (attempts < maxShrinks) {
      for (const child of node.children()) {
        if (++attempts > maxShrinks) break;
        if (isDeepStrictEqual(child.value, node.value)) continue;
        const next = await failure(child.value);
        if (next) {
          node = child;
          error = next;
          continue shrink;
        }
      }
      break;
    }
    const details = { seed, run, original, shrunk: node.value, error };
    throw Object.assign(new Error("PBT failure " + inspect(details, { depth: null }), { cause: error }), details);
  }
}
