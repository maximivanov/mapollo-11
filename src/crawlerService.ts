import { readFile as defaultReadFile } from 'node:fs/promises';
import path from 'node:path';

import { upsertPlace } from './placesRepository.js';
import type { PlaceUpsertInput } from './placesRepository.js';

export type RawArgValue = string | boolean | string[];
export type RawArgs = Record<string, RawArgValue>;

export interface LatLng {
  latitude: number;
  longitude: number;
}

export interface Viewport {
  low?: LatLng;
  high?: LatLng;
}

export interface DisplayName {
  text?: string;
}

export interface LocationRestriction {
  rectangle: {
    low: LatLng;
    high: LatLng;
  };
}

export interface RectangleBounds {
  low: LatLng;
  high: LatLng;
}

export interface Tile {
  id: string;
  bounds: RectangleBounds;
  depth: number;
}

export interface PlaceResult {
  id?: string;
  displayName?: DisplayName;
  rating?: number;
  userRatingCount?: number;
  googleMapsUri?: string;
  location?: LatLng;
  viewport?: Viewport;
}

export interface SearchTextRequest {
  textQuery: string;
  pageSize?: number;
  pageToken?: string;
  minRating?: number;
  languageCode?: string;
  regionCode?: string;
  includedType?: string;
  strictTypeFiltering?: boolean;
  rankPreference?: 'RELEVANCE' | 'DISTANCE';
  locationRestriction?: LocationRestriction;
}

export interface SearchTextResponse {
  places?: PlaceResult[];
  nextPageToken?: string;
}

export class CrawlerConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CrawlerConfigError';
  }
}

export const isCrawlerConfigError = (error: unknown): error is CrawlerConfigError =>
  error instanceof CrawlerConfigError;

export function parseArgs(argv: readonly string[]): RawArgs {
  const args: RawArgs = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (!arg.startsWith('--')) {
      continue;
    }

    const key = arg.slice(2);
    const next = argv[i + 1];
    let value: RawArgValue;
    if (!next || next.startsWith('--')) {
      value = true;
    } else {
      value = next;
      i += 1;
    }

    const existing = args[key];
    if (existing === undefined) {
      args[key] = value;
      continue;
    }

    const normalized = typeof value === 'string' ? value : String(value);

    if (Array.isArray(existing)) {
      existing.push(normalized);
      args[key] = existing;
      continue;
    }

    if (typeof existing === 'string') {
      args[key] = [existing, normalized];
      continue;
    }

    if (typeof existing === 'boolean') {
      args[key] = [normalized];
    }
  }
  return args;
}

export const getStringArg = (value: RawArgValue | undefined): string | undefined =>
  typeof value === 'string' ? value : Array.isArray(value) ? value[value.length - 1] : undefined;

export const getStringArrayArg = (
  value: RawArgValue | undefined,
): string[] | undefined => {
  if (value === undefined) {
    return undefined;
  }

  if (Array.isArray(value)) {
    return value.filter((entry): entry is string => typeof entry === 'string');
  }

  if (typeof value === 'string') {
    return [value];
  }

  return [];
};

export const toHalfStep = (value: number): number => Math.floor(value * 2) / 2;

export type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

export interface Logger {
  log: (...args: unknown[]) => void;
  warn: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
}

export type CallPlacesApi = (
  request: SearchTextRequest,
  fieldMask: string,
) => Promise<SearchTextResponse>;

export type UpsertPlaceFn = (place: PlaceUpsertInput) => void;

export type ReadFileFn = (path: string, encoding: 'utf8') => Promise<string>;

export interface TypeConfig {
  includedType: string;
  textQuery: string;
}

export interface CrawlDeps {
  fetch: FetchLike;
  upsertPlace: UpsertPlaceFn;
  console?: Logger;
  sleep?: (ms: number) => Promise<void>;
  readFile?: ReadFileFn;
}

export interface RunCrawlerParams {
  argv: readonly string[];
  env: NodeJS.ProcessEnv;
  deps: CrawlDeps;
}

const SEARCH_TEXT_ENDPOINT = 'https://places.googleapis.com/v1/places:searchText';
const GEOCODE_ENDPOINT = 'https://maps.googleapis.com/maps/api/geocode/json';
const METERS_PER_DEGREE_LAT = 111_320;
const EARTH_RADIUS_METERS = 6_378_137;
const MAX_PAGES_PER_TILE = 3;
const EPSILON = 1e-12;
const DEFAULT_TILE_METERS = 1_000;
const DEFAULT_SQUARE_METERS = 20_000;
const DEFAULT_MIN_RATING = 4.7;
const DEFAULT_MIN_REVIEWS = 500;
const DEFAULT_SLEEP_MS = 300;
const DEFAULT_TYPES_FILE_PATH = path.resolve('types.json');

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const toRadians = (degrees: number): number => (degrees * Math.PI) / 180;
const toDegrees = (radians: number): number => (radians * 180) / Math.PI;

export function parseLatLng(value: string): LatLng {
  const [rawLat, rawLon] = value.split(',');
  const latitude = Number.parseFloat((rawLat || '').trim());
  const longitude = Number.parseFloat((rawLon || '').trim());
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
    throw new CrawlerConfigError(`Invalid lat,lng pair: "${value}".`);
  }
  return { latitude, longitude };
}

export function buildSquareAroundCenter(center: LatLng, squareMeters: number): RectangleBounds {
  if (!(squareMeters > 0)) {
    throw new CrawlerConfigError('Square size must be greater than 0.');
  }
  const half = squareMeters / 2;
  const latRadius = toDegrees(half / EARTH_RADIUS_METERS);
  const latMin = center.latitude - latRadius;
  const latMax = center.latitude + latRadius;
  const latRad = toRadians(center.latitude);
  const lonRadius = toDegrees(half / (EARTH_RADIUS_METERS * Math.max(Math.cos(latRad), EPSILON)));
  const lonMin = center.longitude - lonRadius;
  const lonMax = center.longitude + lonRadius;
  return {
    low: { latitude: latMin, longitude: lonMin },
    high: { latitude: latMax, longitude: lonMax },
  };
}

export function createTiles(bounds: RectangleBounds, tileMeters: number): Tile[] {
  if (!(tileMeters > 0)) {
    throw new CrawlerConfigError('Tile size must be greater than 0.');
  }

  const tiles: Tile[] = [];
  const deltaLat = tileMeters / METERS_PER_DEGREE_LAT;

  let row = 0;
  let lat = bounds.low.latitude;
  while (lat < bounds.high.latitude - EPSILON) {
    const nextLat = Math.min(bounds.high.latitude, lat + deltaLat);
    const rowCenter = (lat + nextLat) / 2;
    const cosLat = Math.max(Math.cos(toRadians(rowCenter)), EPSILON);
    const deltaLon = tileMeters / (METERS_PER_DEGREE_LAT * cosLat);

    let col = 0;
    let lon = bounds.low.longitude;
    while (lon < bounds.high.longitude - EPSILON) {
      const nextLon = Math.min(bounds.high.longitude, lon + deltaLon);
      tiles.push({
        id: `${row}:${col}`,
        bounds: {
          low: { latitude: lat, longitude: lon },
          high: { latitude: nextLat, longitude: nextLon },
        },
        depth: 0,
      });
      lon = nextLon;
      col += 1;
    }

    lat = nextLat;
    row += 1;
  }

  if (tiles.length === 0) {
    tiles.push({
      id: '0:0',
      bounds: {
        low: { ...bounds.low },
        high: { ...bounds.high },
      },
      depth: 0,
    });
  }

  return tiles;
}

export function subdivideTile(tile: Tile): Tile[] {
  const { bounds } = tile;
  const midLat = (bounds.low.latitude + bounds.high.latitude) / 2;
  const midLon = (bounds.low.longitude + bounds.high.longitude) / 2;

  if (
    Math.abs(bounds.high.latitude - bounds.low.latitude) < EPSILON ||
    Math.abs(bounds.high.longitude - bounds.low.longitude) < EPSILON
  ) {
    return [];
  }

  const nextDepth = tile.depth + 1;
  return [
    {
      id: `${tile.id}.0`,
      depth: nextDepth,
      bounds: {
        low: { latitude: bounds.low.latitude, longitude: bounds.low.longitude },
        high: { latitude: midLat, longitude: midLon },
      },
    },
    {
      id: `${tile.id}.1`,
      depth: nextDepth,
      bounds: {
        low: { latitude: bounds.low.latitude, longitude: midLon },
        high: { latitude: midLat, longitude: bounds.high.longitude },
      },
    },
    {
      id: `${tile.id}.2`,
      depth: nextDepth,
      bounds: {
        low: { latitude: midLat, longitude: bounds.low.longitude },
        high: { latitude: bounds.high.latitude, longitude: midLon },
      },
    },
    {
      id: `${tile.id}.3`,
      depth: nextDepth,
      bounds: {
        low: { latitude: midLat, longitude: midLon },
        high: { latitude: bounds.high.latitude, longitude: bounds.high.longitude },
      },
    },
  ];
}

const normalizeTypeEntry = (entry: unknown): TypeConfig | undefined => {
  if (typeof entry === 'string' && entry.trim()) {
    const includedType = entry.trim();
    return {
      includedType,
      textQuery: includedType.replace(/_/g, ' '),
    };
  }

  if (typeof entry === 'object' && entry && 'includedType' in entry) {
    const cast = entry as { includedType?: unknown; textQuery?: unknown; query?: unknown };
    if (typeof cast.includedType === 'string' && cast.includedType.trim()) {
      const queryValue =
        typeof cast.textQuery === 'string' && cast.textQuery.trim()
          ? cast.textQuery.trim()
          : typeof cast.query === 'string' && cast.query.trim()
            ? cast.query.trim()
            : cast.includedType.replace(/_/g, ' ');
      return {
        includedType: cast.includedType.trim(),
        textQuery: queryValue,
      };
    }
  }

  return undefined;
};

export async function loadTypeConfigs(
  readFile: ReadFileFn,
  filePath: string,
): Promise<TypeConfig[]> {
  const contents = await readFile(filePath, 'utf8');
  let parsed: unknown;
  try {
    parsed = JSON.parse(contents);
  } catch (error) {
    throw new CrawlerConfigError(`Failed to parse types file at ${filePath}: ${error}`);
  }

  if (!Array.isArray(parsed)) {
    throw new CrawlerConfigError('Types file must contain a JSON array.');
  }

  const types: TypeConfig[] = [];
  for (const entry of parsed) {
    const normalized = normalizeTypeEntry(entry);
    if (normalized) {
      types.push(normalized);
    }
  }

  if (types.length === 0) {
    throw new CrawlerConfigError('No valid place types found in types file.');
  }

  return types;
}

interface GeocodeViewport {
  northeast?: { lat?: number; lng?: number };
  southwest?: { lat?: number; lng?: number };
}

interface GeocodeGeometry {
  viewport?: GeocodeViewport;
  location?: { lat?: number; lng?: number };
}

interface GeocodeResult {
  geometry?: GeocodeGeometry;
}

interface GeocodeResponse {
  status: string;
  results: GeocodeResult[];
  error_message?: string;
}

export async function geocodeArea(
  fetchFn: FetchLike,
  apiKey: string,
  area: string,
): Promise<RectangleBounds | undefined> {
  const url = new URL(GEOCODE_ENDPOINT);
  url.searchParams.set('address', area);
  url.searchParams.set('key', apiKey);

  const response = await fetchFn(url.toString());
  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Geocoding API error (${response.status}): ${errorText}`);
  }

  const data = (await response.json()) as GeocodeResponse;
  if (data.status !== 'OK') {
    const message = data.error_message ?? data.status;
    throw new Error(`Geocoding API failed: ${message}`);
  }

  const topResult = data.results[0];
  if (!topResult) {
    return undefined;
  }

  const viewport = topResult.geometry?.viewport;
  const ne = viewport?.northeast;
  const sw = viewport?.southwest;
  if (
    ne?.lat != null &&
    ne.lng != null &&
    sw?.lat != null &&
    sw.lng != null &&
    Number.isFinite(ne.lat) &&
    Number.isFinite(ne.lng) &&
    Number.isFinite(sw.lat) &&
    Number.isFinite(sw.lng)
  ) {
    return {
      low: { latitude: sw.lat, longitude: sw.lng },
      high: { latitude: ne.lat, longitude: ne.lng },
    };
  }

  const point = topResult.geometry?.location;
  if (
    point?.lat != null &&
    point.lng != null &&
    Number.isFinite(point.lat) &&
    Number.isFinite(point.lng)
  ) {
    return {
      low: { latitude: point.lat, longitude: point.lng },
      high: { latitude: point.lat, longitude: point.lng },
    };
  }

  return undefined;
}

export async function callPlacesApi(
  fetchFn: FetchLike,
  apiKey: string,
  request: SearchTextRequest,
  fieldMask: string,
): Promise<SearchTextResponse> {
  const response = await fetchFn(SEARCH_TEXT_ENDPOINT, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': apiKey,
      'X-Goog-FieldMask': fieldMask,
    },
    body: JSON.stringify(request),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Places API error (${response.status}): ${errorText}`);
  }

  return (await response.json()) as SearchTextResponse;
}

export async function runCrawler({ argv, env, deps }: RunCrawlerParams): Promise<void> {
  const args = parseArgs(argv);
  const getArg = (key: string) => getStringArg(args[key]);

  const apiKey = env.GOOGLE_MAPS_API_KEY;
  if (!apiKey) {
    throw new CrawlerConfigError(
      'Missing Google Maps API key. Set the GOOGLE_MAPS_API_KEY environment variable.',
    );
  }

  const minRatingArg = getArg('minRating');
  const minReviewsArg = getArg('minReviews');
  const tileArg = getArg('tile-m');
  const squareArg = getArg('square-m');
  const areaArg = getArg('area');
  const centerArg = getArg('center');
  const typesFileArg = getArg('types-file');
  const typesFilterArg = getArg('types');
  const queryValues = getStringArrayArg(args.query);

  const normalizedQueries = queryValues
    ?.flatMap((value) => value.split(','))
    .map((value) => value.trim())
    .filter((value) => value.length > 0);

  const hasQueryFlag = Object.prototype.hasOwnProperty.call(args, 'query');
  const hasTypesFlag = Object.prototype.hasOwnProperty.call(args, 'types');

  if (hasQueryFlag && (!normalizedQueries || normalizedQueries.length === 0)) {
    throw new CrawlerConfigError('Provide at least one query via --query.');
  }

  if (!normalizedQueries?.length && !hasTypesFlag) {
    throw new CrawlerConfigError('Provide either --query or --types.');
  }

  const minRatingValue = Number.parseFloat(minRatingArg ?? String(DEFAULT_MIN_RATING));
  if (!Number.isFinite(minRatingValue) || minRatingValue < 0 || minRatingValue > 5) {
    throw new CrawlerConfigError('Min rating (--minRating) must be between 0 and 5.');
  }
  const minRating = minRatingValue;
  const minReviewsValue = Number.parseInt(minReviewsArg ?? String(DEFAULT_MIN_REVIEWS), 10);
  if (!Number.isFinite(minReviewsValue) || minReviewsValue < 0) {
    throw new CrawlerConfigError('Min reviews (--minReviews) must be a non-negative integer.');
  }
  const minReviews = minReviewsValue;
  const tileMetersValue = Number.parseFloat(tileArg ?? String(DEFAULT_TILE_METERS));
  if (!Number.isFinite(tileMetersValue) || tileMetersValue <= 0) {
    throw new CrawlerConfigError('Tile size (--tile-m) must be a positive number.');
  }
  const squareMetersValue = Number.parseFloat(squareArg ?? String(DEFAULT_SQUARE_METERS));
  if (!Number.isFinite(squareMetersValue) || squareMetersValue <= 0) {
    throw new CrawlerConfigError('Square size (--square-m) must be a positive number.');
  }

  if (!areaArg && !centerArg) {
    throw new CrawlerConfigError('Provide either --area or --center (with --square-m).');
  }

  const { fetch: fetchFn, upsertPlace: upsert, console: providedLogger, sleep: providedSleep, readFile: providedReadFile } =
    deps;
  const logger = providedLogger ?? console;
  const sleepFn = providedSleep ?? defaultSleep;
  const readFileFn: ReadFileFn =
    providedReadFile ?? ((filePath) => defaultReadFile(filePath, { encoding: 'utf8' }) as Promise<string>);

  logger.log('Starting Mapollo 11 crawl');
  logger.log(`Min rating filter: ${minRating}`);
  logger.log(`Min reviews filter: ${minReviews}`);
  logger.log(`Tile size: ${tileMetersValue} meters`);

  let bounds: RectangleBounds | undefined;
  let boundsError: CrawlerConfigError = new CrawlerConfigError('Unable to determine crawl bounds.');
  if (areaArg) {
    logger.log(`Resolving crawl envelope for area: ${areaArg}`);
    const geocoded = await geocodeArea(fetchFn, apiKey, areaArg);
    if (!geocoded) {
      boundsError = new CrawlerConfigError(
        `No geocoding results found for area "${areaArg}".`,
      );
    } else {
      bounds = geocoded;
      if (
        Math.abs(bounds.high.latitude - bounds.low.latitude) < EPSILON ||
        Math.abs(bounds.high.longitude - bounds.low.longitude) < EPSILON
      ) {
        const center = {
          latitude: (bounds.low.latitude + bounds.high.latitude) / 2,
          longitude: (bounds.low.longitude + bounds.high.longitude) / 2,
        };
        logger.log(
          `Geocoder returned a point; expanding to ${squareMetersValue} m square around (${center.latitude.toFixed(4)}, ${center.longitude.toFixed(4)}).`,
        );
        bounds = buildSquareAroundCenter(center, squareMetersValue);
      }
    }
  }

  if (!bounds && centerArg) {
    const center = parseLatLng(centerArg);
    bounds = buildSquareAroundCenter(center, squareMetersValue);
  }

  if (!bounds) {
    throw boundsError;
  }

  const normalizedBounds: RectangleBounds = {
    low: {
      latitude: Math.min(bounds.low.latitude, bounds.high.latitude),
      longitude: Math.min(bounds.low.longitude, bounds.high.longitude),
    },
    high: {
      latitude: Math.max(bounds.low.latitude, bounds.high.latitude),
      longitude: Math.max(bounds.low.longitude, bounds.high.longitude),
    },
  };

  logger.log(
    `Crawl bounds: SW(${normalizedBounds.low.latitude.toFixed(5)}, ${normalizedBounds.low.longitude.toFixed(5)}) → NE(${normalizedBounds.high.latitude.toFixed(5)}, ${normalizedBounds.high.longitude.toFixed(5)})`,
  );

  const tiles = createTiles(normalizedBounds, tileMetersValue);
  logger.log(`Generated ${tiles.length} tiles across the crawl envelope.`);

  let typeConfigs: TypeConfig[] = [];
  if (!normalizedQueries?.length) {
    const typesFilePath = path.resolve(typesFileArg ?? DEFAULT_TYPES_FILE_PATH);
    logger.log(`Loading place types from ${typesFilePath}`);
    typeConfigs = await loadTypeConfigs(readFileFn, typesFilePath);
    logger.log(`Loaded ${typeConfigs.length} place types.`);

    if (typesFilterArg) {
      const requestedTypes = typesFilterArg
        .split(',')
        .map((value) => value.trim())
        .filter((value) => value.length > 0);

      if (requestedTypes.length === 0) {
        throw new CrawlerConfigError('Provide at least one place type via --types.');
      }

      const normalizedRequested = requestedTypes.map((value) => value.toLowerCase());
      const matches = typeConfigs.filter((config) =>
        normalizedRequested.includes(config.includedType.toLowerCase()),
      );

      if (matches.length === 0) {
        throw new CrawlerConfigError(
          `None of the requested types (${requestedTypes.join(', ')}) exist in ${typesFilePath}.`,
        );
      }

      const discoveredSet = new Set(
        matches.map((config) => config.includedType.toLowerCase()),
      );
      const missing = requestedTypes.filter(
        (value) => !discoveredSet.has(value.toLowerCase()),
      );
      if (missing.length > 0) {
        logger.warn(`Ignoring unknown type(s) from --types: ${missing.join(', ')}.`);
      }

      typeConfigs = matches;
      logger.log(`Filtered place types via --types; crawling ${typeConfigs.length} type(s).`);
    }
  }

  const responseFieldMask =
    'places.id,places.displayName,places.rating,places.userRatingCount,places.googleMapsUri,places.location,places.types,nextPageToken';
  const callApi: CallPlacesApi = (request, fieldMask) =>
    callPlacesApi(fetchFn, apiKey, request, fieldMask);

  const serverMinRating = Math.max(0, Math.min(5, toHalfStep(minRating)));
  if (serverMinRating > 0) {
    logger.log(`Server-side min rating: ${serverMinRating.toFixed(1)}`);
  }

  const seenPlaceIds = new Set<string>();
  let totalResults = 0;
  let totalSaved = 0;

  let hasMadeApiCall = false;

  interface CrawlTarget {
    label: string;
    textQuery: string;
    placeType: string;
    includeType?: string;
    strictTypeFiltering?: boolean;
  }

  const crawlTargets: CrawlTarget[] = normalizedQueries?.length
    ? normalizedQueries.map((query) => ({
        label: `query "${query}"`,
        textQuery: query,
        placeType: query,
      }))
    : typeConfigs.map((typeConfig) => ({
        label: `type ${typeConfig.includedType}`,
        textQuery: typeConfig.textQuery,
        placeType: typeConfig.includedType,
        includeType: typeConfig.includedType,
        strictTypeFiltering: true,
      }));

  const shouldSetPortuguese =
    Boolean(normalizedQueries?.length) && typeof areaArg === 'string' && /portugal/i.test(areaArg);

  for (const target of crawlTargets) {
    logger.log(`\n=== Crawling ${target.label} ===`);
    const queue: Tile[] = tiles.map((tile) => ({
      id: tile.id,
      depth: tile.depth,
      bounds: {
        low: { ...tile.bounds.low },
        high: { ...tile.bounds.high },
      },
    }));

    while (queue.length > 0) {
      const tile = queue.shift()!;
      logger.log(
        `\nTile ${tile.id} (depth ${tile.depth}) for ${target.placeType}: SW(${tile.bounds.low.latitude.toFixed(5)}, ${tile.bounds.low.longitude.toFixed(5)}) → NE(${tile.bounds.high.latitude.toFixed(5)}, ${tile.bounds.high.longitude.toFixed(5)})`,
      );

      let pageToken: string | undefined;
      let pageCount = 0;
      let lastPageSize = 0;

      do {
        if (hasMadeApiCall) {
          await sleepFn(DEFAULT_SLEEP_MS);
        }

        const request: SearchTextRequest = {
          textQuery: target.textQuery,
          pageSize: 20,
          rankPreference: 'RELEVANCE',
          locationRestriction: {
            rectangle: {
              low: { ...tile.bounds.low },
              high: { ...tile.bounds.high },
            },
          },
        };

        if (target.includeType) {
          request.includedType = target.includeType;
        }
        if (target.strictTypeFiltering) {
          request.strictTypeFiltering = true;
        }
        if (shouldSetPortuguese) {
          request.languageCode = 'pt-PT';
        }

        if (serverMinRating > 0) {
          request.minRating = serverMinRating;
        }
        if (pageToken) {
          request.pageToken = pageToken;
        }

        try {
          const response = await callApi(request, responseFieldMask);
          hasMadeApiCall = true;
          const places = response.places ?? [];
          pageCount += 1;
          lastPageSize = places.length;
          logger.log(`Processing page ${pageCount} (${places.length} results)`);

          totalResults += places.length;

          for (const place of places) {
            const placeId = place.id;
            const placeName = place.displayName?.text ?? placeId ?? 'Unknown place';

            if (!placeId) {
              logger.log(`- Skipping result without place id (${placeName})`);
              continue;
            }

            if (seenPlaceIds.has(placeId)) {
              logger.log(`- Already processed ${placeName} (${placeId})`);
              continue;
            }

            const rating = place.rating ?? 0;
            const reviewCount = place.userRatingCount ?? 0;

            if (rating < minRating || reviewCount < minReviews) {
              logger.log(`- Skipping ${placeName} (rating ${rating}, reviews ${reviewCount})`);
              seenPlaceIds.add(placeId);
              continue;
            }

            seenPlaceIds.add(placeId);
            totalSaved += 1;
            const url = place.googleMapsUri ?? `https://www.google.com/maps/place/?q=place_id:${placeId}`;
            logger.log(`+ Saving ${placeName} (rating ${rating}, reviews ${reviewCount})`);
            upsert({
              place_id: placeId,
              name: placeName,
              place_type: target.placeType,
              user_ratings_total: reviewCount,
              rating,
              url,
            });
          }

          pageToken = response.nextPageToken ?? undefined;

          if (!pageToken) {
            logger.log('No more pages for this tile/type.');
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          logger.error('Error fetching places:', message);
          break;
        }
      } while (pageToken && pageCount < MAX_PAGES_PER_TILE);

      if (pageToken && pageCount >= MAX_PAGES_PER_TILE) {
        logger.log('Reached pagination cap (3 pages) for this tile/type.');
      }

      if (pageCount === MAX_PAGES_PER_TILE && lastPageSize === 20) {
        const subtiles = subdivideTile(tile);
        if (subtiles.length > 0) {
          logger.log(`Tile ${tile.id} appears dense; subdividing into ${subtiles.length} tiles.`);
          for (const subtile of subtiles) {
            queue.unshift(subtile);
          }
        }
      }
    }
  }

  logger.log(`\nProcessed ${totalResults} results.`);
  logger.log(`Saved ${totalSaved} places that met your criteria.`);
}

export type RunnerFactory = () => Promise<void>;

export const createDefaultRunnerFactory = (): RunnerFactory => () =>
  runCrawler({
    argv: process.argv.slice(2),
    env: process.env,
    deps: {
      fetch: globalThis.fetch.bind(globalThis),
      upsertPlace,
      console,
      sleep: defaultSleep,
    },
  });

export const runCrawlerCli = async (
  factory: RunnerFactory = createDefaultRunnerFactory(),
): Promise<void> => {
  try {
    await factory();
  } catch (error) {
    if (isCrawlerConfigError(error)) {
      console.error(error.message);
    } else {
      console.error('Crawl failed:', error);
    }
    process.exit(1);
  }
};
