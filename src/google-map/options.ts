import { defaultRequestOptions, type RequestOptions } from '../request.js';

export interface GoogleMapOptions extends RequestOptions {
  apiKey: string;
}

/** NestJS で GoogleMapOptions を受け渡すための目印 */
export const GOOGLE_MAP_OPTIONS = Symbol('GOOGLE_MAP_OPTIONS');

export function googleMapOptionsFromEnv(): GoogleMapOptions {
  const apiKey = process.env['GOOGLE_MAPS_API_KEY'];
  if (!apiKey) throw new Error('GOOGLE_MAPS_API_KEY が設定されていません');
  return { apiKey, ...defaultRequestOptions() };
}
