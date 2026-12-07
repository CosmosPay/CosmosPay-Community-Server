import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AppConfig } from '@/config/configuration';
import { MailerService } from '@/mailer/mailer.service';
import { smtpFailure } from '@/mailer/smtp-transport';

const MSG = {
  to: 'ada@example.com',
  subject: 's',
  html: '<p>h</p>',
  text: 't',
};

const SMTP = {
  host: '127.0.0.1',
  port: 587,
  secure: false,
  user: 'cs@mailing.example.com',
  pass: 'p',
};

function makeService(mail: Partial<AppConfig['mail']> = {}) {
  const config = {
    get: jest.fn().mockReturnValue({
      smtp: SMTP,
      from: 'Cosmos <wallet@example.com>',
      timeoutMs: 1000,
      ...mail,
    }),
  } as unknown as ConfigService<AppConfig, true>;
  const transport = { sendMail: jest.fn().mockResolvedValue({}) };
  const factory = jest.fn().mockReturnValue(transport);
  return { service: new MailerService(config, factory), transport, factory };
}

describe('MailerService', () => {
  afterEach(() => jest.restoreAllMocks());

  it('is configured with a sender and an SMTP host', () => {
    expect(makeService().service.configured).toBe(true);
    expect(
      makeService({ smtp: { ...SMTP, host: '' } }).service.configured,
    ).toBe(false);
    expect(makeService({ from: '' }).service.configured).toBe(false);
  });

  it('sends through SMTP with the configured sender, reusing one transport', async () => {
    const { service, transport, factory } = makeService();

    await service.send(MSG);
    await service.send(MSG);

    expect(factory).toHaveBeenCalledTimes(1);
    expect(factory).toHaveBeenCalledWith({ ...SMTP, timeoutMs: 1000 });
    expect(transport.sendMail).toHaveBeenCalledTimes(2);
    expect(transport.sendMail).toHaveBeenCalledWith({
      from: 'Cosmos <wallet@example.com>',
      ...MSG,
    });
  });

  it('never calls an HTTP mail API', async () => {
    global.fetch = jest.fn();
    await makeService().service.send(MSG);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('throws a generic error, never the server detail', async () => {
    const { service, transport } = makeService();
    transport.sendMail.mockRejectedValue(
      new Error('535 5.7.8 auth failed for cs@mailing.example.com'),
    );
    await expect(service.send(MSG)).rejects.toThrow(
      /^The email could not be sent\.$/,
    );
  });

  /* A refused recipient comes back with its address in the message and the response. */
  it('logs and keeps only the error code and the reply code', async () => {
    const log = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    const { service, transport } = makeService();
    transport.sendMail.mockRejectedValue(
      Object.assign(
        new Error(
          "Can't send mail - all recipients were rejected: 550 5.1.1 <ada@example.com>",
        ),
        {
          code: 'EENVELOPE',
          responseCode: 550,
          response: '550 5.1.1 <ada@example.com>: Recipient address rejected',
          rejected: ['ada@example.com'],
        },
      ),
    );

    const error = (await service.send(MSG).catch((e: unknown) => e)) as Error;

    expect(log).toHaveBeenCalledWith(
      'mail: send failed: smtp failed: EENVELOPE 550',
    );
    expect(JSON.stringify(log.mock.calls)).not.toContain('ada@example.com');
    expect((error.cause as Error).message).toBe('smtp failed: EENVELOPE 550');
    expect(
      JSON.stringify({ message: error.message, cause: String(error.cause) }),
    ).not.toContain('ada@example.com');
  });

  it('reads nothing but a code and a numeric reply from an error', () => {
    expect(
      smtpFailure({ code: '<ada@example.com>', responseCode: '550 x' }),
    ).toBe('smtp failed: UNKNOWN -');
    expect(smtpFailure('ECONNREFUSED ada@example.com')).toBe(
      'smtp failed: UNKNOWN -',
    );
  });

  it('refuses to send when unconfigured, without opening a transport', async () => {
    const { service, factory } = makeService({ smtp: { ...SMTP, host: '' } });
    await expect(service.send(MSG)).rejects.toThrow();
    expect(factory).not.toHaveBeenCalled();
  });
});
