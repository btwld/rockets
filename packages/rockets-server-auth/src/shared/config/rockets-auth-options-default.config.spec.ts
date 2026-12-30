import { existsSync } from 'node:fs';
import Module from 'node:module';
import { isAbsolute } from 'node:path';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { rocketsAuthOptionsDefaultConfig } from './rockets-auth-options-default.config';

describe('rocketsAuthOptionsDefaultConfig', () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('falls back to "admin" / "user" role names when env vars unset', () => {
    delete process.env.ADMIN_ROLE_NAME;
    delete process.env.DEFAULT_USER_ROLE_NAME;
    const cfg = rocketsAuthOptionsDefaultConfig.useFactory();
    expect(cfg.role).toEqual({
      adminRoleName: 'admin',
      defaultUserRoleName: 'user',
    });
  });

  it('reads ADMIN_ROLE_NAME and DEFAULT_USER_ROLE_NAME from env', () => {
    process.env.ADMIN_ROLE_NAME = 'super';
    process.env.DEFAULT_USER_ROLE_NAME = 'member';
    const cfg = rocketsAuthOptionsDefaultConfig.useFactory();
    expect(cfg.role).toEqual({
      adminRoleName: 'super',
      defaultUserRoleName: 'member',
    });
  });

  it('exposes default OTP settings', () => {
    const cfg = rocketsAuthOptionsDefaultConfig.useFactory();
    expect(cfg.otp).toMatchObject({
      category: 'auth-login',
      type: 'uuid',
      expiresIn: '1h',
    });
  });

  it('exposes email template and tokenUrlFormatter', () => {
    const cfg = rocketsAuthOptionsDefaultConfig.useFactory();
    expect(cfg.email?.templates).toBeDefined();
    expect(cfg.email?.tokenUrlFormatter?.('https://x', 'CODE')).toBe(
      'https://x/CODE',
    );
  });

  it('points every default template at a shipped, absolute asset path', () => {
    const { templates } = rocketsAuthOptionsDefaultConfig.useFactory().email;
    const fileNames = [
      templates.sendOtp.fileName,
      templates.invitation.fileName,
      templates.invitationAccepted.fileName,
    ];
    expect(new Set(fileNames).size).toBe(3);
    for (const fileName of fileNames) {
      expect(isAbsolute(fileName)).toBe(true);
      expect(existsSync(fileName)).toBe(true);
    }
  });

  it('builds the defaults without resolving its own package by name', () => {
    // A single-file bundle has no `node_modules/@concepta/rockets-auth`, and
    // this factory runs on every boot — even when the app brings its own
    // templates. Any module lookup here would crash such an app at startup.
    const resolveFilename = vi
      .spyOn(
        Module as unknown as {
          _resolveFilename: (...args: unknown[]) => string;
        },
        '_resolveFilename',
      )
      .mockImplementation((request) => {
        throw new Error(`unexpected module lookup: ${String(request)}`);
      });
    try {
      expect(() => rocketsAuthOptionsDefaultConfig.useFactory()).not.toThrow();
    } finally {
      resolveFilename.mockRestore();
    }
  });
});
