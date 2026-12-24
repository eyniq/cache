// TRUSTED_PROXY_CIDRS (src/http/client-address.ts): the proxies whose X-Forwarded-For entries
// count. Here, not in src/http/, because the config parser uses it and the npm entry (worker
// threads) must stay free of the server modules.
import { BlockList, isIP } from 'node:net';

/** TRUSTED_PROXY_CIDRS: addresses and CIDR ranges (IPv4, IPv6) of the proxies in front. */
export class TrustedProxies {
  private readonly list = new BlockList();
  /** The accepted entries, lowercased (for logs and tests). */
  readonly entries: readonly string[];

  private constructor(entries: string[]) {
    this.entries = entries;
  }

  /** Comma-separated entries; `problems` names those that are not an address or CIDR range. */
  static parse(raw: string): { proxies: TrustedProxies | null; problems: string[] } {
    const entries: string[] = [];
    const problems: string[] = [];
    const proxies = new TrustedProxies(entries);
    for (const item of raw.split(',')) {
      const entry = item.trim().toLowerCase();
      if (entry === '') continue;
      if (proxies.add(entry)) entries.push(entry);
      else problems.push(`${JSON.stringify(entry)} is not an IP address or CIDR range`);
    }
    return { proxies: entries.length > 0 ? proxies : null, problems };
  }

  /** Whether `address` (normalized, as clientAddress returns it) is a listed proxy. */
  has(address: string): boolean {
    const family = isIP(address);
    if (family === 0) return false;
    return this.list.check(address, family === 6 ? 'ipv6' : 'ipv4');
  }

  private add(entry: string): boolean {
    const slash = entry.indexOf('/');
    const address = slash < 0 ? entry : entry.slice(0, slash);
    const family = isIP(address);
    if (family === 0) return false;
    const type = family === 6 ? 'ipv6' : 'ipv4';
    if (slash < 0) {
      this.list.addAddress(address, type);
      return true;
    }
    const bits = entry.slice(slash + 1);
    const prefix = /^\d{1,3}$/.test(bits) ? Number(bits) : -1;
    if (prefix < 0 || prefix > (family === 6 ? 128 : 32)) return false;
    this.list.addSubnet(address, prefix, type);
    return true;
  }
}
