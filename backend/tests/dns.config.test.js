import { afterEach, describe, expect, test, vi } from 'vitest';

const dns = vi.hoisted(() => ({ setServers: vi.fn() }));
vi.mock('node:dns', () => ({ default: dns }));
let configureDns;

afterEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  delete process.env.DNS_SERVERS;
});

async function load() {
  ({ configureDns } = await import('../utils/dns.js'));
}

describe('DNS configuration', () => {
  test('uses configured resolvers once', async () => {
    process.env.DNS_SERVERS = '1.1.1.1, 9.9.9.9';
    await load();
    configureDns();
    configureDns();
    expect(dns.setServers).toHaveBeenCalledExactlyOnceWith(['1.1.1.1', '9.9.9.9']);
  });

  test('keeps the operating system resolver by default', async () => {
    await load();
    configureDns();
    expect(dns.setServers).not.toHaveBeenCalled();
  });

  test('rejects invalid or excessive resolvers', async () => {
    process.env.DNS_SERVERS = '1.1.1.1,not-an-ip';
    await load();
    expect(() => configureDns()).toThrow('DNS_SERVERS');
    process.env.DNS_SERVERS = '1.1.1.1,8.8.8.8,9.9.9.9,8.8.4.4';
    await load();
    expect(() => configureDns()).toThrow('DNS_SERVERS');
    expect(dns.setServers).not.toHaveBeenCalled();
  });
});
