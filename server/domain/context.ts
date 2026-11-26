import type { Db } from '../db/connection.js';
import type { Role } from '../../shared/constants.js';

export interface Actor {
  id: number;
  name: string;
  role: Role;
}

export interface Ctx {
  db: Db;
  now: () => number;
  tzOffsetMinutes: number;
  actor: Actor;
}

export interface BaseCtx {
  db: Db;
  now: () => number;
  tzOffsetMinutes: number;
}
