export interface CsvRow {
  /** ファイルの中で、この行が始まる行番号（1 から） */
  line: number;
  values: string[];
}

export function parseCsv(text: string): string[][] {
  return parseCsvRows(text).map(({ values }) => values);
}

/** CSV を行と列に分ける。引用符で囲んだ値の中の改行、カンマ、`""` を扱う。空の行は除く */
export function parseCsvRows(text: string): CsvRow[] {
  const rows: CsvRow[] = [];
  let line = 1;
  let nextLine = 1;
  let row: string[] = [];
  // 1 つの値と、その後の区切り
  const cell = /(?:"((?:[^"]|"")*)"|([^",\r\n]*))(,|\r?\n|$)/y;
  cell.lastIndex = text.startsWith('\uFEFF') ? 1 : 0;
  while (cell.lastIndex < text.length || row.length > 0) {
    const match = cell.exec(text);
    if (!match) throw new Error(`CSV の ${rows.length + 1} 行目を読めません`);
    row.push(match[1]?.replaceAll('""', '"') ?? match[2] ?? '');
    nextLine += match[0].split('\n').length - 1;
    if (match[3] === ',') continue;
    if (row.some((value) => value !== '')) rows.push({ line, values: row });
    row = [];
    line = nextLine;
  }
  return rows;
}

export function formatCsv(rows: (string | number)[][]): string {
  return rows.map((row) => `${row.map(formatCell).join(',')}\n`).join('');
}

function formatCell(value: string | number): string {
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}
