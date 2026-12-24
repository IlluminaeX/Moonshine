// Passwords: how they are checked, hashed and guarded against guessing. Nothing here ever stores or logs a password.
import { DurableObject } from 'cloudflare:workers';

const ROUNDS = 6; // of 100,000 each (the most Workers allows in one call), so 600,000 in all
const PASSWORD_MIN = 8;
const PASSWORD_MAX = 128;
const TOO_COMMON = new Set(['password', 'password1', 'password123', 'passw0rd', '12345678', '123456789', '1234567890', '87654321', '11111111', '00000000',
  'qwertyui', 'qwertyuiop', 'qwerty123', 'iloveyou', 'letmein1', 'abcd1234', 'abc12345', '1q2w3e4r', '1qaz2wsx', 'sunshine', 'princess', 'football', 'baseball', 'superman', 'trustno1', 'moonshine', 'moonshine1']);

const hex = (bytes) => [...new Uint8Array(bytes)].map((x) => x.toString(16).padStart(2, '0')).join('');
const unhex = (s) => new Uint8Array((s.match(/../g) || []).map((x) => parseInt(x, 16)));

/** The same password typed on two keyboards can be different bytes: make them one. */
export const cleanPassword = (p) => (typeof p === 'string' ? p.normalize('NFKC') : '');

/** What is wrong with a new password, in plain words ('' = fine). */
export function passwordProblem(password, username) {
  const p = cleanPassword(password);
  if (p.length < PASSWORD_MIN) return `Use at least ${PASSWORD_MIN} characters.`;
  if (p.length > PASSWORD_MAX) return `Use at most ${PASSWORD_MAX} characters.`;
  if (TOO_COMMON.has(p.toLowerCase()) || /^(.)\1+$/u.test(p)) return 'That password is too easy to guess. Pick another one.';
  if (username && p.toLowerCase() === String(username).toLowerCase()) return 'Your password can’t be your username.';
  return '';
}

async function derive(password, salt) {
  let secret = new TextEncoder().encode(cleanPassword(password));
  for (let i = 0; i < ROUNDS; i++) {
    const key = await crypto.subtle.importKey('raw', secret, 'PBKDF2', false, ['deriveBits']);
    secret = new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 100000 }, key, 256));
  }
  return secret;
}

function sameBytes(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

/**
 * One per username, and one per internet address. It counts tries (one at a time, so many at once can't slip past the
 * limit) and does the slow hashing: a Durable Object may work for 30 seconds, a plain request only 10 ms on the free plan.
 */
export class SignInGuard extends DurableObject {
  /** Count one try under each key; false if any is over its limit. limits: [{ key, max, ms }] */
  async allow(limits) {
    const now = Date.now();
    let ok = true;
    for (const { key, max, ms } of limits) {
      const recent = ((await this.ctx.storage.get(`t:${key}`)) || []).filter((t) => t > now - ms);
      if (recent.length >= max) ok = false;
      else recent.push(now);
      await this.ctx.storage.put(`t:${key}`, recent);
    }
    await this.ctx.storage.setAlarm(now + 2 * 60 * 60 * 1000); // forgets everything once it has been quiet
    return ok;
  }

  async forget(key) {
    await this.ctx.storage.delete(`t:${key}`);
  }

  async hash(password) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    return `pbkdf2-${ROUNDS}00k$${hex(salt)}$${hex(await derive(password, salt))}`;
  }

  /** `stored` null (no such account, or it has no password) takes just as long and is always false. */
  async verify(password, stored) {
    const [kind, salt, want] = String(stored || '').split('$');
    const known = kind === `pbkdf2-${ROUNDS}00k` && Boolean(salt && want);
    const got = await derive(password, known ? unhex(salt) : new Uint8Array(16));
    return known && sameBytes(got, unhex(want));
  }

  async alarm() {
    await this.ctx.storage.deleteAll();
  }
}

const RECOVERY_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O or 1/I to mix up on paper
/** "ABCD-EFGH-JKLM-NPQR-STUV": 100 random bits, so a plain hash of it is enough. */
export function newRecoveryCode() {
  const raw = crypto.getRandomValues(new Uint8Array(20));
  return [...raw].map((b) => RECOVERY_LETTERS[b % RECOVERY_LETTERS.length]).join('').replace(/(.{4})(?=.)/g, '$1-');
}
export const cleanRecoveryCode = (c) => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
