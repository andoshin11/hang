import { Body, Controller, Get, Header, HttpCode, Inject, Param, Post, Res } from '@nestjs/common';
import type { Response } from 'express';

import type { EmbedResponse, LinkDetailResponse, LinkResponse } from './link-response.js';
import { LinksService } from './links.service.js';
import { parseConfirmRequest, parseRegisterRequest } from './requests.js';

@Controller('links')
export class LinksController {
  constructor(@Inject(LinksService) private readonly links: LinksService) {}

  @Post()
  async register(
    @Body() body: unknown,
    @Res({ passthrough: true }) response: Response,
  ): Promise<LinkResponse> {
    const { link, created } = await this.links.register(parseRegisterRequest(body).url);
    response.status(created ? 201 : 200);
    return link;
  }

  @Get(':id')
  get(@Param('id') id: string): Promise<LinkDetailResponse> {
    return this.links.get(id);
  }

  @Get(':id/embed')
  @Header('Cache-Control', 'no-store')
  getEmbed(@Param('id') id: string): Promise<EmbedResponse> {
    return this.links.getEmbed(id);
  }

  @Post(':id/confirm')
  @HttpCode(200)
  confirm(@Param('id') id: string, @Body() body: unknown): Promise<LinkResponse> {
    return this.links.confirm(id, parseConfirmRequest(body));
  }
}
