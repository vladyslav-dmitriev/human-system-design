import { Logger } from '@nestjs/common';

import { RabbitMQLogger } from './rabbitmq.logger';

describe('RabbitMQLogger', () => {
  let log: jest.SpyInstance;
  let warn: jest.SpyInstance;
  let error: jest.SpyInstance;
  let debug: jest.SpyInstance;
  let consoleSpies: jest.SpyInstance[];

  beforeEach(() => {
    log = jest.spyOn(Logger.prototype, 'log').mockImplementation();
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    error = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    debug = jest.spyOn(Logger.prototype, 'debug').mockImplementation();
    consoleSpies = (['log', 'warn', 'error', 'debug'] as const).map((method) =>
      jest.spyOn(console, method).mockImplementation(),
    );
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('writes through the Nest Logger and never through console', () => {
    const logger = new RabbitMQLogger('QueueManager');

    logger.info('info message');
    logger.warn('warn message');
    logger.error('error message');
    logger.debug('debug message');

    expect(log).toHaveBeenCalledWith('info message');
    expect(warn).toHaveBeenCalledWith('warn message');
    expect(error).toHaveBeenCalledWith('error message');
    expect(debug).toHaveBeenCalledWith('debug message');
    consoleSpies.forEach((spy) => expect(spy).not.toHaveBeenCalled());
  });

  it('keeps the metadata as JSON after the message', () => {
    const logger = new RabbitMQLogger();

    logger.info('Connected', { host: 'rabbit', attempt: 2 });
    logger.warn('Slow', { ms: 5 });

    expect(log).toHaveBeenCalledWith('Connected {"host":"rabbit","attempt":2}');
    expect(warn).toHaveBeenCalledWith('Slow {"ms":5}');
  });

  it('passes the stack of an Error separately', () => {
    const logger = new RabbitMQLogger();
    const failure = new Error('boom');

    logger.error('Publish failed', failure);

    expect(error).toHaveBeenCalledWith(
      'Publish failed {"message":"boom"}',
      failure.stack,
    );
  });

  it('serializes non-Error payloads as metadata', () => {
    new RabbitMQLogger().error('Bad', { code: 'X' });

    expect(error).toHaveBeenCalledWith('Bad {"code":"X"}');
  });

  it('uses the component name as the Nest Logger context', () => {
    const logger = new RabbitMQLogger('BindingManager');

    expect(logger['logger']['context']).toBe('BindingManager');
  });
});
