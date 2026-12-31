import type { RequestOptions } from '../http/client';
import { catalogAppAttributes, largestScreenshots } from '../common';
import type { App } from '../types';

// Lookup sometimes returns no screenshots; the catalog API lists them grouped by device type.
export async function getScreenshotsWithFallback(
  appData: App,
  appId: string | number,
  country = 'us',
  requestOptions?: RequestOptions,
): Promise<App> {
  try {
    const attributes = await catalogAppAttributes(
      appId,
      country,
      'extend=screenshotsByType&additionalPlatforms=appletv,ipad,iphone,mac',
      requestOptions,
    );
    const found = largestScreenshots(attributes.platformAttributes);
    return {
      ...appData,
      screenshots: appData.screenshots?.length ? appData.screenshots : found.screenshots ?? [],
      ipadScreenshots: appData.ipadScreenshots?.length ? appData.ipadScreenshots : found.ipadScreenshots ?? [],
      appletvScreenshots: appData.appletvScreenshots?.length ? appData.appletvScreenshots : found.appletvScreenshots ?? [],
    };
  } catch {
    return appData; // screenshots are best effort; never fail app() over them
  }
}
