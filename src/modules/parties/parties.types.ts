export type PartyType = 'CUSTOMER' | 'SUPPLIER' | 'BOTH';

/**
 * Sign convention for `currentBalance` (receivable-positive):
 * - positive: the party owes the company (customer receivable)
 * - negative: the company owes the party (supplier payable)
 */
export interface PartyRecord {
  id: string;
  code: string;
  type: PartyType;
  name: string;
  phone: string | null;
  creditLimit: string | null;
  currentBalance: string;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}
