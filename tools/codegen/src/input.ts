import {
  type DescExtension,
  type DescField,
  type DescFile,
  type DescMessage,
  getOption,
  ScalarType,
} from '@bufbuild/protobuf';
import { tsField, tsName } from './names.js';

const WRAPPERS: Record<string, string> = {
  'google.protobuf.DoubleValue': 'number',
  'google.protobuf.FloatValue': 'number',
  'google.protobuf.Int64Value': 'bigint',
  'google.protobuf.UInt64Value': 'bigint',
  'google.protobuf.Int32Value': 'number',
  'google.protobuf.UInt32Value': 'number',
  'google.protobuf.BoolValue': 'boolean',
  'google.protobuf.StringValue': 'string',
  'google.protobuf.BytesValue': 'Uint8Array',
};

/** Messages ts-proto maps to plain TS types. */
const MAPPED: Record<string, string> = {
  ...WRAPPERS,
  'google.protobuf.Timestamp': 'Date',
  'google.protobuf.FieldMask': 'string[]',
  'google.protobuf.Struct': '{ [key: string]: any }',
  'google.protobuf.Value': 'any',
  'google.protobuf.ListValue': 'Array<any>',
};

const LONG = new Set([
  ScalarType.INT64,
  ScalarType.UINT64,
  ScalarType.SINT64,
  ScalarType.FIXED64,
  ScalarType.SFIXED64,
]);

function scalar(type: ScalarType): string {
  if (type === ScalarType.STRING) return 'string';
  if (type === ScalarType.BOOL) return 'boolean';
  if (type === ScalarType.BYTES) return 'Uint8Array';
  return LONG.has(type) ? 'bigint' : 'number';
}

function message(desc: DescMessage): string {
  return MAPPED[desc.typeName] ?? `${tsName(desc)}.Input`;
}

function mapOf(key: ScalarType, value: string): string {
  if (key === ScalarType.STRING) return `{ [key: string]: ${value} }`;
  if (key === ScalarType.BOOL) return `Map<boolean, ${value}>`;
  if (LONG.has(key)) return `Map<bigint, ${value}>`;
  return `{ [key: number]: ${value} }`;
}

/** Type of a field in `Input` (design §4.1). */
function fieldType(f: DescField): string {
  switch (f.fieldKind) {
    case 'scalar':
      return scalar(f.scalar);
    case 'enum':
      return tsName(f.enum);
    case 'message':
      return f.message.typeName in WRAPPERS
        ? `${message(f.message)} | undefined`
        : message(f.message);
    case 'list':
      if (f.listKind === 'scalar') return `${scalar(f.scalar)}[]`;
      return `${f.listKind === 'enum' ? tsName(f.enum) : message(f.message)}[]`;
    case 'map':
      if (f.mapKind === 'scalar') return mapOf(f.mapKey, scalar(f.scalar));
      return mapOf(f.mapKey, f.mapKind === 'enum' ? tsName(f.enum) : message(f.message));
  }
}

/** `export declare namespace Msg { type Input = ... }` for every message of the file, nested included. */
export function inputBlocks(file: DescFile, required: DescExtension | undefined): string {
  const blocks: string[] = [];
  const walk = (messages: DescMessage[]) => {
    for (const m of messages) {
      const keys = m.fields.map((f) => {
        const optional = !required || f.oneof || getOption(f, required) !== true;
        return `    ${tsField(f)}${optional ? '?' : ''}: ${fieldType(f)};\n`;
      });
      blocks.push(
        `export declare namespace ${tsName(m)} {\n  type Input = {\n${keys.join('')}  };\n}\n`,
      );
      walk(m.nestedMessages);
    }
  };
  walk(file.messages);
  return blocks.join('\n');
}
