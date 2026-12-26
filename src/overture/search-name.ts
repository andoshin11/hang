/**
 * 店名を検索用の形にそろえる。取り込みと検索で同じ形にするため、どちらもこの関数を使う。
 *
 * NFKC でそろえて小文字にし、空白と記号を除く。記号だけの店名は空になってしまうので、空白だけを除く。
 * 空白だけの文字列は空文字になる。
 */
export function toSearchName(name: string): string {
  const normalized = name
    .normalize('NFKC')
    .toLowerCase()
    // 制御文字と、異体字セレクターやゼロ幅スペースなどの見えない文字は、空白と同じに扱う
    .replace(/[\s\p{Z}\p{C}\p{Default_Ignorable_Code_Point}]/gu, '');
  return normalized.replace(/[\p{P}\p{S}]/gu, '') || normalized;
}

/** 店名と別名から、重複と空を除いた検索用の店名を作る */
export function toSearchNames(names: readonly (string | null)[]): string[] {
  return [...new Set(names.map((name) => toSearchName(name ?? '')))].filter((name) => name !== '');
}
