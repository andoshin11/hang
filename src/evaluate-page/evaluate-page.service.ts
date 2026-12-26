import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';

import { ApiError } from '../errors.js';
import type { EmbedResponse, LinkResponse } from '../links/link-response.js';
import { LinksService } from '../links/links.service.js';
import type { RestaurantInput } from '../links/requests.js';
import { PlacesService } from '../places/places.service.js';
import type { PlaceSearch } from '../places/requests.js';
import { type Assignments, type PageCase, type PostProvider, SetupError } from './cases.js';
import { type CaseProgress, Progress } from './progress.js';
import { type Entry, type NameSource, readRecords, RecordFile, type Scope, type Timing } from './records.js';

export const EVALUATE_PAGE_OPTIONS = Symbol('EVALUATE_PAGE_OPTIONS');

export interface EvaluatePageOptions {
  assignments: Assignments;
  /** 記録の出力先 */
  recordFolder: string;
  /** このページを開いてよいオリジン。ほかのオリジンやホスト名からの操作は断る */
  allowedOrigins: string[];
  log: (line: string) => void;
}

interface CaseView {
  caseId: string;
  provider: PostProvider;
  practice: boolean;
  /** 投稿そのものの URL。埋め込みと「開く」に使う */
  postUrl: string;
}

/** 担当者が次にすること。ブラウザはこれだけを見て画面を決める */
export type Step =
  | { kind: 'case'; case: CaseView; position: number; total: number }
  /** saved は、とばしたときは null。店名は、練習では入らないことがある */
  | { kind: 'question'; case: CaseView; position: number; total: number; saved: { name: string | null }[] | null }
  | { kind: 'final' }
  | { kind: 'done' };

export interface SearchResult {
  places: { id: string; name: string; address: string | null }[];
}

@Injectable()
export class EvaluatePageService implements OnApplicationShutdown {
  private progress = new Progress();
  private file: RecordFile | undefined;
  /** 担当者ごとに、最後に受け付けた操作 */
  private readonly queues = new Map<number, Promise<unknown>>();

  constructor(
    @Inject(EVALUATE_PAGE_OPTIONS) private readonly options: EvaluatePageOptions,
    @Inject(LinksService) private readonly links: LinksService,
    @Inject(PlacesService) private readonly places: PlacesService,
  ) {}

  get evaluators(): number[] {
    return [...this.options.assignments.evaluators.keys()];
  }

  /** 前の記録を読み、ケースのリンクを登録する。DB と記録が食い違っていれば起動を止める */
  async prepare(): Promise<void> {
    const { recordFolder, assignments, log } = this.options;
    this.file = new RecordFile(recordFolder);
    const { records, brokenLines } = readRecords(recordFolder);
    if (brokenLines > 0) log(`記録に、途中で切れて読めない行が ${brokenLines} 行あります。その行を除いて続けます`);
    this.progress = new Progress(records);

    const links = new Map<string, LinkResponse>();
    for (const item of [assignments.practice, ...[...assignments.evaluators.values()].flat()]) {
      links.set(item.id, (await this.links.register(item.url)).link);
    }
    for (const [evaluator, cases] of assignments.evaluators) {
      const { practice } = assignments;
      this.assign({ evaluator, caseId: practice.id, provider: practice.provider, practice: true }, links.get(practice.id)!);
      for (const { id, provider } of cases) {
        this.assign({ evaluator, caseId: id, provider, practice: false }, links.get(id)!);
      }
    }
  }

  onApplicationShutdown(): void {
    this.file?.close();
  }

  consent(evaluator: number): Step {
    this.casesOf(evaluator);
    this.append({ type: 'consent', evaluator });
    return this.step(evaluator);
  }

  state(evaluator: number): Step {
    this.requireConsent(evaluator);
    return this.step(evaluator);
  }

  /** 担当のケースかを確かめる。確かめたケース ID だけをログに出せる */
  find(evaluator: number, caseId: unknown): CaseProgress {
    this.requireConsent(evaluator);
    const item = this.casesOf(evaluator).find(({ id }) => id === caseId);
    if (!item) throw new ApiError('NOT_FOUND', '担当のケースではありません');
    return this.progress.get(evaluator, item.id)!;
  }

  /** ケースを開いたことを記録し、Instagram なら埋め込みを取得する。X は画面だけで表示するので、何も返さない */
  async open(item: CaseProgress, viewId: string): Promise<EmbedResponse> {
    requireSearching(item);
    if (!item.viewIds.has(viewId)) this.append({ type: 'opened', ...item.scope, viewId });
    if (item.scope.provider === 'X') return { html: null, reason: null };

    const embed = await this.links.getEmbed(item.linkId);
    if (embed.reason !== null) this.options.log(`case=${item.scope.caseId} embed=${embed.reason}`);
    return embed;
  }

  recordEmbed(
    item: CaseProgress,
    result: { viewId: string; opId: string; shown: boolean; reason: string | null; elapsedMs: number },
  ): void {
    // 応答だけが失われて、同じ記録がもう一度届くことがある
    if (item.embeds.some(({ opId }) => opId === result.opId)) return;
    this.append({ type: 'embed', ...item.scope, ...result });
  }

  search(
    item: CaseProgress,
    { search, ...request }: { viewId: string; opId: string; query: string; search: PlaceSearch },
  ): Promise<SearchResult> {
    return this.inOrder(item, async () => {
      requireSearching(item);
      const places = await this.places.search(search);
      if (!item.searches.some(({ opId }) => opId === request.opId)) {
        this.append({ type: 'search', ...item.scope, ...request, placeIds: places.map(({ id }) => id) });
      }
      return { places: places.map(({ id, name, address }) => ({ id, name, address })) };
    });
  }

  /** 選んだ店舗を保存する。すでに終えたケースでは何も変えないので、応答が失われても、もう一度送れる */
  save(
    item: CaseProgress,
    { viewId, restaurants, timing }: { viewId: string; restaurants: RestaurantInput[]; timing: Timing | null },
  ): Promise<Step> {
    const { scope } = item;
    return this.inOrder(item, async () => {
      if (await this.isFinished(item)) return this.step(scope.evaluator);

      if (scope.practice) {
        // 全員が同じ投稿で練習するため、DB には保存しない。保存すると、2 人目から確認済みになる
        const names = restaurants.map((r) =>
          r.type === 'overture' ? { overtureId: r.overtureId, name: null } : { overtureId: null, name: nameOf(r) },
        );
        this.append({ type: 'saved', ...scope, restaurants: names, timing, recovered: false });
        return this.step(scope.evaluator);
      }

      this.append({ type: 'saveRequested', ...scope, viewId, timing });
      const link = await this.links.confirm(item.linkId, restaurants);
      this.recordSaved(item, link, Date.now(), false);
      return this.step(scope.evaluator);
    });
  }

  skip(item: CaseProgress, request: { viewId: string; timing: Timing | null }): Promise<Step> {
    return this.inOrder(item, async () => {
      if (!(await this.isFinished(item))) this.append({ type: 'skipped', ...item.scope, ...request });
      return this.step(item.scope.evaluator);
    });
  }

  answer(item: CaseProgress, answer: { nameFoundIn: NameSource; postSeen: boolean }): Promise<Step> {
    return this.inOrder(item, () => {
      if (!item.saved && !item.skipped) throw new ApiError('INVALID_REQUEST', '先に、保存するかとばしてください');
      if (!item.answer) this.append({ type: 'answer', ...item.scope, ...answer });
      return this.step(item.scope.evaluator);
    });
  }

  final(evaluator: number, answer: { score: number; comment: string }): Step {
    const { kind } = this.state(evaluator);
    if (kind !== 'final' && kind !== 'done') throw new ApiError('INVALID_REQUEST', '先に、担当のケースを終えてください');
    if (kind === 'final') this.append({ type: 'final', evaluator, ...answer });
    return this.step(evaluator);
  }

  private step(evaluator: number): Step {
    const cases = this.casesOf(evaluator);
    const index = cases.findIndex(({ id }) => !this.progress.get(evaluator, id)!.answer);
    if (index < 0) return { kind: this.progress.finals.has(evaluator) ? 'done' : 'final' };

    const { id, provider, normalizedUrl } = cases[index]!;
    const { scope, saved, skipped } = this.progress.get(evaluator, id)!;
    const view = {
      case: { caseId: id, provider, practice: scope.practice, postUrl: normalizedUrl },
      // 先頭は練習なので、件数に入れない
      position: index,
      total: cases.length - 1,
    };
    if (!saved && !skipped) return { kind: 'case', ...view };
    return { kind: 'question', ...view, saved: saved?.restaurants.map(({ name }) => ({ name })) ?? null };
  }

  /** 練習と、担当のケース */
  private casesOf(evaluator: number): PageCase[] {
    const { practice, evaluators } = this.options.assignments;
    const cases = evaluators.get(evaluator);
    if (!cases) throw new ApiError('NOT_FOUND', '担当者が見つかりません');
    return [practice, ...cases];
  }

  private requireConsent(evaluator: number): void {
    this.casesOf(evaluator);
    if (!this.progress.consented.has(evaluator)) throw new ApiError('INVALID_REQUEST', '先に同意してください');
  }

  /** 保存かとばすまで終えたか。DB への保存だけが済み、記録の前に失敗していたら、ここで記録を補う */
  private async isFinished(item: CaseProgress): Promise<boolean> {
    if (!item.saved && !item.skipped && item.saveRequested) this.recover(item, await this.links.get(item.linkId));
    return item.saved !== undefined || item.skipped !== undefined;
  }

  private recover(item: CaseProgress, link: LinkResponse): void {
    if (link.status !== 'CONFIRMED') return;
    this.recordSaved(item, link, Date.parse(link.restaurants[0]!.confirmedAt), true);
  }

  private recordSaved(item: CaseProgress, link: LinkResponse, savedAt: number, recovered: boolean): void {
    const { at, timing } = item.saveRequested!;
    this.append({
      type: 'saved',
      ...item.scope,
      restaurants: link.restaurants.map(({ overtureId, name }) => ({ overtureId, name })),
      // 画面で測った、保存を頼むまでの時間に、サーバーで保存にかかった時間を足す
      timing: timing && { ...timing, elapsedMs: timing.elapsedMs + Math.max(0, savedAt - Date.parse(at)) },
      recovered,
    });
  }

  private assign(scope: Scope, link: LinkResponse): void {
    const { evaluator, caseId, practice } = scope;
    const stop = (reason: string) => new SetupError(`ケース ${caseId}: ${reason}`);
    const existing = practice
      ? this.progress.get(evaluator, caseId)
      : this.progress.all().find((item) => !item.scope.practice && item.scope.caseId === caseId);

    const same = existing?.linkId === link.id && existing.scope.evaluator === evaluator && existing.scope.practice === practice;
    if (!same) {
      if (existing && (existing.viewIds.size > 0 || existing.saved || existing.skipped)) {
        throw stop('すでに記録があります。URL、担当者、評価用の DB のどれかが、前と違います。元に戻すか、記録の出力先を変えてください');
      }
      this.append({ type: 'assigned', ...scope, linkId: link.id });
    }

    const item = this.progress.get(evaluator, caseId)!;
    if (practice || link.status !== 'CONFIRMED' || item.saved) return;
    if (!item.saveRequested) {
      throw stop('評価用の DB では保存済みですが、記録がありません。DB を作り直すか、前と同じ記録の出力先を指定してください');
    }
    this.recover(item, link);
  }

  private append(entry: Entry): void {
    this.progress.apply(this.file!.append(entry));
  }

  /** 同じ担当者の操作を 1 つずつ進める。2 回続けて押したときや、2 つのタブで開いたときに、二重に記録しない */
  private inOrder<T>({ scope }: CaseProgress, run: () => T | Promise<T>): Promise<T> {
    const previous = this.queues.get(scope.evaluator) ?? Promise.resolve();
    const next = previous.then(run, run);
    this.queues.set(scope.evaluator, next);
    return next;
  }
}

function requireSearching(item: CaseProgress): void {
  if (item.saved || item.skipped) throw new ApiError('LINK_ALREADY_CONFIRMED', 'このケースは終わっています');
}

function nameOf(restaurant: RestaurantInput): string | null {
  return restaurant.type === 'candidate' ? null : restaurant.name;
}
