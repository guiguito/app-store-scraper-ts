import { defaultClient } from './http/client';
import type { RequestOptions } from './http/client';
import { markets } from './constants';
import { HttpError, NotFoundError } from './errors';
import type { App } from './types';
import { withCountryRequestOptions } from './utils/request-options';

const LOOKUP_URL = 'https://itunes.apple.com/lookup';

/**
 * A parsed Apple response. Apple documents none of these payloads and changes them without notice,
 * so parsers read them defensively (optional chaining, fallbacks) instead of trusting a declared shape.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AppleJson = any;

// Apple's RSS JSON feeds return a bare object instead of an array when there is a single entry.
export function ensureArray<T>(value: T | T[] | undefined): T[] {
  if (!value) return [];
  return Array.isArray(value) ? value : [value];
}

function filterScreenshots(urls?: string[]): string[] {
  if (!Array.isArray(urls)) return [];
  return urls.filter((url) => {
    const lowered = url.toLowerCase();
    if (lowered.includes('placeholder')) return false;
    if (/\/features\d*\//i.test(url)) return false;
    return true;
  });
}

export function cleanApp(app: AppleJson): App {
  return {
    id: app.trackId,
    appId: app.bundleId,
    title: app.trackName,
    url: app.trackViewUrl,
    description: app.description,
    icon: app.artworkUrl512 || app.artworkUrl100 || app.artworkUrl60,
    genres: app.genres,
    genreIds: app.genreIds,
    primaryGenre: app.primaryGenreName,
    primaryGenreId: app.primaryGenreId,
    contentRating: app.contentAdvisoryRating,
    languages: app.languageCodesISO2A,
    size: app.fileSizeBytes,
    requiredOsVersion: app.minimumOsVersion,
    released: app.releaseDate,
    updated: app.currentVersionReleaseDate || app.releaseDate,
    releaseNotes: app.releaseNotes,
    version: app.version,
    price: app.price,
    currency: app.currency,
    free: app.price === 0 || app.price === '0' || app.formattedPrice === 'Free',
    developerId: app.artistId,
    developer: app.artistName,
    developerUrl: app.artistViewUrl,
    developerWebsite: app.sellerUrl,
    score: app.averageUserRating,
    reviews: app.userRatingCount,
    currentVersionScore: app.averageUserRatingForCurrentVersion,
    currentVersionReviews: app.userRatingCountForCurrentVersion,
    screenshots: filterScreenshots(app.screenshotUrls),
    ipadScreenshots: filterScreenshots(app.ipadScreenshotUrls),
    appletvScreenshots: filterScreenshots(app.appletvScreenshotUrls),
    supportedDevices: app.supportedDevices,
  } as App;
}

export async function lookup(
  ids: Array<string | number>,
  idField: 'id' | 'bundleId' = 'id',
  country = 'us',
  lang?: string,
  requestOptions?: RequestOptions,
  catalog: CatalogOptions = {},
): Promise<App[]> {
  const langParam = lang ? `&lang=${encodeURIComponent(lang)}` : '';
  const joinedIds = ids.join(',');
  const url = `${LOOKUP_URL}?${idField}=${joinedIds}&country=${country}&entity=software${langParam}`;
  const body = await defaultClient.request(
    url,
    {},
    withCountryRequestOptions(requestOptions, country),
  );
  const parsed = JSON.parse(body);
  const softwareOnly = (parsed.results || []).filter(
    (app: AppleJson) => typeof app.wrapperType === 'undefined' || app.wrapperType === 'software',
  );
  const apps: App[] = softwareOnly.map(cleanApp);
  if (catalog.subtitle || catalog.largestScreenshots) await addCatalogFields(apps, country, catalog, requestOptions);
  return apps;
}

// For endpoints addressed by app id, where Apple answers 404 when the id is unknown.
export async function requestApp(
  url: string,
  headers: Record<string, string>,
  requestOptions?: RequestOptions,
): Promise<string> {
  try {
    return await defaultClient.request(url, headers, requestOptions);
  } catch (err) {
    if (err instanceof HttpError && err.statusCode === 404) throw new NotFoundError('App not found (404)');
    throw err;
  }
}

// Same JSON as amp-api.apps.apple.com, served by apps.apple.com's own proxy without a bearer token.
const CATALOG_URL = 'https://apps.apple.com/api/apps/v1/catalog';

// The catalog resource for one app: `attributes` plus `relationships` (e.g. top-in-apps).
export async function catalogApp(
  id: string | number,
  country: string | undefined,
  query: string,
  requestOptions?: RequestOptions,
): Promise<AppleJson> {
  const store = (country || 'us').toLowerCase();
  const url = `${CATALOG_URL}/${store}/apps/${encodeURIComponent(String(id))}?platform=web&${query}`;
  const body = await requestApp(url, {}, withCountryRequestOptions(requestOptions, store));
  const app = body ? JSON.parse(body)?.data?.[0] : undefined;
  if (!app?.attributes) throw new NotFoundError('App not found (404)');
  return app;
}

export async function catalogAppAttributes(
  id: string | number,
  country: string | undefined,
  query: string,
  requestOptions?: RequestOptions,
): Promise<AppleJson> {
  return (await catalogApp(id, country, query, requestOptions)).attributes;
}

// Apple rejects 100 ids with "Too Many Ids" although its error message says the limit is 100.
const CATALOG_MAX_IDS = 99;

/** Opt-in `App` data that Apple's lookup API lacks or has outdated, read from its catalog API. */
export interface CatalogOptions {
  /**
   * Also fetch each app's App Store subtitle into `subtitle`: one extra request per 99 apps, skipped if it fails.
   * On `list()`, only with `fullDetail: true`. Default false.
   */
  subtitle?: boolean;
  /**
   * Replace the screenshots with each device's largest set. Lookup returns the 5.5-inch iPhone set when an app has
   * one, which developers often stop updating. One extra request per 99 apps, shared with `subtitle`; throws if it
   * fails. On `list()`, only with `fullDetail: true`. Default false.
   */
  largestScreenshots?: boolean;
}

type Shot = { url: string; width: number; height: number };

// Catalog screenshot types are keyed by device model (iphone_6_5, ipadPro_2018, appleTV, ...).
const SCREENSHOT_PREFIX = { screenshots: 'iphone', ipadScreenshots: 'ipad', appletvScreenshots: 'appletv' } as const;

/** Each device's highest-resolution screenshots (e.g. iphone_d74 over iphone_6_5); devices without any are left out. */
export function largestScreenshots(platformAttributes: AppleJson): Partial<Record<keyof typeof SCREENSHOT_PREFIX, string[]>> {
  const types = Object.values<AppleJson>(platformAttributes ?? {}).flatMap(
    (p) => Object.entries<Shot[]>(p?.screenshotsByType ?? {}),
  );
  const area = ([, shots]: [string, Shot[]]) => shots[0].width * shots[0].height;
  const result: ReturnType<typeof largestScreenshots> = {};
  for (const [field, prefix] of Object.entries(SCREENSHOT_PREFIX) as Array<[keyof typeof SCREENSHOT_PREFIX, string]>) {
    const [best] = types
      .filter(([type, shots]) => type.toLowerCase().startsWith(prefix) && shots?.length)
      .sort((a, b) => area(b) - area(a));
    if (best) result[field] = best[1].map((s) => s.url.replace('{w}x{h}{c}.{f}', `${s.width}x${s.height}bb.jpg`));
  }
  return result;
}

/**
 * Fills in the requested catalog fields on each app, one request per 99 apps. The subtitle is in the
 * storefront's language (`country`).
 */
async function addCatalogFields(
  apps: App[],
  country: string,
  fields: CatalogOptions,
  requestOptions?: RequestOptions,
): Promise<void> {
  const store = country.toLowerCase();
  // additionalPlatforms makes Apple include platformAttributes; `platform=iphone` alone would drop Mac-only apps.
  const query = fields.largestScreenshots
    ? 'additionalPlatforms=appletv,ipad,iphone,mac&extend=screenshotsByType'
    : 'additionalPlatforms=iphone,mac';
  for (let i = 0; i < apps.length; i += CATALOG_MAX_IDS) {
    const chunk = apps.slice(i, i + CATALOG_MAX_IDS);
    const ids = chunk.map((a) => a.id).join(',');
    const url = `${CATALOG_URL}/${store}/apps?ids=${ids}&platform=web&${query}`;
    try {
      const body = await defaultClient.request(url, {}, withCountryRequestOptions(requestOptions, store));
      const byId = new Map<string, AppleJson>(
        (JSON.parse(body)?.data ?? []).map((d: AppleJson) => [String(d.id), d.attributes?.platformAttributes]),
      );
      for (const app of chunk) {
        const platforms = byId.get(String(app.id));
        const text = platforms?.ios?.subtitle ?? platforms?.osx?.subtitle;
        if (fields.subtitle && text) app.subtitle = text;
        if (fields.largestScreenshots) Object.assign(app, largestScreenshots(platforms));
      }
    } catch (err) {
      // A missing subtitle is visible to the caller; lookup's outdated screenshots wouldn't be.
      if (fields.largestScreenshots) throw err;
    }
  }
}

export function storeId(countryCode?: string): string {
  const defaultStore = '143441';
  if (!countryCode) return defaultStore;
  const code = countryCode.toUpperCase() as keyof typeof markets;
  return String(markets[code] ?? defaultStore);
}
