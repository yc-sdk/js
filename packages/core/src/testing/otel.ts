import {
  type Attributes,
  type Context,
  type ContextManager,
  context,
  propagation,
  ROOT_CONTEXT,
  type Span,
  type SpanContext,
  type SpanKind,
  type SpanOptions,
  type SpanStatus,
  trace,
} from '@opentelemetry/api';

/** A span recorded by the in-memory tracer. */
export interface RecordedSpan {
  name: string;
  kind: SpanKind | undefined;
  attributes: Attributes;
  status: SpanStatus | undefined;
  parent: Span | undefined;
  ended: boolean;
  context: SpanContext;
}

let ids = 0;

class TestSpan implements Span {
  readonly record: RecordedSpan;

  constructor(name: string, options: SpanOptions, parent: Context) {
    const id = (++ids).toString(16);
    this.record = {
      name,
      kind: options.kind,
      attributes: { ...options.attributes },
      status: undefined,
      parent: trace.getSpan(parent),
      ended: false,
      context: { traceId: id.padStart(32, '0'), spanId: id.padStart(16, '0'), traceFlags: 1 },
    };
  }
  spanContext() {
    return this.record.context;
  }
  setAttribute(key: string, value: Attributes[string]) {
    this.record.attributes[key] = value;
    return this;
  }
  setAttributes(attributes: Attributes) {
    Object.assign(this.record.attributes, attributes);
    return this;
  }
  setStatus(status: SpanStatus) {
    this.record.status = status;
    return this;
  }
  end() {
    this.record.ended = true;
  }
  isRecording() {
    return true;
  }
  addEvent() {
    return this;
  }
  addLink() {
    return this;
  }
  addLinks() {
    return this;
  }
  updateName() {
    return this;
  }
  recordException() {}
}

/** A context manager without async propagation: enough to make a context active for a sync call. */
class SyncContextManager implements ContextManager {
  #active = ROOT_CONTEXT;
  active() {
    return this.#active;
  }
  with<A extends unknown[], F extends (...args: A) => ReturnType<F>>(
    ctx: Context,
    fn: F,
    thisArg?: ThisParameterType<F>,
    ...args: A
  ): ReturnType<F> {
    const previous = this.#active;
    this.#active = ctx;
    try {
      return fn.call(thisArg, ...args);
    } finally {
      this.#active = previous;
    }
  }
  bind<T>(_ctx: Context, target: T): T {
    return target;
  }
  enable() {
    return this;
  }
  disable() {
    return this;
  }
}

/**
 * Registers an in-memory tracer provider, a `traceparent` propagator and a context manager as the
 * global OpenTelemetry ones; returns the list spans are recorded to. Once per test file: node:test
 * runs each file in its own process.
 */
export function installTracing(): RecordedSpan[] {
  const spans: RecordedSpan[] = [];
  trace.setGlobalTracerProvider({
    getTracer: () => ({
      startSpan(name: string, options: SpanOptions = {}, ctx: Context = context.active()) {
        const span = new TestSpan(name, options, ctx);
        spans.push(span.record);
        return span;
      },
      startActiveSpan() {
        throw new Error('not used by the SDK');
      },
    }),
  });
  propagation.setGlobalPropagator({
    inject(ctx, carrier, setter) {
      const span = trace.getSpan(ctx)?.spanContext();
      if (span) setter.set(carrier, 'traceparent', `00-${span.traceId}-${span.spanId}-01`);
    },
    extract: (ctx) => ctx,
    fields: () => ['traceparent'],
  });
  context.setGlobalContextManager(new SyncContextManager());
  return spans;
}
