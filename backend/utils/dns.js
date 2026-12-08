import dns from 'node:dns';
import { isIP } from 'node:net';

let configured = false;

// MongoDB SRV lookups use c-ares and ignore the Windows resolver fallback.
export function configureDns() {
  if (configured) return;
  const value = (process.env.DNS_SERVERS || '').trim();
  if (!value) return;
  const servers = value.split(',').map((server) => server.trim()).filter(Boolean);
  if (!servers.length || servers.length > 3 || servers.some((server) => !isIP(server))) {
    throw new Error('DNS_SERVERS must contain one to three IP addresses');
  }
  dns.setServers(servers);
  configured = true;
}
