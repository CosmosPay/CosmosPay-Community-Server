import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { IsWalletChainAddress } from '@/common/validators/is-wallet-chain-address.validator';

class Body {
  chain?: string;
  @IsWalletChainAddress('chain') address!: string;
}

const STELLAR = 'GARMB7W3FCR3GKIM3FLWVJASC2PUZ4VHUJZTNJVWWKNTCJNKO6TBCT76';

async function errors(body: Record<string, unknown>) {
  const found = await validate(plainToInstance(Body, body));
  return found.flatMap((e) => Object.values(e.constraints ?? {}));
}

describe('IsWalletChainAddress', () => {
  it('treats a body with no chain as Stellar, with the message Stellar always got', async () => {
    expect(await errors({ address: STELLAR })).toEqual([]);
    expect(
      await errors({ address: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4' }),
    ).toEqual(['address must be a valid Stellar account address (G...)']);
  });

  it('checks the address by the named wallet chain’s own rule', async () => {
    expect(
      await errors({
        chain: 'btc',
        address: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4',
      }),
    ).toEqual([]);
    expect(
      await errors({
        chain: 'tron',
        address: 'TK31Bs4p7BZionueRbSrG5ZTfxPyHCLy3a',
      }),
    ).toEqual([]);
    expect(await errors({ chain: 'tron', address: STELLAR })).toEqual([
      expect.stringMatching(/^address must be .*Tron.* for chain tron$/),
    ]);
  });

  it('leaves an unknown chain to the chain field’s own check', async () => {
    expect(await errors({ chain: 'aleo', address: STELLAR })).toEqual([
      'address must be a valid address for the given chain',
    ]);
  });
});
