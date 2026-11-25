import type { ContractClient } from '@emdash/wire/rpc';
import { domainClient } from '@core/primitives/wire/browser/connection';
import { taskGraphsContract, taskGraphsDomain } from '../contract';

export type TaskGraphsClient = ContractClient<typeof taskGraphsContract>;

export function getTaskGraphsClient(): Promise<TaskGraphsClient> {
  return domainClient<TaskGraphsClient>(taskGraphsDomain, taskGraphsContract);
}
