// updatedAt の既定値の生成に Temporal が要る。Node.js 24 には標準で入っていない
import 'temporal-polyfill/global';

import postgres from '@prisma/orm-postgres/runtime';
import { contractFromJson } from '@prisma/orm-postgres/static';

import type { Contract } from './contract.js';
import contractJson from './contract.json' with { type: 'json' };

const contract = contractFromJson<Contract>(contractJson);

export function createDb(url: string) {
  return postgres({ contract, url });
}

export type Db = ReturnType<typeof createDb>;
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
