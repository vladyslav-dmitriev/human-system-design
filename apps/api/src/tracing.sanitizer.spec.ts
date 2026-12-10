import type { Span } from '@opentelemetry/sdk-trace';

import { stripQuery, UrlSanitizingSpanProcessor } from './tracing.sanitizer';

const makeSpan = (attributes: Record<string, unknown>) => {
  const setAttribute = jest.fn();

  return {
    span: { attributes, setAttribute } as unknown as Span,
    setAttribute,
  };
};

describe('stripQuery', () => {
  it.each([
    ['/service-auth/login?token=abc', '/service-auth/login'],
    ['/path#frag', '/path'],
    ['https://api.example.com/v1/x?a=1&b=2', 'https://api.example.com/v1/x'],
    ['/no/query', '/no/query'],
  ])('%s -> %s', (input, expected) => {
    expect(stripQuery(input)).toBe(expected);
  });
});

describe('UrlSanitizingSpanProcessor', () => {
  const processor = new UrlSanitizingSpanProcessor();

  it('removes the query from url.full and http.url', () => {
    const { span, setAttribute } = makeSpan({
      'url.full': '/x?token=secret',
      'http.url': 'https://h/x?code=1',
    });

    processor.onStart(span, undefined);

    expect(setAttribute).toHaveBeenCalledWith('url.full', '/x');
    expect(setAttribute).toHaveBeenCalledWith('http.url', 'https://h/x');
  });

  it('leaves clean and missing values alone', () => {
    const { span, setAttribute } = makeSpan({
      'url.full': '/x',
      other: '?a=1',
    });

    processor.onStart(span, undefined);

    expect(setAttribute).not.toHaveBeenCalled();
  });
});
