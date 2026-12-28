import { createReadStream } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { pipeline } from 'node:stream/promises';
import { ApiRouteError } from './http-api-helpers';
import { serveJson } from './server-helpers';
import { createReleaseStore, parsePublication, parseTarget, ReleaseError } from './flclash-ota-store';

type Context = { request: IncomingMessage; response: ServerResponse; url: URL };

function privateHandler(handle: (context: Context) => Promise<void>) {
  return async (context: Context) => {
    context.response.setHeader('Cache-Control', 'private, no-store');
    try {
      await handle(context);
    } catch (error) {
      if (error instanceof ReleaseError) throw new ApiRouteError(error.statusCode, error.code, error.message);
      throw error;
    }
  };
}

export function createFlClashOtaHandlers(root: string) {
  const store = createReleaseStore(root);
  return {
    publish: privateHandler(async ({ request, response, url }) => {
      const { target, payload } = parsePublication(url.searchParams);
      const release = await store.publish(target, payload, request);
      serveJson(response, { ok: true, release }, 201);
    }),
    query: privateHandler(async ({ response, url }) => {
      const release = await store.query(parseTarget(url.searchParams));
      serveJson(response, { ok: true, release });
    }),
    artifact: privateHandler(async ({ response, url }) => {
      const { path, sizeBytes } = await store.artifact(parseTarget(url.searchParams));
      response.setHeader('Content-Type', 'application/octet-stream');
      response.setHeader('Content-Length', sizeBytes);
      await pipeline(createReadStream(path), response);
    }),
  };
}
