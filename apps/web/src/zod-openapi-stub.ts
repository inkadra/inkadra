import type { z } from 'zod';

/**
 * Browser stub for `@asteasolutions/zod-to-openapi`: the web app validates with Zod and never
 * generates OpenAPI documents, so `.openapi(...)` only needs to pass the schema through.
 */
export function extendZodWithOpenApi(zod: typeof z) {
  const proto = zod.ZodType.prototype as { openapi?: (...args: unknown[]) => unknown };
  if (typeof proto.openapi === 'undefined') {
    proto.openapi = function () {
      return this;
    };
  }
}
