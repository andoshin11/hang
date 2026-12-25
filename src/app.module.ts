import { Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';

import { ApiErrorFilter } from './api-error.filter.js';
import { LinksController } from './links/links.controller.js';
import { LinksService } from './links/links.service.js';
import { PrismaService } from './prisma/prisma.service.js';

@Module({
  controllers: [LinksController],
  providers: [PrismaService, LinksService, { provide: APP_FILTER, useClass: ApiErrorFilter }],
})
export class AppModule {}
