import {
  registerDecorator,
  ValidationArguments,
  ValidationOptions,
} from 'class-validator';
import { DEFAULT_CHAIN } from '@/chains/chains.constants';
import {
  isWalletChain,
  isWalletChainAddress,
  walletChainAddressExpected,
} from '@/chains/wallet-chains';

/**
 * The wallet chain a request names, or {@link DEFAULT_CHAIN} when it names none.
 * `undefined` when the value is not a wallet chain: `@IsIn` on the `chain` field
 * reports that, so this one does not repeat it.
 */
function chainOf(args: ValidationArguments) {
  const [chainProp] = args.constraints as [string];
  const value = (args.object as Record<string, unknown>)[chainProp];
  if (value === undefined || value === null) return DEFAULT_CHAIN;
  return isWalletChain(value) ? value : undefined;
}

/**
 * Validates an address against the `chain` field on the same object, for the
 * wallet routes (`/v1/wallet/*`), which take every wallet chain: by the rule
 * payment links apply on that network (`WALLET_CHAINS`). On Stellar, Solana,
 * Monad and Arc that is `@IsChainAddress`'s rule, with its messages; a missing
 * chain is Stellar.
 */
export function IsWalletChainAddress(
  chainProperty = 'chain',
  validationOptions?: ValidationOptions,
) {
  return function (object: object, propertyName: string) {
    registerDecorator({
      name: 'isWalletChainAddress',
      target: object.constructor,
      propertyName,
      constraints: [chainProperty],
      options: validationOptions,
      validator: {
        validate(value: unknown, args: ValidationArguments) {
          const chain = chainOf(args);
          return (
            typeof value === 'string' &&
            chain !== undefined &&
            isWalletChainAddress(chain, value)
          );
        },
        defaultMessage(args: ValidationArguments) {
          const chain = chainOf(args);
          if (!chain) {
            return `${args.property} must be a valid address for the given chain`;
          }
          const [chainProp] = args.constraints as [string];
          const named = (args.object as Record<string, unknown>)[chainProp];
          // A request that names no chain gets the message it always got.
          const suffix =
            named === undefined || named === null ? '' : ` for chain ${chain}`;
          return `${args.property} must be ${walletChainAddressExpected(chain)}${suffix}`;
        },
      },
    });
  };
}
