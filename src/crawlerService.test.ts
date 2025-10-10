import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { after, afterEach, test } from 'node:test';

import {
  CrawlerConfigError,
  buildSquareAroundCenter,
  callPlacesApi,
  createTiles,
  geocodeArea,
  getStringArg,
  getStringArrayArg,
  loadTypeConfigs,
  parseArgs,
  parseLatLng,
  createDefaultRunnerFactory,
  runCrawler,
  runCrawlerCli,
  subdivideTile,
  toHalfStep,
  type FetchLike,
  type Logger,
  type RunnerFactory,
  type SearchTextRequest,
  type SearchTextResponse,
} from './crawlerService.js';
import type { PlaceUpsertInput } from './placesRepository.js';

const ensureEmptyEnvFile = (): string => {
  const dir = path.join(tmpdir(), 'mapollo-tests');
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
  const filePath = path.join(dir, 'empty.env');
  if (!existsSync(filePath)) {
    writeFileSync(filePath, '', { encoding: 'utf8' });
  }
  return filePath;
};

const originalApiKey = process.env.GOOGLE_MAPS_API_KEY;
const originalDotenvPath = process.env.DOTENV_CONFIG_PATH;
const emptyEnvPath = ensureEmptyEnvFile();

process.env.DOTENV_CONFIG_PATH = emptyEnvPath;

const makeJsonResponse = <T>(
  data: T,
  options: { ok?: boolean; status?: number; text?: string } = {},
): Response =>
  ({
    ok: options.ok ?? true,
    status: options.status ?? 200,
    async json() {
      return data as unknown;
    },
    async text() {
      return options.text ?? JSON.stringify(data);
    },
  }) as unknown as Response;

test('parseArgs collects key/value pairs and standalone flags', () => {
  const args = parseArgs(['--area', 'Lisbon', '--dry-run', '--limit', '10', 'ignored']);
  assert.deepStrictEqual(args, { area: 'Lisbon', 'dry-run': true, limit: '10' });
});

test('parseArgs groups repeated keys into arrays', () => {
  const args = parseArgs(['--query', 'one', '--query', 'two', '--query', 'three']);
  assert.deepStrictEqual(args, { query: ['one', 'two', 'three'] });
});

test('parseArgs normalizes repeated boolean flags into arrays', () => {
  const args = parseArgs(['--flag', '--flag']);
  assert.deepStrictEqual(args, { flag: ['true'] });
});

test('getStringArg filters out non-string values', () => {
  assert.strictEqual(getStringArg('hello'), 'hello');
  assert.strictEqual(getStringArg(true), undefined);
  assert.strictEqual(getStringArg(['a', 'b']), 'b');
  assert.strictEqual(getStringArg(undefined), undefined);
});

test('getStringArrayArg returns arrays of strings', () => {
  assert.deepStrictEqual(getStringArrayArg(undefined), undefined);
  assert.deepStrictEqual(getStringArrayArg('hello'), ['hello']);
  assert.deepStrictEqual(getStringArrayArg(['a', 'b']), ['a', 'b']);
  assert.deepStrictEqual(getStringArrayArg(true), []);
});

test('toHalfStep rounds numbers down to the nearest 0.5 increment', () => {
  assert.strictEqual(toHalfStep(4.2), 4);
  assert.strictEqual(toHalfStep(4.9), 4.5);
  assert.strictEqual(toHalfStep(5.0), 5);
});

test('parseLatLng parses coordinates and rejects malformed input', () => {
  assert.deepStrictEqual(parseLatLng('38.72,-9.14'), { latitude: 38.72, longitude: -9.14 });
  assert.throws(() => parseLatLng('invalid'), /Invalid lat,lng pair/);
});

test('parseLatLng rejects when latitude is missing', () => {
  assert.throws(() => parseLatLng(', -9.14'), /Invalid lat,lng pair/);
});

test('buildSquareAroundCenter produces symmetric bounds', () => {
  const center = { latitude: 38.72, longitude: -9.14 };
  const square = buildSquareAroundCenter(center, 20_000);
  const latMid = (square.low.latitude + square.high.latitude) / 2;
  const lonMid = (square.low.longitude + square.high.longitude) / 2;
  assert.ok(Math.abs(latMid - center.latitude) < 1e-6);
  assert.ok(Math.abs(lonMid - center.longitude) < 1e-6);
  assert.ok(square.high.latitude > square.low.latitude);
  assert.ok(square.high.longitude > square.low.longitude);
});

test('buildSquareAroundCenter rejects non-positive square sizes', () => {
  assert.throws(
    () => buildSquareAroundCenter({ latitude: 0, longitude: 0 }, 0),
    /Square size must be greater than 0/,
  );
});

test('createTiles builds a grid covering the bounds', () => {
  const tiles = createTiles(
    {
      low: { latitude: 0, longitude: 0 },
      high: { latitude: 0.017, longitude: 0.017 },
    },
    1_000,
  );
  assert.strictEqual(tiles.length, 4);
  assert.deepStrictEqual(tiles[0]?.id, '0:0');
  assert.strictEqual(tiles.every((tile) => tile.depth === 0), true);
});

test('createTiles rejects non-positive tile sizes', () => {
  assert.throws(
    () =>
      createTiles(
        {
          low: { latitude: 0, longitude: 0 },
          high: { latitude: 1, longitude: 1 },
        },
        0,
      ),
    /Tile size must be greater than 0/,
  );
});

test('createTiles falls back to a single tile when bounds collapse', () => {
  const tiles = createTiles(
    {
      low: { latitude: 1, longitude: 1 },
      high: { latitude: 1, longitude: 1 },
    },
    1_000,
  );
  assert.strictEqual(tiles.length, 1);
  assert.deepStrictEqual(tiles[0]?.bounds.low, { latitude: 1, longitude: 1 });
  assert.deepStrictEqual(tiles[0]?.bounds.high, { latitude: 1, longitude: 1 });
});

test('subdivideTile splits a tile into four quadrants', () => {
  const subtiles = subdivideTile({
    id: '0:0',
    depth: 0,
    bounds: {
      low: { latitude: 0, longitude: 0 },
      high: { latitude: 1, longitude: 1 },
    },
  });
  assert.strictEqual(subtiles.length, 4);
  assert.ok(subtiles.every((tile) => tile.depth === 1));
});

test('subdivideTile returns no tiles when the area collapses', () => {
  const subtiles = subdivideTile({
    id: '0:0',
    depth: 0,
    bounds: {
      low: { latitude: 1, longitude: 1 },
      high: { latitude: 1, longitude: 1 },
    },
  });
  assert.deepStrictEqual(subtiles, []);
});

test('loadTypeConfigs parses string and object entries', async () => {
  const readFile = async () =>
    '["museum", {"includedType": "park", "textQuery": "beautiful parks"}, {"includedType": "library", "query": "great libraries"}, null]';
  const types = await loadTypeConfigs(readFile, '/path/types.json');
  assert.deepStrictEqual(types, [
    { includedType: 'museum', textQuery: 'museum' },
    { includedType: 'park', textQuery: 'beautiful parks' },
    { includedType: 'library', textQuery: 'great libraries' },
  ]);
});

test('loadTypeConfigs derives text queries when optional fields are empty', async () => {
  const readFile = async () => '[{"includedType": "coffee_shop", "textQuery": " ", "query": ""}]';
  const types = await loadTypeConfigs(readFile, '/path/types.json');
  assert.deepStrictEqual(types, [{ includedType: 'coffee_shop', textQuery: 'coffee shop' }]);
});

test('loadTypeConfigs rejects invalid payloads', async () => {
  await assert.rejects(
    loadTypeConfigs(async () => '{', '/path/types.json'),
    /Failed to parse types file/,
  );
  await assert.rejects(
    loadTypeConfigs(async () => '{}', '/path/types.json'),
    /Types file must contain a JSON array/,
  );
  await assert.rejects(
    loadTypeConfigs(async () => '[]', '/path/types.json'),
    /No valid place types/,
  );
});

test('geocodeArea prefers viewport bounds and falls back to points', async () => {
  const responses: Response[] = [
    makeJsonResponse({
      status: 'OK',
      results: [
        {
          geometry: {
            viewport: {
              northeast: { lat: 10.5, lng: 20.5 },
              southwest: { lat: 10.1, lng: 20.1 },
            },
          },
        },
      ],
    }),
    makeJsonResponse({
      status: 'OK',
      results: [
        {
          geometry: {
            location: { lat: 11.1, lng: 22.2 },
          },
        },
      ],
    }),
    makeJsonResponse({
      status: 'OK',
      results: [
        {
          geometry: {},
        },
      ],
    }),
    makeJsonResponse({ status: 'OK', results: [] }),
  ];

  const fetchStub: FetchLike = async () => {
    const response = responses.shift();
    if (!response) throw new Error('Unexpected fetch');
    return response;
  };

  const viewport = await geocodeArea(fetchStub, 'key', 'Area');
  assert.deepStrictEqual(viewport, {
    low: { latitude: 10.1, longitude: 20.1 },
    high: { latitude: 10.5, longitude: 20.5 },
  });

  const point = await geocodeArea(fetchStub, 'key', 'Point');
  assert.deepStrictEqual(point, {
    low: { latitude: 11.1, longitude: 22.2 },
    high: { latitude: 11.1, longitude: 22.2 },
  });

  const missingGeometry = await geocodeArea(fetchStub, 'key', 'Missing');
  assert.strictEqual(missingGeometry, undefined);

  const noResults = await geocodeArea(fetchStub, 'key', 'Empty');
  assert.strictEqual(noResults, undefined);
});

test('geocodeArea throws when the API indicates a failure', async () => {
  const fetchStub: FetchLike = async () =>
    makeJsonResponse({ status: 'ZERO_RESULTS', error_message: 'not found', results: [] });

  await assert.rejects(
    geocodeArea(fetchStub, 'key', 'Nowhere'),
    /Geocoding API failed: not found/,
  );
});

test('geocodeArea falls back to status when error message is missing', async () => {
  const fetchStub: FetchLike = async () =>
    makeJsonResponse({ status: 'INVALID_REQUEST', results: [] });

  await assert.rejects(
    geocodeArea(fetchStub, 'key', 'Broken'),
    /Geocoding API failed: INVALID_REQUEST/,
  );
});

test('geocodeArea throws when the HTTP response is unsuccessful', async () => {
  const fetchStub: FetchLike = async () =>
    makeJsonResponse({ error: 'bad' }, { ok: false, status: 403, text: 'bad' });

  await assert.rejects(
    geocodeArea(fetchStub, 'key', 'Broken'),
    /Geocoding API error \(403\): bad/,
  );
});

test('callPlacesApi posts the search payload and returns the parsed response', async () => {
  const payload: SearchTextResponse = { places: [{ id: 'abc' }] };
  const fetchCalls: Array<{ url: string; init: RequestInit | undefined }> = [];
  const fetchStub: FetchLike = async (input, init) => {
    fetchCalls.push({ url: String(input), init });
    return makeJsonResponse(payload);
  };

  const response = await callPlacesApi(fetchStub, 'secret', { textQuery: 'coffee' }, 'mask');
  assert.deepStrictEqual(response, payload);
  assert.strictEqual(fetchCalls[0]!.url, 'https://places.googleapis.com/v1/places:searchText');
  assert.strictEqual(fetchCalls[0]!.init?.method, 'POST');
  assert.deepStrictEqual(JSON.parse(fetchCalls[0]!.init?.body as string), { textQuery: 'coffee' });
  const headers = fetchCalls[0]!.init?.headers as Record<string, string>;
  assert.strictEqual(headers['X-Goog-Api-Key'], 'secret');
  assert.strictEqual(headers['X-Goog-FieldMask'], 'mask');
});

test('callPlacesApi throws for unsuccessful responses', async () => {
  const fetchStub: FetchLike = async () =>
    makeJsonResponse({ error: 'nope' }, { ok: false, status: 500, text: 'nope' });

  await assert.rejects(
    callPlacesApi(fetchStub, 'secret', { textQuery: 'coffee' }, 'mask'),
    /Places API error \(500\): nope/,
  );
});

test('runCrawler loads tiles, respects filters, and de-duplicates results', async () => {
  const logs: string[] = [];
  const logger: Logger = {
    log: (...args) => logs.push(args.join(' ')),
    warn: () => {},
    error: (...args) => logs.push(args.join(' ')),
  };
  const saved: PlaceUpsertInput[] = [];
  const requests: Array<{ url: string; body: SearchTextRequest }> = [];

  const fetchStub: FetchLike = async (input, init) => {
    const url = String(input);
    if (url.includes('geocode')) {
      return makeJsonResponse({
        status: 'OK',
        results: [
          {
            geometry: {
              viewport: {
                northeast: { lat: 0.0005, lng: 0.0005 },
                southwest: { lat: 0, lng: 0 },
              },
            },
          },
        ],
      });
    }

    const body = JSON.parse(init?.body as string) as SearchTextRequest;
    requests.push({ url, body });

    if (body.includedType === 'museum') {
      return makeJsonResponse({
        places: [
          {
            id: 'place-1',
            displayName: { text: 'Grand Museum' },
            rating: 4.8,
            userRatingCount: 900,
            googleMapsUri: 'https://maps.google.com/?cid=1',
          },
          {
            id: 'place-2',
            displayName: { text: 'Small Museum' },
            rating: 4.9,
            userRatingCount: 100,
          },
          {
            displayName: { text: 'Mystery Museum' },
            rating: 5,
            userRatingCount: 1000,
          },
          {
            id: 'place-3',
            displayName: { text: 'Tourist Trap' },
            rating: 4.0,
            userRatingCount: 1200,
          },
        ],
      });
    }

    return makeJsonResponse({
      places: [
        {
          id: 'place-1',
          displayName: { text: 'Grand Museum' },
          rating: 4.9,
          userRatingCount: 950,
        },
      ],
    });
  };

  await runCrawler({
    argv: ['--area', 'Lisbon', '--minRating', '4.7', '--minReviews', '500', '--types', 'museum,park'],
    env: { GOOGLE_MAPS_API_KEY: 'demo' },
    deps: {
      fetch: fetchStub,
      upsertPlace: (place) => saved.push(place),
      console: logger,
      sleep: async () => {},
      readFile: async () => '["museum", "park"]',
    },
  });

  assert.strictEqual(saved.length, 1);
  assert.deepStrictEqual(saved[0], {
    place_id: 'place-1',
    name: 'Grand Museum',
    place_type: 'museum',
    user_ratings_total: 900,
    rating: 4.8,
    url: 'https://maps.google.com/?cid=1',
  });
  assert.strictEqual(requests.length, 2);
  assert.strictEqual(requests.every((call) => call.body.strictTypeFiltering), true);
  assert.strictEqual(requests.every((call) => call.body.rankPreference === 'RELEVANCE'), true);
  assert.ok(logs.some((entry) => entry.includes('Loaded 2 place types.')));
});

test('runCrawler prioritizes --query searches and omits included types', async () => {
  const saved: PlaceUpsertInput[] = [];
  const requests: SearchTextRequest[] = [];

  const fetchStub: FetchLike = async (input, init) => {
    const url = String(input);
    if (url.includes('geocode')) {
      return makeJsonResponse({
        status: 'OK',
        results: [
          {
            geometry: {
              viewport: {
                northeast: { lat: 38.7205, lng: -9.1385 },
                southwest: { lat: 38.7195, lng: -9.1395 },
              },
            },
          },
        ],
      });
    }

    const body = JSON.parse(init?.body as string) as SearchTextRequest;
    requests.push(body);
    const index = requests.length;
    return makeJsonResponse({
      places: [
        {
          id: `place-${index}`,
          displayName: { text: `Place ${index}` },
          rating: 4.8,
          userRatingCount: 750,
          googleMapsUri: `https://maps.google.com/?cid=${index}`,
        },
      ],
    });
  };

  await runCrawler({
    argv: [
      '--area',
      'Lisbon, Portugal',
      '--minRating',
      '0',
      '--minReviews',
      '0',
      '--query',
      'things to do',
      '--query',
      'coffee',
      '--types',
      'museum',
    ],
    env: { GOOGLE_MAPS_API_KEY: 'demo' },
    deps: {
      fetch: fetchStub,
      upsertPlace: (place) => saved.push(place),
      readFile: async () => {
        throw new Error('should not load types file when --query is provided');
      },
      sleep: async () => {},
    },
  });

  assert.strictEqual(saved.length, 2);
  assert.deepStrictEqual(
    saved.map((place) => ({ id: place.place_id, type: place.place_type })),
    [
      { id: 'place-1', type: 'things to do' },
      { id: 'place-2', type: 'coffee' },
    ],
  );
  assert.strictEqual(requests.length, 2);
  assert.ok(requests.every((request) => request.includedType === undefined));
  assert.ok(requests.every((request) => request.strictTypeFiltering === undefined));
  assert.ok(requests.every((request) => request.languageCode === 'pt-PT'));
});

test('runCrawler filters place types via --types and warns about unknown entries', async () => {
  const logs: string[] = [];
  const warnings: string[] = [];
  const saved: PlaceUpsertInput[] = [];
  const requests: SearchTextRequest[] = [];

  const fetchStub: FetchLike = async (input, init) => {
    const url = String(input);
    if (url.includes('geocode')) {
      return makeJsonResponse({
        status: 'OK',
        results: [
          {
            geometry: {
              viewport: {
                northeast: { lat: 0.0005, lng: 0.0005 },
                southwest: { lat: 0, lng: 0 },
              },
            },
          },
        ],
      });
    }

    const body = JSON.parse(init?.body as string) as SearchTextRequest;
    requests.push(body);

    if (body.includedType === 'park') {
      throw new Error('should not request filtered type');
    }

    return makeJsonResponse({
      places: [
        {
          id: 'place-1',
          displayName: { text: 'Grand Museum' },
          rating: 4.8,
          userRatingCount: 900,
        },
      ],
    });
  };

  const logger: Logger = {
    log: (...args) => logs.push(args.join(' ')),
    warn: (...args) => warnings.push(args.join(' ')),
    error: () => {},
  };

  await runCrawler({
    argv: ['--area', 'Lisbon', '--types', 'museum,unknown'],
    env: { GOOGLE_MAPS_API_KEY: 'demo' },
    deps: {
      fetch: fetchStub,
      upsertPlace: (place) => saved.push(place),
      console: logger,
      sleep: async () => {},
      readFile: async () => '["museum", "park"]',
    },
  });

  assert.strictEqual(saved.length, 1);
  assert.strictEqual(requests.length, 1);
  assert.strictEqual(requests[0]?.includedType, 'museum');
  assert.ok(logs.some((entry) => entry.includes('Filtered place types via --types')));
  assert.ok(warnings.some((entry) => entry.includes('Ignoring unknown type(s)')));
});

test('runCrawler rejects when --types does not match any configured place types', async () => {
  await assert.rejects(
    runCrawler({
      argv: ['--center', '0,0', '--types', 'unknown'],
      env: { GOOGLE_MAPS_API_KEY: 'demo' },
      deps: {
        fetch: async () => {
          throw new Error('should not fetch');
        },
        upsertPlace: () => {
          throw new Error('should not save');
        },
        readFile: async () => '["museum"]',
      },
    }),
    (error: unknown) => {
      assert.ok(error instanceof CrawlerConfigError);
      assert.ok(/None of the requested types/.test((error as Error).message));
      return true;
    },
  );
});

test('runCrawler rejects when --types does not include any non-empty values', async () => {
  await assert.rejects(
    runCrawler({
      argv: ['--center', '0,0', '--types', ' , , '],
      env: { GOOGLE_MAPS_API_KEY: 'demo' },
      deps: {
        fetch: async () => {
          throw new Error('should not fetch');
        },
        upsertPlace: () => {
          throw new Error('should not save');
        },
        readFile: async () => '["museum"]',
      },
    }),
    (error: unknown) => {
      assert.ok(error instanceof CrawlerConfigError);
      assert.ok(/Provide at least one place type via --types/.test((error as Error).message));
      return true;
    },
  );
});

test('runCrawler rejects when neither --query nor --types is provided', async () => {
  await assert.rejects(
    runCrawler({
      argv: ['--area', 'Lisbon'],
      env: { GOOGLE_MAPS_API_KEY: 'demo' },
      deps: {
        fetch: async () => {
          throw new Error('should not fetch');
        },
        upsertPlace: () => {
          throw new Error('should not save');
        },
        readFile: async () => '["museum"]',
      },
    }),
    (error: unknown) => {
      assert.ok(error instanceof CrawlerConfigError);
      assert.ok(/Provide either --query or --types/.test((error as Error).message));
      return true;
    },
  );
});

test('runCrawler rejects when --query is provided without values', async () => {
  await assert.rejects(
    runCrawler({
      argv: ['--area', 'Lisbon', '--query'],
      env: { GOOGLE_MAPS_API_KEY: 'demo' },
      deps: {
        fetch: async () => {
          throw new Error('should not fetch');
        },
        upsertPlace: () => {
          throw new Error('should not save');
        },
        readFile: async () => '["museum"]',
      },
    }),
    (error: unknown) => {
      assert.ok(error instanceof CrawlerConfigError);
      assert.ok(/Provide at least one query via --query/.test((error as Error).message));
      return true;
    },
  );
});

test('runCrawler rejects when API key or bounds are missing', async () => {
  await assert.rejects(
    runCrawler({
      argv: ['--area', 'Lisbon', '--types', 'museum'],
      env: {},
      deps: {
        fetch: async () => {
          throw new Error('should not fetch');
        },
        upsertPlace: () => {
          throw new Error('should not save');
        },
        readFile: async () => '["museum"]',
      },
    }),
    (error: unknown) => {
      assert.ok(error instanceof CrawlerConfigError);
      assert.ok(/Missing Google Maps API key/.test((error as Error).message));
      return true;
    },
  );

  await assert.rejects(
    runCrawler({
      argv: ['--types', 'museum'],
      env: { GOOGLE_MAPS_API_KEY: 'demo' },
      deps: {
        fetch: async () => {
          throw new Error('should not fetch');
        },
        upsertPlace: () => {
          throw new Error('should not save');
        },
        readFile: async () => '["museum"]',
      },
    }),
    (error: unknown) => {
      assert.ok(error instanceof CrawlerConfigError);
      assert.ok(/Provide either --area or --center/.test((error as Error).message));
      return true;
    },
  );

  await assert.rejects(
    runCrawler({
      argv: ['--area', 'Lisbon', '--tile-m', '-10', '--types', 'museum'],
      env: { GOOGLE_MAPS_API_KEY: 'demo' },
      deps: {
        fetch: async () => {
          throw new Error('should not fetch');
        },
        upsertPlace: () => {
          throw new Error('should not save');
        },
        readFile: async () => '["museum"]',
      },
    }),
    /Tile size/,
  );

  await assert.rejects(
    runCrawler({
      argv: ['--center', '0,0', '--square-m', '0', '--types', 'museum'],
      env: { GOOGLE_MAPS_API_KEY: 'demo' },
      deps: {
        fetch: async () => {
          throw new Error('should not fetch');
        },
        upsertPlace: () => {
          throw new Error('should not save');
        },
        readFile: async () => '["museum"]',
      },
    }),
    /Square size/,
  );

  await assert.rejects(
    runCrawler({
      argv: ['--center', '0,0', '--minRating', 'not-a-number', '--types', 'museum'],
      env: { GOOGLE_MAPS_API_KEY: 'demo' },
      deps: {
        fetch: async () => {
          throw new Error('should not fetch');
        },
        upsertPlace: () => {
          throw new Error('should not save');
        },
        readFile: async () => '["museum"]',
      },
    }),
    /Min rating \(--minRating\) must be between 0 and 5/,
  );

  await assert.rejects(
    runCrawler({
      argv: ['--center', '0,0', '--minReviews', '-5', '--types', 'museum'],
      env: { GOOGLE_MAPS_API_KEY: 'demo' },
      deps: {
        fetch: async () => {
          throw new Error('should not fetch');
        },
        upsertPlace: () => {
          throw new Error('should not save');
        },
        readFile: async () => '["museum"]',
      },
    }),
    /Min reviews \(--minReviews\) must be a non-negative integer/,
  );
});

test('runCrawler expands point geocodes into a square envelope', async () => {
  const logs: string[] = [];
  const requests: SearchTextRequest[] = [];

  const fetchStub: FetchLike = async (input, init) => {
    const url = String(input);
    if (url.includes('geocode')) {
      return makeJsonResponse({
        status: 'OK',
        results: [
          {
            geometry: {
              location: { lat: 5, lng: 6 },
            },
          },
        ],
      });
    }

    const body = JSON.parse(init?.body as string) as SearchTextRequest;
    requests.push(body);
    return makeJsonResponse({ places: [] });
  };

  const logger: Logger = {
    log: (...args) => logs.push(args.join(' ')),
    warn: () => {},
    error: () => {},
  };

  await runCrawler({
    argv: ['--area', 'Point City', '--square-m', '20000', '--types', 'museum'],
    env: { GOOGLE_MAPS_API_KEY: 'demo' },
    deps: {
      fetch: fetchStub,
      upsertPlace: () => {},
      console: logger,
      sleep: async () => {},
      readFile: async () => '["museum"]',
    },
  });

  assert.ok(logs.some((entry) => entry.includes('Geocoder returned a point')));
  const rectangle = requests[0]?.locationRestriction?.rectangle;
  assert.ok(rectangle);
  assert.notStrictEqual(rectangle!.low.latitude, rectangle!.high.latitude);
  assert.notStrictEqual(rectangle!.low.longitude, rectangle!.high.longitude);
});

test('runCrawler handles center-based pagination, subdivisions, and API errors', async () => {
  const logs: string[] = [];
  const errors: string[] = [];
  const saved: PlaceUpsertInput[] = [];
  const requests: SearchTextRequest[] = [];

  const makePlaces = (start: number, count: number) =>
    Array.from({ length: count }, (_, index) => {
      const idNumber = start + index + 1;
      return {
        id: `place-${idNumber}`,
        displayName: { text: `Place ${idNumber}` },
        rating: 4.8,
        userRatingCount: 800,
      };
    });

  let requestCount = 0;
  let errorTriggered = false;
  const fetchStub: FetchLike = async (_input, init) => {
    const body = JSON.parse(init?.body as string) as SearchTextRequest;
    requests.push(body);
    const current = requestCount;
    requestCount += 1;

    if (current === 0) {
      return makeJsonResponse({ places: makePlaces(0, 20), nextPageToken: 'page-2' });
    }
    if (current === 1) {
      return makeJsonResponse({ places: makePlaces(20, 20), nextPageToken: 'page-3' });
    }
    if (current === 2) {
      return makeJsonResponse({ places: makePlaces(40, 20), nextPageToken: 'page-4' });
    }
    if (current === 3) {
      return makeJsonResponse({ places: [] });
    }
    if (!errorTriggered) {
      errorTriggered = true;
      throw 'network-down';
    }
    return makeJsonResponse({ places: [] });
  };

  const logger: Logger = {
    log: (...args) => logs.push(args.join(' ')),
    warn: (...args) => logs.push(args.join(' ')),
    error: (...args) => errors.push(args.join(' ')),
  };

  await runCrawler({
    argv: ['--center', '0,0', '--square-m', '400', '--tile-m', '200', '--types', 'museum'],
    env: { GOOGLE_MAPS_API_KEY: 'demo' },
    deps: {
      fetch: fetchStub,
      upsertPlace: (place) => saved.push(place),
      console: logger,
      readFile: async () => '["museum"]',
    },
  });

  assert.strictEqual(saved.length, 60);
  assert.ok(saved.every((place) => place.place_type === 'museum'));
  assert.ok(logs.some((entry) => entry.includes('Reached pagination cap (3 pages) for this tile/type.')));
  assert.ok(logs.some((entry) => entry.includes('Tile 0:0 appears dense; subdividing into 4 tiles.')));
  assert.ok(errors.some((entry) => entry.includes('Error fetching places: network-down')));
});

test('runCrawler reports missing geocode results when no fallback is provided', async () => {
  const fetchStub: FetchLike = async (input) => {
    const url = String(input);
    if (url.includes('geocode')) {
      return makeJsonResponse({ status: 'OK', results: [] });
    }
    throw new Error('Should not request search data');
  };

  await assert.rejects(
    runCrawler({
      argv: ['--area', 'Unknownville', '--types', 'museum'],
      env: { GOOGLE_MAPS_API_KEY: 'demo' },
      deps: {
        fetch: fetchStub,
        upsertPlace: () => {
          throw new Error('should not save');
        },
      },
    }),
    (error: unknown) => {
      assert.ok(error instanceof CrawlerConfigError);
      assert.ok(/No geocoding results found for area/.test((error as Error).message));
      return true;
    },
  );
});

test('runCrawler handles sparse API responses and continues after recoverable errors', async () => {
  const logs: string[] = [];
  const errors: string[] = [];
  const saved: PlaceUpsertInput[] = [];
  let searchCall = 0;

  const fetchStub: FetchLike = async (input, init) => {
    const url = String(input);
    if (url.includes('geocode')) {
      throw new Error('geocode should not be called');
    }

    if (searchCall === 0) {
      searchCall += 1;
      return makeJsonResponse({});
    }

    if (searchCall === 1) {
      searchCall += 1;
      const body = JSON.parse(init?.body as string) as SearchTextRequest;
      assert.strictEqual(body.pageToken, undefined);
      return makeJsonResponse({
        places: [
          { id: 'place-lonely' },
          { displayName: { text: 'Mystery Spot' } },
          {},
        ],
      });
    }

    throw new Error('api offline');
  };

  const logger: Logger = {
    log: (...args) => logs.push(args.join(' ')),
    warn: () => {},
    error: (...args) => errors.push(args.join(' ')),
  };

  await runCrawler({
    argv: ['--center', '0,0', '--minRating', '0', '--minReviews', '0', '--types', 'museum'],
    env: { GOOGLE_MAPS_API_KEY: 'demo' },
    deps: {
      fetch: fetchStub,
      upsertPlace: (place) => saved.push(place),
      console: logger,
      readFile: async () => '["museum"]',
      sleep: async () => {},
    },
  });

  assert.strictEqual(saved.length, 1);
  assert.deepStrictEqual(saved[0], {
    place_id: 'place-lonely',
    name: 'place-lonely',
    place_type: 'museum',
    user_ratings_total: 0,
    rating: 0,
    url: 'https://www.google.com/maps/place/?q=place_id:place-lonely',
  });
  assert.ok(logs.some((entry) => entry.includes('Skipping result without place id (Unknown place)')));
  assert.ok(errors.some((entry) => entry.includes('api offline')));
});

test('runCrawler uses default helpers when optional dependencies are omitted and allows overriding sleep', async () => {
  const saved: PlaceUpsertInput[] = [];
  let searchRequests = 0;

  const fetchStub: FetchLike = async (_input, init) => {
    if (typeof init?.body === 'string') {
      searchRequests += 1;
      const body = JSON.parse(init.body) as SearchTextRequest;
      assert.strictEqual(body.strictTypeFiltering, true);
    }

    return makeJsonResponse({ places: [] });
  };

  await runCrawler({
    argv: ['--center', '0,0', '--tile-m', '100', '--square-m', '200', '--types', 'museum'],
    env: { GOOGLE_MAPS_API_KEY: 'demo' },
    deps: {
      fetch: fetchStub,
      upsertPlace: (place) => saved.push(place),
      sleep: async () => {},
    },
  });

  assert.strictEqual(saved.length, 0);
  assert.ok(searchRequests > 0);
});

const originalArgv = process.argv.slice();
const originalExit = process.exit;
const originalConsoleError = console.error;

test('createDefaultRunnerFactory produces a runner function', async () => {
  const factory = createDefaultRunnerFactory();
  assert.strictEqual(typeof factory, 'function');
  await assert.rejects(factory(), /Missing Google Maps API key/);
});

afterEach(() => {
  process.argv = originalArgv.slice();
  process.exit = originalExit;
  console.error = originalConsoleError;
  if (originalApiKey === undefined) {
    delete process.env.GOOGLE_MAPS_API_KEY;
  } else {
    process.env.GOOGLE_MAPS_API_KEY = originalApiKey;
  }
  process.env.DOTENV_CONFIG_PATH = emptyEnvPath;
});

after(() => {
  if (originalDotenvPath === undefined) {
    delete process.env.DOTENV_CONFIG_PATH;
  } else {
    process.env.DOTENV_CONFIG_PATH = originalDotenvPath;
  }
});

test('runCrawlerCli surfaces configuration errors without crashing tests', async () => {
  const errors: string[] = [];
  console.error = (...args: unknown[]) => {
    errors.push(args.join(' '));
  };

  const exitCodes: number[] = [];
  process.exit = (((code?: number) => {
    exitCodes.push(code ?? 0);
    return undefined as never;
  }) as unknown) as typeof process.exit;

  const configError = new CrawlerConfigError('config problem');

  const factory: RunnerFactory = async () => {
    throw configError;
  };

  await runCrawlerCli(factory);

  assert.deepStrictEqual(exitCodes, [1]);
  assert.ok(errors.some((entry) => entry.includes('config problem')));
});

test('runCrawlerCli resolves successfully without forcing process exit', async () => {
  const errors: string[] = [];
  console.error = (...args: unknown[]) => {
    errors.push(args.join(' '));
  };

  const exitCodes: number[] = [];
  process.exit = (((code?: number) => {
    exitCodes.push(code ?? 0);
    return undefined as never;
  }) as unknown) as typeof process.exit;

  let executed = false;
  const factory: RunnerFactory = async () => {
    executed = true;
  };

  await runCrawlerCli(factory);

  assert.strictEqual(executed, true);
  assert.deepStrictEqual(exitCodes, []);
  assert.deepStrictEqual(errors, []);
});

test('runCrawlerCli reports unexpected failures and exits with code 1', async () => {
  const errors: string[] = [];
  console.error = (...args: unknown[]) => {
    errors.push(args.map(String).join(' '));
  };

  const exitCodes: number[] = [];
  process.exit = (((code?: number) => {
    exitCodes.push(code ?? 0);
    return undefined as never;
  }) as unknown) as typeof process.exit;

  const factory: RunnerFactory = async () => {
    throw new Error('boom');
  };

  await runCrawlerCli(factory);

  assert.deepStrictEqual(exitCodes, [1]);
  assert.ok(errors.some((entry) => entry.includes('Crawl failed:')));
  assert.ok(errors.some((entry) => entry.includes('Error: boom')));
});

test('CLI runner executes the default factory when invoked as a script', async () => {
  const cliPath = fileURLToPath(new URL('../scripts/crawl.js', import.meta.url));
  const errors: string[] = [];
  console.error = (...args: unknown[]) => {
    errors.push(args.join(' '));
  };

  const exitCodes: number[] = [];
  process.exit = (((code?: number) => {
    exitCodes.push(code ?? 0);
    return undefined as never;
  }) as unknown) as typeof process.exit;

  delete process.env.GOOGLE_MAPS_API_KEY;
  process.argv = [process.argv[0]!, cliPath];
  const moduleUrl = new URL('../scripts/crawl.js?cli-default', import.meta.url);

  await import(moduleUrl.href);

  assert.deepStrictEqual(exitCodes, [1]);
  assert.ok(errors.some((entry) => entry.includes('Missing Google Maps API key')));
});
