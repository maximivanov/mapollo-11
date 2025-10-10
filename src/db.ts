import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DATA_DIR = path.resolve(__dirname, '..', 'data');
const DEFAULT_DB_FILENAME = 'mapollo11.db';

const ensureDirectoryExists = (filePath: string): void => {
  const targetDir = path.dirname(filePath);
  if (!fs.existsSync(targetDir)) {
    fs.mkdirSync(targetDir, { recursive: true });
  }
};

export const resolveDatabasePath = (overridePath?: string | null): string => {
  const trimmedOverride = overridePath?.trim();
  if (trimmedOverride) {
    return path.resolve(trimmedOverride);
  }

  const envPath = process.env.MAPOLLO_DB_PATH?.trim();
  if (envPath) {
    return path.resolve(envPath);
  }

  return path.join(DATA_DIR, DEFAULT_DB_FILENAME);
};

const initialiseSchema = (db: Database.Database): void => {
  db.pragma('foreign_keys = ON');
  db.exec(`
    CREATE TABLE IF NOT EXISTS places (
      place_id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      user_ratings_total INTEGER,
      rating REAL,
      place_type TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now')),
      triage_status TEXT DEFAULT 'to_review',
      triage_comment TEXT,
      url TEXT
    );
  `);
};

export const createDatabase = (overridePath?: string | null): Database.Database => {
  const dbPath = resolveDatabasePath(overridePath ?? null);
  ensureDirectoryExists(dbPath);
  const database = new Database(dbPath);
  initialiseSchema(database);
  return database;
};

const db = createDatabase();

export default db;
