import { createRequire } from 'node:module';
import { YcApiError, YcError } from './errors.js';

// The slice of @opentelemetry/api the SDK uses. Declared here so that the SDK's .d.ts files do not
// reference @opentelemetry/api, an optional peer dependency.
interface OtelSpan {
  setAttribute(key: string, value: string | number): unknown;
  setStatus(status: { code: number; message?: string }): unknown;
  end(): void;
}
interface OtelApi {
  context: { active(): unknown };
  trace: {
    getTracer(name: string): {
      startSpan(name: string, options: object, context: unknown): OtelSpan;
    };
    setSpan(context: unknown, span: OtelSpan): unknown;
  };
  propagation: { inject(context: unknown, carrier: Record<string, string>): void };
  SpanKind: { CLIENT: number };
  SpanStatusCode: { ERROR: number };
}

/** OpenTelemetry for `tracing: true` (spec §7.3). Loads `@opentelemetry/api` on construction. */
export class Tracing {
  readonly #api: OtelApi;

  constructor(moduleName = '@opentelemetry/api') {
    try {
      this.#api = createRequire(import.meta.url)(moduleName);
    } catch (err) {
      throw new YcError('tracing: true requires @opentelemetry/api: npm i @opentelemetry/api', {
        cause: err,
      });
    }
  }

  /** A client span for `/package.Service/Method`; its parent is the context active right now. */
  start(path: string): CallSpan {
    const api = this.#api;
    const parent = api.context.active();
    const name = path.slice(1);
    const slash = name.indexOf('/');
    const span = api.trace.getTracer('@yc-sdk/core').startSpan(
      name,
      {
        kind: api.SpanKind.CLIENT,
        attributes: {
          'rpc.system': 'grpc',
          'rpc.service': name.slice(0, slash),
          'rpc.method': name.slice(slash + 1),
        },
      },
      parent,
    );
    return new CallSpan(api, span, api.trace.setSpan(parent, span));
  }
}

export class CallSpan {
  constructor(
    private readonly api: OtelApi,
    private readonly span: OtelSpan,
    private readonly context: unknown,
  ) {}

  setAddress(address: string): void {
    const colon = address.lastIndexOf(':');
    // An override may omit the port.
    this.span.setAttribute('server.address', colon < 0 ? address : address.slice(0, colon));
    if (colon >= 0) this.span.setAttribute('server.port', Number(address.slice(colon + 1)));
  }

  /** Writes the trace context into the call's headers through the global propagator. */
  inject(headers: Record<string, string>): void {
    this.api.propagation.inject(this.context, headers);
  }

  /** Ends the span: status code 0 on success, the gRPC code of a `YcApiError`, ERROR on any error. */
  end(error?: unknown): void {
    if (error === undefined) {
      this.span.setAttribute('rpc.grpc.status_code', 0);
    } else {
      if (error instanceof YcApiError) this.span.setAttribute('rpc.grpc.status_code', error.code);
      this.span.setStatus({ code: this.api.SpanStatusCode.ERROR, message: String(error) });
    }
    this.span.end();
  }
}
