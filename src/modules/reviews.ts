import { NotFoundError, ValidationError } from '../errors';
import { defaultClient } from '../http/client';
import type { RequestOptions } from '../http/client';
import type { Review } from '../types';
import { ensureArray, lookup, requestApp, storeId } from '../common';
import type { AppleJson } from '../common';
import { sort as SORT } from '../constants';
import { withCountryRequestOptions } from '../utils/request-options';

export interface ReviewsOptions {
  id?: string | number;
  appId?: string; // bundle id, resolved to the numeric id via lookup
  sort?: typeof SORT[keyof typeof SORT];
  page?: number;
  country?: string;
  requestOptions?: RequestOptions;
}

const PAGE_SIZE = 50;

/**
 * The same page of reviews from the endpoint behind iTunes' own review list: same reviews, order and
 * votes as the RSS feed, but no app version.
 */
async function reviewsRow(
  id: string | number,
  page: number,
  sort: string,
  country: string,
  requestOptions?: RequestOptions,
): Promise<Review[]> {
  const start = (page - 1) * PAGE_SIZE;
  const url =
    `https://itunes.apple.com/WebObjects/MZStore.woa/wa/userReviewsRow?id=${id}&displayable-kind=11` +
    `&startIndex=${start}&endIndex=${start + PAGE_SIZE}&sort=${sort === SORT.HELPFUL ? 1 : 4}`;
  const body = await requestApp(url, { 'X-Apple-Store-Front': `${storeId(country)},29` }, requestOptions);
  return (JSON.parse(body).userReviewList ?? []).map((review: AppleJson) => ({
    id: String(review.userReviewId),
    userName: review.name,
    userUrl: review.viewUsersUserReviewsUrl?.replace('?userProfileId=', '/id'), // the form RSS uses
    score: review.rating,
    title: review.title,
    text: review.body,
    url: `https://itunes.apple.com/${country}/review?id=${id}&type=Purple%20Software`, // same as RSS: one link per app
    updated: review.date,
    voteSum: review.voteSum,
    voteCount: review.voteCount,
  }));
}

export async function reviews(opts: ReviewsOptions): Promise<Review[]> {
  if (!opts?.id && !opts?.appId) {
    throw new ValidationError('Either id or appId is required');
  }
  if (opts.sort && !Object.values(SORT).includes(opts.sort)) {
    throw new ValidationError('Invalid sort ' + opts.sort);
  }
  if (opts.page && opts.page < 1) {
    throw new ValidationError('Page cannot be lower than 1');
  }
  if (opts.page && opts.page > 10) {
    throw new ValidationError('Page cannot be greater than 10');
  }

  const page = opts.page || 1;
  const sort = opts.sort || SORT.RECENT;
  const country = opts.country || 'us';
  const requestOptions = withCountryRequestOptions(opts.requestOptions, country);
  let id = opts.id;
  if (!id) {
    const [found] = await lookup([opts.appId!], 'bundleId', country, undefined, requestOptions);
    if (!found) {
      throw new NotFoundError('App not found (404)');
    }
    id = found.id;
  }
  const url = `https://itunes.apple.com/${country}/rss/customerreviews/page=${page}/id=${id}/sortby=${sort}/json`;
  const json = await defaultClient.request(url, {}, requestOptions);
  const parsed = JSON.parse(json);
  const list = ensureArray(parsed?.feed?.entry);
  // Apple's feed often answers 200 with no entries for apps that have reviews (seen since Nov 2026), and
  // its CDN caches that answer, so an empty feed proves nothing and retrying the same URL doesn't help.
  if (!list.length) {
    return reviewsRow(id, page, sort, country, requestOptions).catch((err) => {
      if (err instanceof NotFoundError) return []; // no such app in this storefront, as before
      throw err;
    });
  }
  return list.map((review: AppleJson) => ({
    id: review.id?.label,
    userName: review.author?.name?.label,
    userUrl: review.author?.uri?.label,
    version: review['im:version']?.label,
    score: parseInt(review['im:rating']?.label, 10),
    title: review.title?.label,
    text: review.content?.label,
    url: review.link?.attributes?.href,
    updated: review.updated?.label,
    voteSum: parseInt(review['im:voteSum']?.label, 10),
    voteCount: parseInt(review['im:voteCount']?.label, 10),
  }));
}
