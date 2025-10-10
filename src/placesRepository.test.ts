import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, test } from 'node:test';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mapollo-db-'));
const tempDbPath = path.join(tempDir, 'mapollo11.db');
process.env.MAPOLLO_DB_PATH = tempDbPath;

const dbModule = await import('./db.js');
const placesRepository = await import('./placesRepository.js');

const db = dbModule.default;
const { upsertPlace, listPlaces, updateStatus, updateComment } = placesRepository;

const { createDatabase, resolveDatabasePath } = dbModule;

beforeEach(() => {
  db.exec('DELETE FROM places;');
});

after(() => {
  db.close();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

test('upsertPlace inserts new records and updates existing ones', () => {
  upsertPlace({
    place_id: 'place-1',
    name: 'Alpha',
    place_type: 'museum',
    user_ratings_total: 10,
    rating: 4.2,
  });

  let places = listPlaces({ sortBy: 'user_ratings_total', sortOrder: 'desc' });
  assert.strictEqual(places.length, 1);
  assert.strictEqual(places[0]?.name, 'Alpha');
  assert.strictEqual(places[0]?.place_type, 'museum');
  assert.strictEqual(places[0]?.user_ratings_total, 10);

  upsertPlace({
    place_id: 'place-1',
    name: 'Alpha Prime',
    place_type: 'art_gallery',
    user_ratings_total: 25,
    rating: 4.5,
  });

  places = listPlaces({ sortBy: 'user_ratings_total', sortOrder: 'desc' });
  assert.strictEqual(places.length, 1);
  assert.strictEqual(places[0]?.name, 'Alpha Prime');
  assert.strictEqual(places[0]?.place_type, 'art_gallery');
  assert.strictEqual(places[0]?.user_ratings_total, 25);
  assert.strictEqual(places[0]?.rating, 4.5);
});

test('updateStatus and updateComment persist reviewer feedback', () => {
  upsertPlace({ place_id: 'place-2', name: 'Bravo', place_type: 'cafe' });

  assert.strictEqual(updateStatus('place-2', 'visited'), true);
  assert.strictEqual(updateComment('place-2', 'Excellent espresso.'), true);

  const [record] = listPlaces({ sortBy: 'name', sortOrder: 'asc' });
  assert.ok(record);
  assert.strictEqual(record.triage_status, 'visited');
  assert.strictEqual(record.triage_comment, 'Excellent espresso.');
});

test('updateStatus and updateComment report when a place is missing', () => {
  assert.strictEqual(updateStatus('missing-place', 'visited'), false);
  assert.strictEqual(updateComment('missing-place', 'note'), false);
});

test('listPlaces falls back to default sort for invalid options', () => {
  upsertPlace({ place_id: 'place-a', name: 'Alpha', place_type: 'bakery' });
  upsertPlace({ place_id: 'place-b', name: 'Bravo', place_type: 'book_store' });

  db.prepare("UPDATE places SET created_at = ?, updated_at = ? WHERE place_id = ?").run(
    '2024-01-01T00:00:00Z',
    '2024-01-01T00:00:00Z',
    'place-a',
  );

  db.prepare("UPDATE places SET created_at = ?, updated_at = ? WHERE place_id = ?").run(
    '2024-02-01T00:00:00Z',
    '2024-02-01T00:00:00Z',
    'place-b',
  );

  const places = listPlaces({ sortBy: 'not-a-column', sortOrder: 'sideways' });
  assert.strictEqual(places.length, 2);
  assert.strictEqual(places[0]?.place_id, 'place-b');
  assert.strictEqual(places[1]?.place_id, 'place-a');
});

test('createDatabase creates missing directories and resolves paths', () => {
  const nestedDir = path.join(tempDir, 'nested', 'dbs');
  const customDbPath = path.join(nestedDir, 'custom.db');

  assert.ok(!fs.existsSync(nestedDir));

  const customDb = createDatabase(customDbPath);
  try {
    assert.ok(fs.existsSync(nestedDir));
    assert.strictEqual(resolveDatabasePath(customDbPath), path.resolve(customDbPath));
  } finally {
    customDb.close();
  }

  const reopenedDb = createDatabase(customDbPath);
  reopenedDb.close();
});

test('createDatabase initialises schema with place_type column', () => {
  const freshPath = path.join(tempDir, 'fresh.db');
  const freshDb = createDatabase(freshPath);
  try {
    const columns = freshDb.pragma('table_info(places)') as Array<{ name: string }>;
    assert.ok(columns.some((column) => column.name === 'place_type'));
  } finally {
    freshDb.close();
  }
});

test('resolveDatabasePath prioritises override, environment, then defaults', () => {
  const previousEnv = process.env.MAPOLLO_DB_PATH;

  try {
    const overridePath = path.join(tempDir, 'override.db');
    assert.strictEqual(resolveDatabasePath(overridePath), path.resolve(overridePath));

    const envPath = path.join(tempDir, 'env.db');
    process.env.MAPOLLO_DB_PATH = envPath;

    assert.strictEqual(resolveDatabasePath('   '), path.resolve(envPath));

    delete process.env.MAPOLLO_DB_PATH;
    const defaultPath = resolveDatabasePath(null);
    const expectedSuffix = path.join('data', 'mapollo11.db');
    assert.ok(
      defaultPath.endsWith(expectedSuffix),
      `Expected default path to end with ${expectedSuffix}, received ${defaultPath}`,
    );
  } finally {
    if (previousEnv === undefined) {
      delete process.env.MAPOLLO_DB_PATH;
    } else {
      process.env.MAPOLLO_DB_PATH = previousEnv;
    }
  }
});
