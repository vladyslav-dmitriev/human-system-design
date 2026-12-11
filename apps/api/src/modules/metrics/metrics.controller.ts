import {
  Controller,
  Get,
  Inject,
  NotFoundException,
  Res,
} from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import type { Response } from 'express';

import { isMetricsEnabled } from '../../config/app.config';

import { MetricsService } from './metrics.service';

@Controller('metrics')
@SkipThrottle()
export class MetricsController {
  constructor(
    @Inject(MetricsService) private readonly metrics: MetricsService,
  ) {}

  @Get()
  async getMetrics(@Res({ passthrough: true }) res: Response) {
    // На проде по умолчанию выключено (ENABLE_METRICS=true включает для внутреннего скрейпа)
    if (!isMetricsEnabled()) {
      throw new NotFoundException();
    }

    // Формат OpenMetrics (exemplars): без этого заголовка скрейпер разберёт ответ как text/plain
    res.setHeader('Content-Type', this.metrics.register.contentType);

    return await this.metrics.getMetrics();
  }
}
