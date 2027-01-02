// Blocage après trop d'essais ratés, par adresse, par compte et pour les codes de double authentification.
import net from 'node:net';

const MAX_KEYS = 10_000;

/** Bloque une clé pendant `ms` après `max` échecs (chaque nouvel échec repousse l'expiration). */
export class Limiter {
  entries = new Map(); // clé -> { count, until }
  constructor(max, ms) {
    this.max = max;
    this.ms = ms;
  }
  /** Temps de blocage restant en ms (0 = pas bloqué). */
  blockedFor(key, now = Date.now()) {
    const e = this.entries.get(key);
    return e && e.count >= this.max && e.until > now ? e.until - now : 0;
  }
  /** Note un échec ; retourne true quand c'est celui qui déclenche le blocage. */
  fail(key, now = Date.now()) {
    const e = this.entries.get(key);
    const count = e && e.until > now ? e.count + 1 : 1;
    this.entries.delete(key); // remis à la fin : les plus anciens sont oubliés en premier
    this.entries.set(key, { count, until: now + this.ms });
    if (this.entries.size > MAX_KEYS) this.entries.delete(this.entries.keys().next().value);
    return count === this.max;
  }
  clear(key) {
    this.entries.delete(key);
  }
}

/** Regroupe les adresses IPv6 par réseau /64 : un seul abonné en possède des milliards. */
export function ipKey(ip) {
  const addr = String(ip || '').replace(/^::ffff:(?=\d+\.)/i, '');
  if (!net.isIPv6(addr)) return addr;
  const [head, tail] = addr.split('%')[0].split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const full = tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return full.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(':') + '::/64';
}
