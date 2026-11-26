import type { Role } from './constants.js';

export const PERMISSIONS = [
  'dashboard:view',
  'orders:read',
  'orders:create',
  'orders:fulfil',
  'orders:cancel',
  'orders:cancel_paid',
  'orders:record_payment',
  'packing:view',
  'inventory:read',
  'inventory:cost',
  'inventory:write',
  'payments:read',
  'payments:ingest',
  'payments:confirm',
  'payments:resolve',
  'customers:read',
  'customers:write',
  'reports:read',
  'reports:close',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const CASHIER: Permission[] = [
  'dashboard:view',
  'orders:read',
  'orders:create',
  'orders:fulfil',
  'orders:cancel',
  'orders:record_payment',
  'packing:view',
  'inventory:read',
  'payments:read',
  'payments:ingest',
  'payments:confirm',
  'customers:read',
  'customers:write',
];

/** The single source of truth for who may do what. The server enforces it; the UI only mirrors it. */
export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  owner: PERMISSIONS,
  cashier: CASHIER,
  packer: ['packing:view', 'orders:fulfil'],
};

export function can(role: Role, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].includes(permission);
}
