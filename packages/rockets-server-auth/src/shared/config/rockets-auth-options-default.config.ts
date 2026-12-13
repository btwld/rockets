import { dirname, join } from 'node:path';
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
 * assets under `src/assets/` (see `files` in package.json) and are located
 * from the package's own exported `package.json`, so they resolve in both
 * the workspace and an npm install — independent of the application's
 * working directory.
 */
const defaultAsset = (...segments: string[]): string =>
  join(
    dirname(require.resolve('@concepta/rockets-auth/package.json')),
    'src',
    'assets',
    ...segments,
  );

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
