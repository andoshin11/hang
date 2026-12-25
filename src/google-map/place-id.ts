/** `0x{16 進数}:0x{16 進数}` 形式の識別子。URL の `!1s` か `ftid` に入っている */
export interface FeatureId {
  a: bigint;
  b: bigint;
}

export function parseFeatureId(value: string): FeatureId | undefined {
  const match = /^0x([0-9a-f]{1,16}):0x([0-9a-f]{1,16})$/i.exec(value);
  return match ? { a: BigInt(`0x${match[1]}`), b: BigInt(`0x${match[2]}`) } : undefined;
}

/** 識別子から place ID を計算する。公式に説明された変換ではないため、結果は必ず Places API で照会する */
export function toPlaceId({ a, b }: FeatureId): string {
  const bytes = Buffer.alloc(20);
  bytes.set([0x0a, 0x12, 0x09]);
  bytes.writeBigUInt64LE(a, 3);
  bytes.writeUInt8(0x11, 11);
  bytes.writeBigUInt64LE(b, 12);
  return bytes.toString('base64url');
}
