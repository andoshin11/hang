import { Body, Controller, Get, HttpCode, Inject, Post, Res } from '@nestjs/common';
import type { Response } from 'express';

import type { EmbedResponse } from '../links/link-response.js';
import { parseSearchRequest } from '../places/requests.js';
import { EvaluatePageService, type SearchResult, type Step } from './evaluate-page.service.js';
import type { CaseProgress } from './progress.js';
import {
  type Body as RequestBody,
  parseAnswer,
  parseBody,
  parseEmbedResult,
  parseEvaluator,
  parseFinal,
  parseRestaurants,
  parseTiming,
  parseUuid,
} from './requests.js';

/** 評価に要る操作だけを受け付ける。リンクの登録や、Google に問い合わせる操作は置かない */
@Controller('api')
export class EvaluatePageController {
  constructor(@Inject(EvaluatePageService) private readonly service: EvaluatePageService) {}

  @Get('evaluators')
  evaluators(): { evaluators: number[] } {
    return { evaluators: this.service.evaluators };
  }

  @Post('consent')
  @HttpCode(200)
  consent(@Body() input: unknown): Step {
    return this.service.consent(parseEvaluator(parseBody(input)));
  }

  @Post('state')
  @HttpCode(200)
  state(@Body() input: unknown): Step {
    return this.service.state(parseEvaluator(parseBody(input)));
  }

  @Post('open')
  @HttpCode(200)
  open(@Body() input: unknown, @Res({ passthrough: true }) response: Response): Promise<EmbedResponse> {
    const { body, item } = this.parse(input, response);
    return this.service.open(item, parseUuid(body, 'viewId'));
  }

  @Post('embed-result')
  @HttpCode(204)
  embedResult(@Body() input: unknown, @Res({ passthrough: true }) response: Response): void {
    const { body, item } = this.parse(input, response);
    this.service.recordEmbed(item, { ...parseOperation(body), ...parseEmbedResult(body) });
  }

  @Post('search')
  @HttpCode(200)
  search(@Body() input: unknown, @Res({ passthrough: true }) response: Response): Promise<SearchResult> {
    const { body, item } = this.parse(input, response);
    // 位置や市区町村での絞り込みは、評価の対象にしない
    const search = parseSearchRequest({ query: body['query'] });
    return this.service.search(item, { ...parseOperation(body), query: (body['query'] as string).trim(), search });
  }

  @Post('save')
  @HttpCode(200)
  save(@Body() input: unknown, @Res({ passthrough: true }) response: Response): Promise<Step> {
    const { body, item } = this.parse(input, response);
    const request = { viewId: parseUuid(body, 'viewId'), restaurants: parseRestaurants(body), timing: parseTiming(body) };
    return this.service.save(item, request);
  }

  @Post('skip')
  @HttpCode(200)
  skip(@Body() input: unknown, @Res({ passthrough: true }) response: Response): Promise<Step> {
    const { body, item } = this.parse(input, response);
    return this.service.skip(item, { viewId: parseUuid(body, 'viewId'), timing: parseTiming(body) });
  }

  @Post('answer')
  @HttpCode(200)
  answer(@Body() input: unknown, @Res({ passthrough: true }) response: Response): Promise<Step> {
    const { body, item } = this.parse(input, response);
    return this.service.answer(item, parseAnswer(body));
  }

  @Post('final')
  @HttpCode(200)
  final(@Body() input: unknown): Step {
    const body = parseBody(input);
    return this.service.final(parseEvaluator(body), parseFinal(body));
  }

  private parse(input: unknown, response: Response): { body: RequestBody; item: CaseProgress } {
    const body = parseBody(input);
    const item = this.service.find(parseEvaluator(body), body['caseId']);
    // 失敗したときに、どのケースかをログに出す
    response.locals['caseId'] = item.scope.caseId;
    return { body, item };
  }
}

function parseOperation(body: RequestBody): { viewId: string; opId: string } {
  return { viewId: parseUuid(body, 'viewId'), opId: parseUuid(body, 'opId') };
}
