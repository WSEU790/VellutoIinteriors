import type pg from 'pg';
import type { Config } from '../config/env.js';
import { JsonFileLeadRepository } from './JsonFileLeadRepository.js';
import { PostgresLeadRepository } from './PostgresLeadRepository.js';
import type { LeadRepository } from './LeadRepository.js';

export function createLeadRepository(config: Pick<Config, 'leadStorage' | 'storageDir'>, pool: pg.Pool): LeadRepository {
  if (config.leadStorage === 'postgres') return new PostgresLeadRepository(pool);
  return new JsonFileLeadRepository(config.storageDir);
}
