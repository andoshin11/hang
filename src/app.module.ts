import { Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';

import { ApiErrorFilter } from './api-error.filter.js';
import { GoogleMapService } from './google-map/google-map.service.js';
import { GOOGLE_MAP_OPTIONS, googleMapOptionsFromEnv } from './google-map/options.js';
import { LinksController } from './links/links.controller.js';
import { LinksService } from './links/links.service.js';
import { PrismaService } from './prisma/prisma.service.js';

@Module({
  controllers: [LinksController],
  providers: [
    PrismaService,
    { provide: GOOGLE_MAP_OPTIONS, useFactory: googleMapOptionsFromEnv },
    GoogleMapService,
    LinksService,
    { provide: APP_FILTER, useClass: ApiErrorFilter },
  ],
})
export class AppModule {}
