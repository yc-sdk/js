import { singleFlight } from './async.js';
import { ENDPOINT_MAP, ENDPOINT_SNAPSHOT } from './endpoint-data.js';
import { YcError } from './errors.js';
import type { Logger } from './logger.js';

export const DEFAULT_DISCOVERY_URL = 'api.cloud.yandex.net:443';

/** Steps 1–2 of the algorithm give either an address or an endpoint id to look up. */
export type Route = { address: string } | { id: string };

export interface ResolverOptions {
  overrides?: Record<string, string>;
  discoveryUrl: string;
  logger: Logger;
  /** `ApiEndpointService.List` at `discoveryUrl`: endpoint id → address. */
  discover(signal: AbortSignal): Promise<Map<string, string>>;
  map?: Readonly<Record<string, string>>;
  snapshot?: Readonly<Record<string, string>>;
}

const matches = (name: string, prefix: string) => name === prefix || name.startsWith(`${prefix}.`);

/** Endpoint resolution of spec §6.1. */
export class Resolver {
  readonly #overrides: Record<string, string>;
  readonly #map: Readonly<Record<string, string>>;
  readonly #discoveryUrl: string;
  readonly #discover: (signal?: AbortSignal) => Promise<Map<string, string>>;
  #ids: Map<string, string> | undefined;

  constructor(options: ResolverOptions) {
    const { discoveryUrl, logger, snapshot = ENDPOINT_SNAPSHOT } = options;
    this.#overrides = options.overrides ?? {};
    this.#map = options.map ?? ENDPOINT_MAP;
    this.#discoveryUrl = discoveryUrl;
    this.#discover = singleFlight(async (signal) => {
      try {
        this.#ids = await options.discover(signal);
      } catch (err) {
        if (discoveryUrl !== DEFAULT_DISCOVERY_URL) {
          throw new YcError(`endpoint discovery at ${discoveryUrl} failed: ${String(err)}`, {
            cause: err,
          });
        }
        logger.warn(
          `endpoint discovery at ${discoveryUrl} failed, using the endpoint snapshot built into @yc-sdk/core`,
          { error: String(err) },
        );
        this.#ids = new Map(Object.entries(snapshot));
      }
      return this.#ids;
    });
  }

  /** Steps 1–2, memory only: overrides (longest prefix), then the static map (prefix walk). */
  route(service: string, method: string): Route | undefined {
    const name = `${service}.${method}`;
    let best: string | undefined;
    for (const prefix of Object.keys(this.#overrides)) {
      if (matches(name, prefix) && (best === undefined || prefix.length > best.length))
        best = prefix;
    }
    if (best !== undefined) return { address: this.#overrides[best] };
    // Discovery itself is served at discoveryUrl, not through the map (§6.1 step 3).
    if (matches(name, 'yandex.cloud.endpoint')) return { address: this.#discoveryUrl };
    for (
      let prefix = name;
      prefix;
      prefix = prefix.slice(0, Math.max(0, prefix.lastIndexOf('.')))
    ) {
      if (!Object.hasOwn(this.#map, prefix)) continue;
      const value = this.#map[prefix];
      return value.includes(':') ? { address: value } : { id: value };
    }
    return undefined;
  }

  /** `route()` or a `YcError` with a hint about `endpoints.overrides`. */
  require(service: string, method: string): Route {
    const route = this.route(service, method);
    if (!route) {
      throw new YcError(
        `no endpoint for ${service}/${method}: set endpoints.overrides['${service}'] = 'host:port'`,
      );
    }
    return route;
  }

  /** Steps 3–4: an id → address through discovery (or the snapshot fallback). */
  async address(route: Route, signal?: AbortSignal): Promise<string> {
    if ('address' in route) return route.address;
    const ids = this.#ids ?? (await this.#discover(signal));
    const address = ids.get(route.id);
    if (address === undefined) {
      throw new YcError(
        `endpoint id "${route.id}" is not in the discovery response from ${this.#discoveryUrl}`,
      );
    }
    return address;
  }
}
