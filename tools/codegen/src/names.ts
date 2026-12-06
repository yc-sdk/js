import type { DescEnum, DescField, DescMessage, DescMethod, DescService } from '@bufbuild/protobuf';

// ts-proto's naming rules. Generated code refers to ts-proto's symbols by these names, so they must
// match its output exactly; names.test.ts checks them against real ts-proto output.

function snakeToCamel(s: string): string {
  const hasLowerCase = /[a-z]/.test(s);
  return s
    .split('_')
    .map((word, i) => {
      const w = hasLowerCase ? word : word.toLowerCase();
      return i === 0 ? w : w.charAt(0).toUpperCase() + w.slice(1);
    })
    .join('');
}

function maybeSnakeToCamel(s: string): string {
  return s.includes('_') ? snakeToCamel(s) : s;
}

/** TS name of a message or enum: `Outer_Inner`, each part camel-cased; `Date` → `DateMessage`. */
export function tsName(desc: DescMessage | DescEnum): string {
  const pkg = desc.file.proto.package;
  const rel = pkg ? desc.typeName.slice(pkg.length + 1) : desc.typeName;
  const name = rel.split('.').map(maybeSnakeToCamel).join('_');
  return name === 'Date' || name === 'Function' ? `${name}Message` : name;
}

/** Property name of a field in ts-proto interfaces. */
export function tsField(field: DescField): string {
  return maybeSnakeToCamel(field.name);
}

/** Key of a method in a ts-proto generic service definition (and our client method name). */
export function tsMethod(method: DescMethod): string {
  return method.name.charAt(0).toLowerCase() + method.name.slice(1);
}

/** `XxxService` → `XxxClient`, otherwise `<Name>Client` (design §4.2). */
export function clientName(service: DescService): string {
  return `${service.name.replace(/Service$/, '')}Client`;
}
