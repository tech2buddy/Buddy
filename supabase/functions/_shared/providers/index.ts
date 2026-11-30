// Provider registry. DEBIT_PROVIDER picks the provider for NEW debit orders.
// Existing debit orders always stay with the provider that created them.

import { env } from '../env.ts';
import { netcashProvider } from './netcash.ts';
import { stitchProvider } from './stitch.ts';
import { testProvider } from './test.ts';
import type { DebitProvider, ProviderName } from './types.ts';

const providers: Record<ProviderName, DebitProvider> = { stitch: stitchProvider, netcash: netcashProvider, test: testProvider };

export function isProviderName(value: unknown): value is ProviderName {
  return value === 'stitch' || value === 'netcash' || value === 'test';
}

export function getProvider(name: ProviderName): DebitProvider {
  return providers[name];
}

export function activeProvider(): DebitProvider {
  const name = env('DEBIT_PROVIDER');
  if (!isProviderName(name)) throw new Error('DEBIT_PROVIDER must be set to stitch, netcash or test.');
  return providers[name];
}

export * from './types.ts';
