import { expect, it } from 'vitest';

import { parseFeatureId, toPlaceId } from './place-id.js';

it('識別子から place ID を計算する', () => {
  const featureId = parseFeatureId('0x60188b706264af7b:0x5836afbc4b21cb5d');
  expect(toPlaceId(featureId!)).toBe('ChIJe69kYnCLGGARXcshS7yvNlg');
});

it('桁数が少ない識別子は、上位を 0 で埋める', () => {
  expect(toPlaceId(parseFeatureId('0x0:0xFF')!)).toBe(
    Buffer.from('0a1209000000000000000011ff00000000000000', 'hex').toString('base64url'),
  );
});

it.each(['', '0x1', '1:2', '0x1:0xg', '0x11111111111111111:0x1', '0x1:0x2:0x3'])('識別子ではない: %s', (value) => {
  expect(parseFeatureId(value)).toBeUndefined();
});
