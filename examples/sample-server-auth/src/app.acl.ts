import type { AccessGrants } from '@concepta/nestjs-access-control';

/**
 * Application roles enum
 * Defines all possible roles in the system
 */
export enum AppRole {
  Admin = 'admin',
  Manager = 'manager',
  User = 'user',
}

/**
 * Application resources enum
 * Defines all resources that can be access-controlled
 */
export enum AppResource {
  Pet = 'pet',
  PetVaccination = 'pet-vaccination',
  PetAppointment = 'pet-appointment',
}

const allResources = Object.values(AppResource);

/** One rule per resource, granting `action` on each. */
function onAllResources(action: string[]) {
  return allResources.map((subject) => ({ action, subject }));
}

/**
 * Access grants, keyed by actor: `role:<name>` for a signed-in user's
 * role. A grant says the role may attempt the action; for record-level
 * rules (a user acts on their own pets only) the route's
 * `PetAccessQueryService` checks the record.
 */
export const acGrants: AccessGrants = {
  // Admin has full access to all resources.
  [`role:${AppRole.Admin}`]: onAllResources([
    'create',
    'read',
    'update',
    'delete',
  ]),
  // Manager can create, read and update, but CANNOT delete.
  [`role:${AppRole.Manager}`]: onAllResources(['create', 'read', 'update']),
  // User may act on pets; PetAccessQueryService limits it to their own.
  [`role:${AppRole.User}`]: onAllResources([
    'create',
    'read',
    'update',
    'delete',
  ]),
};
