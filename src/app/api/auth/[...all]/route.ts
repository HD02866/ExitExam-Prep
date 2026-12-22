import { NextResponse, type NextRequest } from 'next/server';
import { auth } from '@/lib/auth';
import { toNextJsHandler } from 'better-auth/next-js';

export const runtime = 'nodejs';

const MAX_AUTH_BODY_BYTES = 64 * 1024;
const betterAuthHandler = toNextJsHandler(auth);

export const GET = betterAuthHandler.GET;

export async function POST(request: NextRequest) {
  const rawLen = request.headers.get('content-length');
  if (rawLen) {
    const parsed = Number.parseInt(rawLen, 10);
    if (Number.isFinite(parsed) && parsed > MAX_AUTH_BODY_BYTES) {
      return NextResponse.json(
        { error: 'Request payload exceeds allowed size limit.' },
        { status: 413 }
      );
    }
  }

  if (request.body) {
    const reader = request.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > MAX_AUTH_BODY_BYTES) {
          await reader.cancel().catch(() => undefined);
          return NextResponse.json(
            { error: 'Request payload exceeds allowed size limit.' },
            { status: 413 }
          );
        }
        chunks.push(value);
      }
    }

    const combined = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      combined.set(chunk, offset);
      offset += chunk.byteLength;
    }

    const boundedRequest = new Request(request.url, {
      method: request.method,
      headers: request.headers,
      body: combined,
    });

    return betterAuthHandler.POST(boundedRequest);
  }

  return betterAuthHandler.POST(request);
}
