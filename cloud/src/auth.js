// Acceso con una sola clave secreta (CURSOTECA_TOKEN):
// - la extensión la manda en la cabecera Authorization: Bearer <clave>;
// - en el celular se escribe una vez en /entrar y queda en una cookie HttpOnly.
const enc = new TextEncoder();
export const COOKIE = "ct";
const YEAR_S = 365 * 24 * 3600;

// Comparación en tiempo constante (sobre los hashes, para que el largo no importe).
async function sameSecret(a, b) {
  const [x, y] = await Promise.all([a, b].map((s) => crypto.subtle.digest("SHA-256", enc.encode(s))));
  return crypto.subtle.timingSafeEqual(x, y);
}

export function readCookie(req, name) {
  const m = (req.headers.get("Cookie") || "").match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`));
  return m ? decodeURIComponent(m[1]) : "";
}

function presented(req) {
  const auth = req.headers.get("Authorization") || "";
  return auth.startsWith("Bearer ") ? auth.slice(7).trim() : readCookie(req, COOKIE);
}

export async function isAuthorized(req, env) {
  const given = presented(req);
  return !!env.CURSOTECA_TOKEN && !!given && sameSecret(given, env.CURSOTECA_TOKEN);
}

export async function checkKey(given, env) {
  return !!env.CURSOTECA_TOKEN && !!given && sameSecret(given, env.CURSOTECA_TOKEN);
}

export function sessionCookie(token, secure) {
  return `${COOKIE}=${encodeURIComponent(token)}; Path=/; Max-Age=${YEAR_S}; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`;
}
export function clearCookie(secure) {
  return `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`;
}
