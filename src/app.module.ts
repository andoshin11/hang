import { Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';

import { ApiErrorFilter } from './api-error.filter.js';
import { GoogleMapService } from './google-map/google-map.service.js';
import { GOOGLE_MAP_OPTIONS, googleMapOptionsFromEnv } from './google-map/options.js';
import { INSTAGRAM_OPTIONS, InstagramService } from './instagram/instagram.service.js';
import { LinksController } from './links/links.controller.js';
import { LinksService } from './links/links.service.js';
import { PlacesController } from './places/places.controller.js';
import { PlacesService } from './places/places.service.js';
import { PrismaService } from './prisma/prisma.service.js';
import { defaultRequestOptions } from './request.js';

@Module({
  controllers: [LinksController, PlacesController],
  providers: [
    PrismaService,
    { provide: GOOGLE_MAP_OPTIONS, useFactory: googleMapOptionsFromEnv },
    GoogleMapService,
    { provide: INSTAGRAM_OPTIONS, useFactory: defaultRequestOptions },
    InstagramService,
    LinksService,
    PlacesService,
    { provide: APP_FILTER, useClass: ApiErrorFilter },
  ],
})
export class AppModule {}
