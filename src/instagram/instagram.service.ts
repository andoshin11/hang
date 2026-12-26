import { Inject, Injectable } from '@nestjs/common';

import { deadlineOf, request, type RequestOptions, UpstreamFailure } from '../request.js';

const OEMBED_URL = 'https://graph.facebook.com/v27.0/instagram_oembed';

/** 投稿がない、非公開、埋め込みが無効などのときに、`400` の応答に入る `code` */
const NOT_EMBEDDABLE_CODES: unknown[] = [24, 100];

/** NestJS で、Meta との通信に使う RequestOptions を受け渡すための目印 */
export const INSTAGRAM_OPTIONS = Symbol('INSTAGRAM_OPTIONS');

/** `httpStatus` と `metaCode` はログに出すための値で、応答から読み取れたときだけ入る */
export type Embed =
  | { html: string; reason: null }
  | {
      html: null;
      reason: 'NOT_EMBEDDABLE' | 'TEMPORARILY_UNAVAILABLE';
      httpStatus?: number | undefined;
      metaCode?: number | undefined;
    };

@Injectable()
export class InstagramService {
  constructor(@Inject(INSTAGRAM_OPTIONS) private readonly options: RequestOptions) {}

  /**
   * 投稿の埋め込みを公式の oEmbed から取得する。
   * 規約で内容の抽出と保存が禁止されているため、`html` は中身を読まず、DB にもログにも残さない
   */
  async getEmbed(postUrl: string): Promise<Embed> {
    // スクリプトは画面側で 1 回だけ読み込む
    const query = new URLSearchParams({ url: postUrl, omitscript: 'true' });
    try {
      // 転送には従わない。`error` だと接続の失敗と区別できず再試行するため、`manual` で応答として受け取る
      const init: RequestInit = { redirect: 'manual' };
      return await request(this.options, deadlineOf(this.options), `${OEMBED_URL}?${query.toString()}`, init, readEmbed);
    } catch (error) {
      if (!(error instanceof UpstreamFailure)) throw error;
      return { html: null, reason: 'TEMPORARILY_UNAVAILABLE', httpStatus: error.httpStatus };
    }
  }
}

async function readEmbed(response: Response): Promise<Embed> {
  const httpStatus = response.status;
  const body = parseJson(await response.text());
  if (response.ok) {
    const html = body?.html;
    if (typeof html === 'string' && html !== '') return { html, reason: null };
    return { html: null, reason: 'TEMPORARILY_UNAVAILABLE', httpStatus };
  }

  const code = body?.error?.code;
  const notEmbeddable = httpStatus === 400 && NOT_EMBEDDABLE_CODES.includes(code);
  return {
    html: null,
    reason: notEmbeddable ? 'NOT_EMBEDDABLE' : 'TEMPORARILY_UNAVAILABLE',
    httpStatus,
    // ログにエラーの文面などが混ざらないように、数値だけを受け取る
    metaCode: typeof code === 'number' ? code : undefined,
  };
}

type OembedBody = { html?: unknown; error?: { code?: unknown } | null } | null;

/** JSON でなければ undefined を返す。構文エラーは応答の一部を含むため、外へ投げない */
function parseJson(text: string): OembedBody | undefined {
  try {
    return JSON.parse(text) as OembedBody;
  } catch {
    return undefined;
  }
}
