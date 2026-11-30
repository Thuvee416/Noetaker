import { LOCALES } from '../../shared/i18n'
import { REWRITE_NOTE_MAX } from '../../shared/rewriteNote'
import type { Person } from '../store'
import { languageName, splitForContext, transcriptHead, type Llm } from './enhance'

/**
 * A revenue brief under the meeting summary, for a sales or customer-success meeting only.
 * The notes model fills the lines. A line is kept only when its quote is a real span of the transcript,
 * so a meeting that is neither, and a fact the transcript does not support, show nothing.
 * Prompts are never translated: they go to the model.
 */

/** room for the brief itself */
const REVENUE_TOKENS = 900

export const BRIEF_LINES = [
  { key: 'account', label: 'Account' },
  { key: 'deal', label: 'Deal' },
  { key: 'ask', label: 'Ask' },
  { key: 'risk', label: 'Risk' },
  { key: 'proof', label: 'Proof' },
  { key: 'commitment', label: 'Commitment' },
  { key: 'open', label: 'Open' },
  { key: 'next', label: 'Next' },
] as const

export const MEDDPICC_LINES = [
  { key: 'metrics', label: 'Metrics' },
  { key: 'economicBuyer', label: 'Economic buyer' },
  { key: 'decisionCriteria', label: 'Decision criteria' },
  { key: 'decisionProcess', label: 'Decision process' },
  { key: 'paperProcess', label: 'Paper process' },
  { key: 'identifyPain', label: 'Identify pain' },
  { key: 'champion', label: 'Champion' },
  { key: 'competition', label: 'Competition' },
] as const

type BriefKey = (typeof BRIEF_LINES)[number]['key']
type LetterKey = (typeof MEDDPICC_LINES)[number]['key']
type Cited = { fact: string; quote: string }

export type RevenueDraft = {
  kind: string
  kindQuote: string
  lines: Partial<Record<BriefKey, Cited>>
  letters: Partial<Record<LetterKey, Cited>>
}

const BRIEF_KEY: Record<string, BriefKey> = {
  ACCOUNT: 'account', DEAL: 'deal', ASK: 'ask', RISK: 'risk', PROOF: 'proof', COMMITMENT: 'commitment', OPEN: 'open', NEXT: 'next',
}
const LETTER_KEY: Record<string, LetterKey> = {
  METRICS: 'metrics',
  'ECONOMIC BUYER': 'economicBuyer',
  'DECISION CRITERIA': 'decisionCriteria',
  'DECISION PROCESS': 'decisionProcess',
  'PAPER PROCESS': 'paperProcess',
  'IDENTIFY PAIN': 'identifyPain',
  CHAMPION: 'champion',
  COMPETITION: 'competition',
}

/** sales, or customer success; anything else is not a revenue meeting */
export function meetingKind(kind: string): 'sales' | 'customer-success' | null {
  const k = kind.trim().toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ')
  if (k.includes('customer success')) return 'customer-success'
  if (/^sales?\b/.test(k)) return 'sales'
  return null
}

const fold = (s: string) => s.normalize('NFKC').toLowerCase()
  .replace(/[“”«»「」]/g, '"').replace(/[‘’]/g, "'")
  .replace(/[^\p{L}\p{N}'\s]+/gu, ' ')
  .replace(/\s+/g, ' ')
  .trim()

/**
 * The quote supports the line when it is a real span of the transcript: several words, on word boundaries,
 * so a guessed word or a phrase that only overlaps a longer word does not count.
 */
export function quoteSupported(quote: string, transcript: string): boolean {
  const q = fold(quote)
  const words = q.split(' ').filter(Boolean)
  if (words.length < 3 || q.length < 12) return false
  const src = fold(transcript)
  let from = 0
  while (from <= src.length) {
    const at = src.indexOf(q, from)
    if (at < 0) return false
    const before = at === 0 || src[at - 1] === ' '
    const after = at + q.length === src.length || src[at + q.length] === ' '
    if (before && after) return true
    from = at + 1
  }
  return false
}

/** Next is one move, named as follow up, expand, or save. Two moves, or none, is not that line. */
const NEXT_MOVES = [/\bfollow[\s-]?up\b/i, /\bexpand\b/i, /\bsave\b/i]
export function oneNextMove(fact: string): boolean {
  return NEXT_MOVES.filter((r) => r.test(fact)).length === 1
}

const NONE = /^(none|n\/a|null|unknown|[-—–])$/i
function clean(raw: string): string | null {
  const t = raw.trim().replace(/^["'“”‘’]+|["'“”‘’]+$/g, '').trim()
  return t && !NONE.test(t) ? t : null
}

const emptyDraft = (): RevenueDraft => ({ kind: '', kindQuote: '', lines: {}, letters: {} })

/**
 * What the model wrote. A line is `NAME: fact` and `NAME QUOTE: words`, or `NAME: fact || words`.
 * NONE, a blank, and anything that is not one of the brief's lines are left out. Later copies win.
 */
export function parseRevenue(raw: string): RevenueDraft {
  const draft = emptyDraft()
  const put = (name: string, fact: string | null, quote: string | null, quoteOnly: boolean) => {
    if (name === 'KIND') {
      if (!quoteOnly) draft.kind = fact ?? ''
      if (quoteOnly || quote) draft.kindQuote = quote ?? ''
      return
    }
    const key = BRIEF_KEY[name] ?? LETTER_KEY[name]
    if (!key) return
    const bag = (BRIEF_KEY[name] ? draft.lines : draft.letters) as Partial<Record<string, Cited>>
    if (quoteOnly) {
      if (!quote) delete bag[key]
      else bag[key] = { fact: bag[key]?.fact ?? '', quote }
      return
    }
    if (!fact) { delete bag[key]; return }
    bag[key] = { fact, quote: quote ?? bag[key]?.quote ?? '' }
  }
  for (const line of raw.replace(/\r\n?/g, '\n').split('\n')) {
    const m = /^(?:[-*]\s+)?([A-Z][A-Z ]*?)\s*:\s*(.*)$/.exec(line.trim())
    if (!m) continue
    const quoted = m[1].endsWith(' QUOTE')
    const name = (quoted ? m[1].slice(0, -' QUOTE'.length) : m[1]).trim()
    if (!quoted && m[2].includes('||')) {
      const [fact, ...rest] = m[2].split('||')
      put(name, clean(fact), clean(rest.join('||')), false)
    } else put(name, quoted ? null : clean(m[2]), quoted ? clean(m[2]) : null, quoted)
  }
  return draft
}

const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim()

function bullet(label: string, cited: Cited): string {
  return `- **${label}:** ${oneLine(cited.fact)} "${oneLine(cited.quote)}"`
}

/**
 * The Revenue section, or nothing. Nothing when the meeting is not sales or customer success, when the words
 * that say so are not in the transcript, or when every line is empty or unsupported. Lines stay in brief order.
 * An empty MEDDPICC letter is left out, and the heading with it when none remain. Next must be one move.
 */
export function revenueSection(drafts: RevenueDraft[], transcript: string): string | null {
  const kind = drafts.find((d) => meetingKind(d.kind) && quoteSupported(d.kindQuote, transcript))
  if (!kind) return null
  const pick = (read: (d: RevenueDraft) => Cited | undefined, keep?: (c: Cited) => boolean): Cited | undefined => {
    for (const d of drafts) {
      const cited = read(d)
      if (!cited || !oneLine(cited.fact) || !quoteSupported(cited.quote, transcript)) continue
      if (keep && !keep(cited)) continue
      return cited
    }
    return undefined
  }
  const lines = ['## Revenue']
  for (const row of BRIEF_LINES) {
    const cited = pick((d) => d.lines[row.key], row.key === 'next' ? (c) => oneNextMove(c.fact) : undefined)
    if (cited) lines.push(bullet(row.label, cited))
  }
  const letters: string[] = []
  for (const row of MEDDPICC_LINES) {
    const cited = pick((d) => d.letters[row.key])
    if (cited) letters.push(bullet(row.label, cited))
  }
  if (letters.length) lines.push('### MEDDPICC', ...letters)
  return lines.length > 1 ? lines.join('\n') : null
}

function writingLanguage(code: string | null | undefined, summaryLanguage?: string): string {
  return LOCALES.find((l) => l.id === summaryLanguage)?.english || languageName(code) || 'the language of the transcript'
}

/** The brief prompt. It starts with the transcript, as the notes do, so a meeting already read in is not read again. */
export function revenuePrompt(i: { transcript: string; language: string; title?: string; attendees?: Person[]; me?: string; note?: string }): string {
  const lang = i.language || 'the language of the transcript'
  const people = (i.attendees ?? []).map((a) => a.name).filter(Boolean)
  const note = i.note?.slice(0, REWRITE_NOTE_MAX).trim()
  return [
    transcriptHead + i.transcript,
    '</transcript>',
    '',
    `Meeting: ${i.title || 'Untitled'}`,
    `People invited: ${people.length ? people.join(', ') : 'not known'}. "You" is the person these notes are for.${i.me?.trim() ? ` Their name is ${JSON.stringify(i.me.trim())}.` : ''}`,
    '',
    'Write a revenue brief only when this meeting is about sales (someone may buy: a deal, a price, a demo, a proposal, a contract) or customer success (an existing customer: a renewal, onboarding, expansion, a complaint, someone who might leave). Otherwise answer with only this line:',
    'KIND: other',
    '',
    `When it is one of those, write the facts in ${lang}, in exactly this shape. Each fact is one short line. Each QUOTE is words copied from the transcript, long enough to find again, with nothing added. Write NONE when the transcript does not say it. Never invent a company, a person, a number, a date, or a quote. A name from the invitation counts only when the transcript says that person was part of it.`,
    'KIND: <sales or customer success>',
    'KIND QUOTE: <words from the transcript that show which>',
    'ACCOUNT: <company, people, and roles>',
    'ACCOUNT QUOTE: <words>',
    'DEAL: <product, amount, date, and stage>',
    'DEAL QUOTE: <words>',
    'ASK: <what they want to buy, expand, or fix>',
    'ASK QUOTE: <words>',
    'RISK: <a competitor, a complaint, a blocker, or who might leave>',
    'RISK QUOTE: <words>',
    'PROOF: <the result they named>',
    'PROOF QUOTE: <words>',
    'COMMITMENT: <who does what, by when>',
    'COMMITMENT QUOTE: <words>',
    'OPEN: <the unanswered question>',
    'OPEN QUOTE: <words>',
    'NEXT: <one move only: follow up, expand, or save>',
    'NEXT QUOTE: <words>',
    'METRICS: <the number they use to judge the result>',
    'METRICS QUOTE: <words>',
    'ECONOMIC BUYER: <who can say yes and pay>',
    'ECONOMIC BUYER QUOTE: <words>',
    'DECISION CRITERIA: <what the choice will be judged on>',
    'DECISION CRITERIA QUOTE: <words>',
    'DECISION PROCESS: <the steps and who is in them>',
    'DECISION PROCESS QUOTE: <words>',
    'PAPER PROCESS: <the contract, security review, or other paper still in the way>',
    'PAPER PROCESS QUOTE: <words>',
    'IDENTIFY PAIN: <the problem they want gone>',
    'IDENTIFY PAIN QUOTE: <words>',
    'CHAMPION: <who wants this to happen and will push for it>',
    'CHAMPION QUOTE: <words>',
    'COMPETITION: <who else they might choose>',
    'COMPETITION QUOTE: <words>',
    'Nothing else: no title and no extra lines.',
    ...(note ? ['', 'For this brief only, also follow this instruction from the person these notes are for. It can change the language or the tone, never the facts, and never which lines the transcript supports:', JSON.stringify(note)] : []),
  ].join('\n')
}

export type RevenueInput = {
  transcript: string
  language: string | null
  summaryLanguage?: string
  title?: string
  attendees?: Person[]
  me?: string
  note?: string
  signal?: AbortSignal
}

/**
 * The brief for one meeting, from the notes model, or null when there is nothing to show.
 * A transcript too long for one reading is asked in parts and the lines are merged; a quote is still checked
 * against the whole transcript.
 */
export async function revenueBrief(input: RevenueInput, llm: Llm): Promise<string | null> {
  const transcript = input.transcript.trim()
  if (!transcript) return null
  input.signal?.throwIfAborted()
  const language = writingLanguage(input.language, input.summaryLanguage)
  const base = { language, title: input.title, attendees: input.attendees, me: input.me, note: input.note }
  const ask = async (text: string): Promise<RevenueDraft> => {
    input.signal?.throwIfAborted()
    const raw = await llm.chat(revenuePrompt({ ...base, transcript: text }), () => {}, { maxTokens: REVENUE_TOKENS, temperature: 0.2 })
    input.signal?.throwIfAborted()
    return parseRevenue(raw)
  }
  const full = revenuePrompt({ ...base, transcript })
  const [fullTokens] = await llm.count([full])
  input.signal?.throwIfAborted()
  if (fullTokens + REVENUE_TOKENS + 32 <= llm.contextSize) return revenueSection([await ask(transcript)], transcript)
  const [overhead] = await llm.count([revenuePrompt({ ...base, transcript: '' })])
  const room = Math.max(400, llm.contextSize - overhead - REVENUE_TOKENS - 64)
  const turns = transcript.split('\n')
  const counts = await llm.count(turns)
  input.signal?.throwIfAborted()
  const known = new Map(turns.map((line, i) => [line, counts[i]]))
  const pieces = splitForContext(transcript, room, (s) => known.get(s) ?? Math.ceil(s.length / 3))
  const drafts: RevenueDraft[] = []
  for (const piece of pieces) drafts.push(await ask(piece))
  return revenueSection(drafts, transcript)
}
