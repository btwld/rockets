import { describe, expect, it } from 'vitest';
import type { ExecutionContext } from '@nestjs/common';
import { getAppContext } from '@concepta/nestjs-core';
import { RowScopeCtx } from '@concepta/nestjs-repository';
import { RowScopeOverlay } from './row-scope.overlay';

function httpContext(request: object): ExecutionContext {
  return {
    getType: () => 'http',
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

describe('RowScopeOverlay', () => {
  const overlay = new RowScopeOverlay((user) => ({
    dealerIds: (user.claims as { dealers?: string[] } | undefined)?.dealers,
  }));

  it('attaches the resolved scope for an authenticated user', () => {
    const request = { user: { id: 'u1', claims: { dealers: ['d1'] } } };
    overlay.attach(httpContext(request));

    expect({ ...getAppContext(request).with(RowScopeCtx) }).toEqual({
      dealerIds: ['d1'],
    });
  });

  it('attaches an empty scope when nobody is authenticated', () => {
    const request = {};
    overlay.attach(httpContext(request));

    expect({ ...getAppContext(request).with(RowScopeCtx) }).toEqual({});
  });

  it('does nothing outside HTTP, where there is no request', () => {
    const rpc = {
      getType: () => 'rpc',
      switchToHttp: () => ({ getRequest: () => undefined }),
    } as unknown as ExecutionContext;

    expect(() => overlay.attach(rpc)).not.toThrow();
  });
});
