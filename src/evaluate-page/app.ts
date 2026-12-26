import { readFileSync } from 'node:fs';

import { type ArgumentsHost, type DynamicModule, type ExceptionFilter, Module, type NestApplicationOptions } from '@nestjs/common';
import { APP_FILTER, NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Express, NextFunction, Request, Response } from 'express';

import { isDatabaseError, toApiError } from '../api-error.filter.js';
import { GoogleMapService } from '../google-map/google-map.service.js';
import { GOOGLE_MAP_OPTIONS, type GoogleMapOptions } from '../google-map/options.js';
import { INSTAGRAM_OPTIONS, InstagramService } from '../instagram/instagram.service.js';
import { LinksService } from '../links/links.service.js';
import { PlacesService } from '../places/places.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { defaultRequestOptions, type RequestOptions } from '../request.js';
import { EvaluatePageController } from './evaluate-page.controller.js';
import { EVALUATE_PAGE_OPTIONS, type EvaluatePageOptions, EvaluatePageService } from './evaluate-page.service.js';

/** LinksService が Google Map の処理を必要とするため渡す。料金がかからないよう、通信は必ず失敗させる */
const NO_GOOGLE: GoogleMapOptions = {
  ...defaultRequestOptions(),
  apiKey: 'unused',
  fetch: () => Promise.reject(new Error('評価用のページでは Google と通信しません')),
};

const MAX_BODY = '32kb';

const PUBLIC = new URL('../../src/evaluate-page/public/', import.meta.url);
const ASSETS = [
  ['/', 'index.html', 'text/html; charset=utf-8'],
  ['/app.js', 'app.js', 'text/javascript; charset=utf-8'],
  ['/style.css', 'style.css', 'text/css; charset=utf-8'],
] as const;

/** スクリプトの読み込み元と、画面のコードの通信先を絞る。公式の埋め込みは、画像・枠・スタイルを多くの配信元から読む */
const CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "script-src 'self' https://platform.instagram.com https://www.instagram.com https://platform.x.com https://platform.twitter.com",
  "connect-src 'self'",
  "style-src 'self' 'unsafe-inline' https:",
  'img-src https: data:',
  'font-src https: data:',
  'frame-src https:',
  "form-action 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join('; ');

@Module({})
class EvaluatePageModule {}

export function evaluatePageModule(
  options: EvaluatePageOptions,
  instagram: RequestOptions = defaultRequestOptions(),
): DynamicModule {
  return {
    module: EvaluatePageModule,
    controllers: [EvaluatePageController],
    providers: [
      PrismaService,
      { provide: GOOGLE_MAP_OPTIONS, useValue: NO_GOOGLE },
      GoogleMapService,
      { provide: INSTAGRAM_OPTIONS, useValue: instagram },
      InstagramService,
      LinksService,
      PlacesService,
      { provide: EVALUATE_PAGE_OPTIONS, useValue: options },
      EvaluatePageService,
      { provide: APP_FILTER, useValue: new ErrorFilter(options.log) },
    ],
  };
}

/** 評価用のアプリを作り、前の記録を読んで、待ち受けられる状態にする */
export async function createEvaluatePageApp(
  options: EvaluatePageOptions,
  instagram?: RequestOptions,
): Promise<NestExpressApplication> {
  const settings: NestApplicationOptions = {
    // 既存の処理のログには、リンクの ID やエラーの詳しい内容が出る。評価では、ケース ID とエラーの種類だけを自分で出す
    logger: false,
    abortOnError: false,
    bodyParser: false,
  };
  const app = await NestFactory.create<NestExpressApplication>(evaluatePageModule(options, instagram), settings);
  try {
    app.disable('x-powered-by');
    app.use(protect(options.allowedOrigins));
    app.useBodyParser('json', { limit: MAX_BODY });
    const server: Express = app.getHttpAdapter().getInstance();
    for (const [path, file, type] of ASSETS) {
      const content = readFileSync(new URL(file, PUBLIC));
      server.get(path, (_, response) => void response.type(type).send(content));
    }
    await app.get(EvaluatePageService).prepare();
    await app.init();
    return app;
  } catch (error) {
    await app.close();
    throw error;
  }
}

/** 別のサイトのページや、別の名前で引いたホスト（DNS リバインディング）からの操作を断る */
function protect(allowedOrigins: string[]) {
  const hosts = new Set(allowedOrigins.map((origin) => new URL(origin).host));
  return (request: Request, response: Response, next: NextFunction) => {
    response.set({
      'Cache-Control': 'no-store',
      'Content-Security-Policy': CONTENT_SECURITY_POLICY,
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'X-Content-Type-Options': 'nosniff',
    });
    const reads = request.method === 'GET' || request.method === 'HEAD';
    const { host, origin } = request.headers;
    if (!host || !hosts.has(host) || (!reads && (!origin || !allowedOrigins.includes(origin)))) {
      response.status(403).json({ code: 'FORBIDDEN', message: 'このページからは操作できません' });
      return;
    }
    next();
  };
}

/** 応答の形は普段のアプリと同じにし、ログにはケース ID とエラーの種類だけを出す */
class ErrorFilter implements ExceptionFilter {
  constructor(private readonly log: (line: string) => void) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    const error = toApiError(exception);
    const caseId = (response.locals['caseId'] as string | undefined) ?? '-';
    const cause = error.code === 'INTERNAL_ERROR' ? ` cause=${kindOf(exception)}` : '';
    this.log(`case=${caseId} error=${error.code}${cause}`);
    response.status(error.getStatus()).json(error.getResponse());
  }
}

/** エラーの種類。文面には店名、URL、パスなどが入ることがあるので使わない */
export function kindOf(error: unknown): string {
  if (!(error instanceof Error)) return 'unknown';
  const code = 'sqlState' in error ? error.sqlState : 'code' in error ? error.code : undefined;
  const name = isDatabaseError(error) ? `Database:${error.name}` : error.name;
  return typeof code === 'string' && /^[\w.]{1,40}$/.test(code) ? `${name}(${code})` : name;
}
