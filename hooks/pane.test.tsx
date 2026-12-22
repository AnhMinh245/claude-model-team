import { expect, test } from 'claude-code/testing'
import { looksBig, paceOf } from './register'
import type { On } from 'claude-code'

const PANE = {
  plugin: 'model-team',
  component: 'Pane',
  requestId: 'model-team',
  props: {
    title: 'Model team',
    isFocused: false,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

test('the pane draws its tiles and sections at narrow and wide widths', async ($, on) => {
  on('command.register', () => ({ value: { command: 'model-team' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  for (const surface of ['desktop', 'terminal'] as const) {
    for (const bodyColumns of [30, 60]) {
      const ui = await $.ui.mount({ ...PANE, surface, props: { ...PANE.props, bodyColumns } })

      expect((await ui.find({ type: 'Text', text: /LEAD/ }))?.text).toContain('LEAD')
      expect(await ui.find({ type: 'Text', text: /ADVISOR/i })).toBeUndefined()
      expect((await ui.find({ type: 'Text', text: /TOKENS/ }))?.text).toContain('TOKENS')
      await ui.unmount()
    }
  }
})

test('the widget shows a three-line glance', async ($, on) => {

  const ui = await $.ui.mount({
    ...PANE,
    surface: 'desktop',
    props: { ...PANE.props, bodyColumns: 24, placement: 'widget' },
  })

  expect((await ui.find({ type: 'Text', text: /running/ }))?.text).toContain('0 running')
  await ui.unmount()
})

test('no suggestions card while there is nothing to suggest', async ($, on) => {

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop', props: { ...PANE.props, bodyColumns: 40 } })

  expect(await ui.find({ type: 'Text', text: /SUGGESTIONS/ })).toBeUndefined()
  await ui.unmount()
})

test('a big request outside plan mode brings a /plan tip that fills the prompt', async ($, on) => {
  on('prompt.submit', (_, e) => e)
  on('ui.toast', () => ({ value: undefined }))
  const filled: string[] = []
  on('prompt.fill', (_, e) => {
    filled.push(e.text)
    return { isFilled: true }
  })

  // Only the text matters to the mod; the engine's other fields are left out of the test.
  await $.prompt.submit({ text: 'Refactor the billing module to the new session store' } as never)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop', props: { ...PANE.props, bodyColumns: 40 } })

  expect((await ui.find({ type: 'Text', text: /SUGGESTIONS/ }))?.text).toContain('SUGGESTIONS')
  await ui.press({ key: 'tip-plan-forgot' })
  expect(filled).toContain('/plan ')
  await ui.unmount()
})

test('a big-looking prompt is told apart from a small one', async () => {
  expect(looksBig('Refactor the auth module to use the new session store')).toBe(true)
  expect(looksBig('Thêm tính năng xuất báo cáo PDF')).toBe(true)
  expect(looksBig('- one\n- two\n- three')).toBe(true)
  expect(looksBig('x'.repeat(900))).toBe(true)
  expect(looksBig('fix the typo in README')).toBe(false)
  expect(looksBig('Border rõ hơn 1 chút')).toBe(false)
  expect(looksBig('/compact')).toBe(false)
  // A long prompt alone, or a long question that only mentions design, is not a big change.
  expect(looksBig('x'.repeat(300))).toBe(false)
  expect(
    looksBig(`Khảo sát các mod đang hot và đánh giá cách thiết kế panel của tôi, ${'chi tiết '.repeat(40)}`),
  ).toBe(false)
  expect(looksBig(`Tại sao cách tích hợp này chậm? ${'ngữ cảnh '.repeat(20)}`)).toBe(false)
  // A weaker verb counts once the prompt is long enough to be a real task.
  expect(looksBig('Tích hợp')).toBe(false)
  expect(looksBig(`Tích hợp module thanh toán với cổng mới, ${'yêu cầu '.repeat(15)}`)).toBe(true)
})

test('the right-click menu row shows the pane, even with no command typed', async ($, on) => {
  on('ui.panes', () => ({ value: [] }))
  const opened: string[] = []
  on('ui.open', (_, e) => {
    opened.push(e.id)
    return { value: { isPlaced: true } }
  })

  const ui = await $.ui.mount({
    plugin: 'model-team',
    component: 'ContextMenu',
    surface: 'desktop',
    props: {},
  } as never)

  await ui.press({ key: 'model-team-toggle' })
  expect(opened).toContain('model-team')
  await ui.unmount()
})

// A chat a few turns in: subagents of every status (one resumed, so its id repeats),
// several models, a log, limits and a pending tip. The pane must still draw.
const BUSY_TEAM = {
  lead: 'claude-opus-5-5',
  effort: 'high',
  leadRequests: 42,
  agents: [
    { id: 'a1', type: 'Explore', desc: 'Find the EPUB sources', model: 'claude-haiku-5-5', status: 'completed', startedAt: 1, endedAt: 9000, tokens: 80000, cached: 400000 },
    { id: 'a2', type: 'general-purpose', desc: 'Write the build script for all 13 volumes', model: 'claude-sonnet-5-5', status: 'running', startedAt: 2, tokens: 0, cached: 0 },
    { id: 'a2', type: 'general-purpose', desc: 'Resume: finish the script', model: 'claude-sonnet-5-5', status: 'failed', startedAt: 3, endedAt: 7000, tokens: 0, cached: 0 },
    { id: 'a3', type: 'tester', desc: '', model: 'haiku', status: 'stopped', startedAt: 4, endedAt: 5000, tokens: 0, cached: 0 },
  ],
  tokens: [
    { model: 'claude-opus-5-5', count: 250000, cached: 9000000 },
    { model: 'claude-haiku-5-5', count: 80000, cached: 400000 },
    { model: 'claude-sonnet-5-5', count: 120000, cached: 1000000 },
  ],
  roster: [
    { name: 'Explore', model: 'haiku' },
    { name: 'planner', model: 'opus' },
    { name: 'ui-ux-designer', model: 'inherit' },
  ],
  log: [
    { at: 1795526482964, who: 'Explore', text: 'started · Haiku 5.5' },
    { at: 1795526482965, who: 'Explore', text: 'completed' },
    { at: 1795526482966, who: 'lead', text: 'edited 5 files without a plan' },
  ],
  inPlan: false,
  planExited: false,
  bigAsk: true,
  unplannedFiles: 5,
  cache: { read: 9000000, write: 300000, fresh: 20000 },
  lastTurn5h: 4,
}

test('the pane still draws a few turns in, with subagents, limits and tips', async ($, on) => {
  on('state.get', (_, e) => {
    const key = (e as unknown as { key: string }).key
    if (key === 'team') return { value: { value: { shape: 'team-7', value: BUSY_TEAM }, version: 1 } }
    if (key === 'usageSnap') {
      return {
        value: {
          value: {
            context: { percent: 83, window: 1000000 },
            rateLimits: [
              { kind: 'five_hour', percentUsed: 91, resetsAt: '2099-01-01T10:00:00Z' },
              { kind: 'seven_day', percentUsed: 12.5 }, // engines report one decimal
            ],
            promptCache: { isWarm: false, ttl: '1h', lastMissCauses: ['ttl_expired_1h'], recacheTokens: 180000 },
          },
          version: 1,
        },
      }
    }
    return { value: { value: undefined, version: 0 } }
  })

  for (const surface of ['desktop', 'terminal'] as const) {
    for (const bodyColumns of [30, 48]) {
      const ui = await $.ui.mount({ ...PANE, surface, props: { ...PANE.props, bodyColumns } })
      expect((await ui.find({ type: 'Text', text: /could not draw/ }))).toBeUndefined()
      expect((await ui.find({ type: 'Text', text: /SUBAGENT RUNS/ }))?.text).toContain('SUBAGENT RUNS')
      expect((await ui.find({ type: 'Text', text: /SUGGESTIONS/ }))?.text).toContain('SUGGESTIONS')
      // The cache card: cold, its hit rate, why it missed and what the next send re-writes.
      expect((await ui.find({ type: 'Text', text: /cold/ }))?.text).toContain('cold')
      expect((await ui.find({ type: 'Text', text: /hit \d+%/ }))?.text).toContain('hit 97%')
      expect((await ui.find({ type: 'Text', text: /last miss/ }))?.text).toContain('cache expired (1 h)')
      expect((await ui.find({ type: 'Text', text: /re-writes/ }))?.text).toContain('180k')
      expect((await ui.find({ type: 'Text', text: /last turn/ }))?.text).toContain('4% of 5h')
      // Several models: the total and cache reads in the tile, the split in its own card.
      expect((await ui.find({ type: 'Text', text: /cached$/ }))?.text).toBe('+10.4M cached')
      expect(await ui.find({ type: 'Text', text: /TOKENS BY MODEL/ })).toBeDefined()
      await ui.unmount()
    }
  }
})

// Seeds the team and the usage snapshot the pane reads, for tips that depend on them.

const seed = (on: On, team: object, fiveHour: number, ctxPct: number, promptCache?: object) => {
  on('state.get', (_, e) => {
    const key = (e as unknown as { key: string }).key
    if (key === 'team') return { value: { value: { shape: 'team-7', value: team }, version: 1 } }
    if (key === 'usageSnap') {
      return {
        value: {
          value: {
            context: { percent: ctxPct, window: 1000000 },
            rateLimits: [{ kind: 'five_hour', percentUsed: fiveHour }],
            promptCache,
          },
          version: 1,
        },
      }
    }
    return { value: { value: undefined, version: 0 } }
  })
}
const PLANNED = { ...BUSY_TEAM, agents: [], bigAsk: false, unplannedFiles: 0, planExited: true }
const WARM = { isWarm: true, ttl: '1h', expiresAt: Date.now() + 30 * 60_000 }
const COLD = { isWarm: false, ttl: '1h', recacheTokens: 110000 }

// Switching the lead re-reads the context into a new cache, so the post-plan tip switches only
// when that is cheap (context under 30k tokens, or a cold cache) and delegates otherwise.
const POST_PLAN_CASES = [
  ['with a big warm context, the post-plan tip delegates to a Sonnet subagent', 5, 15, WARM, 'Sonnet subagent'],
  ['past half the 5-hour limit, a big warm context still delegates', 60, 15, WARM, 'Sonnet subagent'],
  ['past half the 5-hour limit, a small context switches to Sonnet', 60, 2, WARM, '/model sonnet'],
  ['with a small context, the post-plan tip switches to Sonnet', 5, 2, WARM, '/model sonnet'],
  ['with a cold cache, the post-plan tip switches to Sonnet', 5, 15, COLD, '/model sonnet'],
] as const

for (const [name, fiveHour, ctxPct, cache, expected] of POST_PLAN_CASES) {
  test(name, async ($, on) => {
    seed(on, PLANNED, fiveHour, ctxPct, cache)
    const filled: string[] = []
    on('prompt.fill', (_, e) => {
      filled.push(e.text)
      return { isFilled: true }
    })
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop', props: { ...PANE.props, bodyColumns: 40 } })
    await ui.press({ key: 'tip-plan-built' })
    expect(filled.join(' ')).toContain(expected)
    await ui.unmount()
  })
}

// Switching the lead mid-chat re-reads the context into a new cache: the limit tip only offers
// /model sonnet when that is cheap (small context, or a cold cache that re-writes anyway).
const QUIET = { ...BUSY_TEAM, agents: [], bigAsk: false, unplannedFiles: 0, planExited: false }

const LIMIT_CASES = [
  ['a big warm context gets compact-first instead of a switch', 11, WARM, '/compact', /re-reads 110k tokens/],
  ['a small context still gets the switch', 2, WARM, '/model sonnet', /Sonnet stretches/],
  ['a cold cache still gets the switch, whatever the context', 11, COLD, '/model sonnet', /Sonnet stretches/],
] as const

for (const [name, ctxPct, cache, expected, text] of LIMIT_CASES) {
  test(`limit tip: ${name}`, async ($, on) => {
    seed(on, QUIET, 80, ctxPct, cache)
    const filled: string[] = []
    on('prompt.fill', (_, e) => {
      filled.push(e.text)
      return { isFilled: true }
    })
    const ui = await mountPane($)
    expect((await ui.find({ type: 'Text', text: /5-hour limit at 80%/ }))?.text).toMatch(text)
    await ui.press({ key: 'tip-limit-5h' })
    expect(filled).toEqual([expected])
    await ui.unmount()
  })
}

// From 150k tokens of context the panel suggests a handoff and a fresh chat.
const WRAP_UP_CASES = [
  ['a 160k context gets the wrap-up tip', 16, true],
  ['a 100k context does not', 10, false],
] as const

for (const [name, ctxPct, shown] of WRAP_UP_CASES) {
  test(`wrap-up tip: ${name}`, async ($, on) => {
    seed(on, QUIET, 10, ctxPct, WARM)
    const filled: string[] = []
    on('prompt.fill', (_, e) => {
      filled.push(e.text)
      return { isFilled: true }
    })
    const ui = await mountPane($)
    const row = await ui.find({ type: 'Text', text: /Write a handoff/ })
    if (shown) {
      expect(row?.text).toMatch(/160k tokens/)
      await ui.press({ key: 'tip-wrap-up' })
      expect(filled[0]).toMatch(/^Write a short handoff/)
    } else {
      expect(row).toBeUndefined()
    }
    await ui.unmount()
  })
}

test('with no surface attached the pane is not opened, so no no-surface error', async ($, on) => {
  on('command.register', () => ({ value: { command: 'model-team' } }))
  on('session.surfaces', () => ({ value: [] }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  const opened: string[] = []
  on('ui.open', (_, e) => {
    opened.push(e.id)
    return { value: { isPlaced: false, reason: 'no-surface' } }
  })

  await $.session.start({ cwd: '/', surface: null, isInteractive: true } as never)
  expect(opened).toEqual([])
})

for (const [surface, opens] of [['terminal', false], ['desktop', true], ['vscode', true]] as const) {
  test(`a new ${surface} chat ${opens ? 'opens' : 'does not open'} the pane by itself`, async ($, on) => {
    on('command.register', () => ({ value: { command: 'model-team' } }))
    on('session.surfaces', () => ({ value: [surface] }))
    on('session.start', (_, e) => ({ cwd: e.cwd }))
    on('ui.panes', () => ({ value: [] }))
    on('store.get', () => ({ value: undefined }))
    const opened: string[] = []
    on('ui.open', (_, e) => {
      opened.push(e.id)
      return { value: { isPlaced: true } }
    })

    await $.session.start({ cwd: '/', surface, isInteractive: true })
    expect(opened).toEqual(opens ? ['model-team'] : [])
  })

  test(`/model-team in ${surface} ${opens ? 'remembers' : 'does not remember'} the choice`, async ($, on) => {
    on('session.surfaces', () => ({ value: [surface] }))
    let isShown = false
    on('ui.panes', () => ({ value: isShown ? [{ id: 'model-team', isShown: true }] : [] }) as never)
    on('ui.open', () => {
      isShown = true
      return { value: { isPlaced: true } }
    })
    on('ui.close', () => {
      isShown = false
      return { value: undefined }
    })
    const stored: unknown[] = []
    on('store.set', (_, e) => {
      if (e.key === 'autoOpen') stored.push(e.value)
      return { value: undefined }
    })

    await $.command.run({ command: 'model-team', args: '' } as never)
    expect(isShown).toBe(true)
    await $.command.run({ command: 'model-team', args: '' } as never)
    expect(isShown).toBe(false)
    expect(stored).toEqual(opens ? [true, false] : [])
  })
}

test('the status line keeps its own text and adds the running subagents', async ($, on) => {
  // What the mod hands the engine to draw: `text` may hold escape sequences, a Text child may not.
  let drawn: string | null = null
  on('ui.render', { component: 'StatusLine' }, (_, e) => {
    drawn = e.props.text
    return { type: 'Text', props: {}, children: ['line'] } as never
  })
  on('agent.spawn', () => ({ agentId: 'a9', model: 'claude-haiku-5-5' }) as never)
  const line = async () => {
    const ui = await $.ui.mount({
      plugin: 'claude-code',
      component: 'StatusLine',
      surface: 'terminal',
      props: { text: 'homelab | main', isManaged: false, isWorking: true, maxRows: 5 },
    } as never)
    await ui.unmount()
    return drawn
  }

  expect(await line()).toBe('homelab | main')
  await $.agent.spawn({ tool_use_id: 't9', subagentType: 'Explore', description: 'x', prompt: 'x' } as never)
  expect(await line()).toBe('homelab | main \u001b[2m|\u001b[0m ⚡1')
})

test('with one model the tokens tile stands alone, with no split card', async ($, on) => {
  const one = { ...BUSY_TEAM, agents: [], tokens: [{ model: 'claude-sonnet-5-5', count: 100000, cached: 0 }] }
  on('state.get', (_, e) => {
    const key = (e as unknown as { key: string }).key
    if (key === 'team') return { value: { value: { shape: 'team-7', value: one }, version: 1 } }
    return { value: { value: undefined, version: 0 } }
  })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop', props: { ...PANE.props, bodyColumns: 40 } })
  expect((await ui.find({ type: 'Text', text: /TOKENS/ }))?.text).toBe('▤ TOKENS')
  expect(await ui.find({ type: 'Text', text: /100k/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /TOKENS BY MODEL/ })).toBeUndefined()
  await ui.unmount()
})

// ---------- event → state: the hooks that feed the pane ----------

const usageOf = (fiveHour: number, promptCache?: object) => ({
  startedAt: 0,
  context: { percent: 20, window: 1000000 },
  rateLimits: [{ kind: 'five_hour', percentUsed: fiveHour, resetsAt: '2099-01-01T10:00:00Z' }],
  promptCache,
})

const stepUsage = (model: string, input: number, write: number, read: number, output: number) => ({
  model,
  input_tokens: input,
  cache_creation_input_tokens: write,
  cache_read_input_tokens: read,
  output_tokens: output,
})

// Answers turn.step beneath the plugin; the returned function runs one request through it,
// answered with the given usage. Call before the test's first call on $.
function stepper(on: On) {
  let usage: object = {}
  on('turn.step', async function* (_, e) {
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage } as never
  })
  return async ($: any, agentId: string | undefined, next: object) => {
    usage = next
    const stream = $.turn.step({ turnId: 't1', index: 0, model: (next as { model: string }).model, agentId } as never)
    for await (const _ of stream) {
      // drain
    }
    return stream.result
  }
}

// An in-memory $.store beneath the plugin, as a session keeps one.
function memStore(on: On) {
  const kept = new Map<string, unknown>()
  on('store.get', (_, e) => ({ value: kept.get(e.key) }) as never)
  on('store.set', (_, e) => {
    kept.set(e.key, e.value)
    return { value: undefined } as never
  })
}

const mountPane = ($: any) =>
  $.ui.mount({ ...PANE, surface: 'desktop', props: { ...PANE.props, bodyColumns: 48 } })

test('three files edited by the lead without a plan are flagged when the turn ends', async ($, on) => {
  on('session.usage', () => ({ value: usageOf(40) }) as never)
  on('tool.call', () => ({ result: 'ok' }) as never)
  on('turn.start', (_, e) => ({ turnId: e.turnId }) as never)
  on('turn.complete', () => ({ text: '' }) as never)

  await $.turn.start({ turnId: 't1', text: 'go' } as never)
  for (const file of ['a.ts', 'b.ts', 'c.ts']) {
    await $.tool.call({ tool: 'Edit', file_path: file, old_string: 'x', new_string: 'y' } as never)
  }
  await $.turn.complete({ turnId: 't1', reason: 'answer', answer: '' } as never)

  const ui = await mountPane($)
  expect((await ui.find({ type: 'Text', text: /without a plan/ }))?.text).toContain('3 files')
  await ui.unmount()
})

test('tokens add up per model, per subagent run, and into the lead cache hit rate', async ($, on) => {
  on('session.usage', () => ({ value: usageOf(10) }) as never)
  on('agent.spawn', () => ({ model: 'claude-haiku-5-5', agentId: 'ag1' }) as never)
  const step = stepper(on)

  await $.agent.spawn({ tool_use_id: 'tu1', prompt: 'find', description: 'Find files', subagentType: 'Explore', parentModel: 'claude-opus-5-5', background: false, fork: false } as never)
  await step($, undefined, stepUsage('claude-opus-5-5', 1000, 9000, 90000, 2000))
  await step($, 'ag1', stepUsage('claude-haiku-5-5', 30000, 10000, 0, 8000))

  const ui = await mountPane($)
  // The subagent's run shows its own fresh tokens: 30k + 10k + 8k.
  expect((await ui.find({ type: 'Text', text: /tok/ }))?.text).toContain('48k tok')
  // The lead's hit rate counts only the lead: 90k read of 100k input.
  expect((await ui.find({ type: 'Text', text: /hit \d+%/ }))?.text).toContain('hit 90%')
  expect((await ui.find({ type: 'Text', text: /Haiku 5\.5/ }))?.text).toContain('Haiku 5.5')
  await ui.unmount()
})

test('a subagent that reports back is shown completed', async ($, on) => {
  on('agent.spawn', () => ({ model: 'claude-sonnet-5-5', agentId: 'ag2' }) as never)
  on('agent.report', () => ({ text: 'done' }) as never)

  await $.agent.spawn({ tool_use_id: 'tu2', prompt: 'build', description: 'Build it', subagentType: 'general-purpose', parentModel: 'claude-opus-5-5', background: false, fork: false } as never)
  await $.agent.report({ agentId: 'ag2', subagentType: 'general-purpose', status: 'completed', text: 'done' } as never)

  const ui = await mountPane($)
  expect((await ui.find({ type: 'Text', text: /✓/ }))?.text).toContain('✓')
  expect((await ui.find({ type: 'Text', text: /0 running/ }))?.text).toContain('0 running')
  await ui.unmount()
})

test('the cache card follows session.measure: warm with time left, then cold', async ($, on) => {
  on('session.measure', (_, e) => ({ changed: e.changed }) as never)

  const measure = (promptCache: object) =>
    $.session.measure({ ...usageOf(20, promptCache), changed: ['promptCache'] } as never)

  await measure({ isWarm: true, ttl: '5m', expiresAt: Date.now() + 3 * 60_000 })
  let ui = await mountPane($)
  expect((await ui.find({ type: 'Text', text: /warm/ }))?.text).toContain('3 min left')
  await ui.unmount()

  await measure({ isWarm: false, ttl: '5m', lastMissCauses: ['tools_changed'], recacheTokens: 64000 })
  ui = await mountPane($)
  expect((await ui.find({ type: 'Text', text: /cold/ }))?.text).toContain('cold')
  expect((await ui.find({ type: 'Text', text: /last miss/ }))?.text).toContain('tools changed')
  expect((await ui.find({ type: 'Text', text: /re-writes/ }))?.text).toContain('64k')
  await ui.unmount()
})

test('pace compares use with an even spend across the window', async () => {
  const now = Date.parse('2026-12-09T12:00:00Z')
  // Half of a 5-hour window gone (resets in 2.5 h) with 70% used: 20 points ahead.
  const half = paceOf({ kind: 'five_hour', percentUsed: 70, resetsAt: '2026-12-09T14:30:00Z' }, now)
  expect(Math.round(half?.delta ?? NaN)).toBe(20)
  // A weekly window one day in with 5% used: under pace.
  const week = paceOf({ kind: 'seven_day', percentUsed: 5, resetsAt: '2026-12-15T12:00:00Z' }, now)
  expect((week?.delta ?? 0) < 0).toBe(true)
  // A window that already reset reads even; one with no reset time has no pace.
  expect(paceOf({ kind: 'five_hour', percentUsed: 90, resetsAt: '2026-12-09T11:00:00Z' }, now)?.delta).toBe(0)
  expect(paceOf({ kind: 'five_hour', percentUsed: 90 }, now)).toBeUndefined()
})

test('a turn that moves the 5-hour limit from 40% to 43% shows "last turn 3%"', async ($, on) => {
  on('turn.start', (_, e) => ({ turnId: e.turnId }) as never)
  on('turn.complete', () => ({ text: '' }) as never)
  let fiveHour = 40
  on('session.usage', () => ({ value: usageOf(fiveHour) }) as never)
  on('session.measure', (_, e) => ({ changed: e.changed }) as never)

  await $.session.measure({ ...usageOf(40), changed: ['rateLimits'] } as never)
  await $.turn.start({ turnId: 't1', text: 'go' } as never)
  fiveHour = 43
  await $.turn.complete({ turnId: 't1', reason: 'answer', answer: '' } as never)

  const ui = await mountPane($)
  expect((await ui.find({ type: 'Text', text: /last turn/ }))?.text).toContain('3% of 5h')
  await ui.unmount()
})

test('the plan-mode nudge can be switched off and on again', async ($, on) => {
  memStore(on)
  on('command.register', () => ({ value: { command: 'model-team' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('prompt.compose', () => ({ sections: [] }) as never)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const compose = async () =>
    (await $.prompt.compose({ tools: ['Agent', 'Read'], model: 'claude-opus-5-5', promptModel: 'claude-opus-5-5', surfaces: ['desktop'], outputStyle: null, traits: [] } as never)).sections.map(s => s.id)

  expect(await compose()).toContain('model-team-plan-nudge')
  const off = await $.command.run({ command: 'model-team', args: 'nudge off' } as never)
  expect(JSON.stringify(off)).toContain('nudge off')
  expect(await compose()).not.toContain('model-team-plan-nudge')
  await $.command.run({ command: 'model-team', args: 'nudge on' } as never)
  expect(await compose()).toContain('model-team-plan-nudge')
})

test('offered agent types join the roster, and a spawn teaches their model', async ($, on) => {
  memStore(on)
  on('agent.offer', () => ({ isOffered: true }) as never)
  on('agent.spawn', () => ({ model: 'claude-haiku-5-5', agentId: 'ag3' }) as never)
  // Plan mode with no subagents yet brings the Explore tip.
  on('prompt.attachment', () => ({ text: '' }) as never)
  await $.prompt.attachment({ type: 'plan_mode', text: '' } as never)

  await $.agent.offer({ agent: 'Explore', description: 'Fast search', source: 'built-in' } as never)
  let ui = await mountPane($)
  expect(JSON.stringify(await ui.find({ text: /Not run yet/ }))).toContain('Not run yet')
  expect((await ui.find({ type: 'Text', text: /Let Explore/ }))?.text).toContain('Let Explore map')
  await ui.unmount()

  await $.agent.spawn({ tool_use_id: 'tu3', prompt: 'find', description: 'Find', subagentType: 'Explore', parentModel: 'claude-opus-5-5', background: false, fork: false } as never)
  ui = await mountPane($)
  expect(await ui.find({ text: /Not run yet/ })).toBeUndefined()
  await ui.unmount()
})
