import { Injectable, Logger } from '@nestjs/common';
import {
  CHECKOUT_METHODS,
  type CheckoutLocalCurrency,
  type PluginCheckoutMethod,
} from '@/checkout-sessions/checkout-sessions.constants';
import type { GatewayConsumer } from '@/common/interfaces/gateway-consumer.interface';
import type { StellarNetwork } from '@/config/configuration';

/**
 * The extension point between checkout sessions (core) and the native plugins
 * that serve their other ways to pay. A plugin registers a
 * {@link CheckoutMethodProvider} from `onModuleInit`; the session service asks
 * every registered one to offer itself on a new session, records where the
 * buyer pays it, and tells the others to withdraw once one method completed
 * the session. A plugin completes a session through the
 * {@link CheckoutSessionLedger} the session service registers here, so it
 * needs this module alone (no controllers: importing it moves no route). The
 * core knows no plugin.
 */

/** How a session stands, for a plugin deciding what a payment it found means. */
export interface CheckoutSessionCompletion {
  /** As read now: `open`, `completed` or `expired`. */
  status: string;
  completedMethod: string | null;
  completedReference: string | null;
}

/** What a plugin may do to a session: complete it with its method, and read how it ended. */
export interface CheckoutSessionLedger {
  /**
   * Completes the session with `method`, unless another method completed it
   * first (false then). `reference` is the method's own id of the payment.
   */
  completeByMethod(
    sessionId: string,
    method: PluginCheckoutMethod,
    reference: string,
  ): Promise<boolean>;
  /** Null when no session has this id. */
  completionOf(sessionId: string): Promise<CheckoutSessionCompletion | null>;
}

/** What a provider decides an offer on: the session's terms, once its intent exists. */
export interface CheckoutSessionOfferTerms {
  id: string;
  /** The local id of the merchant's consumer. Never published. */
  consumerId: string;
  network: StellarNetwork;
  /** The price in local money; null when the merchant gave none. */
  localAmount: string | null;
  localCurrency: CheckoutLocalCurrency | null;
  description: string | null;
  successUrl: string | null;
  cancelUrl: string | null;
  expiresAt: Date;
}

/** Where the buyer pays an offered method. */
export interface CheckoutMethodOffer {
  url: string;
}

/** A way to pay a session that a plugin serves. */
export interface CheckoutMethodProvider {
  readonly method: PluginCheckoutMethod;
  /**
   * Offers the method on a session: where the buyer pays it, or null when it
   * cannot charge this session (no local price, the merchant has no account,
   * another currency). Called once per session, again on a replay that finds
   * it missing; a throw is logged and the session goes on without it.
   */
  offer(
    session: CheckoutSessionOfferTerms,
    consumer: GatewayConsumer,
  ): Promise<CheckoutMethodOffer | null>;
  /**
   * The session ended another way (paid by another method, or expired): make
   * the method unpayable where the provider can. Best effort, never awaited
   * by a buyer's request beyond its own failure, which is logged.
   */
  withdraw(sessionId: string): Promise<void>;
}

@Injectable()
export class CheckoutMethods {
  private readonly logger = new Logger(CheckoutMethods.name);
  private readonly providers = new Map<
    PluginCheckoutMethod,
    CheckoutMethodProvider
  >();
  private ledgerOf: CheckoutSessionLedger | null = null;

  /** Called once by the session service: what plugins complete sessions through. */
  registerLedger(ledger: CheckoutSessionLedger): void {
    if (this.ledgerOf) {
      throw new Error('A checkout session ledger is registered twice.');
    }
    this.ledgerOf = ledger;
  }

  /** The session service; throws before it registered (never once the app is serving). */
  ledger(): CheckoutSessionLedger {
    if (!this.ledgerOf) {
      throw new Error('No checkout session ledger is registered.');
    }
    return this.ledgerOf;
  }

  register(provider: CheckoutMethodProvider): void {
    if (this.providers.has(provider.method)) {
      throw new Error(
        `Checkout method "${provider.method}" is registered twice: two plugins cannot serve the same method.`,
      );
    }
    this.providers.set(provider.method, provider);
  }

  /** The registered providers, in {@link CHECKOUT_METHODS} order. */
  registered(): CheckoutMethodProvider[] {
    return CHECKOUT_METHODS.flatMap((method) => {
      if (method === 'crypto') return [];
      const provider = this.providers.get(method);
      return provider ? [provider] : [];
    });
  }

  /** Tells every provider but `except` to withdraw from the session, never throwing. */
  async withdrawAll(
    sessionId: string,
    except: string | null = null,
  ): Promise<void> {
    for (const provider of this.registered()) {
      if (provider.method === except) continue;
      try {
        await provider.withdraw(sessionId);
      } catch (error) {
        this.logger.warn(
          `Checkout session ${sessionId}: ${provider.method} not withdrawn: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
  }
}
