const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { promisify } = require("node:util");
const envFile = path.join(__dirname, ".env");
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);
const { database, dataDirectory } = require("./config/database");

const scrypt = promisify(crypto.scrypt);
const root = __dirname;
const port = Number(process.env.PORT) || 5000;
const accountsFile = path.join(dataDirectory, "accounts.json");
const attempts = new Map();
const oauthStates = new Map();
const adminSessions = new Map();
const sessionLifetime = 7 * 24 * 60 * 60 * 1000;
const oauthStateLifetime = 10 * 60 * 1000;
const adminSessionLifetime = 8 * 60 * 60 * 1000;
const maxProfilePictureBytes = 1024 * 1024;
const maxProfileRequestBytes = 8_500_000;
const adminEmail = String(process.env.ADMIN_EMAIL || "").trim().toLowerCase();
const adminPassword = String(process.env.ADMIN_PASSWORD || "");
const adminPasswordSalt = crypto.randomBytes(16);
const adminPasswordHash = adminPassword
  ? crypto.scryptSync(adminPassword, adminPasswordSalt, 64)
  : null;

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

function normalizeProfilePhone(value) {
  const phone = String(value || "").trim().replace(/[\s()-]/g, "");
  if (!phone) return "";
  if (/^9[78]\d{8}$/.test(phone)) return `+977${phone}`;
  if (/^9779[78]\d{8}$/.test(phone)) return `+${phone}`;
  if (!/^\+?[1-9]\d{6,14}$/.test(phone)) return null;
  return phone.startsWith("+") ? phone : `+${phone}`;
}

function parseProfilePicture(value) {
  if (value === null || value === "") return { data: null, type: null };
  if (typeof value !== "string") return null;

  const match = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!match) return null;
  const data = Buffer.from(match[2], "base64");
  if (data.length === 0 || data.length > maxProfilePictureBytes || data.toString("base64") !== match[2]) {
    return null;
  }

  const isJpeg = match[1] === "image/jpeg" && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff;
  const isPng = match[1] === "image/png" && data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  const isWebp = match[1] === "image/webp" &&
    data.toString("ascii", 0, 4) === "RIFF" &&
    data.toString("ascii", 8, 12) === "WEBP";
  if (!isJpeg && !isPng && !isWebp) return null;
  return { data, type: match[1] };
}

function getProfilePhotos(userId) {
  return database.prepare(`
    SELECT image, image_type
    FROM account_profile_photos
    WHERE user_id = ?
    ORDER BY position
  `).all(userId).map(photo =>
    `data:${photo.image_type};base64,${Buffer.from(photo.image).toString("base64")}`
  );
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

function readBody(request, maxBytes = 16_384) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let bodyBytes = 0;
    let tooLarge = false;
    request.on("data", chunk => {
      if (tooLarge) return;
      bodyBytes += chunk.length;
      if (bodyBytes > maxBytes) {
        tooLarge = true;
        reject(new Error("Request is too large."));
        request.resume();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => {
      if (tooLarge) return;
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"));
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

function getAdminSession(request) {
  const cookies = Object.fromEntries((request.headers.cookie || "").split(";").map(part => {
    const [key, ...value] = part.trim().split("=");
    return [key, value.join("=")];
  }));
  const token = cookies.sangai_admin_session;
  if (!token) return null;

  const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
  const expiresAt = adminSessions.get(tokenHash);
  if (!expiresAt || expiresAt <= Date.now()) {
    adminSessions.delete(tokenHash);
    return null;
  }
  return { email: adminEmail };
}

function createAdminSession(secure) {
  const token = crypto.randomBytes(32).toString("base64url");
  const expiresAt = Date.now() + adminSessionLifetime;
  const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
  for (const [hash, expiry] of adminSessions) {
    if (expiry <= Date.now()) adminSessions.delete(hash);
  }
  adminSessions.set(tokenHash, expiresAt);
  return `sangai_admin_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${Math.floor(adminSessionLifetime / 1000)}${secure ? "; Secure" : ""}`;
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

  if (request.method === "GET" && route === "/profile") {
    const activeSession = getSession(request);
    if (!activeSession?.account) return sendJson(response, 401, { message: "Not signed in." });

    const profile = database.prepare(`
      SELECT location, bio, profile_phone, interests, profile_picture,
        profile_picture_type, profile_completed_at
      FROM account_profiles
      WHERE user_id = ?
    `).get(activeSession.account.id);
    const picture = profile?.profile_picture
      ? `data:${profile.profile_picture_type};base64,${Buffer.from(profile.profile_picture).toString("base64")}`
      : null;

    return sendJson(response, 200, {
      user: publicAccount(activeSession.account),
      profile: {
        location: profile?.location || "",
        bio: profile?.bio || "",
        profilePhone: profile?.profile_phone || (!profile?.profile_completed_at ? activeSession.account.phone || "" : ""),
        interests: profile?.interests || "",
        profilePictureDataUrl: picture,
        galleryPhotos: getProfilePhotos(activeSession.account.id)
      },
      isComplete: Boolean(profile?.profile_completed_at)
    }, { "Cache-Control": "no-store" });
  }

  if (request.method === "GET" && route.startsWith("/profiles/")) {
    const activeSession = getSession(request);
    if (!activeSession?.account) return sendJson(response, 401, { message: "Not signed in." });

    const publicProfileMatch = /^\/profiles\/([a-f\d-]{36})$/i.exec(route);
    const account = publicProfileMatch ? findAccountById(publicProfileMatch[1]) : null;
    const profile = account ? database.prepare(`
      SELECT location, bio, interests, profile_picture, profile_picture_type,
        profile_completed_at
      FROM account_profiles
      WHERE user_id = ?
    `).get(account.id) : null;
    if (!account || !profile?.profile_completed_at) {
      return sendJson(response, 404, { message: "This profile is not available." });
    }

    const profilePictureDataUrl = profile.profile_picture
      ? `data:${profile.profile_picture_type};base64,${Buffer.from(profile.profile_picture).toString("base64")}`
      : null;
    return sendJson(response, 200, {
      user: { id: account.id, name: account.name },
      profile: {
        location: profile.location || "",
        bio: profile.bio || "",
        interests: profile.interests || "",
        profilePictureDataUrl,
        galleryPhotos: getProfilePhotos(account.id)
      }
    }, { "Cache-Control": "no-store" });
  }

  if (request.method === "GET" && route === "/dashboard") {
    const activeSession = getSession(request);
    if (!activeSession?.account) return sendJson(response, 401, { message: "Not signed in." });

    const userId = activeSession.account.id;
    const profile = database.prepare(
      "SELECT location, bio FROM account_profiles WHERE user_id = ?"
    ).get(userId) || { location: "", bio: "" };
    const settings = database.prepare(
      "SELECT email_updates, sms_updates FROM account_settings WHERE user_id = ?"
    ).get(userId) || { email_updates: 1, sms_updates: 0 };
    const bookings = database.prepare(`
      SELECT id, activity, companion, location, booking_date AS date,
        booking_time AS time, notes, status, created_at AS createdAt
      FROM bookings
      WHERE user_id = ?
      ORDER BY booking_date, booking_time, created_at
    `).all(userId);

    return sendJson(response, 200, {
      user: publicAccount(activeSession.account),
      memberSince: activeSession.account.createdAt,
      profile,
      settings: {
        emailUpdates: Boolean(settings.email_updates),
        smsUpdates: Boolean(settings.sms_updates)
      },
      bookings
    });
  }

  if (request.method === "POST" && route === "/logout") {
    const activeSession = getSession(request);
    if (activeSession) database.prepare("DELETE FROM sessions WHERE id = ?").run(activeSession.sessionId);
    return sendJson(response, 200, { message: "Signed out." }, {
      "Set-Cookie": "sangai_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0"
    });
  }

  if (request.method !== "POST") return sendJson(response, 405, { message: "Method not allowed." });
  if (["/phone/send-code", "/register", "/login", "/forgot-password", "/reset-password"].includes(route) &&
      !allowAttempt(request)) {
    return sendJson(response, 429, { message: "Too many attempts. Try again in 15 minutes." });
  }

  let body;
  try {
    body = await readBody(request, route === "/profile" ? maxProfileRequestBytes : 16_384);
  } catch (error) {
    return sendJson(response, 400, { message: error.message });
  }

  if (route === "/profile") {
    const activeSession = getSession(request);
    if (!activeSession?.account) return sendJson(response, 401, { message: "Not signed in." });
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return sendJson(response, 400, { message: "Enter valid profile details." });
    }

    const name = typeof body.name === "string" ? body.name.trim() : "";
    const userId = activeSession.account.id;
    const existingProfile = database.prepare(`
      SELECT location, bio, profile_phone, interests, profile_picture,
        profile_picture_type, profile_completed_at
      FROM account_profiles
      WHERE user_id = ?
    `).get(userId);
    const location = body.location === undefined
      ? existingProfile?.location || ""
      : typeof body.location === "string" ? body.location.trim() : null;
    const bio = body.bio === undefined
      ? existingProfile?.bio || ""
      : typeof body.bio === "string" ? body.bio.trim() : null;
    const interests = body.interests === undefined
      ? existingProfile?.interests || ""
      : typeof body.interests === "string" ? body.interests.trim() : null;
    const profilePhone = Object.hasOwn(body, "profilePhone")
      ? normalizeProfilePhone(body.profilePhone)
      : existingProfile?.profile_phone || "";
    let profilePicture = existingProfile?.profile_picture || null;
    let profilePictureType = existingProfile?.profile_picture_type || null;
    let galleryPhotos;

    if (name.length < 2 || name.length > 80) {
      return sendJson(response, 400, { message: "Enter a name between 2 and 80 characters." });
    }
    if (profilePhone === null) {
      return sendJson(response, 400, { message: "Enter a valid phone number, including its country code." });
    }
    if (location === null || bio === null || interests === null) {
      return sendJson(response, 400, { message: "Enter profile details as text." });
    }
    if (body.completeProfile !== undefined && typeof body.completeProfile !== "boolean") {
      return sendJson(response, 400, { message: "Choose whether to complete your profile." });
    }
    if (location.length > 120) return sendJson(response, 400, { message: "Location must be 120 characters or fewer." });
    if (bio.length > 500) return sendJson(response, 400, { message: "About you must be 500 characters or fewer." });
    if (interests.length > 300) return sendJson(response, 400, { message: "Interests must be 300 characters or fewer." });

    const completeProfile = body.completeProfile === true;
    if (completeProfile && location.length < 2) {
      return sendJson(response, 400, { message: "Enter a location between 2 and 120 characters." });
    }
    if (completeProfile && bio.length < 10) {
      return sendJson(response, 400, { message: "Write a short bio of at least 10 characters." });
    }
    if (completeProfile && interests.length < 2) {
      return sendJson(response, 400, { message: "Add at least one interest or activity." });
    }

    if (Object.hasOwn(body, "profilePicture")) {
      const parsedPicture = parseProfilePicture(body.profilePicture);
      if (!parsedPicture) {
        return sendJson(response, 400, { message: "Choose a PNG, JPEG, or WebP profile picture no larger than 1 MB." });
      }
      profilePicture = parsedPicture.data;
      profilePictureType = parsedPicture.type;
    }
    if (Object.hasOwn(body, "galleryPhotos")) {
      if (!Array.isArray(body.galleryPhotos) || body.galleryPhotos.length > 5) {
        return sendJson(response, 400, { message: "Choose up to 5 gallery photos." });
      }
      galleryPhotos = [];
      for (const galleryPhoto of body.galleryPhotos) {
        const parsedPhoto = parseProfilePicture(galleryPhoto);
        if (!parsedPhoto || !parsedPhoto.data) {
          return sendJson(response, 400, { message: "Choose PNG, JPEG, or WebP gallery photos no larger than 1 MB each." });
        }
        galleryPhotos.push(parsedPhoto);
      }
    }

    const updatedAt = new Date().toISOString();
    const profileCompletedAt = completeProfile
      ? updatedAt
      : existingProfile?.profile_completed_at || null;
    database.exec("BEGIN");
    try {
      database.prepare("UPDATE accounts SET name = ? WHERE id = ?").run(name, userId);
      database.prepare(`
        INSERT INTO account_profiles (
          user_id, location, bio, profile_phone, interests, profile_picture,
          profile_picture_type, profile_completed_at, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET
          location = excluded.location,
          bio = excluded.bio,
          profile_phone = excluded.profile_phone,
          interests = excluded.interests,
          profile_picture = excluded.profile_picture,
          profile_picture_type = excluded.profile_picture_type,
          profile_completed_at = excluded.profile_completed_at,
          updated_at = excluded.updated_at
      `).run(
        userId,
        location,
        bio,
        profilePhone,
        interests,
        profilePicture,
        profilePictureType,
        profileCompletedAt,
        updatedAt
      );
      if (galleryPhotos) {
        database.prepare("DELETE FROM account_profile_photos WHERE user_id = ?").run(userId);
        const insertGalleryPhoto = database.prepare(`
          INSERT INTO account_profile_photos (user_id, position, image, image_type)
          VALUES (?, ?, ?, ?)
        `);
        galleryPhotos.forEach((photo, position) => {
          insertGalleryPhoto.run(userId, position, photo.data, photo.type);
        });
      }
      database.exec("COMMIT");
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }

    const updatedAccount = findAccountById(activeSession.account.id);
    const savedPicture = profilePicture
      ? `data:${profilePictureType};base64,${Buffer.from(profilePicture).toString("base64")}`
      : null;
    return sendJson(response, 200, {
      message: "Profile updated.",
      user: publicAccount(updatedAccount),
      profile: {
        location,
        bio,
        profilePhone,
        interests,
        profilePictureDataUrl: savedPicture,
        galleryPhotos: getProfilePhotos(userId)
      },
      isComplete: Boolean(profileCompletedAt)
    }, { "Cache-Control": "no-store" });
  }

  if (route === "/settings") {
    const activeSession = getSession(request);
    if (!activeSession?.account) return sendJson(response, 401, { message: "Not signed in." });
    if (typeof body.emailUpdates !== "boolean" || typeof body.smsUpdates !== "boolean") {
      return sendJson(response, 400, { message: "Choose valid notification preferences." });
    }

    const updatedAt = new Date().toISOString();
    database.prepare(`
      INSERT INTO account_settings (user_id, email_updates, sms_updates, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET
        email_updates = excluded.email_updates,
        sms_updates = excluded.sms_updates,
        updated_at = excluded.updated_at
    `).run(
      activeSession.account.id,
      Number(body.emailUpdates),
      Number(body.smsUpdates),
      updatedAt
    );
    return sendJson(response, 200, {
      message: "Settings saved.",
      settings: { emailUpdates: body.emailUpdates, smsUpdates: body.smsUpdates }
    });
  }

  if (route === "/bookings") {
    const activeSession = getSession(request);
    if (!activeSession?.account) return sendJson(response, 401, { message: "Not signed in." });

    const activity = String(body.activity || "").trim();
    const companion = String(body.companion || "").trim();
    const location = String(body.location || "").trim();
    const bookingDate = String(body.date || "");
    const bookingTime = String(body.time || "");
    const notes = String(body.notes || "").trim();
    const dateParts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(bookingDate);
    const timeParts = /^(\d{2}):(\d{2})$/.exec(bookingTime);
    const dateIsValid = dateParts && new Date(Date.UTC(
      Number(dateParts[1]),
      Number(dateParts[2]) - 1,
      Number(dateParts[3])
    )).toISOString().slice(0, 10) === bookingDate;
    const timeIsValid = timeParts && Number(timeParts[1]) < 24 && Number(timeParts[2]) < 60;

    if (activity.length < 2 || activity.length > 100) {
      return sendJson(response, 400, { message: "Describe the activity in 2 to 100 characters." });
    }
    if (companion.length > 80) return sendJson(response, 400, { message: "Companion name must be 80 characters or fewer." });
    if (location.length < 2 || location.length > 120) {
      return sendJson(response, 400, { message: "Enter a location between 2 and 120 characters." });
    }
    if (!dateIsValid || !timeIsValid) return sendJson(response, 400, { message: "Choose a valid date and time." });
    if (notes.length > 500) return sendJson(response, 400, { message: "Notes must be 500 characters or fewer." });

    const now = new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    const currentTime = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
    if (bookingDate < today || (bookingDate === today && bookingTime <= currentTime)) {
      return sendJson(response, 400, { message: "Choose a future date and time." });
    }

    const booking = {
      id: crypto.randomUUID(),
      userId: activeSession.account.id,
      activity,
      companion,
      location,
      bookingDate,
      bookingTime,
      notes,
      status: "Pending",
      createdAt: new Date().toISOString()
    };
    database.prepare(`
      INSERT INTO bookings (
        id, user_id, activity, companion, location, booking_date, booking_time, notes, status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      booking.id,
      booking.userId,
      booking.activity,
      booking.companion,
      booking.location,
      booking.bookingDate,
      booking.bookingTime,
      booking.notes,
      booking.status,
      booking.createdAt
    );
    return sendJson(response, 201, {
      message: "Booking request created.",
      booking: {
        id: booking.id,
        activity: booking.activity,
        companion: booking.companion,
        location: booking.location,
        date: booking.bookingDate,
        time: booking.bookingTime,
        notes: booking.notes,
        status: booking.status,
        createdAt: booking.createdAt
      }
    });
  }

  const cancelBooking = /^\/bookings\/([a-f0-9-]+)\/cancel$/i.exec(route);
  if (cancelBooking) {
    const activeSession = getSession(request);
    if (!activeSession?.account) return sendJson(response, 401, { message: "Not signed in." });
    const result = database.prepare(
      "UPDATE bookings SET status = 'Cancelled' WHERE id = ? AND user_id = ? AND status = 'Pending'"
    ).run(cancelBooking[1], activeSession.account.id);
    if (result.changes === 0) {
      return sendJson(response, 409, { message: "That booking cannot be cancelled." });
    }
    return sendJson(response, 200, { message: "Booking request cancelled." });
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

async function handleAdminApi(request, response, url) {
  if (request.method === "OPTIONS") {
    const origin = request.headers.origin || "*";
    response.writeHead(204, {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Credentials": "true",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Access-Control-Max-Age": "86400"
    });
    return response.end();
  }

  const route = url.pathname.slice("/api/admin".length) || "/";

  if (request.method === "POST" && route === "/login") {
    if (!adminEmail || !adminPasswordHash || adminPassword.length < 12) {
      return sendJson(response, 503, {
        message: "Admin sign-in is not configured. Set ADMIN_EMAIL and an ADMIN_PASSWORD of at least 12 characters in .env."
      });
    }
    if (!allowAttempt(request)) {
      return sendJson(response, 429, { message: "Too many attempts. Try again in 15 minutes." });
    }

    let body;
    try {
      body = await readBody(request);
    } catch (error) {
      return sendJson(response, 400, { message: error.message });
    }

    const email = String(body.email || "").trim().toLowerCase();
    const password = String(body.password || "");
    const suppliedPasswordHash = await scrypt(password, adminPasswordSalt, 64);
    const emailHash = crypto.createHash("sha256").update(email).digest();
    const configuredEmailHash = crypto.createHash("sha256").update(adminEmail).digest();
    const emailMatches = crypto.timingSafeEqual(emailHash, configuredEmailHash);
    const passwordMatches = crypto.timingSafeEqual(suppliedPasswordHash, adminPasswordHash);
    if (!emailMatches || !passwordMatches) {
      return sendJson(response, 401, { message: "Email or password is incorrect." });
    }

    return sendJson(response, 200, { email: adminEmail }, {
      "Set-Cookie": createAdminSession(secureCookies())
    });
  }

  if (request.method === "POST" && route === "/logout") {
    const cookies = Object.fromEntries((request.headers.cookie || "").split(";").map(part => {
      const [key, ...value] = part.trim().split("=");
      return [key, value.join("=")];
    }));
    if (cookies.sangai_admin_session) {
      const tokenHash = crypto.createHash("sha256").update(cookies.sangai_admin_session).digest("hex");
      adminSessions.delete(tokenHash);
    }
    return sendJson(response, 200, { message: "Signed out." }, {
      "Set-Cookie": "sangai_admin_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0"
    });
  }

  if (request.method !== "GET" && request.method !== "POST") {
    return sendJson(response, 405, { message: "Method not allowed." });
  }

  const adminSession = getAdminSession(request);
  if (!adminSession) return sendJson(response, 401, { message: "Admin sign-in required." });

  if (request.method === "GET" && route === "/me") {
    return sendJson(response, 200, { email: adminSession.email });
  }

  if (request.method === "GET" && route === "/overview") {
    const counts = database.prepare(`
      SELECT
        (SELECT COUNT(*) FROM accounts) AS accounts,
        (SELECT COUNT(*) FROM bookings) AS bookings,
        (SELECT COUNT(*) FROM bookings WHERE status = 'Pending') AS pending,
        (SELECT COUNT(*) FROM bookings WHERE status = 'Confirmed') AS confirmed,
        (SELECT COUNT(*) FROM bookings WHERE status = 'Cancelled') AS cancelled,
        (SELECT COUNT(*) FROM bookings WHERE status = 'Completed') AS completed
    `).get();
    const recentBookings = database.prepare(`
      SELECT b.id, b.activity, b.location, b.booking_date AS date,
        b.booking_time AS time, b.status, a.name AS customerName, a.email AS customerEmail
      FROM bookings b
      JOIN accounts a ON a.id = b.user_id
      ORDER BY b.created_at DESC
      LIMIT 6
    `).all();
    return sendJson(response, 200, { counts, recentBookings });
  }

  if (request.method === "GET" && route === "/accounts") {
    const search = String(url.searchParams.get("q") || "").trim().slice(0, 100);
    const searchPattern = `%${search}%`;
    const accounts = database.prepare(`
      SELECT a.id, a.name, a.email, a.phone, a.created_at AS createdAt,
        a.phone_verified AS phoneVerified,
        (SELECT COUNT(*) FROM bookings b WHERE b.user_id = a.id) AS bookingCount
      FROM accounts a
      WHERE ? = ''
        OR a.name LIKE ? COLLATE NOCASE
        OR COALESCE(a.email, '') LIKE ? COLLATE NOCASE
        OR COALESCE(a.phone, '') LIKE ? COLLATE NOCASE
      ORDER BY a.created_at DESC
      LIMIT 500
    `).all(search, searchPattern, searchPattern, searchPattern);
    return sendJson(response, 200, { accounts });
  }

  if (request.method === "GET" && route === "/bookings") {
    const status = String(url.searchParams.get("status") || "");
    const validStatuses = ["Pending", "Confirmed", "Cancelled", "Completed"];
    if (status && !validStatuses.includes(status)) {
      return sendJson(response, 400, { message: "Choose a valid booking status." });
    }
    const bookings = database.prepare(`
      SELECT b.id, b.activity, b.companion, b.location, b.booking_date AS date,
        b.booking_time AS time, b.notes, b.status, b.created_at AS createdAt,
        a.name AS customerName, a.email AS customerEmail, a.phone AS customerPhone
      FROM bookings b
      JOIN accounts a ON a.id = b.user_id
      WHERE ? = '' OR b.status = ?
      ORDER BY b.created_at DESC
      LIMIT 500
    `).all(status, status);
    return sendJson(response, 200, { bookings });
  }

  const bookingStatusRoute = /^\/bookings\/([a-f0-9-]+)\/status$/i.exec(route);
  if (request.method === "POST" && bookingStatusRoute) {
    let body;
    try {
      body = await readBody(request);
    } catch (error) {
      return sendJson(response, 400, { message: error.message });
    }
    const validStatuses = ["Pending", "Confirmed", "Cancelled", "Completed"];
    const status = String(body.status || "");
    if (!validStatuses.includes(status)) {
      return sendJson(response, 400, { message: "Choose a valid booking status." });
    }

    const result = database.prepare("UPDATE bookings SET status = ? WHERE id = ?")
      .run(status, bookingStatusRoute[1]);
    if (result.changes === 0) return sendJson(response, 404, { message: "Booking not found." });
    return sendJson(response, 200, { message: "Booking status updated." });
  }

  return sendJson(response, 404, { message: "Admin route not found." });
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
  if (url.pathname.startsWith("/api/admin")) {
    try {
      return await handleAdminApi(request, response, url);
    } catch (error) {
      console.error("Admin request failed.", error);
      return sendJson(response, 500, { message: "The admin request could not be completed." });
    }
  }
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
  const viewPaths = {
    "index.html": path.join("views", "index.html"),
    "auth.html": path.join("views", "auth.html"),
    "dashboard.html": path.join("views", "dashboard.html"),
    "profile.html": path.join("views", "profile.html"),
    "member-profile.html": path.join("views", "member-profile.html"),
    "admin.html": path.join("views", "admin.html")
  };
  if (relativePath === "dashboard.html") {
    const activeSession = getSession(request);
    if (activeSession?.account) {
      const profile = database.prepare(
        "SELECT profile_completed_at FROM account_profiles WHERE user_id = ?"
      ).get(activeSession.account.id);
      if (!profile?.profile_completed_at) {
        response.writeHead(302, { Location: "/profile.html" }).end();
        return;
      }
    }
  }

  const filePath = path.resolve(root, viewPaths[relativePath] || relativePath);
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