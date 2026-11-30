// Input validation for debit-order setup. Runs before anything reaches a provider.

export const SA_BANKS = {
  absa: { label: 'Absa', branchCode: '632005' },
  capitec: { label: 'Capitec', branchCode: '470010' },
  fnb: { label: 'FNB', branchCode: '250655' },
  nedbank: { label: 'Nedbank', branchCode: '198765' },
  standard_bank: { label: 'Standard Bank', branchCode: '051001' },
  tymebank: { label: 'TymeBank', branchCode: '678910' },
  african_bank: { label: 'African Bank', branchCode: '430000' },
  discovery_bank: { label: 'Discovery Bank', branchCode: '679000' },
} as const;

export type BankId = keyof typeof SA_BANKS;
export const ACCOUNT_TYPES = ['cheque', 'savings', 'transmission'] as const;
export type AccountType = typeof ACCOUNT_TYPES[number];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (value: unknown): value is string => typeof value === 'string' && UUID.test(value);

// South African ID: 13 digits, valid date of birth, citizenship 0/1, Luhn checksum.
export function isValidSaId(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{13}$/.test(value)) return false;
  const yy = Number(value.slice(0, 2)), mm = Number(value.slice(2, 4)), dd = Number(value.slice(4, 6));
  if (mm < 1 || mm > 12 || dd < 1) return false;
  const currentYY = new Date().getUTCFullYear() % 100;
  const year = yy <= currentYY ? 2000 + yy : 1900 + yy;
  const date = new Date(Date.UTC(year, mm - 1, dd));
  if (date.getUTCMonth() !== mm - 1 || date.getUTCDate() !== dd) return false;
  if (!['0', '1'].includes(value[10])) return false;
  let sum = 0;
  for (let i = 0; i < 13; i++) {
    let digit = Number(value[12 - i]);
    if (i % 2 === 1) { digit *= 2; if (digit > 9) digit -= 9; }
    sum += digit;
  }
  return sum % 10 === 0;
}

export function ageOnDate(idNumber: string, on: Date): number {
  const yy = Number(idNumber.slice(0, 2)), mm = Number(idNumber.slice(2, 4)), dd = Number(idNumber.slice(4, 6));
  const currentYY = on.getUTCFullYear() % 100;
  const year = yy <= currentYY ? 2000 + yy : 1900 + yy;
  let age = on.getUTCFullYear() - year;
  if (on.getUTCMonth() + 1 < mm || (on.getUTCMonth() + 1 === mm && on.getUTCDate() < dd)) age -= 1;
  return age;
}

export type DebitOrderInput = {
  offerId: string;
  bank: BankId;
  accountNumber: string;
  accountType: AccountType;
  idNumber: string;
};

export function parseDebitOrderInput(body: unknown): { ok: true; value: DebitOrderInput } | { ok: false; error: string } {
  if (!body || typeof body !== 'object') return { ok: false, error: 'Send the debit order details.' };
  const input = body as Record<string, unknown>;
  if (!isUuid(input.offer_id)) return { ok: false, error: 'Missing offer.' };
  if (typeof input.bank !== 'string' || !(input.bank in SA_BANKS)) return { ok: false, error: 'Choose your bank.' };
  const accountNumber = typeof input.account_number === 'string' ? input.account_number.replace(/[\s-]/g, '') : '';
  if (!/^\d{6,16}$/.test(accountNumber)) return { ok: false, error: 'Enter a valid account number (digits only).' };
  if (typeof input.account_type !== 'string' || !(ACCOUNT_TYPES as readonly string[]).includes(input.account_type)) {
    return { ok: false, error: 'Choose the account type.' };
  }
  const idNumber = typeof input.id_number === 'string' ? input.id_number.replace(/\s/g, '') : '';
  if (!isValidSaId(idNumber)) return { ok: false, error: 'Enter a valid 13-digit South African ID number.' };
  if (ageOnDate(idNumber, new Date()) < 18) return { ok: false, error: 'You must be 18 or older.' };
  return {
    ok: true,
    value: { offerId: input.offer_id, bank: input.bank as BankId, accountNumber, accountType: input.account_type as AccountType, idNumber },
  };
}
