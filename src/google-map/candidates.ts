export type CandidateSource = 'URL_ID' | 'SEARCH' | 'BOTH';

export interface Candidate {
  googlePlaceId: string;
  /** 並び順のための仮の値で、確率ではない */
  confidence: number;
  source: CandidateSource;
}

const MAX_CANDIDATES = 3;
const SEARCH_CONFIDENCES = [0.5, 0.3, 0.2];

/** URL から得た place ID と検索結果を照合し、候補を確信度の高い順に返す */
export function decideCandidates(urlPlaceId: string | undefined, searchResults: string[]): Candidate[] {
  const found = [...new Set(searchResults)];
  if (urlPlaceId === undefined) return found.slice(0, MAX_CANDIDATES).map(fromSearch);

  const rank = found.indexOf(urlPlaceId);
  if (rank === 0) return [{ googlePlaceId: urlPlaceId, confidence: 0.95, source: 'BOTH' }];

  const first: Candidate =
    rank > 0
      ? { googlePlaceId: urlPlaceId, confidence: 0.8, source: 'BOTH' }
      : { googlePlaceId: urlPlaceId, confidence: 0.7, source: 'URL_ID' };
  const others = found.filter((id) => id !== urlPlaceId).slice(0, MAX_CANDIDATES - 1);
  return [first, ...others.map((id, index) => fromSearch(id, index + 1))];
}

function fromSearch(googlePlaceId: string, index: number): Candidate {
  return { googlePlaceId, confidence: SEARCH_CONFIDENCES[index]!, source: 'SEARCH' };
}
