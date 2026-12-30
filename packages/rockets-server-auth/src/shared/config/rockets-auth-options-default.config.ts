import { join } from 'node:path';
import type { FactoryProvider } from '@nestjs/common';

import { RocketsAuthSettingsInterface } from '../interfaces/rockets-auth-settings.interface';
import { ROCKETS_AUTH_OTP_ASSIGNMENT } from '../constants/rockets-auth.constants';

/**
 * Token of the provider holding the auth module's default settings —
 * distinct from `ROCKETS_AUTH_MODULE_OPTIONS_DEFAULT_SETTINGS_TOKEN`, which
 * is the resolved settings the rest of the module injects.
 */
export const ROCKETS_AUTH_SETTINGS_DEFAULTS_TOKEN =
  'ROCKETS_AUTH_SETTINGS_DEFAULTS_TOKEN';

/**
 * Absolute path of a default email template. The templates ship as source
 * assets under `src/assets/` (see `files` in package.json). This file sits
 * three directories below the package root in both layouts
 * (`src/shared/config` in the workspace, `dist/shared/config` in an npm
 * install), so the root is reached from `__dirname`, independent of the
 * application's working directory.
 *
 * Deliberately no `require.resolve` of this package: this factory runs on
 * every boot, and an application bundled into a single file has no
 * `node_modules/@concepta/rockets-auth` to resolve, so a lookup here would
 * crash it at startup even when it supplies its own templates. A bundled
 * application that wants the defaults copies `src/assets/` next to its
 * bundle and points `fileName` at the copies.
 */
const defaultAsset = (...segments: string[]): string =>
  join(__dirname, '..', '..', '..', 'src', 'assets', ...segments);

/**
 * Authentication combined configuration
 *
 * This combines all authentication-related configurations into a single namespace.
 */
export const rocketsAuthOptionsDefaultConfig = {
  provide: ROCKETS_AUTH_SETTINGS_DEFAULTS_TOKEN,
  useFactory: (): RocketsAuthSettingsInterface => {
    return {
      role: {
        adminRoleName: process.env?.ADMIN_ROLE_NAME ?? 'admin',
        defaultUserRoleName: process.env?.DEFAULT_USER_ROLE_NAME ?? 'user',
      },
      email: {
        from: process.env?.EMAIL_FROM ?? '',
        baseUrl: process.env?.EMAIL_BASE_URL ?? '',
        tokenUrlFormatter: (baseUrl: string, passcode: string) => {
          return `${baseUrl}/${passcode}`;
        },
        templates: {
          sendOtp: {
            fileName: defaultAsset('templates', 'email', 'otp.template.hbs'),
            subject: 'Your One Time Password',
          },
          invitation: {
            logo: '',
            fileName: defaultAsset('invitation.template.hbs'),
            subject: 'You have been invited',
          },
          invitationAccepted: {
            logo: '',
            fileName: defaultAsset('invitation-accepted.template.hbs'),
            subject: 'Invitation Accepted',
          },
        },
      },
      otp: {
        assignment: ROCKETS_AUTH_OTP_ASSIGNMENT,
        category: 'auth-login',
        type: 'uuid',
        expiresIn: '1h',
      },
    };
  },
} satisfies FactoryProvider<RocketsAuthSettingsInterface>;
