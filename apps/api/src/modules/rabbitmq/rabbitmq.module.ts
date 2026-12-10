import {
  Module,
  DynamicModule,
  Global,
  Provider,
  type FactoryProvider,
  type ModuleMetadata,
} from '@nestjs/common';

import { RabbitMQService } from './rabbitmq.service';
import { RabbitMQConnection } from './managers/connection.manager';
import { EmailProducer } from './producers/email.producer';
import { OrderProducer } from './producers/order.producer';
import { NotificationProducer } from './producers/notification.producer';
import { EmailConsumer } from './consumers/email.consumer';
import {
  OrderConsumer,
  type OrderEventsHandler,
} from './consumers/order.consumer';
import {
  NotificationConsumer,
  type NotificationSender,
} from './consumers/notification.consumer';
import { JsonSerializer } from './serializers/json.serializer';
import { loadRabbitMQConfig, RabbitMQConfig } from './rabbitmq.config';
import {
  RABBITMQ_MODULE_OPTIONS,
  RABBITMQ_CONFIG,
  RABBITMQ_CONNECTION,
  RABBITMQ_SERIALIZER,
  RABBITMQ_EMAIL_PRODUCER,
  RABBITMQ_ORDER_PRODUCER,
  RABBITMQ_NOTIFICATION_PRODUCER,
  RABBITMQ_EMAIL_CONSUMER,
  RABBITMQ_ORDER_CONSUMER,
  RABBITMQ_NOTIFICATION_CONSUMER,
} from './constants/tokens.constants';

export interface RabbitMQModuleOptions {
  config?: Partial<RabbitMQConfig>;
  environment?: 'development' | 'production' | 'test';
  emailService?: unknown;
  orderService?: OrderEventsHandler;
  notificationService?: NotificationSender;
  global?: boolean;
}

export interface RabbitMQModuleAsyncOptions {
  imports?: ModuleMetadata['imports'];
  useFactory?: (
    ...args: any[]
  ) => Promise<RabbitMQModuleOptions> | RabbitMQModuleOptions;
  inject?: FactoryProvider['inject'];
  global?: boolean;
}

@Global()
@Module({})
export class RabbitMQModule {
  // Подключение, топологию и консьюмеров ведёт RabbitMQService (провайдер модуля) через
  // общий RabbitMQConnection. Раньше здесь создавалось второе, независимое соединение
  // со своим сервисом и консьюмерами; при автопереподключении это удвоило бы всё.

  static forRootAsync(asyncOptions: RabbitMQModuleAsyncOptions): DynamicModule {
    const providers: Provider[] = [
      {
        provide: RABBITMQ_MODULE_OPTIONS,
        useFactory: asyncOptions.useFactory,
        inject: asyncOptions.inject || [],
      },
      {
        provide: RABBITMQ_CONFIG,
        useFactory: (opts: RabbitMQModuleOptions) => {
          return loadRabbitMQConfig({
            environment: opts.environment,
            customConfig: opts.config,
          });
        },
        inject: [RABBITMQ_MODULE_OPTIONS],
      },
      {
        provide: RABBITMQ_SERIALIZER,
        useClass: JsonSerializer,
      },
      {
        provide: RABBITMQ_CONNECTION,
        useClass: RabbitMQConnection,
      },
      {
        provide: RABBITMQ_EMAIL_PRODUCER,
        useClass: EmailProducer,
      },
      {
        provide: RABBITMQ_ORDER_PRODUCER,
        useClass: OrderProducer,
      },
      {
        provide: RABBITMQ_NOTIFICATION_PRODUCER,
        useClass: NotificationProducer,
      },
      {
        provide: RABBITMQ_EMAIL_CONSUMER,
        useFactory: (connection: RabbitMQConnection, cfg: RabbitMQConfig) => {
          return new EmailConsumer(connection, cfg);
        },
        inject: [RABBITMQ_CONNECTION, RABBITMQ_CONFIG, RABBITMQ_MODULE_OPTIONS],
      },
      {
        provide: RABBITMQ_ORDER_CONSUMER,
        useFactory: (connection: RabbitMQConnection, cfg: RabbitMQConfig) => {
          return new OrderConsumer(connection, cfg);
        },
        inject: [RABBITMQ_CONNECTION, RABBITMQ_CONFIG, RABBITMQ_MODULE_OPTIONS],
      },
      {
        provide: RABBITMQ_NOTIFICATION_CONSUMER,
        useFactory: (connection: RabbitMQConnection, cfg: RabbitMQConfig) => {
          return new NotificationConsumer(connection, cfg);
        },
        inject: [RABBITMQ_CONNECTION, RABBITMQ_CONFIG, RABBITMQ_MODULE_OPTIONS],
      },
      RabbitMQService,
      // Алиас: EmailConsumer создаётся фабрикой выше; как класс Nest не может
      // внедрить его зависимости (RabbitMQConfig — интерфейс)
      { provide: EmailConsumer, useExisting: RABBITMQ_EMAIL_CONSUMER },
    ];

    return {
      module: RabbitMQModule,
      imports: asyncOptions.imports || [],
      providers,
      exports: [
        EmailConsumer,
        RabbitMQService,
        RABBITMQ_CONFIG,
        RABBITMQ_CONNECTION,
        RABBITMQ_EMAIL_PRODUCER,
        RABBITMQ_ORDER_PRODUCER,
        RABBITMQ_NOTIFICATION_PRODUCER,
        RABBITMQ_EMAIL_CONSUMER,
        RABBITMQ_ORDER_CONSUMER,
        RABBITMQ_NOTIFICATION_CONSUMER,
        RABBITMQ_SERIALIZER,
      ],
      global: asyncOptions.global || false,
    };
  }
}
