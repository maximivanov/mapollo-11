import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DATA_DIR = path.resolve(__dirname, '..', 'data');
const envPath = process.env.MAPOLLO_DB_PATH?.trim();
const DB_PATH = envPath && envPath.length > 0 ? path.resolve(envPath) : path.join(DATA_DIR, 'mapollo11.db');

const targetDir = path.dirname(DB_PATH);

if (!fs.existsSync(targetDir)) {
  fs.mkdirSync(targetDir, { recursive: true });
}

const db = new Database(DB_PATH);

db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS places (
    place_id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    user_ratings_total INTEGER,
    rating REAL,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now')),
    my_status TEXT DEFAULT 'to_review',
    my_comment TEXT,
    url TEXT
  );
`);

export default db;
