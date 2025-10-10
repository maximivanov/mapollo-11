#!/usr/bin/env node
import 'dotenv/config';
import { upsertPlace } from '../src/placesRepository.js';

type RawArgValue = string | boolean;
type RawArgs = Record<string, RawArgValue>;

interface LatLng {
  latitude: number;
  longitude: number;
}

interface Viewport {
  low?: LatLng;
  high?: LatLng;
}

interface DisplayName {
  text?: string;
}

interface LocationRestriction {
  rectangle: {
    low: LatLng;
    high: LatLng;
  };
}

interface PlaceResult {
  id?: string;
  displayName?: DisplayName;
  rating?: number;
  userRatingCount?: number;
  location?: LatLng;
  viewport?: Viewport;
}

interface SearchTextRequest {
  textQuery: string;
  pageSize?: number;
  pageToken?: string;
  minRating?: number;
  languageCode?: string;
  regionCode?: string;
  includedType?: string;
  locationRestriction?: LocationRestriction;
}

interface SearchTextResponse {
  places?: PlaceResult[];
  nextPageToken?: string;
}

function parseArgs(argv: readonly string[]): RawArgs {
  const args: RawArgs = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) {
      continue;
    }

    const key = arg.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith('--')) {
      args[key] = true;
    } else {
      args[key] = next;
      i += 1;
    }
  }
  return args;
}

const getStringArg = (value: RawArgValue | undefined): string | undefined =>
  typeof value === 'string' ? value : undefined;

const args = parseArgs(process.argv.slice(2));

const apiKeyFromArgs = getStringArg(args.apiKey) ?? process.env.GOOGLE_MAPS_API_KEY;
let query = getStringArg(args.query);
const location = getStringArg(args.location) ?? getStringArg(args.city);
if (!query && location) {
  query = `best places in ${location}`;
}

const parsedMinRating = Number.parseFloat(getStringArg(args.minRating) ?? '0');
const minRating = Number.isFinite(parsedMinRating) ? parsedMinRating : 0;
const parsedMinReviews = Number.parseInt(getStringArg(args.minReviews) ?? '0', 10);
const minReviews = Number.isFinite(parsedMinReviews) ? parsedMinReviews : 0;
const type = getStringArg(args.type);
const language = getStringArg(args.language);
const region = getStringArg(args.region);
const maxPagesArg = getStringArg(args.maxPages);
const parsedMaxPages = maxPagesArg ? Number.parseInt(maxPagesArg, 10) : undefined;
const maxPages = parsedMaxPages && Number.isFinite(parsedMaxPages) ? parsedMaxPages : undefined;

if (!apiKeyFromArgs) {
  console.error('Missing Google Maps API key. Provide via --apiKey or GOOGLE_MAPS_API_KEY env var.');
  process.exit(1);
}
const apiKey = apiKeyFromArgs;

if (!query) {
  console.error('Missing query. Provide using --query "best places in Lisbon" or --location "Lisbon".');
  process.exit(1);
}
const searchQuery = query!;

console.log('Starting Mapollo 11 crawl');
console.log(`Query: ${searchQuery}`);
console.log(`Min rating: ${minRating}`);
console.log(`Min reviews: ${minReviews}`);
if (type) console.log(`Type filter: ${type}`);
if (region) console.log(`Region bias: ${region}`);
if (language) console.log(`Language: ${language}`);

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const toHalfStep = (value: number): number => Math.floor(value * 2) / 2;

const SEARCH_TEXT_ENDPOINT = 'https://places.googleapis.com/v1/places:searchText';

async function callPlacesApi(
  request: SearchTextRequest,
  fieldMask: string,
): Promise<SearchTextResponse> {
  const response = await fetch(`${SEARCH_TEXT_ENDPOINT}?key=${encodeURIComponent(apiKey)}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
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

async function resolveLocationRestriction(
  locationName: string,
): Promise<LocationRestriction | undefined> {
  console.log(`Resolving bounds for location: ${locationName}`);
  try {
    const response = await callPlacesApi(
      {
        textQuery: locationName,
        pageSize: 1,
      },
      'places.displayName,places.location,places.viewport',
    );

    const place = response.places?.[0];
    if (!place) {
      console.warn(`No places found for location "${locationName}".`);
      return undefined;
    }

    const viewport = place.viewport as Viewport | undefined;
    const low = viewport?.low;
    const high = viewport?.high;
    if (
      low?.latitude != null &&
      low.longitude != null &&
      high?.latitude != null &&
      high.longitude != null
    ) {
      const displayName = place.displayName?.text ?? locationName;
      console.log(
        `Using viewport for ${displayName}: low=(${low.latitude.toFixed(4)}, ${low.longitude.toFixed(4)}), high=(${high.latitude.toFixed(4)}, ${high.longitude.toFixed(4)})`,
      );
      return {
        rectangle: {
          low: { latitude: low.latitude, longitude: low.longitude },
          high: { latitude: high.latitude, longitude: high.longitude },
        },
      };
    }

    const point = place.location;
    if (point?.latitude != null && point.longitude != null) {
      const displayName = place.displayName?.text ?? locationName;
      console.log(
        `Using point location for ${displayName}: (${point.latitude.toFixed(4)}, ${point.longitude.toFixed(4)})`,
      );
      return {
        rectangle: {
          low: { latitude: point.latitude, longitude: point.longitude },
          high: { latitude: point.latitude, longitude: point.longitude },
        },
      };
    }

    console.warn(`No viewport or location found for "${locationName}".`);
    return undefined;
  } catch (error) {
    console.error(`Failed to resolve location "${locationName}":`, error);
    return undefined;
  }
}

async function crawl(): Promise<void> {
  const serverMinRating = Math.max(0, Math.min(5, toHalfStep(minRating)));
  if (serverMinRating > 0) {
    console.log(`Server-side min rating: ${serverMinRating.toFixed(1)}`);
  }

  const responseFieldMask =
    'places.id,places.displayName,places.rating,places.userRatingCount,nextPageToken';

  const locationRestriction = location ? await resolveLocationRestriction(location) : undefined;
  if (location && !locationRestriction) {
    console.warn('Continuing without a location restriction.');
  }

  const baseRequest: SearchTextRequest = {
    textQuery: searchQuery,
    pageSize: 20,
  };

  if (serverMinRating > 0) {
    baseRequest.minRating = serverMinRating;
  }
  if (language) {
    baseRequest.languageCode = language;
  }
  if (region) {
    baseRequest.regionCode = region;
  }
  if (type) {
    baseRequest.includedType = type;
  }
  if (locationRestriction) {
    baseRequest.locationRestriction = locationRestriction;
  }

  let page = 0;
  let nextPageToken: string | undefined;
  let totalProcessed = 0;
  let totalSaved = 0;

  do {
    if (nextPageToken) {
      await sleep(1500);
    }

    const request: SearchTextRequest = { ...baseRequest };
    if (nextPageToken) {
      request.pageToken = nextPageToken;
    }

    try {
      const response = await callPlacesApi(request, responseFieldMask);

      const places = response.places ?? [];
      page += 1;
      console.log(`\nProcessing page ${page} (${places.length} results)`);

      for (const place of places) {
        totalProcessed += 1;
        const placeId = place.id;
        const placeName = place.displayName?.text;
        if (!placeId || !placeName) {
          console.log('- Skipping place without id or name');
          continue;
        }

        const placeRating = place.rating ?? 0;
        const totalReviews = place.userRatingCount ?? 0;
        if (placeRating < minRating || totalReviews < minReviews) {
          console.log(`- Skipping ${placeName} (rating ${placeRating}, reviews ${totalReviews})`);
          continue;
        }

        totalSaved += 1;
        console.log(`+ Saving ${placeName} (rating ${placeRating}, reviews ${totalReviews})`);
        upsertPlace({
          place_id: placeId,
          name: placeName,
          user_ratings_total: totalReviews,
          rating: placeRating,
          url: `https://www.google.com/maps/place/?q=place_id:${placeId}`,
        });
      }

      nextPageToken = response.nextPageToken ?? undefined;

      if (maxPages && page >= maxPages) {
        console.log('Reached max pages limit. Stopping crawl.');
        break;
      }

      if (!nextPageToken) {
        console.log('No more results. Crawl finished.');
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error('Error fetching places:', message);
      break;
    }
  } while (nextPageToken);

  console.log(`\nProcessed ${totalProcessed} places.`);
  console.log(`Saved ${totalSaved} places that met your criteria.`);
}

crawl().catch((error) => {
  console.error('Crawl failed:', error);
  process.exit(1);
});
