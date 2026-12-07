import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AppConfig } from '@/config/configuration';
import {
  SMTP_TRANSPORT_FACTORY,
  smtpFailure,
  type SmtpTransport,
  type SmtpTransportFactory,
} from '@/mailer/smtp-transport';

export interface MailMessage {
  to: string;
  subject: string;
  html: string;
  text: string;
}

/**
 * Sends this service's own mail over SMTP (`MAIL_SMTP_*`). In production that
 * is Cosmos's own send-only mail server on the same host, so there is no
 * third-party sending quota; the per-door limits (one code a minute and so on)
 * are this service's own.
 *
 * It exists so that nothing a wallet does depends on the developer platform
 * being up: sign-in codes and recovery codes used to be posted there to be
 * delivered, which made the platform — the piece with the worst uptime — a
 * hard dependency of every sign-in. The platform keeps its own mailer for its
 * own mail (invitations, KYC terms); this one is not shared with it.
 */
@Injectable()
export class MailerService {
  private readonly logger = new Logger(MailerService.name);
  private smtp: SmtpTransport | null = null;

  constructor(
    private readonly config: ConfigService<AppConfig, true>,
    @Inject(SMTP_TRANSPORT_FACTORY)
    private readonly smtpFactory: SmtpTransportFactory,
  ) {}

  private get settings() {
    return this.config.get('mail', { infer: true });
  }

  /** Whether a sender is configured. A door that needs mail reports itself off without one. */
  get configured(): boolean {
    const { smtp, from } = this.settings;
    return Boolean(from && smtp.host);
  }

  /**
   * Send one message, or throw.
   *
   * Only the error code and the SMTP reply code are logged (`smtpFailure`), and
   * neither the server's own error nor its text is rethrown: both can carry the
   * recipient's address, and every caller's only decision is retry-or-refuse.
   */
  async send(msg: MailMessage): Promise<void> {
    if (!this.configured) {
      throw new Error('No mail sender is configured.');
    }
    try {
      await this.viaSmtp(msg);
    } catch (error) {
      const failure = smtpFailure(error);
      this.logger.error(`mail: send failed: ${failure}`);
      throw new Error('The email could not be sent.', {
        // The caught error can carry the recipient's address: only its codes are kept.
        // eslint-disable-next-line preserve-caught-error
        cause: new Error(failure),
      });
    }
  }

  private async viaSmtp(msg: MailMessage): Promise<void> {
    const { smtp, from, timeoutMs } = this.settings;
    // One transport per process: it pools the connection between sends.
    this.smtp ??= this.smtpFactory({ ...smtp, timeoutMs });
    await this.smtp.sendMail({ from, ...msg });
  }
}
