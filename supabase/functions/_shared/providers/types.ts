// The one interface every debit-order provider implements. The rest of Buddy only talks to
// this interface, so switching between Stitch and Netcash is a configuration change.

import type { StoredAccount } from '../crypto.ts';

export type ProviderName = 'stitch' | 'netcash' | 'test';

export type HolderCheck = {
  name_match: boolean;
  id_match: boolean;
  account_open: boolean;
  accepts_debits: boolean;
  provider_check_ref?: string;
};

export type MandateStatus = 'requested' | 'approved' | 'declined' | 'expired' | 'cancelled';
export type CollectionStatus = 'submitted' | 'tracking' | 'collected' | 'failed' | 'disputed' | 'reversed';

export type ProviderEvent = {
  eventId: string;
  type: string;
  mandateRef?: string;
  mandateStatus?: Exclude<MandateStatus, 'requested'>;
  collectionRef?: string;
  collectionStatus?: CollectionStatus;
  amountCents?: number;
  detail?: string;
  payload: unknown;
};

export type VerifiedWebhook = {
  // signature_verified: the provider signed the message and the signature checked out.
  // confirmed_by_provider_api: the provider doesn't sign, so every status was re-read from its API.
  authenticity: 'signature_verified' | 'confirmed_by_provider_api';
  events: ProviderEvent[];
};

export class ProviderNotReadyError extends Error {
  constructor(provider: ProviderName, step: string) {
    super(`${provider}: "${step}" is not implemented yet. Fill it in from the provider's API documentation and sandbox keys.`);
    this.name = 'ProviderNotReadyError';
  }
}

export class WebhookRejectedError extends Error {
  constructor(message: string) { super(message); this.name = 'WebhookRejectedError'; }
}

export interface DebitProvider {
  readonly name: ProviderName;

  // Rule 2: confirm the account belongs to the borrower (name + ID number) and can take DebiCheck.
  verifyAccountHolder(input: { account: StoredAccount; idNumber: string; holderName: string }): Promise<HolderCheck>;

  // Rule 1: request a DebiCheck mandate for exactly this amount and date, with tracking on.
  // TT1 (real-time): the bank pushes an approval request to the borrower's app or USSD.
  createMandate(input: {
    buddyMandateId: string;
    account: StoredAccount;
    idNumber: string;
    holderName: string;
    amountCents: number;
    collectionDate: string; // YYYY-MM-DD, Africa/Johannesburg
    trackingDays: number;
    reference: string;
  }): Promise<{ providerMandateRef: string }>;

  // Rule 3: ask the provider directly. Used to confirm unsigned notifications.
  getMandateStatus(providerMandateRef: string): Promise<MandateStatus>;

  submitCollection(input: {
    providerMandateRef: string; amountCents: number; collectionDate: string; trackingDays: number; reference: string;
  }): Promise<{ collectionRef: string }>;

  // Rule 2: pay only into the debit-order account. idempotencyKey stops double payouts.
  payout(input: { account: StoredAccount; amountCents: number; reference: string; idempotencyKey: string }): Promise<{ payoutRef: string }>;

  // Rule 3: authenticate an incoming notification. Throws WebhookRejectedError if it can't.
  verifyWebhook(request: Request, rawBody: string): Promise<VerifiedWebhook>;
}
