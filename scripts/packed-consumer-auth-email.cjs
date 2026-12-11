'use strict';

// Packed-consumer check for the default auth email templates. Launched by
// absolute path with an unrelated empty directory as `cwd`, so the default
// paths must resolve from the INSTALLED package, never from the working
// directory or the workspace sources.

require('reflect-metadata');

const assert = require('node:assert/strict');
const { readFileSync, realpathSync } = require('node:fs');
const { dirname, isAbsolute, sep } = require('node:path');
const Handlebars = require('handlebars');
const {
  RocketsAuthNotificationService,
  rocketsAuthOptionsDefaultConfig,
} = require('@concepta/rockets-auth');

// Real path of the package this consumer installed. Comparing real paths
// rejects a template path that reaches the workspace through a symlink.
const installRoot = realpathSync(
  dirname(require.resolve('@concepta/rockets-auth/package.json')),
);
assert.ok(
  installRoot.includes(`${sep}node_modules${sep}@concepta${sep}rockets-auth`),
  `@concepta/rockets-auth resolved outside node_modules: ${installRoot}`,
);
const defaults = rocketsAuthOptionsDefaultConfig.useFactory();
const { templates } = defaults.email;

function render(fileName, context) {
  assert.ok(isAbsolute(fileName), `${fileName} is not absolute`);
  const realFileName = realpathSync(fileName);
  assert.ok(
    realFileName.startsWith(`${installRoot}${sep}`),
    `${realFileName} is not inside the installed package ${installRoot}`,
  );
  return Handlebars.compile(readFileSync(fileName, 'utf8'), {
    strict: false,
  })(context);
}

async function main() {
  // OTP — the exact context RocketsAuthNotificationService sends.
  const otp = render(templates.sendOtp.fileName, {
    passcode: 'OTP-PASSCODE-1',
    tokenUrl: 'https://app.test/OTP-PASSCODE-1',
  });
  assert.match(
    otp,
    /Your verification code is: <strong>OTP-PASSCODE-1<\/strong>/,
    'OTP does not show the passcode as its verification code',
  );
  assert.doesNotMatch(otp, /src=""/, 'OTP renders an empty logo');
  assert.doesNotMatch(otp, /expire on \./, 'OTP renders an empty expiry');

  // Invitation — the shape SendInvitationEmailHandler sends: the invitation
  // row spread, plus email / passcode / tokenExp / baseUrl / logo. No URL.
  const invitation = render(templates.invitation.fileName, {
    id: 'invitation-id',
    userId: 'user-id',
    code: 'INVITE-CODE-1',
    category: 'invitation',
    email: 'invitee@example.com',
    passcode: 'INVITE-PASSCODE-1',
    tokenExp: new Date('2030-01-01T00:00:00.000Z'),
    baseUrl: 'https://app.test',
    logo: templates.invitation.logo,
  });
  assert.match(invitation, /INVITE-CODE-1/);
  assert.match(invitation, /INVITE-PASSCODE-1/);
  assert.doesNotMatch(invitation, /href=""/, 'invitation renders an empty link');

  // Acceptance confirmation.
  const accepted = render(templates.invitationAccepted.fileName, {
    id: 'invitation-id',
    userId: 'user-id',
    code: 'INVITE-CODE-1',
    email: 'invitee@example.com',
    logo: templates.invitationAccepted.logo,
  });
  assert.match(accepted, /successfully accepted/);

  assert.equal(new Set([otp, invitation, accepted]).size, 3);

  // The exported sender, with a capturing mailer.
  const sendOtp = async (email) => {
    const sent = [];
    const service = new RocketsAuthNotificationService(
      { ...defaults, email: { ...defaults.email, ...email } },
      { sendMail: async (options) => void sent.push(options) },
    );
    await service.sendOtpEmail({ email: 'user@example.com', passcode: 'P-42' });
    assert.equal(sent.length, 1);
    return sent[0];
  };

  const formatted = await sendOtp({
    baseUrl: 'https://app.test',
    tokenUrlFormatter: (baseUrl, passcode) =>
      `${baseUrl}/verify?packed-consumer-formatter=${passcode}`,
  });
  assert.deepEqual(formatted.context, {
    passcode: 'P-42',
    tokenUrl: 'https://app.test/verify?packed-consumer-formatter=P-42',
  });
  assert.equal(formatted.template, templates.sendOtp.fileName);
  assert.match(render(formatted.template, formatted.context), /P-42/);

  const fallback = await sendOtp({
    baseUrl: 'https://app.test',
    tokenUrlFormatter: undefined,
  });
  assert.deepEqual(fallback.context, {
    passcode: 'P-42',
    tokenUrl: 'https://app.test/P-42',
  });

  console.log(
    `Rendered 3 default auth emails from the installed package (cwd ${process.cwd()}).`,
  );
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
