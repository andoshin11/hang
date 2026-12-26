import { parseCsvRows } from '../evaluate/csv.js';
import { ApiError } from '../errors.js';
import { normalizeUrl } from '../links/normalize-url.js';

export type PostProvider = 'INSTAGRAM' | 'X';

/** 評価するケース。正解の列は、ブラウザや記録に渡らないように、読み取った時点で捨てる */
export interface PageCase {
  id: string;
  provider: PostProvider;
  /** 入力のままの URL。リンクの登録に使う */
  url: string;
  normalizedUrl: string;
}

export interface Assignments {
  /** 全員が最初に試すケース */
  practice: PageCase;
  /** 担当者の番号ごとのケース。順番は CSV と同じ */
  evaluators: Map<number, PageCase[]>;
}

/** 担当者の列に入れると、練習のケースになる */
const PRACTICE = '練習';
/** ログに出すので、URL や名前が入らない形に限る */
const CASE_ID = /^[A-Za-z0-9][\w-]{0,39}$/;
/** 本名が入らないように、番号に限る */
const PERSON = /^[1-9]\d{0,2}$/;

/** 起動を止める誤り。利用者にそのまま見せるため、文面に URL や接続情報を入れない */
export class SetupError extends Error {}

/**
 * 入力の CSV を読む。列は、ケース ID、URL、正解、担当者の番号、リンクを送った人の番号（任意）の順。
 * 左の 3 列は Google Map の評価用の CSV と同じ。誤りは、行番号を付けてまとめて知らせる
 */
export function readAssignments(text: string): Assignments {
  const [header, ...rows] = parseCsvRows(text);
  const errors: string[] = [];
  const practices: PageCase[] = [];
  const evaluators = new Map<number, PageCase[]>();
  const ids = new Map<string, number[]>();
  const urls = new Map<string, number[]>();

  if (!header?.values[3]?.includes('担当者')) {
    errors.push('1 行目: 4 列目の見出しに「担当者」がありません。列の順番と、見出しがあることを確かめてください');
  }
  const senderHeader = header?.values[4]?.trim() ?? '';
  if (senderHeader !== '' && !senderHeader.includes('送った人')) {
    errors.push('1 行目: 5 列目の見出しは「送った人」を含むか、空にしてください');
  }

  for (const { line, values } of rows) {
    const [id = '', url = '', , person = '', sender = ''] = values.map((value) => value.trim());
    const report = (message: string) => errors.push(`${line} 行目: ${message}`);

    if (!id) report('ケース ID がありません');
    else if (!CASE_ID.test(id)) report('ケース ID は、英数字で始まる 40 文字までの英数字・「-」・「_」にしてください');
    else ids.set(id, [...(ids.get(id) ?? []), line]);

    const post = readPost(url);
    if (typeof post === 'string') report(post);
    else urls.set(post.normalizedUrl, [...(urls.get(post.normalizedUrl) ?? []), line]);

    if (!person) report('担当者の番号がありません');
    else if (person !== PRACTICE && !PERSON.test(person)) report(`担当者は、1〜999 の番号か「${PRACTICE}」にしてください`);
    if (person !== PRACTICE && sender !== '') {
      if (!PERSON.test(sender)) report('送った人は、1〜999 の番号にしてください');
      else if (sender === person) report('担当者が、リンクを送った人と同じです');
    }

    if (typeof post === 'string') continue;
    const item = { id, ...post };
    if (person === PRACTICE) practices.push(item);
    else evaluators.set(Number(person), [...(evaluators.get(Number(person)) ?? []), item]);
  }

  errors.push(...duplicates(ids, 'ケース ID '), ...duplicates(urls, 'URL（表記の違いを除く）'));
  if (rows.length === 0) errors.push('評価するケースがありません');
  else if (evaluators.size === 0) errors.push('担当者のいるケースがありません');
  if (practices.length !== 1) {
    errors.push(`担当者を「${PRACTICE}」にした練習のケースを、1 件だけ入れてください（今は ${practices.length} 件）`);
  }
  if (errors.length > 0) throw new SetupError(['入力の CSV に誤りがあります', ...errors.map((e) => `- ${e}`)].join('\n'));
  return { practice: practices[0]!, evaluators: new Map([...evaluators].sort(([a], [b]) => a - b)) };
}

/** 投稿の URL を読む。使えなければ理由を返す。URL は実データなので、理由に含めない */
function readPost(input: string): Omit<PageCase, 'id'> | string {
  if (!input) return 'URL がありません';
  try {
    const { provider, originalUrl, normalizedUrl } = normalizeUrl(input);
    if (provider === 'GOOGLE_MAP') return 'Instagram と X 以外の URL です';
    return { provider, url: originalUrl, normalizedUrl };
  } catch (error) {
    if (error instanceof ApiError) return error.message;
    throw error;
  }
}

function duplicates(groups: Map<string, number[]>, subject: string): string[] {
  return [...groups.values()]
    .filter((lines) => lines.length > 1)
    .map((lines) => `${lines.join('、')} 行目: ${subject}が重複しています`);
}
