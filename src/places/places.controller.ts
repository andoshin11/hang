import { Body, Controller, HttpCode, Inject, Post } from '@nestjs/common';

import { PlacesService, type PlaceResponse } from './places.service.js';
import { parseSearchRequest } from './requests.js';

@Controller('places')
export class PlacesController {
  constructor(@Inject(PlacesService) private readonly places: PlacesService) {}

  /** 利用者の位置が URL やアクセスログに残らないよう、GET ではなく POST で受け取る */
  @Post('search')
  @HttpCode(200)
  async search(@Body() body: unknown): Promise<{ places: PlaceResponse[] }> {
    return { places: await this.places.search(parseSearchRequest(body)) };
  }
}
