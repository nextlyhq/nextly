/**
 * Whom an agent's changes are counted for.
 *
 * One answer for every door, so an agent has one budget whichever way it comes
 * in, and it is made only of what authentication established. Never the
 * agent's name, which it gives itself, nor anything else a call says.
 *
 * @module domains/agent-access/limits/counted-as
 */

/** An agent's credential, by what authentication read of it. */
export interface AgentCredential {
  /** The pass's, connection's or key's own id. */
  readonly credentialId: string;
}

/** The key an agent's changes are counted under. */
export function agentCountedAs(agent: AgentCredential): string {
  return `credential:${agent.credentialId}`;
}
