import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FileRegistry } from '@bufbuild/protobuf';
import { buildImage, loadRegistry, runTsProto } from './buf.js';

/** Compiles tools/codegen/fixtures and runs ts-proto over them. For tests. */
export function compileFixtures(): { registry: FileRegistry; tsProto: Map<string, string> } {
  const tmp = mkdtempSync(join(tmpdir(), 'codegen-test-'));
  try {
    const fixtures = fileURLToPath(new URL('../fixtures', import.meta.url));
    const image = buildImage(fixtures, [{ path: '.' }], tmp);
    return { registry: loadRegistry(image), tsProto: runTsProto(image, tmp) };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
