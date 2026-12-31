import { NotFoundError, ValidationError } from '../errors';
import type { RequestOptions } from '../http/client';
import { lookup } from '../common';
import type { CatalogOptions } from '../common';
import type { App } from '../types';
import { withCountryRequestOptions } from '../utils/request-options';

export interface DeveloperOptions extends CatalogOptions {
  devId: string | number;
  country?: string;
  lang?: string;
  requestOptions?: RequestOptions;
  throttle?: number;
}

export async function developer(opts: DeveloperOptions): Promise<App[]> {
  if (!opts?.devId) throw new ValidationError('devId is required');
  const requestOptions = withCountryRequestOptions({ ...opts.requestOptions, throttle: opts.throttle }, opts.country);
  const res = await lookup(
    [opts.devId],
    'id',
    opts.country,
    opts.lang,
    requestOptions,
    opts,
  );
  if (res.length === 0) throw new NotFoundError('Developer not found (404)');
  return res;
}
