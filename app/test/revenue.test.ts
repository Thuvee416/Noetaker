import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openStore, type Store } from '../src/main/store'
import { hookNotes } from '../src/main/notes'
import { createQueue } from '../src/main/notes/queue'
import { transcriptHead, type Llm } from '../src/main/notes/enhance'
import { meetingKind, oneNextMove, parseRevenue, quoteSupported, revenueBrief, revenuePrompt, revenueSection, type RevenueDraft } from '../src/main/notes/revenue'

const transcript = [
  'Jordan Lee: I am Jordan Lee and I buy for Acme.',
  'Jordan Lee: We want to buy the platform this quarter for forty thousand dollars.',
  'Jordan Lee: The rollout has been too slow for our team.',
  'Jordan Lee: The security review is still open.',
  'Jordan Lee: We will choose on price and on the security review.',
  'Jordan Lee: I will take it to the buying group next month.',
  'Jordan Lee: I will push this with our buying group.',
  'You: I will send the proposal by Friday.',
  'Jordan Lee: Support tickets fell by half after the pilot.',
  'Jordan Lee: Northwind is the other vendor we are looking at.',
  'Jordan Lee: Can you follow up next week?',
  'Jordan Lee: What discount can you offer on the platform?',
].join('\n')

const said = (fact: string, quote: string) => ({ fact, quote })
const sales = (over: Partial<RevenueDraft> = {}): RevenueDraft => ({
  kind: 'sales', kindQuote: 'We want to buy the platform this quarter', lines: {}, letters: {}, ...over,
})
const account = said('Acme, Jordan Lee (buyer)', 'I am Jordan Lee and I buy for Acme')
const labels = ['Account', 'Deal', 'Ask', 'Risk', 'Proof', 'Commitment', 'Open', 'Next', 'Metrics', 'Economic buyer', 'Decision criteria', 'Decision process', 'Paper process', 'Identify pain', 'Champion', 'Competition']

const full = sales({
  lines: {
    next: said('Follow up next week', 'Can you follow up next week'),
    account,
    open: said('What discount can they offer', 'What discount can you offer on the platform'),
    commitment: said('You send the proposal by Friday', 'I will send the proposal by Friday'),
    proof: said('Tickets fell by half', 'Support tickets fell by half after the pilot'),
    risk: said('The rollout has been too slow', 'The rollout has been too slow for our team'),
    ask: said('A discount on the platform', 'What discount can you offer on the platform'),
    deal: said('Platform, forty thousand, this quarter', 'buy the platform this quarter for forty thousand dollars'),
  },
  letters: {
    competition: said('Northwind', 'Northwind is the other vendor we are looking at'),
    metrics: said('Tickets fell by half', 'Support tickets fell by half after the pilot'),
    champion: said('Jordan will push it', 'I will push this with our buying group'),
    identifyPain: said('The rollout is too slow', 'The rollout has been too slow for our team'),
    paperProcess: said('Security review is open', 'The security review is still open'),
    decisionProcess: said('Jordan takes it to the buying group next month', 'take it to the buying group next month'),
    decisionCriteria: said('Price and the security review', 'choose on price and on the security review'),
    economicBuyer: said('Jordan Lee buys for Acme', 'I am Jordan Lee and I buy for Acme'),
  },
})

describe('revenue section rules', () => {
  it('shows the brief, then MEDDPICC, in order, each line a fact and its quote', () => {
    const body = revenueSection([full], transcript)!
    expect(body.startsWith('## Revenue\n')).toBe(true)
    const at = labels.map((label) => body.indexOf(`**${label}:**`))
    expect(at.every((i) => i > 0)).toBe(true)
    expect(at).toEqual([...at].sort((a, b) => a - b))
    expect(body.indexOf('### MEDDPICC')).toBeGreaterThan(at[labels.indexOf('Next')])
    expect(body.indexOf('### MEDDPICC')).toBeLessThan(at[labels.indexOf('Metrics')])
    expect(body).toContain('- **Account:** Acme, Jordan Lee (buyer) "I am Jordan Lee and I buy for Acme"')
    expect(body).not.toContain('\n\n')
  })

  it('shows it for customer success, and for a sales call, and for nothing else', () => {
    expect(meetingKind('customer success')).toBe('customer-success')
    expect(meetingKind('Customer-success review')).toBe('customer-success')
    expect(meetingKind('Sales call')).toBe('sales')
    expect(meetingKind('cs')).toBeNull()
    expect(meetingKind('other')).toBeNull()
    expect(meetingKind('not sales')).toBeNull()
    expect(revenueSection([sales({ kind: 'customer success', lines: { account } })], transcript)).toContain('## Revenue')
    expect(revenueSection([sales({ kind: 'planning', lines: { account } })], transcript)).toBeNull()
    expect(revenueSection([sales({ kind: '', lines: { account } })], transcript)).toBeNull()
  })

  it('shows nothing when the words that make it a revenue meeting are not in the transcript', () => {
    expect(revenueSection([sales({ kindQuote: '', lines: { account } })], transcript)).toBeNull()
    expect(revenueSection([sales({ kindQuote: 'this was a casual standup about the roadmap', lines: { account } })], transcript)).toBeNull()
  })

  it('hides a line the transcript does not support, and shows nothing when every line is like that', () => {
    const body = revenueSection([sales({
      lines: {
        account,
        risk: said('They will leave for Initech next month', 'they will leave for Initech next month'),
        deal: said('A million dollars tomorrow', 'a million dollars in cash tomorrow'),
      },
    })], transcript)!
    expect(body).toContain('**Account:**')
    expect(body).not.toContain('**Risk:**')
    expect(body).not.toContain('**Deal:**')
    expect(body).not.toContain('Initech')
    expect(revenueSection([sales({ lines: { deal: said('A million dollars tomorrow', 'a million dollars in cash tomorrow') } })], transcript)).toBeNull()
  })

  it('a quote must be the transcript’s own words: case and punctuation can differ, a fragment inside a word cannot', () => {
    const body = revenueSection([sales({ lines: { proof: said('Tickets fell by half', 'support tickets fell by half after the pilot') } })], transcript)!
    expect(body).toContain('"support tickets fell by half after the pilot"')
    expect(quoteSupported('ort tickets fell by half', transcript)).toBe(false)
    expect(quoteSupported('tickets fell', transcript)).toBe(false)
    expect(quoteSupported('support tickets fell by half after the pilot program', transcript)).toBe(false)
    expect(quoteSupported('Can you follow up next week', transcript)).toBe(true)
  })

  it('hides an empty MEDDPICC letter, and the heading when every letter is empty', () => {
    const some = revenueSection([sales({
      lines: { account },
      letters: {
        metrics: said('Tickets fell by half', 'Support tickets fell by half after the pilot'),
        champion: said('Pat will fight for it', 'Pat will fight for this internally'),
        economicBuyer: said('', 'I am Jordan Lee and I buy for Acme'),
      },
    })], transcript)!
    expect(some).toContain('**Metrics:**')
    expect(some).not.toContain('Economic buyer')
    expect(some).not.toContain('Champion')
    expect(some).not.toContain('Pat will')
    const none = revenueSection([sales({ lines: { account } })], transcript)!
    expect(none).not.toContain('MEDDPICC')
    expect(none).not.toContain('Metrics')
  })

  it('Next is one move: follow up, expand, or save', () => {
    expect(oneNextMove('Follow up next week')).toBe(true)
    expect(oneNextMove('Expand the seats')).toBe(true)
    expect(oneNextMove('Save the renewal')).toBe(true)
    expect(oneNextMove('Send the proposal')).toBe(false)
    expect(oneNextMove('Follow up and expand the seats')).toBe(false)
    for (const fact of ['Follow up next week', 'Expand the seats', 'Save the renewal']) {
      expect(revenueSection([sales({ lines: { next: said(fact, 'Can you follow up next week') } })], transcript)).toContain(`**Next:** ${fact}`)
    }
    for (const fact of ['Send the proposal', 'Follow up and expand the seats']) {
      expect(revenueSection([sales({ lines: { next: said(fact, 'Can you follow up next week') } })], transcript)).toBeNull()
    }
  })

  it('the first supported line wins when a long meeting was read in parts', () => {
    const earlier = sales({
      lines: {
        account: said('Wrong Co', 'this quote was never said by anyone'),
        deal: said('Platform, forty thousand, this quarter', 'buy the platform this quarter for forty thousand dollars'),
      },
    })
    const later = sales({
      kind: 'other', kindQuote: '',
      lines: { account, deal: said('A million dollars', 'a million dollars in cash tomorrow') },
    })
    const body = revenueSection([earlier, later], transcript)!
    expect(body).toContain('Acme, Jordan Lee (buyer)')
    expect(body).toContain('forty thousand')
    expect(body).not.toContain('Wrong Co')
    expect(body).not.toContain('million')
  })
})

describe('what the model writes', () => {
  it('reads the shape, drops NONE, and keeps a fact written on the same line as its quote', () => {
    const draft = parseRevenue([
      'Sure, here is the brief:',
      'KIND: sales',
      'KIND QUOTE: "We want to buy the platform this quarter"',
      'ACCOUNT: NONE',
      'DEAL: Platform, forty thousand, this quarter || buy the platform this quarter for forty thousand dollars',
      'ASK: A discount on the platform',
      'ASK QUOTE: NONE',
      'NEXT: Follow up next week',
      'NEXT QUOTE: Can you follow up next week?',
      'COMPETITION: Northwind',
      'COMPETITION QUOTE: Northwind is the other vendor we are looking at',
    ].join('\n'))
    expect(draft.kind).toBe('sales')
    expect(draft.lines.account).toBeUndefined()
    expect(draft.lines.ask).toBeUndefined()
    expect(draft.lines.deal).toEqual(said('Platform, forty thousand, this quarter', 'buy the platform this quarter for forty thousand dollars'))
    const body = revenueSection([draft], transcript)!
    expect(body).toContain('**Deal:**')
    expect(body).toContain('**Next:**')
    expect(body).toContain('**Competition:**')
    expect(body).not.toContain('**Account:**')
    expect(body).not.toContain('**Ask:**')
    expect(body.indexOf('**Deal:**')).toBeLessThan(body.indexOf('**Next:**'))
    expect(body.indexOf('### MEDDPICC')).toBeLessThan(body.indexOf('**Competition:**'))
  })

  it('asks the notes model for those lines, in that order, and for nothing it would have to invent', () => {
    const prompt = revenuePrompt({ transcript, language: 'French', title: 'Acme renewal', attendees: [{ name: 'Jordan Lee', email: null }], note: '  shorter, in Spanish  ' })
    expect(prompt.startsWith(`${transcriptHead}${transcript}\n</transcript>\n`)).toBe(true)
    const at = (label: string) => prompt.indexOf(`\n${label}:`)
    const fields = ['KIND', 'KIND QUOTE', 'ACCOUNT', 'DEAL', 'ASK', 'RISK', 'PROOF', 'COMMITMENT', 'OPEN', 'NEXT', 'METRICS', 'ECONOMIC BUYER', 'DECISION CRITERIA', 'DECISION PROCESS', 'PAPER PROCESS', 'IDENTIFY PAIN', 'CHAMPION', 'COMPETITION']
    const found = fields.map(at)
    expect(found.every((i) => i > 0)).toBe(true)
    expect(found).toEqual([...found].sort((a, b) => a - b))
    expect(prompt).toContain('KIND: other')
    expect(prompt).toContain('Write NONE')
    expect(prompt).toContain('Never invent')
    expect(prompt).toContain('follow up, expand, or save')
    expect(prompt).toContain('in French')
    expect(prompt).toContain('Jordan Lee')
    expect(prompt.endsWith('"shorter, in Spanish"')).toBe(true)
    expect(revenuePrompt({ transcript, language: 'English', note: 'x'.repeat(300) })).toContain('"' + 'x'.repeat(240) + '"')
    expect(revenuePrompt({ transcript, language: 'English' })).not.toContain('shorter')
  })
})

const words = (s: string) => s.split(/\s+/).filter(Boolean).length

describe('revenueBrief', () => {
  const llm = (reply: string | ((prompt: string) => string), contextSize = 32_000): { llm: Llm; prompts: string[]; options: Array<{ temperature?: number; maxTokens?: number } | undefined> } => {
    const prompts: string[] = []
    const options: Array<{ temperature?: number; maxTokens?: number } | undefined> = []
    return {
      prompts, options,
      llm: {
        contextSize,
        count: async (xs) => xs.map(words),
        chat: async (prompt, _onToken, o) => { prompts.push(prompt); options.push(o); return typeof reply === 'function' ? reply(prompt) : reply },
      },
    }
  }

  it('asks the local notes model, then hides a line the transcript does not support', async () => {
    const fake = llm([
      'KIND: sales',
      'KIND QUOTE: We want to buy the platform this quarter',
      'ACCOUNT: Acme, Jordan Lee (buyer)',
      'ACCOUNT QUOTE: I am Jordan Lee and I buy for Acme',
      'RISK: They will leave for Initech next month',
      'RISK QUOTE: they will leave for Initech next month',
    ].join('\n'))
    const body = await revenueBrief({ transcript, language: 'es', summaryLanguage: 'fr', title: 'Acme renewal', attendees: [{ name: 'Jordan Lee', email: null }] }, fake.llm)
    expect(fake.prompts).toHaveLength(1)
    expect(fake.prompts[0]).toContain('in French')
    expect(fake.options[0]).toMatchObject({ temperature: 0.2 })
    expect(body).toContain('**Account:**')
    expect(body).not.toContain('Initech')
  })

  it('a meeting that is neither sales nor customer success shows nothing', async () => {
    const fake = llm('KIND: other')
    expect(await revenueBrief({ transcript, language: 'en' }, fake.llm)).toBeNull()
    expect(fake.prompts).toHaveLength(1)
  })

  it('does not ask the model when there is no transcript', async () => {
    const fake = llm('KIND: sales')
    expect(await revenueBrief({ transcript: '  ', language: 'en' }, fake.llm)).toBeNull()
    expect(fake.prompts).toEqual([])
  })

  it('a transcript too long for one reading is asked in parts, and a quote is still checked against the whole', async () => {
    const filler = Array.from({ length: 40 }, (_, i) => `You: Filler turn ${i} about the roadmap and nothing commercial was decided in this part of the meeting.`)
    const long = [...filler, 'Jordan Lee: We want to buy the platform this quarter for forty thousand dollars.'].join('\n')
    const overhead = words(revenuePrompt({ transcript: '', language: 'English' }))
    const fake = llm((prompt) => prompt.includes('forty thousand')
      ? [
        'KIND: sales',
        'KIND QUOTE: We want to buy the platform this quarter',
        'DEAL: Platform, forty thousand, this quarter',
        'DEAL QUOTE: buy the platform this quarter for forty thousand dollars',
        'ACCOUNT: Made Up Industries',
        'ACCOUNT QUOTE: this quote was never said by anyone',
      ].join('\n')
      : 'KIND: other', overhead + 40)
    const body = await revenueBrief({ transcript: long, language: 'en' }, fake.llm)
    expect(fake.prompts.length).toBeGreaterThan(1)
    expect(body).toContain('**Deal:**')
    expect(body).toContain('forty thousand')
    expect(body).not.toContain('Made Up')
  })
})

describe('under the summary', () => {
  const dirs: string[] = []
  const stores: Store[] = []
  afterEach(() => {
    stores.splice(0).forEach((s) => s.close())
    dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }))
  })
  const spoken = [
    'I am Jordan Lee and I buy for Acme.',
    'We want to buy the platform this quarter for forty thousand dollars.',
    'Can you follow up next week?',
  ]
  function meeting(reply: (prompt: string) => string) {
    const dir = mkdtempSync(join(tmpdir(), 'noetaker-revenue-'))
    dirs.push(dir)
    const store = openStore(join(dir, 'noetaker.db'))
    stores.push(store)
    const m = store.createMeeting({ title: 'Acme renewal', startedAt: 1, endedAt: 2, eventId: null, app: null, attendees: [{ name: 'Jordan Lee', email: null }], state: 'stopped' })
    store.addSegments(spoken.map((text, i) => ({ meetingId: m.id, track: 'them' as const, startMs: i * 1000, endMs: i * 1000 + 1000, text, speaker: 'Jordan Lee' })))
    const prompts: string[] = []
    const notes = hookNotes({
      store, queue: createQueue({ recording: () => false, smallMac: false }),
      model: { llm: async () => ({ contextSize: 32_000, count: async (xs) => xs.map((x) => x.length), chat: async (prompt) => { prompts.push(prompt); return reply(prompt) } }) },
      transcribed: async () => {}, language: () => 'en', onStop: () => {}, send: () => {}, changed: () => {},
    })
    return { store, m, notes, prompts }
  }
  const summary = '## Pricing\n- Acme may buy the platform\n## Next steps\n- **You:** Send the proposal.'
  const brief = [
    'KIND: sales',
    'KIND QUOTE: We want to buy the platform this quarter',
    'ACCOUNT: Acme, Jordan Lee (buyer)',
    'ACCOUNT QUOTE: I am Jordan Lee and I buy for Acme',
    'DEAL: Platform, forty thousand, this quarter',
    'DEAL QUOTE: buy the platform this quarter for forty thousand dollars',
    'NEXT: Follow up next week',
    'NEXT QUOTE: Can you follow up next week',
    'RISK: They will leave for Initech next month',
    'RISK QUOTE: they will leave for Initech next month',
    'METRICS: NONE',
  ].join('\n')

  it('appends the brief under the summary, without a line the transcript does not support', async () => {
    const s = meeting((prompt) => prompt.includes('Write a revenue brief') ? brief : summary)
    await s.notes.writeAgain(s.m.id)
    const enhanced = s.store.notes(s.m.id).enhanced!
    expect(enhanced.startsWith(summary + '\n## Revenue\n')).toBe(true)
    expect(enhanced.indexOf('## Next steps')).toBeLessThan(enhanced.indexOf('## Revenue'))
    expect(enhanced).toContain('**Account:** Acme, Jordan Lee (buyer) "I am Jordan Lee and I buy for Acme"')
    expect(enhanced).toContain('**Next:** Follow up next week')
    expect(enhanced).not.toContain('Initech')
    expect(enhanced).not.toContain('MEDDPICC')
    expect(s.prompts.some((p) => p.includes('Write a revenue brief') && p.includes('I am Jordan Lee and I buy for Acme.'))).toBe(true)
  })

  it('a meeting that is not sales or customer success keeps the summary alone', async () => {
    const s = meeting((prompt) => prompt.includes('Write a revenue brief') ? 'KIND: other' : summary)
    await s.notes.writeAgain(s.m.id)
    expect(s.store.notes(s.m.id).enhanced).toBe(summary)
  })

  it('a brief that fails leaves the summary, and the meeting still finishes', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const s = meeting((prompt) => { if (prompt.includes('Write a revenue brief')) throw new Error('brief failed'); return summary })
    await s.notes.writeAgain(s.m.id)
    expect(s.notes.view(s.m.id).status).toBe('done')
    expect(s.store.notes(s.m.id).enhanced).toBe(summary)
    error.mockRestore()
  })
})
