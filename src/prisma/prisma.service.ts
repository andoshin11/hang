import { Injectable, type OnApplicationShutdown } from '@nestjs/common';

import { createDb, type Db } from './db.js';

@Injectable()
export class PrismaService implements OnApplicationShutdown {
  readonly db: Db;

  constructor() {
    const url = process.env['DATABASE_URL'];
    if (!url) {
      throw new Error('DATABASE_URL が設定されていません');
    }
    this.db = createDb(url);
  }

  async onApplicationShutdown(): Promise<void> {
    await this.db.close();
  }
}
