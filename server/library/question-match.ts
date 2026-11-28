// Inputs have already passed the caller's visibility, version and withdrawal checks.
// This pure matcher neither loads private records nor sends text to an external service.
import {hasOpenVerificationIntent} from '../judgment-passages'
export type PriorQuestion = {
  id: string
  text: string
  createdAt: string
  subjects: readonly string[]
}
type SourceChunk = { id: string; locator: string; body: string }
type SourceClaim = { kind: string; origin: string; citations: readonly { chunkId: string; quote: string }[] }
export type QuestionMaterial = {
  id: string
  title: string
  createdAt: string
  chunks: readonly SourceChunk[]
  claims?: readonly SourceClaim[]
}
export type QuestionMatch = {
  questionId: string
  question: string
  questionDate: string
  entryId: string
  title: string
  materialDate: string // Collection time only. Reporting periods stay in the original quote.
  subject: string
  metric: string
  kind: 'reported' | 'prospective'
  chunkId: string
  locator: string
  quote: string
}

const metrics = [
  { name: '订单', pattern: /订单/ },
  { name: '营业收入', pattern: /营业收入|营收|收入/ },
  { name: '净利润', pattern: /净利润/ },
  { name: '毛利率', pattern: /毛利率/ },
  { name: '经营现金流', pattern: /经营活动(?:产生的)?现金流量净额|经营(?:性)?现金流/ },
  { name: '回款', pattern: /回款/ },
] as const

// A question about a subtype needs that same subtype. An unqualified question can
// receive a narrower datum, whose full wording (e.g. "在手订单") stays visible.
const qualifiers = [
  /新签|新增|新接/, /在手|存量|未交付/, /金额|订单额/, /数量|笔数/,
  /扣非|扣除非经常性损益/, /归母|归属于(?:上市公司股东|母公司)/,
  /海外|境外/, /国内|境内/, /母公司口径|母公司报表/, /合并口径|合并报表/,
  /增速|增长率/, /占比|比重/, /转化率|转换率/,
  /同比/, /环比/,
]
const attributed = /[“”「」]|作者(?:认为|想|问)|研报(?:认为|称)|群里(?:说|问)|(?:朋友|别人|有人)(?:说|问)|转发|^摘录/
const dismissed = /(?:不用|不必|不要|不再|不想|无需|暂停|放弃).{0,5}(?:核实|跟踪|跟进|验证|观察|确认|等)/
const speculation = /预计|预期|预测|预估|估计|有望|料将|或将|将达|将增长|计划|力争|目标|指引|预算|拟(?:于|达|实现|签)/
const unavailable = /[?？]|是否|尚待|待核实|有待验证|未经核实|未获证实|尚无依据|没有证据|否认|据传|网传|无法(?:核实|确认)|(?:尚未|没有|未曾|拒绝|未|并未)(?:披露|公布|说明|确认)|假[如设定使]|如果|若|即使|即便|目标价|股价|评级|买入|卖出|建仓|加仓|清仓|投资建议/
const reportedResult = /^(?:达到|达|为|合计|共计|录得|约|增加|新增|减少|提升|回落|增长|上升|下降|下滑|改善|持平|未见改善|未改善|未增长|没有改善|并未改善|尚未改善|转正|转负|转亏|扭亏|[-+＋－]?\d)/
const numberOrMovement = /\d|(?:下降|上升|增长|下滑|改善|未增长|持平|转正|转负|转亏|扭亏)$/
const onlyActual = /只(?:看|要|核实).{0,6}(?:实际|已披露|已公布)|不要(?:计划|预测)|不看(?:计划|预测)/
const temporal = /(?:20\d{2}[-/]\d{1,2}(?:[-/]\d{1,2})?|20\d{2}\s*年?|前三季度|第?[一二三四1234]\s*季度|[一二三四]\s*季报|上半年|下半年|全年|年末|年初|报告期(?:内|末)?|本期|同期|截至|截止|本年|本季度|去年|今年|明年|当季|(?:\d{1,2}|[一二三四五六七八九十]{1,3})\s*[月日号]|[Qq][1-4])/g

function sentences(text: string) {
  return (text.match(/[^。！？!?；;\n]+[。！？!?；;]?/gu) || []).map(part => part.trim()).filter(Boolean)
}

export function oneMetric(text: string) {
  const matches = metrics.filter(metric => metric.pattern.test(text))
  return matches.length === 1 ? matches[0] : undefined
}

// Match explicit reporting windows in the original words. A document collected
// today can discuss older periods; collection time never supplies a missing year.
function calendarNumber(token: string) {
  if (/^\d+$/.test(token)) return Number(token)
  const digits = '零一二三四五六七八九'
  const [tens, ones] = token.split('十')
  return ones === undefined ? digits.indexOf(tens) : (tens ? digits.indexOf(tens) : 1) * 10 + (ones ? digits.indexOf(ones) : 0)
}

function windows(raw: string) {
  const text = raw.replace(/(?<!\d)(20\d{2})\.(\d{1,2})\.(\d{1,2})(?!\d)/g, '$1年$2月$3日')
    .replace(/(?<!\d)(20\d{2})[-/](\d{1,2})(?:[-/](\d{1,2}))?(?![\d/-])/g,
    (_,year,month,day) => year+'年'+month+'月'+(day?day+'日':''))
  const years = [...new Set(text.match(/20\d{2}(?=\s*(?:年|[Qq]))/g) || [])].map(Number)
  const periods = new Set<string>()
  for (const m of text.matchAll(/第?([一二三四1-4])季度|[Qq]([1-4])|[一二三四]季报|上半年|下半年|前三季度|全年/g)) {
    periods.add(m[1] || m[2] ? 'Q' + calendarNumber(m[1] || m[2]) : m[0])
  }
  // "10月" denotes the month; "10月8日" denotes a specific day. Do not let
  // one satisfy the other or collapse multi-month/cumulative spans to a month.
  const dates = [...text.matchAll(/([0-9]{1,2}|[一二三四五六七八九十]{1,3})月(?:份|(?:([0-9]{1,2}|[一二三四五六七八九十]{1,3})(?:日|号)))?/g)]
    .map(m => ({month: calendarNumber(m[1]), day: m[2] ? calendarNumber(m[2]) : 0}))
  const ambiguous = dates.length > 1 || /[日号年月\d一二三四五六七八九十]\s*[～~—至到-]\s*[\d一二三四五六七八九十]|月底|月末|月初|月中|[上下中]旬/.test(text)
  return { years, periods, dates, ambiguous }
}

const chinaDate = (instant: number) => new Date(instant + 8 * 3600_000)
type Window = ReturnType<typeof windows>

function periodEnd(window: Window) {
  if (window.years.length !== 1) return
  const year = window.years[0], date = window.dates[0], period = [...window.periods][0]
  let last = 12
  if (date) {
    if (date.month < 1 || date.month > 12 || date.day > new Date(Date.UTC(year,date.month,0)).getUTCDate()) return
    if (date.day) return Date.UTC(year, date.month - 1, date.day)
    last = date.month
  } else if (/^Q[1-4]$/.test(period || '')) {
    last = Number(period[1]) * 3
  } else if (period === '上半年') last = 6
  else if (period === '前三季度') last = 9
  else if (/^[一二三四]季报$/.test(period || '')) last = calendarNumber(period[0]) * 3
  return Date.UTC(year, last, 0)
}

function questionWindow(question: string, asked: number) {
  const q = windows(question)
  if (q.ambiguous) return null
  const local = chinaDate(asked)
  const relativeQuarter = question.match(/(上|下|本)(?:一|个)?季(?:度)?/)
  const relativeMonth = question.match(/(上|下|本|这)(?:一|个)?月(?:([\d]{1,2}|[一二三四五六七八九十]{1,3})[日号])?/)
  const relativeDay = question.match(/今天|今日|昨天|昨日|明天|明日/)
  const namedYear = question.match(/今年|去年|明年/)
  if (relativeDay) {
    const day = chinaDate(asked)
    day.setUTCDate(day.getUTCDate() + ({今天:0,今日:0,昨天:-1,昨日:-1,明天:1,明日:1} as Record<string,number>)[relativeDay[0]])
    q.dates.push({month: day.getUTCMonth()+1, day: day.getUTCDate()})
    q.years.push(day.getUTCFullYear())
  } else if (relativeMonth) {
    const shift = relativeMonth[1] === '上' ? -1 : relativeMonth[1] === '下' ? 1 : 0
    const month = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth()+shift, 1))
    q.dates.push({month: month.getUTCMonth()+1, day: relativeMonth[2] ? calendarNumber(relativeMonth[2]) : 0})
    q.years.push(month.getUTCFullYear())
  } else if (relativeQuarter) {
    const shift = relativeQuarter[1] === '上' ? -1 : relativeQuarter[1] === '下' ? 1 : 0
    const quarter = Math.floor(local.getUTCMonth()/3) + shift
    q.periods.add('Q' + ((quarter+4)%4+1))
    q.years.push(local.getUTCFullYear()+Math.floor(quarter/4))
  }
  if (namedYear) q.years.push(local.getUTCFullYear() + (namedYear[0] === '明年' ? 1 : namedYear[0] === '去年' ? -1 : 0))
  if (!q.dates.length && /[\d一二三四五六七八九十]+[日号]|[上下本这](?:一|个)?周/.test(question)) return null
  if (q.dates.length && !q.years.length) q.years.push(local.getUTCFullYear())
  if (q.dates.length && (q.dates.length !== 1 || periodEnd(q) === undefined)) return null
  const pastRequest = /回顾|回溯|历史上|历史数据|历年|曾经|往年|当年|以前/.test(question) && !/还在等|当前|现在|近期|最近/.test(question)
  return {...q, cumulative: /(?:截至|截止|累计)/.test(question), pastRequest}
}

function sourceWindow(quote: string) {
  const source = windows(quote)
  if (source.ambiguous || source.years.length > 1 || source.periods.size > 1) return null
  const end = periodEnd(source)
  if (source.dates.length && source.years.length && end === undefined) return null
  // A release/update date is not the period covered by a business figure.
  if (source.dates.length && (source.periods.size || /(?:月(?:份|[\d一二三四五六七八九十]{1,3}[日号])?|20\d{2}[-/][\d/-]+).{0,15}(?:发布|公告|披露|公布|召开|刊发|更新)/.test(quote))) return null
  return {...source, end, cumulative: /(?:截至|截止|累计)/.test(quote)}
}

function sameWindow(q: NonNullable<ReturnType<typeof questionWindow>>, source: NonNullable<ReturnType<typeof sourceWindow>>, titleEnd: number | undefined, cutoff: number) {
  if (q.dates.length) {
    const requested = q.dates[0], disclosed = source.dates[0]
    if (!disclosed || source.end === undefined || requested.month !== disclosed.month || requested.day !== disclosed.day) return false
    if (source.periods.size !== q.periods.size || source.cumulative !== q.cumulative) return false
  }
  if (!q.years.every(year => source.years.includes(year))) return false
  for (const p of q.periods) if (!source.periods.has(p)) return false
  // A dated title can rule out stale material but cannot establish the period of a figure.
  const end = source.end ?? titleEnd
  return !!q.years.length || q.pastRequest || end === undefined || end >= cutoff
}

function directlyAttributed(quote: string, subject: string, expression: RegExp) {
  const position = quote.indexOf(subject)
  if (position < 0) return
  const following = quote.slice(position + subject.length)
  const match = expression.exec(following)
  if (!match) return
  // Only known grammar may bridge the issuer and its metric. This rules out
  // "甲公司介绍了乙公司的订单" and "甲公司的客户订单".
  const bridge = following.slice(0, match.index).replace(temporal, '')
    .replace(/(?:，|,|：|:|\s|的|公司|公告|披露|报告|显示|指出|表示|公布|实现|预计|预测|计划|新签|新增|新接|在手|存量|未交付|归母|扣非|合并口径|母公司口径|境外|海外|国内|境内|本期|累计|年报|半年报|季报|财报|在)/g, '')
  if (bridge) return
  const rest = following.slice(match.index + match[0].length)
  // Do not take the number from a second clause or the performance of a peer.
  return rest.split(/[，,；;。]/)[0].replace(/^(?:金额|数量|笔数|额|净额|总额|规模|增速|同比|环比|较上年同期|较去年同期|较上季度|已|实际|仍|也|则|\s)+/, '')
}

function evidenceKind(quote: string, subject: string, metric: typeof metrics[number]): QuestionMatch['kind'] | undefined {
  if (quote.length > 280 || unavailable.test(quote) || /[「」“”]/.test(quote)) return
  // Several metrics or independent clauses with different time/modality are
  // unsafe to summarize as one datum. Leave such paragraphs for manual reading.
  if (oneMetric(quote) !== metric || (quote.match(new RegExp(metric.pattern.source, 'g')) || []).length !== 1) return
  const tail = directlyAttributed(quote, subject, metric.pattern)
  if (tail === undefined) return
  const stated = tail.replace(/^(?:预计|预期|有望|将|拟|计划|目标|指引|约为|大约)+/, '')
  if (!reportedResult.test(stated) || !numberOrMovement.test(tail)) return
  if (speculation.test(quote)) return 'prospective'
  // An unmarked future year by itself does not establish a realised result.
  if (/明年|未来|下(?:一|个)?季(?:度)?|届时/.test(quote)) return 'prospective'
  return 'reported'
}

// Financial disclosures often put several measures in one sentence. The first
// measure inherits the period, issuer and modality at the beginning. Later
// measures without a repeated subject do not get a synthetic attribution.
function firstDisclosure(quote: string) {
  const first = metrics.map(metric => ({metric, at: quote.search(metric.pattern)}))
    .filter(hit => hit.at >= 0).sort((a,b) => a.at - b.at)
  if (first.length < 2) return quote
  const beforeNext = quote.slice(0, first[1].at)
  const boundary = /[，,]\s*(?:(?:其中|同期|而|该公司|公司|实现|录得|预计|预计实现|归母|扣非|归属于上市公司股东的|归属于母公司的|扣除非经常性损益后的|合并口径|经营活动产生的)\s*)*$/u.exec(beforeNext)
  if (!boundary || boundary.index <= first[0].at) return quote
  const prefix = beforeNext.slice(0, boundary.index).trimEnd()
  for (const comma of prefix.slice(first[0].at).matchAll(/[，,]/g)) {
    const pos = first[0].at + comma.index
    if (comma[0] === ',' && /\d/.test(prefix[pos-1]) && /\d/.test(prefix[pos+1])) continue
    if (!/^\s*(?:同比|环比|较(?:上年|去年)同期|较上季度|较上期)/.test(prefix.slice(pos+1))) return quote
  }
  const after = quote.slice(boundary.index)
  // A common trailing qualification may govern every figure. Never strip it
  // and present a forecast, rumour, or adjusted value as an actual result.
  if (/(?:上述|以上|前述|各项|均为|均系|仅为|皆为|数字均|数据均).{0,24}(?:预计|预测|预估|估算|目标|预算|计划|未经|未经审计|未核实|调整)|(?:预测|估算|目标)(?:数据|值)?仅供/.test(after)) return quote
  return prefix
}

function passages(material: QuestionMaterial) {
  const citations = new Map<string, string[]>()
  for (const claim of material.claims || []) {
    if (!['claim','evidence'].includes(claim.kind) || !['source','author'].includes(claim.origin)) continue
    for (const c of claim.citations) {
      if (!c.quote.trim()) continue
      const quotes = citations.get(c.chunkId) || []
      quotes.push(c.quote)
      citations.set(c.chunkId, quotes)
    }
  }
  return material.chunks.flatMap(chunk => {
    if (!chunk.id || !chunk.locator.trim()) return []
    const verified = (citations.get(chunk.id) || []).filter(c => chunk.body.includes(c))
    // A short heading can qualify a whole paragraph (e.g. "机构预计：\n甲……").
    // Keep the contiguous prefix and soft line breaks from PDF text extraction.
    const spans = chunk.body.match(/[^。！？!?；;]+[。！？!?；;]?/gu) || []
    return spans.flatMap((span,index) => {
      // A following sentence can qualify all preceding figures. A clipped
      // "actual" is unsafe when its source immediately labels it a simulation.
      const next = spans[index+1]?.trim() || ''
      if (/^(?:此|该|本|上[述列]|以[上下]|前述|所列|均|仅)[^。！？；]{0,22}(?:假设|情景测算|模拟|测算值|预测|预估|估算|尚未经核实)/.test(next)) return []
      const quote = firstDisclosure(span.trim())
      if (!quote || quote.split('\n').length > 5) return []
      const metric = oneMetric(quote)
      const window = metric && sourceWindow(quote)
      if (!metric || !window) return []
      return [{chunkId: chunk.id, locator: chunk.locator, quote, metric, window, cited: verified.some(c => c.includes(quote))}]
    })
  })
}

export function matchMaterialQuestion(questions: readonly PriorQuestion[], material: QuestionMaterial): QuestionMatch | null {
  const ingested = Date.parse(material.createdAt)
  if (!material.id || !Number.isFinite(ingested)) return null
  const newestFirst = questions.map(prior => ({prior, asked: Date.parse(prior.createdAt)}))
    .filter(({prior, asked}) => prior.id && Number.isFinite(asked) && asked < ingested)
    .sort((a,b) => b.asked-a.asked)
  if (!newestFirst.length) return null
  const evidence = passages(material)
  if (!evidence.length) return null
  const forecastTitle = /(?:盈利|业绩|营收|订单)预测|经营计划|业绩指引/.test(material.title)
  const maxRank = (forecastTitle ? 0 : 2) + Number(evidence.some(e => e.cited))
  const titleEnd = periodEnd(windows(material.title))
  const day = chinaDate(ingested)
  day.setUTCHours(0,0,0,0)
  const today = day.getTime(), cutoff = day.setUTCFullYear(day.getUTCFullYear()-1)
  function disclosures(subject: string, metric: typeof metrics[number]) {
    return evidence.flatMap(item => {
      if (item.metric !== metric || !item.quote.includes(subject)) return []
      let kind = evidenceKind(item.quote, subject, metric)
      if (!kind) return []
      if (kind === 'reported' && forecastTitle) kind = 'prospective'
      if (kind === 'reported' && item.window.end !== undefined && item.window.end >= today) return []
      return [{...item, kind, rank: (kind === 'reported' ? 2 : 0) + Number(item.cited)}]
    })
  }
  // A single call may compare many earlier questions about the same company.
  // The scope-checked material and the index both expire when this call returns.
  const byCompanyMetric = new Map<string,ReturnType<typeof disclosures>>()
  let best: QuestionMatch | null = null, bestRank = -1
  for (const {prior, asked} of newestFirst) {
    for (const question of sentences(prior.text)) {
      if (!hasOpenVerificationIntent(question) || dismissed.test(question) || attributed.test(question) || question.length > 500) continue
      const names = [...new Set(prior.subjects)].filter(name =>
        name.length >= 2 && name.length <= 30 && !/^(?:公司|行业|企业|集团|股份|大盘|板块|市场|标的)$/.test(name) && question.includes(name))
      const metric = oneMetric(question)
      if (names.length !== 1 || !metric) continue
      const subject = names[0]
      const q = questionWindow(question, asked)
      if (!q) continue
      const key = metric.name + ':' + subject
      let candidates = byCompanyMetric.get(key)
      if (!candidates) {
        candidates = disclosures(subject, metric)
        byCompanyMetric.set(key, candidates)
      }
      const required = qualifiers.filter(rule => rule.test(question)), actual = onlyActual.test(question)
      for (const {chunkId, locator, quote, kind, rank, window} of candidates) {
        if (rank <= bestRank || (actual && kind === 'prospective') || !sameWindow(q, window, titleEnd, cutoff)) continue
        if (required.some(rule => !rule.test(quote))) continue
        bestRank = rank
        best = { questionId: prior.id, question, questionDate: prior.createdAt,
          entryId: material.id, title: material.title, materialDate: material.createdAt, subject,
          metric: metric.name, kind, chunkId, locator, quote }
        if (rank === maxRank) return best
      }
    }
  }
  return best
}

// Only interpret comparisons which attach to the named measure in this exact
// span. Repeating the source's wording avoids converting money to shares, a
// growth rate to a level, or percentage points to percent.
const displayMeasure = /(?:(?:海外|境外|国内|境内|母公司口径|合并口径)(?:的)?)?(?:(?:在手|存量|未交付|新签|新增|新接)?订单(?:总金额|金额|数量|笔数|总额|额)?|营业收入|营收|收入|(?:扣非|归母|归属于上市公司股东的|扣除非经常性损益后的)?净利润|毛利率|经营活动(?:产生的)?现金流量净额|经营(?:性)?现金流(?:量净额)?|回款(?:金额|额)?)/
const comparison = /同比|环比|较上年同期|较去年同期|较上一季度|较上季度|较上期/g
const yearComparison = /同比|较(?:上年|去年)同期/
const questionThreshold = /阈值|门槛|上限|下限|[≥≤<>]|(?:超过|高于|低于|不少于|不低于|不超过|至少|达到|达到了|突破|跌破)\s*[\d一二三四五六七八九十百]/
const movement = /^(同比|环比|较上年同期|较去年同期|较上一季度|较上季度|较上期)(增长|上升|增加|提升|下降|下滑|减少|回落)(约)?(\d+(?:\.\d+)?)(%|％|个百分点)[。；;]?$/u
const disclosedLevel = /^(?:为|达|达到|约为|合计|共计|实现|录得)?\s*[\d,]+(?:\.\d+)?\s*(?:万亿|亿|万|千)?(?:元(?:人民币)?|笔|单|件|份|%|％)[，,]\s*$/u

function validLevel(level: string, kind: string, label: string) {
  if (!disclosedLevel.test(level)) return false
  if (kind === '毛利率') return /[%％][，,]/.test(level)
  const currency = /元(?:人民币)?[，,]/.test(level)
  if (kind !== '订单' || /额$/.test(label)) return currency
  const count = /(?:笔|单|件|份)[，,]/.test(level)
  return count || (currency && !/数量|笔数/.test(label))
}

export function questionFinding(match: QuestionMatch): string {
  const {question, quote} = match
  if (match.kind === 'prospective' || speculation.test(quote)) {
    return '这段材料给出的是计划或预测。要核对是否兑现，还需要同一期间的实际披露。'
  }
  // A growing backlog does not disclose whether the user's orders were fulfilled.
  const asksFulfillment = /订单.{0,8}(?:兑现|交付|交货|履约|验收)/.test(question) && !/兑现.{0,4}(?:预期|预测|目标)/.test(question)
  if (match.metric === '订单' && asksFulfillment && /在手订单|新签订单|新增订单|订单(?:余额|金额|数量|笔数|额)/.test(quote) && !/已交付|已验收|已履约|已确认收入/.test(quote)) {
    return '这一段披露的是订单规模。要判断订单有没有兑现，还缺同一批订单的交付、验收或收入确认情况。'
  }
  if (questionThreshold.test(question)) return '判断是否达到你的门槛，还需把披露值和原定标准按同一期间、同一单位核对。'
  const bases = quote.match(comparison) || []
  const year = bases.some(b => yearComparison.test(b)), sequential = bases.some(b => !yearComparison.test(b))
  if (year && sequential) return '原文同时有同比和环比，分别对应上年同期和上一期。两种变化要分开看。'
  const asked = question.match(comparison) || []
  if (asked.some(b => yearComparison.test(b) ? !year : !sequential)) return '原文的比较口径与原问题不同，还需要原问题所问期间的同口径数据。'
  if (!bases.length) return '判断这项指标是否改善，还需要能与该期直接对照的同口径数据。'
  const uncertain = '这段引文还不足以单独核准该指标的变化方向与幅度。'
  const definition = oneMetric(quote)
  if (!definition || definition.name !== match.metric || !evidenceKind(quote, match.subject, definition) || bases.length !== 1) return uncertain
  const subjectIndex = quote.indexOf(match.subject)
  const part = quote.slice(subjectIndex + match.subject.length)
  const measure = displayMeasure.exec(part)
  if (subjectIndex < 0 || !measure) return uncertain
  if (qualifiers.some(q => q.test(part.slice(0, measure.index)))) return uncertain
  const after = part.slice(measure.index + measure[0].length).trim()
  const at = after.search(comparison)
  if (at < 0) return uncertain
  const level = after.slice(0, at)
  if (level && !validLevel(level, definition.name, measure[0])) return uncertain
  const change = movement.exec(after.slice(at))
  if (!change || Number(change[4]) <= 0 || change[5] === '个百分点' && definition.name !== '毛利率') return uncertain
  const filingPeriod = windows(quote)
  if (!filingPeriod.years.length) return '材料写的是' + measure[0] + change.slice(1).join('') + '。原句没有给出完整期间，暂不能据此判断当前趋势。'
  const finding = '该期' + measure[0] + change.slice(1).join('') + '。'
  return /趋势|持续|改善|增长|回升|恶化|减少|下降|回落/.test(question)
    ? finding + '单期比较还看不出这种变化是否持续。'
    : finding
}
