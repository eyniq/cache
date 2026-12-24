import type { IncomingMessage } from 'node:http';
import { describe, expect, it } from 'vitest';
import { TrustedProxies, clientAddress } from '../../src/http/client-address.ts';

const req = (remote: string | undefined, xff?: string | string[]) =>
  ({
    socket: { remoteAddress: remote },
    headers: xff === undefined ? {} : { 'x-forwarded-for': xff },
  }) as unknown as IncomingMessage;

describe('clientAddress', () => {
  it('uses the socket address when no proxy is trusted, ignoring X-Forwarded-For', () => {
    expect(clientAddress(req('10.0.0.5', '203.0.113.9'), 0)).toBe('10.0.0.5');
    expect(clientAddress(req('::ffff:10.0.0.5'), 0)).toBe('10.0.0.5');
    expect(clientAddress(req(undefined), 0)).toBeUndefined();
  });

  it('takes the address the outermost trusted proxy saw', () => {
    // One ingress: it appended the real client; anything left of it is client-controlled.
    expect(clientAddress(req('10.0.0.1', 'spoofed, 203.0.113.9'), 1)).toBe('203.0.113.9');
    // Two proxies: CDN appended the client, ingress appended the CDN.
    expect(clientAddress(req('10.0.0.1', '1.1.1.1, 203.0.113.9, 198.51.100.2'), 2)).toBe(
      '203.0.113.9',
    );
    expect(clientAddress(req('10.0.0.1', ['1.1.1.1', '203.0.113.9']), 1)).toBe('203.0.113.9');
  });

  it('unwraps IPv4-mapped addresses in any case and keeps other IPv6 addresses', () => {
    expect(clientAddress(req('10.0.0.1', '::FFFF:203.0.113.9'), 1)).toBe('203.0.113.9');
    expect(clientAddress(req('::ffff:abcd'), 0)).toBe('::ffff:abcd');
    expect(clientAddress(req('2001:DB8::1'), 0)).toBe('2001:db8::1');
  });

  it('falls back to the socket address for a missing or invalid header', () => {
    expect(clientAddress(req('10.0.0.1'), 1)).toBe('10.0.0.1');
    expect(clientAddress(req('10.0.0.1', 'garbage'), 1)).toBe('10.0.0.1');
    expect(clientAddress(req('10.0.0.1', '203.0.113.9'), 3)).toBe('203.0.113.9');
  });

  describe('with TRUSTED_PROXY_CIDRS', () => {
    const proxies = TrustedProxies.parse('10.0.0.0/8, fd00::/8, 198.51.100.2').proxies;

    it('ignores X-Forwarded-For from a socket that is not a listed proxy', () => {
      // A client that reaches the pod directly cannot pick a new address per request.
      expect(clientAddress(req('192.0.2.7', '203.0.113.9'), 1, proxies)).toBe('192.0.2.7');
      expect(clientAddress(req('192.0.2.7', '203.0.113.10'), 1, proxies)).toBe('192.0.2.7');
      expect(clientAddress(req('::ffff:192.0.2.7', '203.0.113.9'), 1, proxies)).toBe('192.0.2.7');
    });

    it('takes the entry a listed proxy appended, as without the list', () => {
      expect(clientAddress(req('10.1.2.3', 'spoofed, 203.0.113.9'), 1, proxies)).toBe(
        '203.0.113.9',
      );
      expect(clientAddress(req('::ffff:10.1.2.3', '203.0.113.9'), 1, proxies)).toBe('203.0.113.9');
      expect(clientAddress(req('fd12::1', '2001:db8::5'), 1, proxies)).toBe('2001:db8::5');
      expect(clientAddress(req('10.1.2.3'), 1, proxies)).toBe('10.1.2.3');
    });

    it('stops the walk at the first entry that is not a listed proxy', () => {
      // CDN (198.51.100.2) and ingress: the CDN appended the client.
      expect(clientAddress(req('10.0.0.1', '1.1.1.1, 203.0.113.9, 198.51.100.2'), 2, proxies)).toBe(
        '203.0.113.9',
      );
      // The CDN was bypassed: the ingress appended the real sender, whose own entry is ignored.
      expect(clientAddress(req('10.0.0.1', 'spoofed, 192.0.2.7'), 2, proxies)).toBe('192.0.2.7');
      // A malformed entry from a listed proxy: the proxy itself is the client.
      expect(clientAddress(req('10.0.0.1', 'nonsense'), 1, proxies)).toBe('10.0.0.1');
    });

    it('parses addresses and CIDR ranges and names the bad entries', () => {
      const parsed = TrustedProxies.parse(
        ' 10.0.0.1 ,192.168.0.0/16,::1, x, 10.0.0.0/33, fe80::/129,',
      );
      expect(parsed.proxies?.entries).toEqual(['10.0.0.1', '192.168.0.0/16', '::1']);
      expect(parsed.problems).toHaveLength(3);
      expect(parsed.proxies?.has('192.168.4.4')).toBe(true);
      expect(parsed.proxies?.has('10.0.0.2')).toBe(false);
      expect(TrustedProxies.parse('').proxies).toBeNull();
    });
  });
});
