const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { promisify } = require("node:util");
const { DatabaseSync } = require("node:sqlite");

const scrypt = promisify(crypto.scrypt);
const root = __dirname;
const port = Number(process.env.PORT) || 5000;
const dataDirectory = path.join(root, "data");
const accountsFile = path.join(dataDirectory, "accounts.json");
const databaseFile = process.env.DB_PATH || path.join(dataDirectory, "accounts.sqlite");
const attempts = new Map();
const oauthStates = new Map();
const sessionLifetime = 7 * 24 * 60 * 60 * 1000;
const oauthStateLifetime = 10 * 60 * 1000;

fs.mkdirSync(dataDirectory, { recursive: true });
fs.mkdirSync(path.dirname(path.resolve(databaseFile)), { recursive: true });
const database = new DatabaseSync(databaseFile);
database.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS accounts (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT UNIQUE COLLATE NOCASE,
    phone TEXT UNIQUE,
    salt TEXT,
    password_hash TEXT,
    providers TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    phone_verified INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS password_resets (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS schema_migrations (
    name TEXT PRIMARY KEY,
    applied_at TEXT NOT NULL
  );
`);

function accountFromRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    phone: row.phone,
    salt: row.salt,
    passwordHash: row.password_hash,
    providers: JSON.parse(row.providers),
    createdAt: row.created_at,
    phoneVerified: Boolean(row.phone_verified)
  };
}

const findAccountByIdQuery = database.prepare("SELECT * FROM accounts WHERE id = ?");
const findAccountByEmailQuery = database.prepare("SELECT * FROM accounts WHERE email = ? COLLATE NOCASE");
const findAccountByPhoneQuery = database.prepare("SELECT * FROM accounts WHERE phone = ?");
const findAccountByProviderQuery = database.prepare("SELECT * FROM accounts WHERE json_extract(providers, ?) = ?");
const saveAccountQuery = database.prepare(`
  INSERT INTO accounts (id, name, email, phone, salt, password_hash, providers, created_at, phone_verified)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(id) DO UPDATE SET
    name = excluded.name,
    email = excluded.email,
    phone = excluded.phone,
    salt = excluded.salt,
    password_hash = excluded.password_hash,
    providers = excluded.providers,
    phone_verified = excluded.phone_verified
`);

function findAccountById(id) {
  return accountFromRow(findAccountByIdQuery.get(id));
}

function findAccountByEmail(email) {
  return accountFromRow(findAccountByEmailQuery.get(email));
}

function findAccountByPhone(phone) {
  return accountFromRow(findAccountByPhoneQuery.get(phone));
}

function findAccountByProvider(provider, providerId) {
  return accountFromRow(findAccountByProviderQuery.get(`$.${provider}`, providerId));
}

function saveAccount(account) {
  saveAccountQuery.run(
    account.id,
    account.name,
    account.email || null,
    account.phone || null,
    account.salt || null,
    account.passwordHash || null,
    JSON.stringify(account.providers || {}),
    account.createdAt,
    Number(Boolean(account.phoneVerified))
  );
}

if (fs.existsSync(accountsFile) &&
    !database.prepare("SELECT 1 FROM schema_migrations WHERE name = ?").get("import_accounts_json")) {
  const legacyAccounts = JSON.parse(fs.readFileSync(accountsFile, "utf8"));
  const insertLegacyAccount = database.prepare(`
    INSERT OR IGNORE INTO accounts (id, name, email, phone, salt, password_hash, providers, created_at, phone_verified)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  database.exec("BEGIN");
  try {
    for (const account of legacyAccounts) {
      insertLegacyAccount.run(
        account.id,
        account.name,
        account.email || null,
        account.phone || null,
        account.salt || null,
        account.passwordHash || null,
        JSON.stringify(account.providers || {}),
        account.createdAt || new Date().toISOString(),
        Number(account.phoneVerified !== false)
      );
    }
    database.prepare("INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)").run(
      "import_accounts_json",
      new Date().toISOString()
    );
    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

function normalizePhone(value) {
  let digits = String(value || "").replace(/\D/g, "");
  if (digits.startsWith("977")) digits = digits.slice(3);
  if (!/^(97|98)\d{8}$/.test(digits)) return null;
  return `+977${digits}`;
}

function publicAccount(account) {
  return { id: account.id, name: account.name, email: account.email, phone: account.phone };
}

function sendJson(response, status, value, headers = {}) {
  const origin = response.req?.headers?.origin;
  const cors = origin ? {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Credentials": "true"
  } : {};
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", ...cors, ...headers });
  response.end(JSON.stringify(value));
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    let body = "";
    request.on("data", chunk => {
      body += chunk;
      if (body.length > 16_384) {
        reject(new Error("Request is too large."));
        request.destroy();
      }
    });
    request.on("end", () => {
      try {
        resolve(JSON.parse(body || "{}"));
      } catch {
        reject(new Error("Invalid request."));
      }
    });
    request.on("error", reject);
  });
}

function allowAttempt(request) {
  const address = request.socket.remoteAddress || "local";
  const now = Date.now();
  const recentAttempts = (attempts.get(address) || []).filter(time => now - time < 15 * 60 * 1000);
  if (recentAttempts.length >= 20) return false;
  recentAttempts.push(now);
  attempts.set(address, recentAttempts);
  return true;
}

function getSession(request) {
  const cookies = Object.fromEntries((request.headers.cookie || "").split(";").map(part => {
    const [key, ...value] = part.trim().split("=");
    return [key, value.join("=")];
  }));
  const sessionId = cookies.sangai_session;
  const session = sessionId && database.prepare("SELECT * FROM sessions WHERE id = ?").get(sessionId);
  if (!session || session.expires_at < Date.now()) {
    if (sessionId) database.prepare("DELETE FROM sessions WHERE id = ?").run(sessionId);
    return null;
  }
  return { sessionId, session, account: findAccountById(session.user_id) };
}

function createSession(account, rememberMe, secure = false) {
  const sessionId = crypto.randomBytes(32).toString("base64url");
  const lifetime = rememberMe ? sessionLifetime : 12 * 60 * 60 * 1000;
  const expiresAt = Date.now() + lifetime;
  database.prepare("INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)").run(sessionId, account.id, expiresAt);
  return `sangai_session=${sessionId}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${Math.floor(lifetime / 1000)}${secure ? "; Secure" : ""}`;
}

function secureCookies() {
  return new URL(process.env.APP_URL || `http://127.0.0.1:${port}`).protocol === "https:";
}

function oauthConfig(provider) {
  const prefix = provider.toUpperCase();
  return {
    clientId: process.env[`${prefix}_CLIENT_ID`],
    clientSecret: process.env[`${prefix}_CLIENT_SECRET`]
  };
}

function oauthRedirectUri(provider) {
  const baseUrl = process.env.APP_URL || `http://127.0.0.1:${port}`;
  const parsedUrl = new URL(baseUrl);
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    throw new Error("APP_URL must use HTTP or HTTPS.");
  }
  return `${baseUrl.replace(/\/+$/, "")}/api/auth/${provider}/callback`;
}

function redirectToAuth(response, query) {
  response.writeHead(302, { Location: `/auth.html?${new URLSearchParams(query)}` });
  response.end();
}

function beginOAuth(response, provider) {
  const config = oauthConfig(provider);
  if (!config.clientId || !config.clientSecret) {
    return redirectToAuth(response, { oauthError: `${provider} sign-in is not configured on the server.` });
  }

  let redirectUri;
  try {
    redirectUri = oauthRedirectUri(provider);
  } catch (error) {
    console.error("Invalid OAuth application URL.", error);
    return redirectToAuth(response, { oauthError: "OAuth sign-in is not configured correctly." });
  }

  const now = Date.now();
  for (const [state, entry] of oauthStates) {
    if (entry.expiresAt <= now) oauthStates.delete(state);
  }
  const state = crypto.randomBytes(32).toString("base64url");
  oauthStates.set(state, { provider, expiresAt: now + oauthStateLifetime });
  const secure = new URL(process.env.APP_URL || `http://127.0.0.1:${port}`).protocol === "https:";

  const authorizeUrl = provider === "google"
    ? new URL("https://accounts.google.com/o/oauth2/v2/auth")
    : new URL("https://github.com/login/oauth/authorize");
  authorizeUrl.search = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: provider === "google" ? "openid email profile" : "read:user user:email",
    state
  });
  response.writeHead(302, {
    Location: authorizeUrl.toString(),
    "Set-Cookie": `sangai_oauth_${state}=${state}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${Math.floor(oauthStateLifetime / 1000)}${secure ? "; Secure" : ""}`
  });
  response.end();
}

async function fetchOAuthJson(url, options) {
  const result = await fetch(url, options);
  if (!result.ok) throw new Error(`OAuth provider returned HTTP ${result.status}.`);
  return result.json();
}

async function getOAuthIdentity(provider, code, redirectUri) {
  const config = oauthConfig(provider);
  const tokenUrl = provider === "google"
    ? "https://oauth2.googleapis.com/token"
    : "https://github.com/login/oauth/access_token";
  const token = await fetchOAuthJson(tokenUrl, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/x-www-form-urlencoded"
    },
    body: new URLSearchParams({
      client_id: config.clientId,
      client_secret: config.clientSecret,
      code,
      redirect_uri: redirectUri,
      grant_type: "authorization_code"
    })
  });
  if (!token.access_token) throw new Error("OAuth provider did not return an access token.");

  if (provider === "google") {
    const user = await fetchOAuthJson("https://openidconnect.googleapis.com/v1/userinfo", {
      headers: { Authorization: `Bearer ${token.access_token}` }
    });
    if (!user.sub || !user.email || user.email_verified !== true) {
      throw new Error("Google did not provide a verified email address.");
    }
    return { id: String(user.sub), name: user.name || user.email, email: user.email.toLowerCase() };
  }

  const headers = {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${token.access_token}`,
    "User-Agent": "Sangai"
  };
  const [user, emails] = await Promise.all([
    fetchOAuthJson("https://api.github.com/user", { headers }),
    fetchOAuthJson("https://api.github.com/user/emails", { headers })
  ]);
  const verifiedEmail = emails.find(email => email.primary && email.verified)?.email;
  if (!user.id || !verifiedEmail) {
    throw new Error("GitHub did not provide a verified email address.");
  }
  return {
    id: String(user.id),
    name: user.name || user.login || verifiedEmail,
    email: verifiedEmail.toLowerCase()
  };
}

async function finishOAuth(request, response, url, provider) {
  if (url.searchParams.has("error")) {
    return redirectToAuth(response, { oauthError: `${provider} sign-in was cancelled or denied.` });
  }
  const state = url.searchParams.get("state");
  const stateEntry = state && oauthStates.get(state);
  const stateCookie = state && (request.headers.cookie || "").split(";").some(part => {
    const [key, ...value] = part.trim().split("=");
    return key === `sangai_oauth_${state}` && value.join("=") === state;
  });
  if (!stateEntry || !stateCookie || stateEntry.provider !== provider || stateEntry.expiresAt <= Date.now()) {
    if (state) oauthStates.delete(state);
    return redirectToAuth(response, { oauthError: "OAuth sign-in expired or could not be verified. Please try again." });
  }
  oauthStates.delete(state);

  try {
    const code = url.searchParams.get("code");
    if (!code) throw new Error("OAuth provider did not return an authorization code.");
    const identity = await getOAuthIdentity(provider, code, oauthRedirectUri(provider));
    let account = findAccountByProvider(provider, identity.id);

    if (!account) {
      account = findAccountByEmail(identity.email);
      if (account?.providers?.[provider]) {
        throw new Error("This email is already linked to another provider account.");
      }
      if (account) {
        account.providers = { ...account.providers, [provider]: identity.id };
      } else {
        const salt = crypto.randomBytes(16).toString("hex");
        const passwordHash = (await scrypt(crypto.randomBytes(32).toString("hex"), salt, 64)).toString("hex");
        account = {
          id: crypto.randomUUID(),
          name: identity.name,
          email: identity.email,
          phone: null,
          salt,
          passwordHash,
          providers: { [provider]: identity.id },
          createdAt: new Date().toISOString(),
          phoneVerified: false
        };
      }
      saveAccount(account);
    }

    const secure = secureCookies();
    response.writeHead(302, {
      Location: "/auth.html?oauth=success",
      "Set-Cookie": [
        createSession(account, true, secure),
        `sangai_oauth_${state}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secure ? "; Secure" : ""}`
      ]
    });
    response.end();
  } catch (error) {
    console.error(`${provider} OAuth sign-in failed.`, error);
    redirectToAuth(response, { oauthError: `${provider} sign-in failed. Please try again.` });
  }
}

async function sendPasswordResetEmail(email, resetUrl) {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.EMAIL_FROM;
  if (!apiKey || !from) {
    throw new Error("Email reset is not configured. Set RESEND_API_KEY and EMAIL_FROM in .env.");
  }

  const result = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      from,
      to: [email],
      subject: "Reset your Sangai password",
      text: `Use this link within 30 minutes to reset your Sangai password:\n\n${resetUrl}\n\nIf you did not request this, you can ignore this email.`
    })
  });
  if (!result.ok) {
    console.error("Password reset email delivery failed with HTTP", result.status);
    throw new Error("Unable to deliver the password reset email. Please try again later.");
  }
}

function twilioConfig() {
  const { TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_VERIFY_SERVICE_SID } = process.env;
  if (!TWILIO_ACCOUNT_SID || !TWILIO_AUTH_TOKEN || !TWILIO_VERIFY_SERVICE_SID) {
    throw new Error("Phone verification is not configured. Set the Twilio Verify variables in .env.");
  }
  return { accountSid: TWILIO_ACCOUNT_SID, authToken: TWILIO_AUTH_TOKEN, serviceSid: TWILIO_VERIFY_SERVICE_SID };
}

async function twilioVerifyRequest(endpoint, values) {
  const config = twilioConfig();
  const result = await fetch(
    `https://verify.twilio.com/v2/Services/${encodeURIComponent(config.serviceSid)}/${endpoint}`,
    {
      method: "POST",
      headers: {
        Authorization: `Basic ${Buffer.from(`${config.accountSid}:${config.authToken}`).toString("base64")}`,
        "Content-Type": "application/x-www-form-urlencoded"
      },
      body: new URLSearchParams(values)
    }
  );
  const response = await result.json().catch(() => ({}));
  if (!result.ok) {
    console.error("Twilio Verify request failed with HTTP", result.status);
    throw new Error("Phone verification is temporarily unavailable. Please try again.");
  }
  return response;
}

async function handleApi(request, response, url) {
  if (request.method === "OPTIONS") {
    const origin = request.headers.origin || "*";
    response.writeHead(204, {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Credentials": "true",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
      "Access-Control-Max-Age": "86400"
    });
    return response.end();
  }

  const route = url.pathname.slice("/api/auth".length) || "/";

  for (const provider of ["google", "github"]) {
    if (request.method === "GET" && route === `/${provider}`) return beginOAuth(response, provider);
    if (request.method === "GET" && route === `/${provider}/callback`) {
      return finishOAuth(request, response, url, provider);
    }
  }

  if (request.method === "GET" && route === "/me") {
    const activeSession = getSession(request);
    if (!activeSession?.account) return sendJson(response, 401, { message: "Not signed in." });
    return sendJson(response, 200, { user: publicAccount(activeSession.account) });
  }

  if (request.method === "POST" && route === "/logout") {
    const activeSession = getSession(request);
    if (activeSession) database.prepare("DELETE FROM sessions WHERE id = ?").run(activeSession.sessionId);
    return sendJson(response, 200, { message: "Signed out." }, {
      "Set-Cookie": "sangai_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0"
    });
  }

  if (request.method !== "POST") return sendJson(response, 405, { message: "Method not allowed." });
  if (!allowAttempt(request)) return sendJson(response, 429, { message: "Too many attempts. Try again in 15 minutes." });

  let body;
  try {
    body = await readBody(request);
  } catch (error) {
    return sendJson(response, 400, { message: error.message });
  }

  if (route === "/phone/send-code") {
    const phone = normalizePhone(body.phone);
    if (!phone) return sendJson(response, 400, { message: "Enter a valid Nepal phone number." });
    if (findAccountByPhone(phone)) return sendJson(response, 409, { message: "An account already exists with that phone number." });
    try {
      await twilioVerifyRequest("Verifications", { To: phone, Channel: "sms" });
      return sendJson(response, 200, { message: "Verification code sent." });
    } catch (error) {
      return sendJson(response, 503, { message: error.message });
    }
  }

  if (route === "/register") {
    const name = String(body.name || "").trim();
    const email = String(body.email || "").trim().toLowerCase() || null;
    const phone = body.phone ? normalizePhone(body.phone) : null;
    const password = String(body.password || "");

    if (name.length < 2 || name.length > 80) return sendJson(response, 400, { message: "Enter a name between 2 and 80 characters." });
    if (!email && !phone) return sendJson(response, 400, { message: "Enter a valid email address or Nepal phone number." });
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return sendJson(response, 400, { message: "Enter a valid email address." });
    if (body.phone && !phone) return sendJson(response, 400, { message: "Enter a valid Nepal phone number." });
    if (password.length < 8 || password.length > 128) return sendJson(response, 400, { message: "Password must be between 8 and 128 characters." });
    if ((email && findAccountByEmail(email)) || (phone && findAccountByPhone(phone))) {
      return sendJson(response, 409, { message: "An account already exists with that email or phone number." });
    }
    if (phone && body.verificationCode && process.env.TWILIO_ACCOUNT_SID) {
      const code = String(body.verificationCode || "").trim();
      try {
        const verification = await twilioVerifyRequest("VerificationCheck", { To: phone, Code: code });
        if (verification.status !== "approved") {
          return sendJson(response, 400, { message: "That verification code is invalid or expired." });
        }
      } catch (error) {
        return sendJson(response, 503, { message: error.message });
      }
    }

    const salt = crypto.randomBytes(16).toString("hex");
    const passwordHash = (await scrypt(password, salt, 64)).toString("hex");
    const account = {
      id: crypto.randomUUID(),
      name,
      email,
      phone,
      salt,
      passwordHash,
      providers: {},
      createdAt: new Date().toISOString(),
      phoneVerified: true
    };
    saveAccount(account);
    return sendJson(response, 201, { message: "Account created. You are signed in.", user: publicAccount(account) }, {
      "Set-Cookie": createSession(account, true, secureCookies())
    });
  }

  if (route === "/login") {
    const identifier = String(body.identifier || body.email || "").trim();
    const email = identifier.includes("@") ? identifier.toLowerCase() : null;
    const phone = email ? null : normalizePhone(identifier);
    const account = email ? findAccountByEmail(email) : phone ? findAccountByPhone(phone) : null;
    const salt = account?.salt || "00000000000000000000000000000000";
    const expectedHash = account?.passwordHash || "0".repeat(128);
    const providedHash = await scrypt(String(body.password || ""), salt, 64);
    const passwordMatches = crypto.timingSafeEqual(providedHash, Buffer.from(expectedHash, "hex"));
    if (!account || !passwordMatches) return sendJson(response, 401, { message: "Email/phone or password is incorrect." });
    return sendJson(response, 200, { message: "Signed in successfully.", user: publicAccount(account) }, {
      "Set-Cookie": createSession(account, Boolean(body.rememberMe), secureCookies())
    });
  }

  if (route === "/forgot-password") {
    const email = String(body.email || "").trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return sendJson(response, 400, { message: "Enter a valid email address." });
    }
    let appUrl;
    try {
      appUrl = new URL(process.env.APP_URL || `http://127.0.0.1:${port}`);
      if (!["http:", "https:"].includes(appUrl.protocol)) throw new Error("Invalid protocol");
    } catch {
      return sendJson(response, 503, { message: "Password reset is not configured correctly. Set APP_URL in .env." });
    }
    try {
      const account = findAccountByEmail(email);
      if (account) {
        const token = crypto.randomBytes(32).toString("hex");
        const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
        const expiresAt = Date.now() + 30 * 60 * 1000;
        const resetUrl = new URL("/auth.html", appUrl);
        resetUrl.searchParams.set("resetToken", token);
        database.prepare("DELETE FROM password_resets WHERE user_id = ?").run(account.id);
        database.prepare("INSERT INTO password_resets (token_hash, user_id, expires_at) VALUES (?, ?, ?)").run(tokenHash, account.id, expiresAt);
        try {
          await sendPasswordResetEmail(account.email, resetUrl.toString());
        } catch (error) {
          database.prepare("DELETE FROM password_resets WHERE token_hash = ?").run(tokenHash);
          throw error;
        }
      } else {
        const { RESEND_API_KEY, EMAIL_FROM } = process.env;
        if (!RESEND_API_KEY || !EMAIL_FROM) {
          throw new Error("Email reset is not configured. Set RESEND_API_KEY and EMAIL_FROM in .env.");
        }
      }
      return sendJson(response, 200, { message: "If an account exists for that email, a password reset link has been sent." });
    } catch (error) {
      return sendJson(response, 503, { message: error.message });
    }
  }

  if (route === "/reset-password") {
    const token = String(body.token || "");
    const password = String(body.password || "");
    if (!/^[a-f0-9]{64}$/.test(token)) return sendJson(response, 400, { message: "This reset link is invalid or expired." });
    if (password.length < 8 || password.length > 128) {
      return sendJson(response, 400, { message: "Password must be between 8 and 128 characters." });
    }
    const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
    const reset = database.prepare("SELECT * FROM password_resets WHERE token_hash = ?").get(tokenHash);
    if (!reset || reset.expires_at <= Date.now()) {
      if (reset) database.prepare("DELETE FROM password_resets WHERE token_hash = ?").run(tokenHash);
      return sendJson(response, 400, { message: "This reset link is invalid or expired." });
    }
    const account = findAccountById(reset.user_id);
    if (!account) return sendJson(response, 400, { message: "This reset link is invalid or expired." });
    account.salt = crypto.randomBytes(16).toString("hex");
    account.passwordHash = (await scrypt(password, account.salt, 64)).toString("hex");
    saveAccount(account);
    database.prepare("DELETE FROM password_resets WHERE user_id = ?").run(account.id);
    database.prepare("DELETE FROM sessions WHERE user_id = ?").run(account.id);
    return sendJson(response, 200, { message: "Password reset successfully. Please sign in with your new password." });
  }

  return sendJson(response, 404, { message: "Authentication route not found." });
}

const contentTypes = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml"
};

const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, "http://localhost");
  if (url.pathname.startsWith("/api/auth")) {
    try {
      return await handleApi(request, response, url);
    } catch (error) {
      console.error("Authentication request failed.", error);
      return sendJson(response, 500, { message: "The authentication request could not be completed." });
    }
  }
  if (request.method !== "GET" && request.method !== "HEAD") return sendJson(response, 405, { message: "Method not allowed." });

  let requestedPath;
  try {
    requestedPath = decodeURIComponent(url.pathname);
  } catch {
    response.writeHead(400).end("Bad request");
    return;
  }
  const relativePath = requestedPath === "/" ? "index.html" : requestedPath.replace(/^\/+/, "");
  const filePath = path.resolve(root, relativePath);
  if (!filePath.startsWith(`${root}${path.sep}`) || filePath.startsWith(`${dataDirectory}${path.sep}`)) {
    response.writeHead(403).end("Forbidden");
    return;
  }
  fs.stat(filePath, (error, stats) => {
    if (error || !stats.isFile()) {
      response.writeHead(404).end("Not found");
      return;
    }
    response.writeHead(200, { "Content-Type": contentTypes[path.extname(filePath)] || "application/octet-stream" });
    if (request.method === "HEAD") return response.end();
    fs.createReadStream(filePath).pipe(response);
  });
});

server.listen(port, "0.0.0.0", () => {
    console.log(`Sangai is running on port ${port}`);
});