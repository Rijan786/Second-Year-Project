const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");

const root = path.resolve(__dirname, "..");
const dataDirectory = path.join(root, "data");
const databaseFile = process.env.DB_PATH || path.join(dataDirectory, "accounts.sqlite");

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
  CREATE TABLE IF NOT EXISTS account_profiles (
    user_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    location TEXT NOT NULL DEFAULT '',
    bio TEXT NOT NULL DEFAULT '',
    profile_phone TEXT NOT NULL DEFAULT '',
    interests TEXT NOT NULL DEFAULT '',
    profile_picture BLOB,
    profile_picture_type TEXT,
    profile_completed_at TEXT,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS account_profile_photos (
    user_id TEXT NOT NULL REFERENCES account_profiles(user_id) ON DELETE CASCADE,
    position INTEGER NOT NULL CHECK (position BETWEEN 0 AND 4),
    image BLOB NOT NULL,
    image_type TEXT NOT NULL,
    PRIMARY KEY (user_id, position)
  );
  CREATE TABLE IF NOT EXISTS bookings (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    activity TEXT NOT NULL,
    companion TEXT NOT NULL DEFAULT '',
    location TEXT NOT NULL,
    booking_date TEXT NOT NULL,
    booking_time TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'Pending',
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS bookings_user_date ON bookings (user_id, booking_date, booking_time);
  CREATE TABLE IF NOT EXISTS account_settings (
    user_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    email_updates INTEGER NOT NULL DEFAULT 1,
    sms_updates INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS schema_migrations (
    name TEXT PRIMARY KEY,
    applied_at TEXT NOT NULL
  );
`);

const profileColumns = new Set(
  database.prepare("PRAGMA table_info(account_profiles)").all().map(column => column.name)
);
const profileMigration = "account_profiles_v2";
if (!database.prepare("SELECT 1 FROM schema_migrations WHERE name = ?").get(profileMigration)) {
  database.exec("BEGIN");
  try {
    if (!profileColumns.has("profile_phone")) {
      database.exec("ALTER TABLE account_profiles ADD COLUMN profile_phone TEXT NOT NULL DEFAULT ''");
    }
    if (!profileColumns.has("interests")) {
      database.exec("ALTER TABLE account_profiles ADD COLUMN interests TEXT NOT NULL DEFAULT ''");
    }
    if (!profileColumns.has("profile_picture")) {
      database.exec("ALTER TABLE account_profiles ADD COLUMN profile_picture BLOB");
    }
    if (!profileColumns.has("profile_picture_type")) {
      database.exec("ALTER TABLE account_profiles ADD COLUMN profile_picture_type TEXT");
    }
    if (!profileColumns.has("profile_completed_at")) {
      database.exec("ALTER TABLE account_profiles ADD COLUMN profile_completed_at TEXT");
    }
    database.prepare("INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)").run(
      profileMigration,
      new Date().toISOString()
    );
    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

module.exports = { database, dataDirectory };
