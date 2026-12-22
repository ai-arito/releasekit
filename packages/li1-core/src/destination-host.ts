function blockedIPv4(first: number, second: number): boolean {
  return first === 0 || first === 10 || first === 127
    || (first === 169 && second === 254)
    || (first === 172 && second >= 16 && second <= 31)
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
  const high = words[6]!;
  if ((first & 0xffc0) === 0xfe80 || (first & 0xfe00) === 0xfc00) return true;
  if (words.slice(0, 5).some(word => word !== 0)) return false;
  if (words[5] === 0xffff) return blockedIPv4(high >>> 8, high & 0xff);
  return words[5] === 0 && high === 0 && (words[7] === 0 || words[7] === 1);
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
  return blockedIPv4(octets[0]!, octets[1]!);
}
