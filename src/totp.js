// Double authentification : codes à 6 chiffres d'une application (TOTP, RFC 6238), codes de secours et QR code.
import crypto from 'node:crypto';
import qrcode from 'qrcode-generator';

const STEP_S = 30;
const DIGITS = 6;
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const ISSUER = 'Modpack Panel';

export function base32(buf) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = ((value << 8) | byte) & 0xffff;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += ALPHABET[(value >>> bits) & 31];
    }
  }
  if (bits) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

function fromBase32(text) {
  let bits = 0;
  let value = 0;
  const out = [];
  for (const c of text) {
    value = ((value << 5) | ALPHABET.indexOf(c)) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((value >>> bits) & 255);
    }
  }
  return Buffer.from(out);
}

export const newSecret = () => base32(crypto.randomBytes(20));
export const currentStep = (now = Date.now()) => Math.floor(now / 1000 / STEP_S);

export function codeAt(secret, step) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac('sha1', fromBase32(secret)).update(counter).digest();
  const n = h.readUInt32BE(h[19] & 15) & 0x7fffffff;
  return String(n % 10 ** DIGITS).padStart(DIGITS, '0');
}

/**
 * Vérifie un code, avec 30 s de tolérance de chaque côté (horloge du téléphone).
 * Retourne sa période, ou null. Un code déjà utilisé (période <= lastStep) est refusé.
 */
export function verifyCode(secret, code, { lastStep = -1, now = Date.now() } = {}) {
  const given = String(code || '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(given)) return null;
  const step = currentStep(now);
  for (const s of [step, step - 1, step + 1]) {
    if (s > lastStep && crypto.timingSafeEqual(Buffer.from(codeAt(secret, s)), Buffer.from(given))) return s;
  }
  return null;
}

export function otpauthUri(secret, username) {
  const label = encodeURIComponent(`${ISSUER}:${username}`);
  return `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(ISSUER)}&algorithm=SHA1&digits=${DIGITS}&period=${STEP_S}`;
}

/** QR code en SVG (modules noirs sur fond blanc, lisible aussi sur une interface sombre). */
export function qrSvg(text) {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  const margin = 4;
  let d = '';
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (qr.isDark(y, x)) d += `M${x + margin} ${y + margin}h1v1h-1z`;
  const size = n + margin * 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges"><path fill="#fff" d="M0 0h${size}v${size}H0z"/><path fill="#000" d="${d}"/></svg>`;
}

// ---------- Codes de secours (50 bits aléatoires : un simple hash suffit) ----------
export const newRecoveryCode = () => base32(crypto.randomBytes(7)).slice(0, 10).replace(/^.{5}/, '$&-');
const normalize = (code) => String(code || '').toUpperCase().replace(/[^A-Z2-7]/g, '');
export const hashRecoveryCode = (code) => crypto.createHash('sha256').update(normalize(code)).digest('base64url');
export const looksLikeRecoveryCode = (code) => normalize(code).length === 10;
