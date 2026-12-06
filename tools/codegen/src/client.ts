import {
  type DescExtension,
  type DescField,
  type DescFile,
  type DescMessage,
  type DescMethod,
  getOption,
  hasOption,
  type Registry,
  ScalarType,
} from '@bufbuild/protobuf';
import { coreRoot, type Route, specifier } from './layout.js';
import { clientName, tsField, tsMethod, tsName } from './names.js';

const OPERATION = 'yandex.cloud.operation.Operation';
const INTS = new Set([
  ScalarType.INT32,
  ScalarType.INT64,
  ScalarType.UINT32,
  ScalarType.UINT64,
  ScalarType.SINT32,
  ScalarType.SINT64,
  ScalarType.FIXED32,
  ScalarType.FIXED64,
  ScalarType.SFIXED32,
  ScalarType.SFIXED64,
]);

/** Types from `option (yandex.cloud.api.operation)`; no `response` for Empty (design §4.3). */
export interface OperationTypes {
  metadata?: DescMessage;
  response?: DescMessage;
}

/** Undefined when the method has no annotation. */
export function operationTypes(
  method: DescMethod,
  annotation: DescExtension | undefined,
  registry: Registry,
): OperationTypes | undefined {
  if (!annotation || !hasOption(method, annotation)) return undefined;
  const { metadata, response } = getOption(method, annotation) as {
    metadata: string;
    response: string;
  };
  const pkg = method.parent.file.proto.package;
  const types: OperationTypes = {};
  if (!response) {
    throw new Error(
      `${method.parent.typeName}.${method.name}: operation annotation has no response`,
    );
  }
  if (metadata) types.metadata = resolveMessage(registry, pkg, metadata, method);
  if (response) types.response = resolveMessage(registry, pkg, response, method);
  if (types.response?.typeName === 'google.protobuf.Empty') delete types.response;
  return types;
}

/** Protobuf name resolution: a full name, or relative to the package and then its parent scopes. */
function resolveMessage(
  registry: Registry,
  pkg: string,
  name: string,
  method: DescMethod,
): DescMessage {
  const scope = pkg ? pkg.split('.') : [];
  for (let i = scope.length; i >= 0; i--) {
    const found = registry.getMessage([...scope.slice(0, i), name].join('.'));
    if (found) return found;
  }
  throw new Error(`${method.parent.typeName}.${method.name}: operation type "${name}" not found`);
}

function field(message: DescMessage, name: string): DescField | undefined {
  return message.fields.find((f) => f.name === name);
}

function isString(f: DescField | undefined): boolean {
  return f?.fieldKind === 'scalar' && f.scalar === ScalarType.STRING;
}

/** The repeated field `<method>All` iterates over, if the method is paginated (design §4.4). */
export function pageItems(method: DescMethod): DescField | undefined {
  if (method.methodKind !== 'unary' || method.output.typeName === OPERATION) return undefined;
  const size = field(method.input, 'page_size');
  if (size?.fieldKind !== 'scalar' || !INTS.has(size.scalar)) return undefined;
  if (!isString(field(method.input, 'page_token'))) return undefined;
  if (!isString(field(method.output, 'next_page_token'))) return undefined;
  const lists = method.output.fields.filter(
    (f) => f.fieldKind === 'list' && f.listKind === 'message',
  );
  return lists.length === 1 ? lists[0] : undefined;
}

/** Whether to generate `resolveId` from this method (design §4.5). */
export function hasResolveId(method: DescMethod, items: DescField | undefined): boolean {
  if (method.name !== 'List' || items?.fieldKind !== 'list' || items.listKind !== 'message') {
    return false;
  }
  const item = items.message;
  if (!isString(field(method.input, 'filter'))) return false;
  if (!isString(field(item, 'id')) || !isString(field(item, 'name'))) return false;
  if (field(method.input, 'name')) {
    throw new Error(
      `${method.input.typeName}: List request has a "name" field, resolveId would clash`,
    );
  }
  return true;
}

/** JSDoc from a proto comment; '' when there is none. */
export function jsdoc(comment: string | undefined, indent: string): string {
  const lines = (comment ?? '')
    .split('\n')
    .map((l) => l.replace(/^ /, '').trimEnd().replaceAll('*/', '*\\/'));
  while (lines.length && !lines[0]) lines.shift();
  while (lines.length && !lines[lines.length - 1]) lines.pop();
  if (!lines.length) return '';
  const body = lines.map((l) => (l ? `${indent} * ${l}` : `${indent} *`)).join('\n');
  return `${indent}/**\n${body}\n${indent} */\n`;
}

export interface ClientContext {
  registry: Registry;
  annotation: DescExtension | undefined;
  /** Route of a generated proto file; throws for the rest. */
  resolve(file: string): Route;
}

/** `<file>.client.ts` for a proto file with services (design §4.2). */
export function emitClients(file: DescFile, ctx: ClientContext): string {
  const from = ctx.resolve(file.proto.name);
  const imports = new Map<string, Set<string>>();
  const use = (desc: DescMessage): string => {
    const spec = specifier(from, ctx.resolve(desc.file.proto.name));
    const name = tsName(desc);
    imports.set(spec, (imports.get(spec) ?? new Set()).add(name));
    return name;
  };
  const comments = new Map<string, string>();
  for (const loc of file.proto.sourceCodeInfo?.location ?? []) {
    const key = loc.path.join();
    if (!comments.has(key)) comments.set(key, loc.leadingComments);
  }

  const classes = file.services.map((service, s) => {
    const def = `${service.name}Definition`;
    imports.set(`./${from.base}.js`, (imports.get(`./${from.base}.js`) ?? new Set()).add(def));
    const members = service.methods.map((method, m) => {
      const doc = jsdoc(comments.get([6, s, 2, m].join()), '  ');
      return doc + emitMethod(method, def, ctx, use);
    });
    return (
      jsdoc(comments.get([6, s].join()), '') +
      `export class ${clientName(service)} extends YcClient {\n` +
      `  constructor(sdk: YcSdk) {\n    super(sdk, ${def});\n  }\n\n` +
      `${members.join('\n')}}\n`
    );
  });

  const lines = [...imports]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([spec, names]) => `import { ${[...names].sort().join(', ')} } from '${spec}';\n`);
  return (
    `// Code generated by @yc-sdk/codegen. DO NOT EDIT.\n// source: ${file.proto.name}\n\n` +
    `import { type CallOptions, YcClient, type YcOperation, type YcSdk } from '${coreRoot(from)}';\n` +
    `${lines.join('')}\n${classes.join('\n')}`
  );
}

function emitMethod(
  method: DescMethod,
  def: string,
  ctx: ClientContext,
  use: (desc: DescMessage) => string,
): string {
  const name = tsMethod(method);
  const ref = `${def}.methods.${name}`;
  const req = `${use(method.input)}.Input`;
  if (method.methodKind === 'server_streaming') {
    return member(
      name,
      `request: ${req}`,
      `AsyncIterable<${use(method.output)}>`,
      `this.serverStream(${ref}, request, options)`,
    );
  }
  if (method.methodKind === 'client_streaming') {
    return member(
      name,
      `requests: AsyncIterable<${req}>`,
      `Promise<${use(method.output)}>`,
      `this.clientStream(${ref}, requests, options)`,
    );
  }
  if (method.methodKind === 'bidi_streaming') {
    return member(
      name,
      `requests: AsyncIterable<${req}>`,
      `AsyncIterable<${use(method.output)}>`,
      `this.bidiStream(${ref}, requests, options)`,
    );
  }
  if (method.output.typeName === OPERATION) {
    const types = operationTypes(method, ctx.annotation, ctx.registry);
    if (!types) {
      const any = ctx.registry.getMessage('google.protobuf.Any');
      if (!any) throw new Error('google.protobuf.Any is missing from the descriptors');
      const a = use(any);
      return member(
        name,
        `request: ${req}`,
        `Promise<YcOperation<${a}, ${a}>>`,
        `this.operation(${ref}, request, options)`,
      );
    }
    const m = types.metadata && use(types.metadata);
    const r = types.response && use(types.response);
    const arg = [m && `metadata: ${m}`, r && `response: ${r}`].filter(Boolean).join(', ');
    return member(
      name,
      `request: ${req}`,
      `Promise<YcOperation<${m ?? 'undefined'}, ${r ?? 'void'}>>`,
      `this.operation(${ref}, request, options, {${arg ? ` ${arg} ` : ''}})`,
    );
  }
  let out = member(
    name,
    `request: ${req}`,
    `Promise<${use(method.output)}>`,
    `this.unary(${ref}, request, options)`,
  );
  const items = pageItems(method);
  if (items?.fieldKind === 'list' && items.listKind === 'message') {
    const item = use(items.message);
    out += `\n  /** Iterates over all items of \`${name}\`, requesting pages lazily. */\n`;
    out += member(
      `${name}All`,
      `request: Omit<${req}, 'pageToken'>`,
      `AsyncIterable<${item}>`,
      `this.paginate(${ref}, request, options, '${tsField(items)}')`,
    );
    if (hasResolveId(method, items)) {
      out += `\n  /** Resolves the ID of a resource by its exact name, using \`${name}\`. */\n`;
      out += member(
        'resolveId',
        `query: Omit<${req}, 'filter' | 'pageToken' | 'pageSize'> & { name: string }`,
        'Promise<string>',
        `this.resolveIdBy(${ref}, query, options, '${tsField(items)}')`,
      );
    }
  }
  return out;
}

function member(name: string, param: string, returns: string, body: string): string {
  return `  ${name}(${param}, options?: CallOptions): ${returns} {\n    return ${body};\n  }\n`;
}
