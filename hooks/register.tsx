import { atom, read, update } from 'claude-code'
import type { Color, EngineInterface, Register, SessionUsage } from 'claude-code'

import type {
  AgentRun,
  AgentStatus,
  CacheSnap,
  LimitReading,
  OfferedAgent,
  RosterEntry,
  Team,
  UsageSnap,
} from '../types'

const PANE = 'model-team'
const TITLE = 'Model team'
// $.store key: whether the pane opens by itself when a session starts.
const AUTO_OPEN = 'autoOpen'
// $.store key: whether the plan-mode note goes into the lead's system prompt (default on).
const PLAN_NUDGE_KEY = 'planNudge'
// $.store key: the model each agent type last ran on, learned from spawns, kept across chats.
const LEARNED_MODELS = 'learnedModels'

const EMPTY: Team = {
  lead: '',
  effort: '',
  leadRequests: 0,
  advisor: '',
  advisorCalls: 0,
  lastAdvisorAt: 0,
  agents: [],
  tokens: [],
  cache: { read: 0, write: 0, fresh: 0 },
  lastTurn5h: -1,
  roster: [],
  log: [],
  inPlan: false,
  planExited: false,
  bigAsk: false,
  unplannedFiles: 0,
}

// Change the tag when Team's fields change: it declines what an older version stored.
const team = atom({ plugin: 'model-team', key: 'team' } as const, EMPTY, {
  shape: 'team-6',
})

// Agent types the engine offers the model (built-in, plugin, project, user), from agent.offer.
const offered = atom({ plugin: 'model-team', key: 'offered' } as const, [] as OfferedAgent[])

// Which roster groups the person expanded (by label); all collapsed by default.
const openGroups = atom({ plugin: 'model-team', key: 'openGroups' } as const, [] as string[])

// The last reading of each plan-limit window. A response reports only some windows, so a
// window it left out keeps its last reading here instead of vanishing from the card.
const lastLimits = atom({ plugin: 'model-team', key: 'lastLimits' } as const, [] as LimitReading[])
const LIMIT_KINDS = ['five_hour', 'seven_day']

// Context and limits as last read, for the pane to draw without asking the engine.
const usageSnap = atom({ plugin: 'model-team', key: 'usageSnap' } as const, null as UsageSnap | null)

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
// When a window resets: the time today for the 5-hour window, weekday and time beyond that.
const resetLabel = (iso: string | undefined, kind: string): string => {
  const at = iso ? Date.parse(iso) : NaN
  if (!Number.isFinite(at)) return ''
  const d = new Date(at)
  const hm = d.toTimeString().slice(0, 5)
  return kind === 'five_hour' ? `resets ${hm}` : `resets ${DAYS[d.getDay()]} ${hm}`
}

// ---------- look ----------

// Identity colors, one per model family: the dataviz reference palette's dark steps
// (orange, blue, aqua, violet), validated as a set for both light and dark surfaces.
// They color marks only (dots, bars); text keeps the theme's own ink.
const FAMILY_COLOR: Record<string, string> = {
  sonnet: '#d95926',
  opus: '#3987e5',
  haiku: '#199e70',
  fable: '#9085e9',
}
// Status colors (the dataviz status palette) are reserved for state and always ship with
// an icon and a word, so the level never rests on color alone.
const GOOD = '#0ca30c'
const WARN = '#fab219'
const SERIOUS = '#ec835a'
const RED = '#d03b3b'
const MUTED = '#8b949e'
// The empty part of a bar: a translucent neutral that reads on light and dark alike.
const TRACK = 'rgba(139, 148, 158, 0.22)'

// How full a limit or the context window is, as one of four steps.
type Level = { color: string; icon: string; word: string }
const levelOf = (pct: number): Level =>
  pct >= 90
    ? { color: RED, icon: '⚠', word: 'critical' }
    : pct >= 75
      ? { color: SERIOUS, icon: '▲', word: 'high' }
      : pct >= 50
        ? { color: WARN, icon: '◐', word: 'moderate' }
        : { color: GOOD, icon: '✓', word: 'ok' }

const STATUS_ICON: Record<AgentStatus, string> = {
  running: '◐',
  completed: '✓',
  failed: '✗',
  stopped: '■',
}

const EFFORT_LEVEL: Record<string, number> = { low: 1, medium: 2, high: 3, xhigh: 4, max: 5 }

const LIMIT_LABEL: Record<string, string> = {
  five_hour: '5-hour',
  seven_day: 'Weekly',
  seven_day_opus: 'Weekly Opus',
  seven_day_sonnet: 'Weekly Sonnet',
}

// ---------- pure helpers ----------

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

// claude-sonnet-5-5 -> "Sonnet 5.5"; aliases like "opus" -> "Opus"; anything else as is.
const pretty = (model: string): string => {
  const m = /claude-([a-z]+)-(\d{1,2})(?:-(\d{1,2}))?(?!\d)/.exec(model)
  if (m) {
    const [, family = '', major = '', minor] = m
    return minor ? `${cap(family)} ${major}.${minor}` : `${cap(family)} ${major}`
  }
  if (/^[a-z]+$/.test(model)) return cap(model)
  return model || '—'
}

const familyOf = (model: string): string =>
  Object.keys(FAMILY_COLOR).find(f => model.toLowerCase().includes(f)) ?? ''

const colorOf = (model: string): string => FAMILY_COLOR[familyOf(model)] ?? MUTED

const clock = (ms: number): string => (ms ? new Date(ms).toTimeString().slice(0, 5) : '—')

const duration = (run: AgentRun): string =>
  run.endedAt ? `${Math.max(1, Math.round((run.endedAt - run.startedAt) / 1000))}s` : 'running'

const compact = (n: number): string =>
  n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : `${n}`

const clip = (text: string, max: number): string =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text

// A thin line meter as [filled, rest]: the filled part takes the mark color, the rest stays dim.
// Line glyphs draw seamless on every surface, unlike block glyphs that show gaps between cells.
const bar = (share: number, width = 12): [string, string] => {
  const clamped = Math.min(1, Math.max(0, share))
  const filled = clamped > 0 ? Math.max(1, Math.round(clamped * width)) : 0
  return ['━'.repeat(filled), '─'.repeat(width - filled)]
}

const pips = (level: number): [string, string] => ['●'.repeat(level), '○'.repeat(5 - level)]

// ---------- pace against a limit window ----------

const HOUR = 3_600_000
// How long each plan-limit window lasts; every weekly kind (seven_day_opus too) is 7 days.
const windowMs = (kind: string): number | undefined =>
  kind === 'five_hour' ? 5 * HOUR : kind.startsWith('seven_day') ? 7 * 24 * HOUR : undefined

// How far use runs ahead of (+) or behind (−) an even spend across the window so far, in points.
// Undefined when the window's length or reset time is unknown.
export const paceOf = (r: LimitReading, now: number): { expected: number; delta: number } | undefined => {
  const len = windowMs(r.kind)
  const resetAt = r.resetsAt ? Date.parse(r.resetsAt) : NaN
  if (!len || !Number.isFinite(resetAt)) return undefined
  if (resetAt <= now) return { expected: 0, delta: 0 }
  const elapsed = Math.min(len, Math.max(0, now - (resetAt - len)))
  const expected = (elapsed / len) * 100
  return { expected, delta: r.percentUsed - expected }
}
const AHEAD = 10 // points ahead of pace that earn a warning mark
// Below this many context tokens, re-reading the chat into a new model's cache costs little.
const CHEAP_SWITCH_TOKENS = 30_000
// From here every turn re-reads a large context: suggest writing a handoff and continuing in a
// fresh chat.
const WRAP_UP_TOKENS = 150_000
const HANDOFF_PROMPT =
  'Write a short handoff of this session (goal, decisions, files changed, next steps) to a Markdown file so I can continue in a new chat.'

// ---------- prompt cache ----------

// Why the last request missed the cache, in words; an unlisted cause shows as the engine spells it.
const MISS_LABEL: Record<string, string> = {
  ttl_expired_5m: 'cache expired (5 min)',
  ttl_expired_1h: 'cache expired (1 h)',
  likely_server_side: 'server side',
  unknown: 'unknown',
  tools_changed: 'tools changed',
  system_prompt_changed: 'system prompt changed',
  model_changed: 'model changed',
}
const missLabel = (cause: string): string => MISS_LABEL[cause] ?? cause.replace(/_/g, ' ')

// Share of the lead's input the cache served, or undefined before any input.
export const hitRate = (c: Team['cache']): number | undefined => {
  const all = c.read + c.write + c.fresh
  return all > 0 ? c.read / all : undefined
}

const timeLeft = (ms: number): string =>
  ms >= 60_000 ? `${Math.round(ms / 60_000)} min left` : `${Math.max(1, Math.round(ms / 1000))}s left`

// ---------- forgot-to-plan detection ----------

// (A) A prompt that reads like a multi-step change. A guess, so it only ever shows a tip:
// a list of three or more items; a strong change verb; a weaker one in a longer prompt; or a
// very long prompt. The last two never count for a question (ends with "?", or opens like
// one): long questions that only mention design are the usual false alarm.
const STRONG_WORDS =
  /\b(implement|refactor|migrat\w*|redesign|rewrite|re-architect|overhaul|scaffold|add (a |an )?(new )?feature)\b|thêm tính năng|tái cấu trúc|viết lại|làm lại/i
const WEAK_WORDS = /\b(architect\w*|integrat\w*)\b|xây dựng|thiết kế|triển khai|chuyển đổi|tích hợp|nâng cấp/i
const QUESTION =
  /^\s*(what|how|why|which|when|where|who|should)\b|^\s*(có nên|tại sao|vì sao|làm sao|thế nào|khảo sát|đánh giá|giải thích|so sánh)|là gì|\?\s*$/i
const WEAK_MIN = 120
const LONG_MIN = 800
export const looksBig = (text: string): boolean => {
  if (text.startsWith('/')) return false
  const listItems = text.split('\n').filter(line => /^\s*([-*•]|\d+[.)])\s+/.test(line)).length
  if (listItems >= 3 || STRONG_WORDS.test(text)) return true
  if (QUESTION.test(text)) return false
  return (text.length >= WEAK_MIN && WEAK_WORDS.test(text)) || text.length >= LONG_MIN
}

// (B) Tools that change files, and the input field naming the file each one changes.
const EDIT_TOOLS: Record<string, string> = {
  Edit: 'file_path',
  Write: 'file_path',
  MultiEdit: 'file_path',
  NotebookEdit: 'notebook_path',
}
const UNPLANNED_FILES = 3
// The roster group of agent types whose model is not known until one runs.
const NOT_RUN = 'Not run yet'

// (C) A standing note in the lead's system prompt. Kept word-for-word the same every
// request so it stays inside the prompt cache.
const PLAN_NUDGE_ID = 'model-team-plan-nudge'
const PLAN_NUDGE =
  'Plan-mode check: when plan mode is off and a request clearly needs a design decision or ' +
  'changes across several files, say so in one sentence and suggest the user switch to plan ' +
  'mode (/plan or Shift+Tab) before you edit anything; wait for their answer. For small or ' +
  'clearly scoped requests, just proceed.'

const addLog = (who: string, text: string, at: number) => (t: Team): Team => ({
  ...t,
  log: [...t.log, { at, who, text }].slice(-14),
})

// ---------- functions that take $ (must sit at the top of the file) ----------

// Reads the lead (the main loop's model, as /model shows it) and the advisor (settings),
// so both are right before the first request and after a /model or /advisor switch.
async function readAdvisor($: EngineInterface) {
  const value = await $.settings.read({ key: 'advisorModel' })
  const advisor = typeof value === 'string' ? value : ''
  const lead = await $.session.model().catch(() => '')
  await update($, team, t => ({ ...t, advisor, lead: lead || t.lead }))
}

// Stores a usage reading (from $.session.usage() or a session.measure event), so drawing the
// pane never waits on the engine. Keeps the last reading of each limit window a response left
// out.
async function storeUsage(
  $: EngineInterface,
  usage: Pick<SessionUsage, 'context' | 'rateLimits' | 'promptCache'>,
) {
  const live: LimitReading[] = usage.rateLimits.map(r => ({
    kind: r.kind,
    percentUsed: r.percentUsed,
    resetsAt: r.resetsAt,
  }))
  const pc = usage.promptCache
  const promptCache: CacheSnap | undefined = pc
    ? {
        isWarm: pc.isWarm,
        expiresAt: pc.expiresAt,
        ttl: pc.ttl,
        lastMissCauses: pc.lastMissCauses ? [...pc.lastMissCauses] : undefined,
        recacheTokens: pc.recacheTokens,
      }
    : undefined
  await update($, usageSnap, prev => ({
    context: { percent: usage.context.percent, window: usage.context.window },
    rateLimits: live,
    // A reading taken before the first response carries no cache: keep the last one.
    promptCache: promptCache ?? prev?.promptCache,
  }))
  if (live.length > 0) {
    await update($, lastLimits, stored => [
      ...stored.filter(s => !live.some(r => r.kind === s.kind)),
      ...live,
    ])
  }
}

// Reads context use, plan limits and the prompt cache once and stores them.
async function refreshUsage($: EngineInterface) {
  const usage = await $.session.usage().catch(() => null)
  if (usage) await storeUsage($, usage)
}

// The working folder, from session.start: its .claude/agents holds the project's agents.
let projectDir = ''

// Agent files in the user's and the project's .claude/agents (the project's win on a shared
// name). A file with no `model:` line runs on the default and is kept with an empty model.
async function readRoster($: EngineInterface) {
  const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME'))
  const dirs = [home, projectDir].filter(Boolean).map(base => `${base}/.claude/agents`)
  const byName = new Map<string, string>()
  for (const dir of [...new Set(dirs)]) {
    try {
      for (const entry of await $.fs.list(dir)) {
        if (entry.kind !== 'file' || !entry.name.endsWith('.md')) continue
        const head = await $.fs.read(`${dir}/${entry.name}`, { length: 2048 })
        if (typeof head !== 'string') continue
        // Only the front matter: a body line that starts with "model:" is not the agent's model.
        // Front matter longer than the bytes read has no closing fence in them: take it all.
        const front = /^---\r?\n([\s\S]*?)(?:\r?\n---|$)/.exec(head)?.[1] ?? ''
        const name = /^name:\s*(.+)$/m.exec(front)?.[1]?.trim()
        const model = /^model:\s*(\S+)/m.exec(front)?.[1]?.trim() ?? ''
        if (name) byName.set(name, model)
      }
    } catch {
      // A missing folder (most projects have none) adds nothing.
    }
  }
  const roster: RosterEntry[] = [...byName].map(([name, model]) => ({ name, model }))
  await update($, team, t => ({ ...t, roster }))
}

// Remembers which model an agent type ran on, for the roster and the tips, across chats.
async function learnModel($: EngineInterface, type: string, model: string) {
  if (!type || !model) return
  const stored = await $.store.get(LEARNED_MODELS)
  const known = (stored && typeof stored === 'object' ? stored : {}) as Record<string, string>
  if (known[type] === model) return
  await $.store.set(LEARNED_MODELS, { ...known, [type]: model })
  learned = { ...known, [type]: model }
}

// The learned models, read at session start and kept current by learnModel.
let learned: Record<string, string> = {}
async function readLearned($: EngineInterface) {
  const stored = await $.store.get(LEARNED_MODELS)
  learned = (stored && typeof stored === 'object' ? stored : {}) as Record<string, string>
}

// Whether the plan-mode note goes into the lead's prompt; read at session start, set by the toggle.
let nudgeOn = true
async function readNudge($: EngineInterface) {
  nudgeOn = (await $.store.get(PLAN_NUDGE_KEY)) !== false
}
async function setNudge($: EngineInterface, on: boolean): Promise<string> {
  nudgeOn = on
  await $.store.set(PLAN_NUDGE_KEY, on)
  // Redraw the pane so its switch shows the new state.
  $.ui.invalidate('ui.render')

  return `Plan-mode nudge ${on ? 'on' : 'off'}. Applies from the next request here and in new chats (one prompt-cache rewrite); chats already open keep their setting until restarted.`
}

// Opens the pane unasked when the person has not turned it off, a surface is attached to draw
// it, and it is not already up. Never throws: a failed open waits for the next attach.
async function autoOpen($: EngineInterface) {
  try {
    if ((await $.store.get(AUTO_OPEN)) === false) return
    if ((await $.session.surfaces()).length === 0) return
    if (await isPaneShown($)) return
    await $.ui.open({ id: PANE, title: TITLE })
  } catch {
    // Opened on the next attach, or by the person (right-click menu, /model-team).
  }
}

// Shows the pane if hidden, hides it if shown, and remembers the choice for new chats.
async function togglePane($: EngineInterface): Promise<string> {
  if (await isPaneShown($)) {
    await $.ui.close({ id: PANE })
    await $.store.set(AUTO_OPEN, false)

    return 'Model team pane hidden. It stays hidden in new chats until you show it again.'
  }
  const opened = await $.ui.open({ id: PANE, title: TITLE })
  // Remembering the choice and fresh numbers come after the pane is up: neither can stop it.
  try {
    await $.store.set(AUTO_OPEN, true)
    await readAdvisor($)
    await readRoster($)
    await refreshUsage($)
  } catch {
    // The pane is open; the numbers catch up on the next request.
  }

  return opened.isPlaced
    ? 'Model team pane shown. It opens by itself in new chats.'
    : `Model team pane is open but not drawn: ${opened.reason}`
}

async function isPaneShown($: EngineInterface): Promise<boolean> {
  return (await $.ui.panes()).some(p => p.id === PANE && p.isShown)
}

// Runs a state write whose failure must never change what the event answers: the hooks below
// call it around their bookkeeping so a tool call, prompt or spawn always goes on as asked.
async function safely(work: () => Promise<unknown>): Promise<void> {
  try {
    await work()
  } catch {
    // The pane misses one update; the next event brings it current.
  }
}

// The 5-hour limit's use right now, from the last reading kept; undefined when never read
// or when its window has since reset.
async function fiveHourNow($: EngineInterface): Promise<number | undefined> {
  const r = (await read($, lastLimits)).find(x => x.kind === 'five_hour')
  if (!r) return undefined
  const resetAt = r.resetsAt ? Date.parse(r.resetsAt) : NaN
  return Number.isFinite(resetAt) && resetAt <= Date.now() ? undefined : r.percentUsed
}

// ---------- hooks ----------

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    projectDir = e.cwd ?? ''
    await $.command.register({
      name: 'model-team',
      description: 'Show or hide the Model team pane; "nudge on|off" toggles the plan-mode note',
    })
    // Opens by itself unless the person turned it off, and only once a surface is attached:
    // opening with none fails loudly ("no-surface"); session.attach opens it then instead.
    await autoOpen($)
    try {
      await readNudge($)
      await readLearned($)
      await readAdvisor($)
      await readRoster($)
      await refreshUsage($)
    } catch {
      // The pane draws with what it has; the next request fills the rest in.
    }
    // A pane whose first draw was missed (asked before the surface attached, or skipped while
    // the engine was busy) is never asked again by itself: ask for a redraw now and every 15 s.
    // A redraw only reads this mod's own state, so it costs next to nothing.
    $.ui.invalidate('ui.render')
    $.clock.every(15_000, () => $.ui.invalidate('ui.render'))

    return next(e)
  })

  // A surface that attaches later (the desktop app opening this chat) opens the pane if it
  // should be up, and gets a fresh draw.
  on('session.attach', async ($, e, next) => {
    const result = await next(e)
    await autoOpen($)
    $.ui.invalidate('ui.render')

    return result
  })

  // /model-team toggles the pane and remembers the choice for new chats. A slash command waits
  // in the queue while a turn runs, so the same toggle is also on the right-click menu below.
  // `/model-team nudge on|off` switches the plan-mode note instead.
  on('command.run', { command: 'model-team' }, async ($, e) => {
    const nudge = /^\s*nudge\s+(on|off)\s*$/i.exec(e.args ?? '')
    if (nudge) return { text: await setNudge($, nudge[1]?.toLowerCase() === 'on') }

    return { text: await togglePane($) }
  })

  // Right-click anywhere in the transcript: one row that shows or hides the pane at once,
  // even mid-turn. Other plugins' rows are kept (next(e) is part of the answer).
  on('ui.render', { component: 'ContextMenu' }, async ($, e, next) => {
    const theirs = await next(e)
    const { Box, Button, Text } = $.ui.resolve(e)

    return (
      <Box flexDirection="column">
        {theirs}
        <Button key="model-team-toggle" onPress={() => togglePane($)}>
          Model team panel <Text dimColor>Show or hide</Text>
        </Button>
        <Button key="model-team-nudge" onPress={() => setNudge($, !nudgeOn)}>
          Plan-mode nudge <Text dimColor>{nudgeOn ? 'On · turn off' : 'Off · turn on'}</Text>
        </Button>
      </Box>
    )
  })

  // Closing the pane by its close mark counts as turning it off.
  on('ui.close', async ($, e, next) => {
    if (e.id === PANE && e.origin.kind === 'person') await safely(() => $.store.set(AUTO_OPEN, false))

    return next(e)
  })

  // Every agent type the model is offered (built-ins, plugins, project and user agents), for
  // the roster. Observes only: the offer goes on unchanged.
  on('agent.offer', async ($, e, next) => {
    await safely(async () => {
      const list = await read($, offered)
      if (!list.some(a => a.name === e.agent)) {
        await update($, offered, l => [...l, { name: e.agent, source: e.source }])
      }
    })

    return next(e)
  })

  // Context, limits and the prompt cache as the engine measures them, whenever one changes.
  on('session.measure', async ($, e, next) => {
    await safely(() => storeUsage($, e))

    return next(e)
  })

  // Files the lead changed in the current turn, and whether plan mode was seen in it (B).
  let turnFiles = new Set<string>()
  let turnPlanned = false
  // The 5-hour limit's use when the lead's turn began, to tell what the turn itself used.
  let turnStart5h: number | undefined

  // The advisor may be switched with /advisor between turns.
  on('turn.start', async ($, e, next) => {
    if (!e.agentId) {
      turnFiles = new Set<string>()
      await safely(async () => {
        await readAdvisor($)
        const t = await read($, team)
        turnPlanned = t.inPlan || t.planExited
        turnStart5h = await fiveHourNow($)
      })
    }

    return next(e)
  })

  // Plan mode, for the Suggestions card: /plan typed, or the engine's plan-mode reminder.
  // (A) A prompt that looks like a big change, sent outside plan mode, brings a tip.
  on('prompt.submit', async ($, e, next) => {
    const text = e.text.trim()
    await safely(async () => {
      if (/^\/plan\b/.test(text)) {
        await update($, team, t => ({ ...t, inPlan: true, planExited: false, bigAsk: false, unplannedFiles: 0 }))
      } else if (!text.startsWith('/')) {
        const t = await read($, team)
        const isBig = !t.inPlan && looksBig(text)
        // A new big ask starts a new task: an earlier approved plan no longer covers it.
        await update($, team, s => ({ ...s, bigAsk: isBig, planExited: isBig ? false : s.planExited }))
      }
    })

    return next(e)
  })

  on('prompt.attachment', async ($, e, next) => {
    await safely(async () => {
      if (e.type === 'plan_mode' || e.type === 'plan_mode_reentry') {
        turnPlanned = true
        await update($, team, t =>
          t.inPlan ? t : { ...t, inPlan: true, planExited: false, bigAsk: false, unplannedFiles: 0 },
        )
      } else if (e.type === 'plan_mode_exit') {
        turnPlanned = true
        await update($, team, t => ({ ...t, inPlan: false, planExited: true, bigAsk: false }))
      }
    })

    return next(e)
  })

  // (B) Count the files the lead edits; a turn that changed several without a plan is flagged.
  on('tool.call', async ($, e, next) => {
    const field = EDIT_TOOLS[e.tool]
    if (field && !e.agentId) {
      const path = (e as unknown as Record<string, unknown>)[field]
      if (typeof path === 'string') turnFiles.add(path)
    }

    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    if (e.agentId) return result

    await safely(async () => {
      const edited = turnFiles.size
      const now = await $.clock.now().catch(() => Date.now())
      await refreshUsage($)
      // What this turn used of the 5-hour limit; a drop means the window reset mid-turn.
      const after = await fiveHourNow($)
      const used = turnStart5h !== undefined && after !== undefined ? after - turnStart5h : undefined
      await update($, team, t => {
        let acc = t
        if (edited >= UNPLANNED_FILES && !turnPlanned) {
          acc = addLog('lead', `edited ${edited} files without a plan`, now)({ ...acc, unplannedFiles: edited })
        }
        if (used !== undefined && used >= 0) {
          acc = { ...acc, lastTurn5h: used }
          if (used >= 1) acc = addLog('lead', `turn used ${Math.round(used)}% of 5-hour`, now)(acc)
        }
        return acc
      })
    })

    return result
  })

  // (C) Ask the lead itself to suggest plan mode before a large change, unless the person
  // switched the note off. Main loop only: a subagent has no person to ask (the lead's tool
  // list holds Agent, a subagent's does not).
  on('prompt.compose', async ($, e, next) => {
    const result = await next(e)
    if (!e.tools.includes('Agent')) return result
    const others = result.sections.filter(s => s.id !== PLAN_NUDGE_ID)

    return {
      ...result,
      sections: nudgeOn ? [...others, { id: PLAN_NUDGE_ID, text: PLAN_NUDGE, scope: 'session' }] : others,
    }
  })

  on('turn.step', async function* ($, e, next) {
    const result = yield* next(e)

    await safely(async () => {
      const now = await $.clock.now().catch(() => 0)
      const who = e.agentId ? 'subagent' : 'lead'
      const advised = (result.serverToolUses ?? []).filter(u => u.name === 'advisor')
      const usage = result.usage

      await update($, team, t => {
        let acc: Team = t
        if (!e.agentId) {
          acc = {
            ...acc,
            lead: e.model,
            effort: e.effort === undefined ? acc.effort : `${e.effort}`,
            leadRequests: acc.leadRequests + 1,
          }
        }
        if (usage) {
          // Fresh tokens (new input, cache writes, output) are the work done; cache reads are
          // the same context re-read each request, kept apart so they don't swamp the bars.
          const count = usage.input_tokens + usage.output_tokens + usage.cache_creation_input_tokens
          const cached = usage.cache_read_input_tokens
          const model = usage.model || e.model
          const has = acc.tokens.some(x => x.model === model)
          acc = {
            ...acc,
            tokens: has
              ? acc.tokens.map(x =>
                  x.model === model ? { ...x, count: x.count + count, cached: x.cached + cached } : x,
                )
              : [...acc.tokens, { model, count, cached }],
          }
          if (e.agentId) {
            // A subagent's request: added to its own run as well.
            acc = {
              ...acc,
              agents: acc.agents.map(a =>
                a.id === e.agentId ? { ...a, tokens: a.tokens + count, cached: a.cached + cached } : a,
              ),
            }
          } else {
            // The lead's input as the prompt cache served it, for the hit rate.
            acc = {
              ...acc,
              cache: {
                read: acc.cache.read + cached,
                write: acc.cache.write + usage.cache_creation_input_tokens,
                fresh: acc.cache.fresh + usage.input_tokens,
              },
            }
          }
        }
        if (advised.length > 0) {
          acc = { ...acc, advisorCalls: acc.advisorCalls + advised.length, lastAdvisorAt: now }
          acc = addLog(pretty(acc.advisor || 'advisor'), `advice → ${who}`, now)(acc)
        }

        return acc
      })
      // Context and limits move with every request of the lead: snapshot them for the pane.
      if (!e.agentId) await refreshUsage($)
    })

    return result
  })

  on('agent.spawn', async ($, e, next) => {
    const result = await next(e)
    if (result.deny !== undefined) return result

    await safely(async () => {
      const now = await $.clock.now().catch(() => 0)
      const run: AgentRun = {
        id: result.agentId ?? e.tool_use_id,
        type: e.subagentType || 'agent',
        desc: e.description,
        model: result.model,
        status: 'running',
        startedAt: now,
        tokens: 0,
        cached: 0,
      }
      await update($, team, t =>
        addLog(run.type, `started · ${pretty(run.model)}`, now)({
          ...t,
          agents: [...t.agents, run].slice(-20),
        }),
      )
    })
    // Apart from the run above, so a store that fails never costs the run its row. A fork runs
    // on its parent's model whatever its type: nothing to learn from it.
    if (!e.fork) await safely(() => learnModel($, e.subagentType, result.model))

    return result
  })

  on('agent.report', async ($, e, next) => {
    await safely(async () => {
      const now = await $.clock.now().catch(() => 0)
      await update($, team, t => {
        const found = t.agents.find(a => a.id === e.agentId)
        const agents = t.agents.map(a =>
          a.id === e.agentId ? { ...a, status: e.status, endedAt: now } : a,
        )

        return addLog(found?.type ?? e.subagentType, e.status, now)({ ...t, agents })
      })
    })

    return next(e)
  })

  // Drawing reads only this mod's own state, never a slow engine call, so the pane draws at
  // once even while a long turn runs; the hooks above keep that state current. Should drawing
  // still fail, the pane shows why instead of staying blank.
  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
   try {
    const { Box, Text, Button } = $.ui.resolve(e)
    const t = await read($, team)
    const opened = await read($, openGroups)
    const usage = await read($, usageSnap)

    const lead = t.lead || '—'
    const running = t.agents.filter(a => a.status === 'running')
    const total = t.tokens.reduce((s, x) => s + x.count, 0)

    // Width-aware sizing: the pane's own body width in character cells.
    const cols = Math.max(28, e.props.bodyColumns ?? 40)
    const LABEL = 9 // fixed label column so every row lines up
    const barWidth = Math.max(6, Math.min(24, cols - LABEL - 14))

    // Minimized widget: one glance.
    if (e.props.placement === 'widget') {
      return (
        <Box flexDirection="column" padding={1}>
          <Text weight="semibold">
            <Text color={colorOf(lead)}>● </Text>
            {pretty(lead)}
          </Text>
          <Text dimColor size="footnote">
            ✦ {t.advisor ? `${pretty(t.advisor)} · ${t.advisorCalls} calls` : 'no advisor'}
          </Text>
          <Text dimColor size="footnote">
            ⚡ {running.length} running
          </Text>
        </Box>
      )
    }

    const heading = (icon: string, label: string, note?: string) => (
      <Box flexDirection="row" gap={1}>
        <Text size="caption" weight="semibold" dimColor>
          {icon} {label}
        </Text>
        {note && (
          <Text size="caption" dimColor>
            {note}
          </Text>
        )}
      </Box>
    )

    // A stat tile: caption, value with a colored identity dot, one meta line.
    // width 0 + flexGrow 1 splits the row into equal tiles whatever their text.
    const tile = (key: string, caption: string, dot: string, value: string, meta: JSX.Element) => (
      <Box
        key={key}
        flexDirection="column"
        flexGrow={1}
        flexShrink={1}
        width={0}
        borderStyle="round"
        borderColor="inactive"
        paddingX={1}
      >
        <Text size="caption" dimColor>
          {caption}
        </Text>
        <Text weight="semibold">
          <Text color={dot}>● </Text>
          {value}
        </Text>
        {meta}
      </Box>
    )
    const metaText = (text: string) => (
      <Text size="footnote" dimColor>
        {text}
      </Text>
    )

    // A metric row. Desktop, VS Code and mobile draw text in proportional fonts, where line
    // glyphs differ in width and overflow the pane; there the bar is drawn with Boxes sized in
    // percent, which always fits. The terminal keeps a glyph meter on its fixed cell grid.
    const meter = (key: string, label: string, share: number, figure: string, color: string) => {
      if (e.surface !== 'terminal') {
        // A level against a limit is a bar of Boxes (Progress is for a task heading to done):
        // name left, figure right, then the track a step below with the fill inside it.
        // A Box width takes a whole-number percent only ("27.8%" makes the engine refuse the
        // whole pane), so round, and keep any non-zero share at least 1% wide.
        const clamped = Math.min(1, Math.max(0, share))
        const pct = clamped > 0 ? Math.max(1, Math.round(clamped * 100)) : 0
        return (
          <Box key={key} flexDirection="column" gap="sm">
            <Box flexDirection="row" justifyContent="space-between" gap={1}>
              <Text>{label}</Text>
              <Text dimColor>{figure.trim()}</Text>
            </Box>
            <Box flexDirection="row" width="100%" height={1} backgroundColor={TRACK}>
              {pct > 0 && <Box width={`${pct}%`} height={1} backgroundColor={color} />}
            </Box>
          </Box>
        )
      }
      const [filled, rest] = bar(share, barWidth)
      return (
        <Box key={key} flexDirection="row" gap={1}>
          <Box width={LABEL} flexShrink={0}>
            <Text>{clip(label, LABEL)}</Text>
          </Box>
          <Text>
            <Text color={color}>{filled}</Text>
            <Text dimColor>{rest}</Text>
          </Text>
          <Text dimColor>{figure}</Text>
        </Box>
      )
    }

    const limitColor = (pct: number) => levelOf(pct).color
    const limitTag = (pct: number) => {
      const { icon, word } = levelOf(pct)
      return `${icon} ${Math.round(pct)}% · ${word}`
    }

    const tokens = [...t.tokens].sort((a, b) => b.count - a.count)
    // Every agent type known: from agent files and from what the engine offers the model. Its
    // model is the file's `model:` line, else the one it last ran on, else not known yet.
    const offeredList = await read($, offered)
    const fileModel = new Map(t.roster.map(r => [r.name, r.model]))
    const agentNames = [...new Set([...t.roster.map(r => r.name), ...offeredList.map(a => a.name)])]
    const modelOfAgent = (name: string): string => fileModel.get(name) || learned[name] || ''
    const byModel = new Map<string, string[]>()
    for (const name of agentNames) {
      const model = modelOfAgent(name)
      // `inherit` agents run on the lead's model: name that model so the group says what it runs.
      const key = model === 'inherit' ? `${pretty(lead)} (inherit)` : model ? pretty(model) : NOT_RUN
      byModel.set(key, [...(byModel.get(key) ?? []), name])
    }
    // The not-yet-run group goes last.
    const rosterGroups = [...byModel.entries()].sort(([a], [b]) => Number(a === NOT_RUN) - Number(b === NOT_RUN))
    const recent = [...t.agents].reverse().slice(0, 5)
    const level = EFFORT_LEVEL[t.effort] ?? 0
    const [onPips, offPips] = pips(level)
    const ctxPct = usage?.context.percent ?? 0
    const cachedTotal = t.tokens.reduce((s, x) => s + x.cached, 0)

    // A section card: heading on top, its rows below with room between them, so each
    // block reads as one unit at a glance and blocks never run into each other.
    const card = (key: string, head: JSX.Element, rowGap: number, body: JSX.Element[]) => (
      <Box
        key={key}
        flexDirection="column"
        borderStyle="round"
        borderColor="inactive"
        paddingX={1}
        paddingY={1}
        gap={1}
      >
        {head}
        <Box flexDirection="column" gap={rowGap}>
          {body}
        </Box>
      </Box>
    )

    const runRows = recent.map(a => {
      const iconColor = a.status === 'completed' ? GOOD : a.status === 'failed' ? RED : MUTED
      return (
        <Box key={a.id} flexDirection="column">
          <Box flexDirection="row" gap={1}>
            <Text color={iconColor}>{STATUS_ICON[a.status]}</Text>
            <Text color={colorOf(a.model)}>●</Text>
            <Text weight="semibold">{clip(a.type, 16)}</Text>
            <Text size="footnote" dimColor>
              {pretty(a.model)} · {duration(a)}
              {a.tokens > 0 ? ` · ${compact(a.tokens)} tok` : ''}
            </Text>
          </Box>
          {a.desc && (
            <Box paddingLeft={4}>
              <Text size="footnote" dimColor>
                {clip(a.desc, Math.max(16, cols - 8))}
              </Text>
            </Box>
          )}
        </Box>
      )
    })

    // One model alone always fills 100%: a bar would say nothing, so show the figure only.
    // Bars return once a second model (a subagent) has tokens to compare against.
    const tokenRows = tokens.map(x => {
      const share = x.count / Math.max(total, 1)
      if (tokens.length === 1) {
        return (
          <Box key={x.model} flexDirection="row" justifyContent="space-between" gap={1}>
            <Text>
              <Text color={colorOf(x.model)}>● </Text>
              {pretty(x.model)}
            </Text>
            <Text dimColor>{compact(x.count)} · only model so far</Text>
          </Box>
        )
      }
      return meter(
        x.model,
        pretty(x.model),
        share,
        `${compact(x.count)} · ${Math.round(share * 100)}%`,
        colorOf(x.model),
      )
    })

    // Plan limits: the live reading where the last response gave one, else the last one kept.
    // A kept reading whose window has since reset reads 0%; a window never read says so.
    const now = Date.now()
    const stored = await read($, lastLimits)
    const live = usage?.rateLimits ?? []
    const readingOf = (kind: string): LimitReading | undefined =>
      live.find(r => r.kind === kind) ?? stored.find(r => r.kind === kind)
    const limitKinds = [...LIMIT_KINDS, ...live.map(r => r.kind).filter(k => !LIMIT_KINDS.includes(k))]
    const limitPct = (r: LimitReading | undefined): number => {
      if (!r) return 0
      const resetAt = r.resetsAt ? Date.parse(r.resetsAt) : NaN
      return Number.isFinite(resetAt) && resetAt <= now ? 0 : r.percentUsed
    }
    const limitRows = limitKinds.map(kind => {
      const r = readingOf(kind)
      const name = LIMIT_LABEL[kind] ?? kind
      if (!r) {
        return (
          <Box key={kind} flexDirection="row" justifyContent="space-between" gap={1}>
            <Text>{name}</Text>
            <Text dimColor>no reading yet</Text>
          </Box>
        )
      }
      const pct = limitPct(r)
      const reset = resetLabel(r.resetsAt, kind)
      // Pace: ahead of an even spend across the window gets a mark and a word, not color alone.
      const pace = pct > 0 ? paceOf(r, now) : undefined
      const d = pace ? Math.round(pace.delta) : 0
      const paceTag = !pace ? '' : d >= AHEAD ? ` · ▲ +${d} ahead` : d > 0 ? ` · +${d} ahead` : d < 0 ? ` · ${d} under` : ''
      const isFast = d >= AHEAD
      return meter(
        kind,
        reset ? `${name} · ${reset}` : name,
        pct / 100,
        pct === 0 && r.percentUsed > 0 ? '↺ new window · 0%' : `${limitTag(pct)}${paceTag}`,
        isFast && levelOf(pct).color === GOOD ? SERIOUS : limitColor(pct),
      )
    })

    // Suggestions: the three most useful next moves for what the panel sees right now,
    // weighted toward /plan (plan on a strong model with a lean context, build on a cheap one).
    // A button only fills the command into the prompt; the person presses Enter.
    type Tip = { key: string; icon: string; color: Color; text: string; cmd?: string; cmdLabel?: string }
    const leadName = pretty(lead)
    const leadIsStrong = ['opus', 'fable'].includes(familyOf(lead))
    const ctx = Math.round(ctxPct)
    const fiveHourReading = readingOf('five_hour')
    const fiveHour = Math.round(limitPct(fiveHourReading))
    const fiveHourAhead = fiveHourReading && fiveHour > 0 ? (paceOf(fiveHourReading, now)?.delta ?? 0) : 0
    const exploreModel = modelOfAgent('Explore')
    const cache = usage?.promptCache
    const cacheLeft = cache?.isWarm && cache.expiresAt !== undefined ? cache.expiresAt - now : 0
    const isCold = !!cache && (!cache.isWarm || cacheLeft <= 0)
    const tips: Tip[] = []
    const add = (tip: Tip, when: boolean) => {
      if (when && !tips.some(x => x.key === tip.key)) tips.push(tip)
    }
    add(
      { key: 'ctx-full', icon: '⚠', color: RED, text: `Context ${ctx}% full. Compact before the next step.`, cmd: '/compact' },
      ctx >= 80,
    )
    add(
      {
        key: 'plan-forgot',
        icon: '◇',
        color: 'planMode',
        text: 'Your last request looks like a big change. Press Esc and plan it first.',
        cmd: '/plan ',
      },
      t.bigAsk && !t.inPlan,
    )
    add(
      {
        key: 'unplanned',
        icon: '▲',
        color: SERIOUS,
        text: `Last turn edited ${t.unplannedFiles} files without a plan. Start the next change with /plan.`,
        cmd: '/plan ',
      },
      t.unplannedFiles >= UNPLANNED_FILES && !t.inPlan,
    )
    add(
      { key: 'plan-model', icon: '◇', color: 'planMode', text: `Planning on ${leadName}. Opus writes sharper plans.`, cmd: '/model opus' },
      t.inPlan && !leadIsStrong,
    )
    add(
      { key: 'plan-ctx', icon: '◇', color: 'planMode', text: `Context ${ctx}% before planning. Compact first so the plan has room.`, cmd: '/compact' },
      t.inPlan && ctx >= 40 && ctx < 80,
    )
    add(
      {
        key: 'plan-explore',
        icon: '◇',
        color: 'planMode',
        text: `Let Explore${exploreModel ? ` (${pretty(exploreModel)})` : ''} map the code: the search stays out of the plan’s context.`,
        cmd: 'Use the Explore agent to find ',
        cmdLabel: 'Ask Explore',
      },
      t.inPlan && t.agents.length === 0,
    )
    // Switching the lead mid-chat re-reads the whole context into the new model's cache. That is
    // cheap while the context is small, or when the cache is cold (the next send re-writes it anyway).
    // Otherwise: after a plan, a Sonnet subagent builds from the plan alone while the lead keeps its
    // cache; near the limit, compact first or take Sonnet to the next chat.
    const ctxTokens = usage ? Math.round((ctxPct / 100) * usage.context.window) : 0
    const switchIsCheap = isCold || ctxTokens < CHEAP_SWITCH_TOKENS
    const whyCheap = isCold ? 'the cache is cold' : 'the context is small'
    add(
      switchIsCheap
        ? {
            key: 'plan-built',
            icon: '✓',
            color: GOOD,
            text:
              fiveHour >= 50
                ? `Plan approved, 5-hour limit at ${fiveHour}% and ${whyCheap}. Build on Sonnet to save quota.`
                : `Plan approved and ${whyCheap}: switching to Sonnet costs little now.`,
            cmd: '/model sonnet',
          }
        : {
            key: 'plan-built',
            icon: '✓',
            color: GOOD,
            text: `Plan approved. Let a Sonnet subagent build it; ${leadName} keeps its cache and reviews.`,
            cmd: 'Hand the implementation of the approved plan to a Sonnet subagent, then review its work.',
            cmdLabel: 'Delegate to Sonnet',
          },
      t.planExited && leadIsStrong,
    )
    const limitTip = (why: string): Tip =>
      switchIsCheap
        ? { key: 'limit-5h', icon: '▲', color: SERIOUS, text: `${why} Sonnet stretches what is left.`, cmd: '/model sonnet' }
        : {
            key: 'limit-5h',
            icon: '▲',
            color: SERIOUS,
            text: `${why} Switching model now re-reads ${compact(ctxTokens)} tokens: compact first, or start the next chat on Sonnet.`,
            cmd: '/compact',
          }
    add(limitTip(`5-hour limit at ${fiveHour}%.`), fiveHour >= 75 && leadIsStrong && !t.inPlan)
    add(
      limitTip(`5-hour limit at ${fiveHour}%, ${Math.round(fiveHourAhead)} points ahead of pace.`),
      fiveHourAhead >= 15 && fiveHour < 75 && leadIsStrong && !t.inPlan,
    )
    add(
      {
        key: 'wrap-up',
        icon: '⏏',
        color: WARN,
        text: `Context at ${compact(ctxTokens)} tokens. Switching task or taking a break? Write a handoff, then continue in a new chat.`,
        cmd: HANDOFF_PROMPT,
        cmdLabel: 'Write handoff',
      },
      ctxTokens >= WRAP_UP_TOKENS && !t.inPlan,
    )
    add(
      {
        key: 'cache-cold',
        icon: '○',
        color: WARN,
        text: `Cache cold: the next message re-sends ${compact(cache?.recacheTokens ?? 0)} tokens. Compact first to make it cheaper.`,
        cmd: '/compact',
      },
      isCold && (cache?.recacheTokens ?? 0) >= 50_000 && fiveHour >= 50 && leadIsStrong,
    )
    add(
      { key: 'ctx-soon', icon: '◐', color: WARN, text: `Context ${ctx}%. Compact soon to keep answers sharp.`, cmd: '/compact' },
      ctx >= 60 && ctx < 80 && !t.inPlan,
    )
    add(
      { key: 'advisor', icon: '✦', color: colorOf('opus'), text: `No advisor. Let Opus review ${leadName}'s hard calls.`, cmd: '/advisor opus' },
      !t.advisor && !leadIsStrong && lead !== '—',
    )
    const tipRows = tips.slice(0, 3).map(tip => (
      <Box key={tip.key} flexDirection="column" gap="xs">
        <Box flexDirection="row" gap={1}>
          <Text color={tip.color}>{tip.icon}</Text>
          <Text size="footnote">{tip.text}</Text>
        </Box>
        {tip.cmd && (
          <Box paddingLeft={2} flexDirection="row">
            <Button
              key={`tip-${tip.key}`}
              label={tip.cmdLabel ?? tip.cmd.trim()}
              onPress={() => $.prompt.fill({ text: tip.cmd ?? '', mode: 'insert' })}
            />
          </Box>
        )}
      </Box>
    ))

    // One line per model; pressing a line shows or hides its agent names.
    const rosterRows = rosterGroups.map(([model, names]) => {
      const isOpen = opened.includes(model)
      return (
        <Box key={model} flexDirection="column">
          {/* A Button draws its own ink, so the colored dot sits outside it, before the label. */}
          <Box flexDirection="row" gap={1} alignItems="center">
            <Text color={colorOf(model)}>●</Text>
            <Button
              key={`roster-${model}`}
              plain
              onPress={() =>
                update($, openGroups, list =>
                  list.includes(model) ? list.filter(m => m !== model) : [...list, model],
                )
              }
            >
              {model} <Text dimColor>· {names.length}</Text> <Text dimColor>{isOpen ? '▾' : '▸'}</Text>
            </Button>
          </Box>
          {isOpen && (
            <Box paddingLeft={4}>
              <Text size="footnote" dimColor>
                {names.join(' · ')}
              </Text>
            </Box>
          )}
        </Box>
      )
    })

    const logRows = t.log
      .slice(-5)
      .reverse()
      .map((line, i) => (
        <Box key={`${line.at}-${i}`} flexDirection="row" gap={1}>
          <Text mono size="footnote" dimColor>
            {clock(line.at)}
          </Text>
          <Text size="footnote" weight="semibold">
            {line.who}
          </Text>
          <Text size="footnote" dimColor>
            {line.text}
          </Text>
        </Box>
      ))

    // Prompt cache: warm with time left, or cold; the lead's hit rate; why it last missed; and
    // what a cold send re-writes. Drawn once either a measure or the lead's tokens exist.
    const hit = hitRate(t.cache)
    const missCause = cache?.lastMissCauses?.[0]
    const cacheRows: JSX.Element[] = []
    const keyed = (key: string, text: string) => (
      <Text key={key} size="footnote" dimColor>
        {text}
      </Text>
    )
    if (cache) {
      cacheRows.push(
        <Text key="state" weight="semibold">
          <Text color={isCold ? MUTED : GOOD}>{isCold ? '○ ' : '● '}</Text>
          {isCold ? 'cold' : `warm · ${timeLeft(cacheLeft)}`}
        </Text>,
      )
    }
    if (hit !== undefined) cacheRows.push(keyed('hit', `hit ${Math.round(hit * 100)}% this chat (lead)`))
    if (missCause) cacheRows.push(keyed('miss', `last miss: ${missLabel(missCause)}`))
    if (isCold && cache?.recacheTokens) {
      cacheRows.push(keyed('recache', `next send re-writes ${compact(cache.recacheTokens)} tokens`))
    }

    return (
      <Box flexDirection="column" paddingX={1} gap={1}>
        {/* Hero tiles: who is doing what, at a glance */}
        <Box flexDirection="row" gap={1}>
          {tile(
            'lead',
            '◆ LEAD',
            colorOf(lead),
            pretty(lead),
            <Box flexDirection="column">
              {t.effort ? (
                <Text size="footnote">
                  <Text color={colorOf(lead)}>{onPips}</Text>
                  <Text dimColor>
                    {offPips} {t.effort}
                  </Text>
                </Text>
              ) : (
                metaText(`${t.leadRequests} requests`)
              )}
              {t.lastTurn5h >= 0 && metaText(`last turn ${Math.round(t.lastTurn5h)}% of 5h`)}
            </Box>,
          )}
          {tile(
            'advisor',
            '✦ ADVISOR',
            t.advisor ? colorOf(t.advisor) : MUTED,
            t.advisor ? pretty(t.advisor) : 'Off',
            metaText(
              t.advisor
                ? `${t.advisorCalls} calls${t.lastAdvisorAt ? ` · ${clock(t.lastAdvisorAt)}` : ''}`
                : '/advisor opus',
            ),
          )}
        </Box>
        <Box flexDirection="row" gap={1}>
          {tile(
            'agents',
            '⚡ SUBAGENTS',
            running.length > 0 ? colorOf(running[0]?.model ?? '') : MUTED,
            `${running.length} running`,
            metaText(`${t.agents.length} this chat`),
          )}
          {tile(
            'context',
            '◔ CONTEXT',
            limitColor(ctxPct),
            `${Math.round(ctxPct)}%`,
            metaText(
              usage
                ? `${levelOf(ctxPct).icon} ${levelOf(ctxPct).word} · of ${compact(usage.context.window)}`
                : '—',
            ),
          )}
        </Box>

        {/* Subagent runs: only once there are some; the tile covers the empty case */}
        {runRows.length > 0 && card('runs', heading('⚡', 'SUBAGENT RUNS'), 1, runRows)}

        {/* Tokens by model */}
        {card('tokens', heading('▤', 'TOKENS', compact(total)), 2, [
          ...(tokenRows.length > 0
            ? tokenRows
            : [
                <Text key="none" size="footnote" dimColor>
                  Counted from the next request on.
                </Text>,
              ]),
          ...(cachedTotal > 0
            ? [
                <Text key="cached" size="footnote" dimColor>
                  + {compact(cachedTotal)} re-read from cache (not in the bars)
                </Text>,
              ]
            : []),
        ])}

        {/* Prompt cache of the main conversation */}
        {cacheRows.length > 0 && card('cache', heading('❄', 'CACHE', cache ? `${cache.ttl} TTL` : undefined), 0, cacheRows)}

        {/* Plan limits */}
        {limitRows.length > 0 && card('limits', heading('◷', 'PLAN LIMITS'), 2, limitRows)}

        {/* Roster: which agent runs on which model */}
        {/* Suggestions: next moves, weighted toward planning and saving tokens */}
        {tipRows.length > 0 &&
          card('tips', heading('✧', 'SUGGESTIONS', t.inPlan ? 'plan mode' : undefined), 1, tipRows)}

        {rosterRows.length > 0 && card('roster', heading('☰', 'AGENTS BY MODEL', 'press to expand'), 0, rosterRows)}

        {/* Log, newest first */}
        {logRows.length > 0 && card('log', heading('⏱', 'RECENT'), 0, logRows)}

        {/* The plan-mode note in the lead's prompt: always in view, so it is never a hidden effect */}
        <Box flexDirection="row" gap={1} alignItems="center" paddingX={1}>
          <Text size="footnote" dimColor>
            ◇ Plan-mode nudge: {nudgeOn ? 'on' : 'off'}
          </Text>
          <Button key="nudge-toggle" plain onPress={() => setNudge($, !nudgeOn)}>
            <Text size="footnote">{nudgeOn ? 'Turn off' : 'Turn on'}</Text>
          </Button>
        </Box>
      </Box>
    )
   } catch (err) {
    const { Box, Text } = $.ui.resolve(e)
    return (
      <Box flexDirection="column" padding={1}>
        <Text dimColor>Model team could not draw this time.</Text>
        <Text dimColor size="footnote">
          {clip(String(err), 200)}
        </Text>
      </Box>
    )
   }
  })
}
