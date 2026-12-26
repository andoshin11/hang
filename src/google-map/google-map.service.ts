import { Inject, Injectable } from '@nestjs/common';

import { deadlineOf } from '../request.js';
import { type Candidate, decideCandidates } from './candidates.js';
import { extractPlaceHints, type PlaceHints } from './extract.js';
import { GOOGLE_MAP_OPTIONS, type GoogleMapOptions } from './options.js';
import { toPlaceId } from './place-id.js';
import { type Place, PlacesClient } from './places-client.js';
import { type FailureReason, GoogleMapFailure } from './request.js';
import { expandShortLink } from './short-link.js';

export type Resolution =
  | { status: 'NEEDS_CONFIRMATION'; candidates: Candidate[]; cidOnly: boolean }
  | { status: 'FAILED'; failureReason: FailureReason };

@Injectable()
export class GoogleMapService {
  private readonly places: PlacesClient;

  constructor(@Inject(GOOGLE_MAP_OPTIONS) private readonly options: GoogleMapOptions) {
    this.places = new PlacesClient(options);
  }

  /** Google Map の URL から店舗の候補を出す。候補が見つからないことは失敗ではない */
  async resolve(url: string): Promise<Resolution> {
    try {
      const deadline = deadlineOf(this.options);
      const hints = extractPlaceHints(await expandShortLink(this.options, deadline, url));
      const candidates = await this.findCandidates(hints, deadline);
      return { status: 'NEEDS_CONFIRMATION', candidates, cidOnly: hints.cidOnly };
    } catch (error) {
      if (!(error instanceof GoogleMapFailure)) throw error;
      return { status: 'FAILED', failureReason: error.reason };
    }
  }

  /** 表示用の店名・住所を取得する。取得できなければ null を返す */
  async getPlace(placeId: string): Promise<Place | null> {
    try {
      return (await this.places.getDisplay(placeId, deadlineOf(this.options))) ?? null;
    } catch (error) {
      if (!(error instanceof GoogleMapFailure)) throw error;
      return null;
    }
  }

  private async findCandidates(hints: PlaceHints, deadline: number): Promise<Candidate[]> {
    const { name, location, featureId, placeId } = hints;
    // 優先する順に並べる
    const urlPlaceIds = [placeId, featureId && toPlaceId(featureId)].filter((id) => id !== undefined);

    const [search, ...lookups] = await Promise.allSettled([
      name === undefined ? Promise.resolve([]) : this.places.search(name, location, deadline),
      ...urlPlaceIds.map((id) => this.places.lookUp(id, deadline)),
    ] as const);

    const urlPlaceId = lookups.map((lookup) => valueOf(lookup)).find((id) => id !== undefined);
    const candidates = decideCandidates(urlPlaceId, valueOf(search) ?? []);
    if (candidates.length > 0) return candidates;

    // 片方が失敗していて候補もなければ、本当に候補がないのかは分からない
    const failure = [search, ...lookups].find((result) => result.status === 'rejected');
    if (failure) throw failure.reason;
    return [];
  }
}

function valueOf<T>(result: PromiseSettledResult<T>): T | undefined {
  return result.status === 'fulfilled' ? result.value : undefined;
}
