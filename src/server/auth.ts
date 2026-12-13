import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export const SESSION_COOKIE = "meme_desk";

export function passwordMatches(presented: string, expected: string): boolean {
  const a = createHash("sha256").update(presented, "utf8").digest();
  const b = createHash("sha256").update(expected, "utf8").digest();
  return timingSafeEqual(a, b);
}

export function sessionToken(password: string): string {
  return createHmac("sha256", password).update("meme-desk-session-v1").digest("base64url");
}

export function readCookie(header: string | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const trimmed = part.trim();
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    if (trimmed.slice(0, eq) !== name) continue;
    try {
      return decodeURIComponent(trimmed.slice(eq + 1));
    } catch {
      return null;
    }
  }
  return null;
}

export function sessionValid(cookieValue: string | null, password: string): boolean {
  if (!cookieValue) return false;
  const expected = sessionToken(password);
  const presented = Buffer.from(cookieValue);
  const target = Buffer.from(expected);
  if (presented.length !== target.length) return false;
  return timingSafeEqual(presented, target);
}

export function bearerValue(header: string | undefined): string | null {
  if (!header?.startsWith("Bearer ")) return null;
  const value = header.slice(7).trim();
  return value === "" ? null : value;
}

export function basicPassword(header: string | undefined): string | null {
  if (!header?.toLowerCase().startsWith("basic ")) return null;
  try {
    const decoded = Buffer.from(header.slice(6).trim(), "base64").toString("utf8");
    const split = decoded.indexOf(":");
    if (split < 0) return null;
    return decoded.slice(split + 1);
  } catch {
    return null;
  }
}

export function requestAuthorized(opts: {
  password: string | null;
  token: string | null;
  cookieHeader?: string;
  authorization?: string;
}): boolean {
  if (!opts.password && !opts.token) return true;
  if (opts.password) {
    const basic = basicPassword(opts.authorization);
    if (basic != null && passwordMatches(basic, opts.password)) return true;
    const bearer = bearerValue(opts.authorization);
    if (bearer != null && passwordMatches(bearer, opts.password)) return true;
    if (sessionValid(readCookie(opts.cookieHeader, SESSION_COOKIE), opts.password)) return true;
  }
  if (opts.token) {
    const bearer = bearerValue(opts.authorization);
    if (bearer != null && passwordMatches(bearer, opts.token)) return true;
  }
  return false;
}

export function sessionCookie(password: string, secure: boolean): string {
  const parts = [
    `${SESSION_COOKIE}=${encodeURIComponent(sessionToken(password))}`,
    "HttpOnly",
    "Path=/",
    "Max-Age=604800",
    "SameSite=Lax",
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

export function clearSessionCookie(secure: boolean): string {
  const parts = [`${SESSION_COOKIE}=`, "HttpOnly", "Path=/", "Max-Age=0", "SameSite=Lax"];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

export function loginPage(invalid: boolean): string {
  const error = invalid ? "<p class=\"err\">كلمة المرور غير صحيحة.</p>" : "";
  return `<!doctype html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>دخول مكتب الميم</title>
  <style>
    :root { color-scheme: light; }
    * { box-sizing: border-box; }
    body {
      margin: 0; min-height: 100vh; display: grid; place-items: center;
      background: #efe6d6; color: #1c1612;
      font-family: "IBM Plex Sans Arabic", "Segoe UI", Tahoma, sans-serif;
      padding: 16px;
    }
    form {
      width: min(100%, 420px); background: #fffaf3; border: 1px solid #e3d5c3;
      border-radius: 18px; padding: 20px; box-shadow: 0 18px 40px rgba(80, 48, 18, 0.08);
    }
    h1 { margin: 0 0 8px; font-size: 28px; }
    p { margin: 0 0 14px; color: #6e6256; line-height: 1.5; }
    .err { color: #a61b1b; }
    label { display: block; margin-bottom: 6px; }
    input {
      width: 100%; font: inherit; font-size: 16px; padding: 12px;
      border: 1px solid #e3d5c3; border-radius: 12px; background: white;
    }
    button {
      width: 100%; margin-top: 12px; font: inherit; font-size: 16px;
      padding: 12px; border: 0; border-radius: 999px; background: #1c1612; color: white;
    }
  </style>
</head>
<body>
  <form method="post" action="/login">
    <h1>مكتب الميم</h1>
    <p>أدخل كلمة مرور اللوحة. الرصيد الورقي لن يظهر قبل الدخول.</p>
    ${error}
    <label for="password">كلمة المرور</label>
    <input id="password" name="password" type="password" autocomplete="current-password" required />
    <button type="submit">دخول</button>
  </form>
</body>
</html>`;
}
