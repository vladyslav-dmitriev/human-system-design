import { Logger } from '@nestjs/common';

/**
 * Обёртка над Nest `Logger`: вывод идёт через общий логгер приложения (pino, JSON,
 * с trace_id), а не через console. Контекст = имя компонента RabbitMQ.
 */
export class RabbitMQLogger {
  private readonly logger: Logger;

  constructor(context: string = 'RabbitMQ') {
    this.logger = new Logger(context);
  }

  private formatMessage(message: string, meta?: any): string {
    const metaStr = meta ? ` ${JSON.stringify(meta)}` : '';

    return `${message}${metaStr}`;
  }

  info(message: string, meta?: any): void {
    this.logger.log(this.formatMessage(message, meta));
  }

  warn(message: string, meta?: any): void {
    this.logger.warn(this.formatMessage(message, meta));
  }

  error(message: string, error?: any): void {
    if (error instanceof Error) {
      // JSON.stringify(Error) даёт `{}`: сообщение в текст, стек отдельным аргументом
      this.logger.error(
        this.formatMessage(message, { message: error.message }),
        error.stack,
      );

      return;
    }

    this.logger.error(this.formatMessage(message, error));
  }

  debug(message: string, meta?: any): void {
    this.logger.debug(this.formatMessage(message, meta));
  }
}
