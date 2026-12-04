// Who may use which part of the server. Kept as pure functions so they're easy to test.
import path from 'node:path';

/** Loopback: requests from this PC itself. */
export function isLoopback(addr: string | undefined): boolean {
  if (!addr) return false;
  const a = addr.replace(/^::ffff:/, '');
  return a === '127.0.0.1' || a === '::1';
}

/** Private home/office network ranges (RFC 1918) plus link-local. Never the internet. */
export function isPrivateLan(addr: string | undefined): boolean {
  if (!addr) return false;
  const a = addr.replace(/^::ffff:/, '');
  if (isLoopback(a)) return true;
  const m = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(a);
  if (m) {
    const [x, y] = [Number(m[1]), Number(m[2])];
    return x === 10 || (x === 192 && y === 168) || (x === 172 && y >= 16 && y <= 31) || (x === 169 && y === 254);
  }
  return /^fe80:/i.test(a) || /^f[cd][0-9a-f]{2}:/i.test(a); // IPv6 link-local / unique-local
}

/**
 * The PC control page may only be used from this PC, through its real address.
 * The Host check stops "DNS rebinding" (a website pointing its own name at 127.0.0.1).
 */
export function pcRequestAllowed(remote: string | undefined, host: string | undefined, port: number): boolean {
  if (!isLoopback(remote)) return false;
  return [`localhost:${port}`, `127.0.0.1:${port}`, `[::1]:${port}`].includes(host ?? '');
}

/**
 * State-changing PC requests must carry our custom header. Browsers won't send a custom header
 * cross-site without a CORS preflight, which we never approve, so other websites can't trigger copies.
 */
export function csrfOk(method: string, headers: Record<string, string | string[] | undefined>, port: number): boolean {
  if (method === 'GET' || method === 'HEAD') return true;
  if (headers['x-ferry'] !== '1') return false;
  const origin = headers.origin;
  return !origin || [`http://localhost:${port}`, `http://127.0.0.1:${port}`].includes(String(origin));
}

/** Phone requests: from the home network, with the secret token that is inside the QR code. */
export function phoneRequestAllowed(remote: string | undefined, token: string | null, expected: string): boolean {
  return isPrivateLan(remote) && !!token && timingSafeEqualStr(token, expected);
}

function timingSafeEqualStr(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** A file name sent by the phone, made safe: no folders, no "..", no characters Windows forbids. */
export function safeFileName(name: string): string {
  const base = path.basename(name.replaceAll('\\', '/').split('/').pop() ?? '');
  let clean = base.replace(/[<>:"|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '').trim();
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(clean)) clean = '_' + clean; // reserved device names
  return clean.slice(0, 200) || 'file';
}
