// Endpoint data of spec §6.2. Subproject 4 generates this file; the shape stays the same.

/** Proto prefix → endpoint id, or `host:port` for services missing from discovery. */
export const ENDPOINT_MAP: Readonly<Record<string, string>> = {
  'yandex.cloud.iam': 'iam',
  'yandex.cloud.operation': 'operation',
};

/** Endpoint id → `host:port`; the fallback when discovery at the default URL fails. */
export const ENDPOINT_SNAPSHOT: Readonly<Record<string, string>> = {
  iam: 'iam.api.cloud.yandex.net:443',
  operation: 'operation.api.cloud.yandex.net:443',
};
