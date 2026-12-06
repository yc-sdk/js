import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DescFile, DescMethod } from '@bufbuild/protobuf';
import { emitClients, hasResolveId, jsdoc, operationTypes, pageItems } from './client.js';
import { route } from './layout.js';
import { compileFixtures } from './testing.js';

const { registry } = compileFixtures();
const annotation = registry.getExtension('yandex.cloud.api.operation');
const widget = (name: string) => method('yandex.cloud.demo.v1.WidgetService', name);

function method(service: string, name: string): DescMethod {
  const found = registry.getService(service)?.methods.find((m) => m.name === name);
  assert.ok(found, `${service}.${name}`);
  return found;
}

test('operationTypes: full and relative names, Empty, no metadata, no annotation', () => {
  const types = (name: string) => {
    const t = operationTypes(widget(name), annotation, registry);
    return t && { metadata: t.metadata?.typeName, response: t.response?.typeName };
  };
  assert.deepEqual(types('Create'), {
    metadata: 'yandex.cloud.demo.v1.WidgetMetadata',
    response: 'yandex.cloud.demo.v1.Widget',
  });
  assert.deepEqual(types('Update'), {
    metadata: 'yandex.cloud.demo.v1.WidgetMetadata',
    response: undefined,
  });
  assert.deepEqual(types('Delete'), {
    metadata: undefined,
    response: 'yandex.cloud.demo.v1.Thing',
  });
  assert.equal(types('Move'), undefined);
});

test('operationTypes: unknown type throws', () => {
  assert.throws(
    () => operationTypes(method('yandex.cloud.bad.v1.BadService', 'Create'), annotation, registry),
    /BadService\.Create: operation type "NoSuchType" not found/,
  );
});

test('operationTypes: annotation without response throws', () => {
  assert.throws(
    () =>
      operationTypes(method('yandex.cloud.bad.v1.BadService', 'NoResponse'), annotation, registry),
    /BadService\.NoResponse: operation annotation has no response/,
  );
});

test('pageItems: paginated methods and the negatives', () => {
  assert.equal(pageItems(widget('List'))?.name, 'widgets');
  assert.equal(pageItems(widget('ListThings'))?.name, 'things'); // int32 page_size; a map is not a list
  assert.equal(pageItems(widget('ListTwo')), undefined); // two repeated fields
  assert.equal(pageItems(widget('ListNoToken')), undefined); // no next_page_token
  assert.equal(pageItems(widget('Watch')), undefined); // streaming
  assert.equal(pageItems(widget('ListPaged')), undefined); // returns an operation
});

test('hasResolveId: only `List` with `filter` and items having `id` + `name`', () => {
  assert.equal(hasResolveId(widget('List'), pageItems(widget('List'))), true);
  assert.equal(hasResolveId(widget('ListOperations'), pageItems(widget('ListOperations'))), false);
  const list = (service: string) => method(`yandex.cloud.demo.v1.${service}`, 'List');
  assert.equal(hasResolveId(list('GadgetService'), pageItems(list('GadgetService'))), false); // no filter
  assert.equal(hasResolveId(list('GizmoService'), pageItems(list('GizmoService'))), false); // no id/name
  const bad = method('yandex.cloud.bad.v1.BadService', 'List');
  assert.throws(() => hasResolveId(bad, pageItems(bad)), /List request has a "name" field/);
});

test('jsdoc', () => {
  assert.equal(jsdoc(undefined, ''), '');
  assert.equal(jsdoc(' \n', ''), '');
  assert.equal(
    jsdoc(' One.\n\n Two */ end.\n', '  '),
    '  /**\n   * One.\n   *\n   * Two *\\/ end.\n   */\n',
  );
});

test('emitClients: imports, class, every call kind and helper', () => {
  const file = registry.getFile('yandex/cloud/demo/v1/widget_service.proto') as DescFile;
  const resolve = (f: string) => {
    const r = route(f);
    if (!r) throw new Error(`${f} is not generated`);
    return r;
  };
  const src = emitClients(file, { registry, annotation, resolve });
  for (const line of [
    "import { type CallOptions, YcClient, type YcOperation, type YcSdk } from '@yc-sdk/core';",
    "import { Thing } from './types.js';",
    "import { GadgetServiceDefinition, GetWidgetRequest, GizmoServiceDefinition, ListMetadataResponse, ListNoTokenResponse, ListThingsRequest, ListThingsResponse, ListTwoResponse, ListWidgetsRequest, ListWidgetsResponse, RecognizerDefinition, Widget, WidgetMetadata, WidgetServiceDefinition } from './widget_service.js';",
    "import { Any } from '@yc-sdk/core/google/protobuf';",
    '/**\n * Manages widgets.\n * Second line with a *\\/ inside.\n */\nexport class WidgetClient extends YcClient {',
    '  constructor(sdk: YcSdk) {\n    super(sdk, WidgetServiceDefinition);\n  }',
    '  /**\n   * Returns a widget.\n   */\n  get(request: GetWidgetRequest.Input, options?: CallOptions): Promise<Widget> {\n    return this.unary(WidgetServiceDefinition.methods.get, request, options);\n  }',
    "  /** Iterates over all items of `list`, requesting pages lazily. */\n  listAll(request: Omit<ListWidgetsRequest.Input, 'pageToken'>, options?: CallOptions): AsyncIterable<Widget> {\n    return this.paginate(WidgetServiceDefinition.methods.list, request, options, 'widgets');\n  }",
    "  /** Resolves the ID of a resource by its exact name, using `list`. */\n  resolveId(query: Omit<ListWidgetsRequest.Input, 'filter' | 'pageToken' | 'pageSize'> & { name: string }, options?: CallOptions): Promise<string> {\n    return this.resolveIdBy(WidgetServiceDefinition.methods.list, query, options, 'widgets');\n  }",
    "  listOperationsAll(request: Omit<ListWidgetsRequest.Input, 'pageToken'>, options?: CallOptions): AsyncIterable<Widget> {",
    'Promise<YcOperation<WidgetMetadata, Widget>> {\n    return this.operation(WidgetServiceDefinition.methods.create, request, options, { metadata: WidgetMetadata, response: Widget });',
    'Promise<YcOperation<WidgetMetadata, void>> {\n    return this.operation(WidgetServiceDefinition.methods.update, request, options, { metadata: WidgetMetadata });',
    'Promise<YcOperation<undefined, Thing>> {\n    return this.operation(WidgetServiceDefinition.methods.delete, request, options, { response: Thing });',
    'Promise<YcOperation<Any, Any>> {\n    return this.operation(WidgetServiceDefinition.methods.move, request, options);',
    '  watch(request: ListWidgetsRequest.Input, options?: CallOptions): AsyncIterable<ListWidgetsResponse> {\n    return this.serverStream(',
    '  upload(requests: AsyncIterable<Widget.Input>, options?: CallOptions): Promise<Widget> {\n    return this.clientStream(',
    '  chat(requests: AsyncIterable<Widget.Input>, options?: CallOptions): AsyncIterable<Widget> {\n    return this.bidiStream(',
    'export class RecognizerClient extends YcClient {',
  ]) {
    assert.ok(src.includes(line), line);
  }
  assert.doesNotMatch(src, /listTwoAll|listNoTokenAll|watchAll|listPagedAll/);
  assert.equal(src.split('resolveId(query').length, 2); // only WidgetService.List qualifies
});
