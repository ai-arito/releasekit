function blockedIPv4(first: number, second: number, third: number): boolean {
  return first === 0 || first === 10 || first === 127 || first >= 224
    || (first === 169 && second === 254)
    || (first === 172 && second >= 16 && second <= 31)
    || (first === 192 && second === 0 && third === 0)
    || (first === 198 && (second === 18 || second === 19))
    || (first === 192 && second === 168)
    || (first === 100 && second >= 64 && second <= 127);
}

function blockedIPv6(address: string): boolean {
  const [left = "", right, extra] = address.split("::");
  if (extra !== undefined) return true;
  const head = left ? left.split(":") : [];
  const tail = right ? right.split(":") : [];
  const zeros = 8 - head.length - tail.length;
  if (right === undefined ? zeros !== 0 : zeros < 1) return true;
  const words = [...head, ...Array<string>(zeros).fill("0"), ...tail].map(word => Number.parseInt(word, 16));
  const first = words[0]!;
  const second = words[1]!;
  if ((first & 0xffc0) === 0xfe80 || (first & 0xfe00) === 0xfc00 || (first & 0xff00) === 0xff00) return true;
  if (first === 0x2001 && second === 0) return true;
  if (first === 0x2002) return blockedIPv4(second >>> 8, second & 0xff, words[2]! >>> 8);

  const nat64 = first === 0x64 && second === 0xff9b;
  if (nat64 && words[2] === 1) return true;
  if (words[2] !== 0 || words[3] !== 0) return false;

  const zeroPrefix = first === 0 && second === 0;
  if (zeroPrefix && words[4] === 0 && words[5] === 0) return true;
  const mapped = zeroPrefix && words[4] === 0 && words[5] === 0xffff;
  const translated = zeroPrefix && words[4] === 0xffff && words[5] === 0;
  if (nat64 && words[4] === 0 && words[5] === 0) return true;
  const high = words[6]!;
  return (mapped || translated) && blockedIPv4(high >>> 8, high & 0xff, words[7]! >>> 8);
}

export function blockedDestinationHost(url: URL): boolean {
  const host = url.hostname.toLowerCase().replace(/\.+$/u, "");
  if (!host || host === "localhost" || host.endsWith(".localhost")) return true;
  if (host.startsWith("[")) return blockedIPv6(host.slice(1, -1));
  let canonical = host;
  if (url.hostname.endsWith("..")) {
    try {
      canonical = new URL("http://" + host).hostname;
    } catch {
      return true;
    }
  }
  const octets = canonical.split(".").map(Number);
  if (octets.length !== 4 || !octets.every(value => Number.isInteger(value) && value >= 0 && value <= 255)) return false;
  return blockedIPv4(octets[0]!, octets[1]!, octets[2]!);
}
