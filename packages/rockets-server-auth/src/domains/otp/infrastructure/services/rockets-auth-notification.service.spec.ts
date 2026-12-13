import { describe, it, expect } from 'vitest';
import type { EmailSendOptionsInterface } from '../../../../shared/email/email-send.interfaces';
import { RocketsAuthNotificationService } from './rockets-auth-notification.service';
import { rocketsAuthOptionsDefaultConfig } from '../../../../shared/config/rockets-auth-options-default.config';
import { RocketsAuthSettingsInterface } from '../../../../shared/interfaces/rockets-auth-settings.interface';

function send(
  email: Partial<RocketsAuthSettingsInterface['email']>,
): Promise<EmailSendOptionsInterface[]> {
  const defaults = rocketsAuthOptionsDefaultConfig.useFactory();
  const settings: RocketsAuthSettingsInterface = {
    ...defaults,
    email: { ...defaults.email, baseUrl: 'https://app.test/otp', ...email },
  };
  const sent: EmailSendOptionsInterface[] = [];
  const service = new RocketsAuthNotificationService(settings, {
    sendMail: async (options: EmailSendOptionsInterface) => {
      sent.push(options);
    },
  });
  return service
    .sendOtpEmail({ email: 'user@example.com', passcode: 'PASS-123' })
    .then(() => sent);
}

describe(RocketsAuthNotificationService.name, () => {
  it('delivers the configured tokenUrlFormatter result as context.tokenUrl', async () => {
    const [mail] = await send({
      tokenUrlFormatter: (baseUrl, passcode) =>
        `${baseUrl}?custom-formatter=${passcode}`,
    });
    expect(mail.context).toEqual({
      passcode: 'PASS-123',
      tokenUrl: 'https://app.test/otp?custom-formatter=PASS-123',
    });
  });

  it('falls back to `${baseUrl}/${passcode}` when no formatter is set', async () => {
    const [mail] = await send({ tokenUrlFormatter: undefined });
    expect(mail.context).toEqual({
      passcode: 'PASS-123',
      tokenUrl: 'https://app.test/otp/PASS-123',
    });
  });
});
