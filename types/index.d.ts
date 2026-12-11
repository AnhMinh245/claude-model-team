export type AgentStatus = 'running' | 'completed' | 'failed' | 'stopped'

export type AgentRun = {
  id: string
  type: string
  desc: string
  model: string
  status: AgentStatus
  startedAt: number
  endedAt?: number
  // Fresh tokens (input, cache writes, output) and cache reads of this run's own requests.
  tokens: number
  cached: number
}

export type LogLine = { at: number; who: string; text: string }

export type LimitReading = { kind: string; percentUsed: number; resetsAt?: string }

// The main conversation's prompt cache, as the engine last measured it.
export type CacheSnap = {
  isWarm: boolean
  expiresAt?: number
  ttl: '5m' | '1h'
  lastMissCauses?: string[]
  recacheTokens?: number
}

export type UsageSnap = {
  context: { percent?: number; window: number }
  rateLimits: LimitReading[]
  promptCache?: CacheSnap
}

export type RosterEntry = { name: string; model: string }

// An agent type the engine offers the model, and where its definition came from.
export type OfferedAgent = { name: string; source: string }

export type Team = {
  lead: string
  effort: string
  leadRequests: number
  advisor: string
  advisorCalls: number
  lastAdvisorAt: number
  agents: AgentRun[]
  tokens: { model: string; count: number; cached: number }[]
  // The lead's own input tokens, split by how the prompt cache served them.
  cache: { read: number; write: number; fresh: number }
  // Share of the 5-hour limit the last finished lead turn used, in points; -1 before one.
  lastTurn5h: number
  roster: RosterEntry[]
  log: LogLine[]
  inPlan: boolean
  planExited: boolean
  bigAsk: boolean
  unplannedFiles: number
}

declare module 'claude-code' {
  interface PluginState {
    'model-team': {
      team: Shaped<Team>
      openGroups: string[]
      lastLimits: LimitReading[]
      usageSnap: UsageSnap | null
      offered: OfferedAgent[]
    }
  }
}
