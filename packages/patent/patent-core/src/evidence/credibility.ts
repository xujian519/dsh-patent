/**
 * 平台可信度判定（移植自 Mady domains/evidence/credibility.go）。
 *
 * 根据证据来源 URI 的域名判定可信度等级（政府/法院/专利局 > 学术 > 行业权威
 * > 新闻媒体 > 内容平台 > 聚合 > 社交/未知），并映射为 0-1 分数。
 * 使用 URL 解析取 hostname 而非子串匹配，避免误匹配。
 */

import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { CredibilityLevel, PublicIntent } from './types.ts'
import { cleanEvidenceURI } from './date.ts'

/** 政府/法院/专利局官方域名后缀。 */
const GOV_SUFFIXES: readonly string[] = [
  '.gov.cn',
  '.gov',
  '.court.gov.cn',
  '.cnipa.gov.cn',
  '.sipo.gov.cn',
  '.epo.org',
  '.wipo.int',
  '.uspto.gov',
  '.jpo.go.jp',
  '.kpo.go.kr',
  '.ipo.gov.uk',
]

/** 学术数据库/教育机构域名后缀。 */
const ACADEMIC_SUFFIXES: readonly string[] = [
  '.edu.cn',
  '.edu',
  '.ac.cn',
  '.cnki.net',
  '.wanfangdata.com.cn',
  '.cqvip.com',
  '.ieee.org',
  '.acm.org',
  '.springer.com',
  '.elsevier.com',
  '.nature.com',
  '.sciencemag.org',
]

/** 行业权威平台域名（精确匹配或子域后缀）。 */
const AUTHORITY_DOMAINS: readonly string[] = [
  'patents.google.com',
  'patentscope.wipo.int',
  'globaldossier.net',
  'darts-ip.com',
]

/** 正规新闻媒体域名后缀。 */
const NEWS_SUFFIXES: readonly string[] = [
  '.xinhuanet.com',
  '.people.com.cn',
  '.chinanews.com.cn',
  '.bbc.com',
  '.bbc.co.uk',
  '.reuters.com',
  '.ap.org',
  '.nikkei.com',
  '.ft.com',
  '.wsj.com',
]

/** 内容平台域名（微信公众平台等）。 */
const CONTENT_DOMAINS: readonly string[] = ['mp.weixin.qq.com']

/** 搜索引擎/聚合平台域名。 */
const AGGREGATOR_DOMAINS: readonly string[] = [
  'baidu.com',
  'google.com',
  'bing.com',
  'toutiao.com',
  'sohu.com',
  'sina.com.cn',
  '163.com',
  'qq.com',
]

function matchesSuffix(hostname: string, suffix: string): boolean {
  return hostname.endsWith(suffix) || hostname === suffix.replace(/^\./, '')
}

function isGovernmentDomain(hostname: string): boolean {
  return GOV_SUFFIXES.some(suffix => matchesSuffix(hostname, suffix))
}

function isAcademicDomain(hostname: string): boolean {
  return ACADEMIC_SUFFIXES.some(suffix => matchesSuffix(hostname, suffix))
}

function isAuthorityDomain(hostname: string): boolean {
  return AUTHORITY_DOMAINS.some(domain => hostname === domain || hostname.endsWith(`.${domain}`))
}

function isNewsMedia(hostname: string): boolean {
  return NEWS_SUFFIXES.some(suffix => matchesSuffix(hostname, suffix))
}

function isContentPlatform(hostname: string): boolean {
  return CONTENT_DOMAINS.some(domain => hostname === domain || hostname.endsWith(`.${domain}`))
}

function isAggregator(hostname: string): boolean {
  return AGGREGATOR_DOMAINS.some(domain => hostname === domain || hostname.endsWith(`.${domain}`))
}

/** 解析证据来源 URI 的主机名并小写；URI 空或解析失败返回 undefined。 */
function parseHostname(uri: string | undefined): string | undefined {
  if (uri === undefined || uri === '') return undefined
  try {
    return new URL(cleanEvidenceURI(uri)).hostname.toLowerCase()
  } catch {
    return undefined
  }
}

/**
 * 根据来源 URI 判定平台可信度等级；URI 空/解析失败回退 low。
 * @param uri - 证据来源 URI（可空）。
 * @returns 平台可信度等级。
 */
export function platformCredibility(uri: string | undefined): CredibilityLevel {
  const hostname = parseHostname(uri)
  if (hostname === undefined) return 'low'
  if (isGovernmentDomain(hostname) || isAcademicDomain(hostname)) return 'high'
  if (isAuthorityDomain(hostname) || isContentPlatform(hostname)) return 'medium_high'
  if (isNewsMedia(hostname) || isAggregator(hostname)) return 'medium'
  return 'low'
}

/**
 * 可信度等级 → 0-1 分数（对齐 Mady CredibilityToScore）。
 * @param level - 平台可信度等级。
 * @returns 0-1 之间的可信度分数。
 */
export function credibilityToScore(level: CredibilityLevel): number {
  switch (level) {
    case 'high':
      return 0.95
    case 'medium_high':
      return 0.75
    case 'medium':
      return 0.55
    case 'low':
      return 0.25
    /* v8 ignore next -- closed-union backstop; the compiler rejects a new credibility level here. */
    default:
      return assertNever(level, 'credibility level')
  }
}

/**
 * 平台分类标签（人读）。
 * @param uri - 证据来源 URI（可空）。
 * @returns 平台分类标签。
 */
export function platformCategory(uri: string | undefined): string {
  const hostname = parseHostname(uri)
  if (hostname === undefined) return 'unknown'
  if (isGovernmentDomain(hostname)) return '政府/法院/专利局官方'
  if (isAcademicDomain(hostname)) return '学术数据库'
  if (isAuthorityDomain(hostname)) return '行业权威平台'
  if (isNewsMedia(hostname)) return '正规新闻媒体'
  if (isContentPlatform(hostname)) return '内容平台'
  if (isAggregator(hostname)) return '搜索/聚合平台'
  return '社交/自媒体/未知'
}

/** 付费墙/注册制平台域名。 */
const RESTRICTED_DOMAINS: readonly string[] = ['wsj.com', 'ft.com', 'nikkei.com', 'springer.com', 'elsevier.com']

/** 内网主机后缀：这些主机上的页面不会对不特定公众开放。 */
const PRIVATE_HOST_SUFFIXES: readonly string[] = ['.local', '.internal', '.intranet', '.lan', '.corp']

/** 本机或私有网段主机。 */
function isPrivateHost(hostname: string): boolean {
  if (hostname === 'localhost' || hostname.endsWith('.localhost')) return true
  if (PRIVATE_HOST_SUFFIXES.some(suffix => hostname.endsWith(suffix))) return true
  const octets = hostname.split('.')
  if (octets.length !== 4 || !octets.every(octet => /^\d{1,3}$/.test(octet))) return false
  const first = Number(octets[0])
  const second = Number(octets[1])
  return first === 10 || first === 127 || (first === 192 && second === 168) || (first === 172 && second >= 16 && second <= 31)
}

/** 已归入分类表的平台域名（表内平台均对公众开放，付费墙另由 `RESTRICTED_DOMAINS` 排除）。 */
function isClassifiedPlatform(hostname: string): boolean {
  return (
    isGovernmentDomain(hostname) ||
    isAcademicDomain(hostname) ||
    isAuthorityDomain(hostname) ||
    isNewsMedia(hostname) ||
    isContentPlatform(hostname) ||
    isAggregator(hostname)
  )
}

/**
 * 互联网公开意图：付费墙域与内网主机标记为受限；已归入平台分类的域名标记为公开；
 * 其余域名与无法解析的 URI 返回 `unknown`（可解析的主机名不构成对公众开放的证据），
 * 由调用方按需人工核实。
 * @param uri - 证据来源 URI（可空）。
 * @returns 'public'、'restricted' 或 'unknown'。
 */
export function evaluatePublicIntent(uri: string | undefined): PublicIntent {
  const hostname = parseHostname(uri)
  if (hostname === undefined) return 'unknown'
  if (RESTRICTED_DOMAINS.some(d => hostname === d || hostname.endsWith(`.${d}`))) return 'restricted'
  if (isPrivateHost(hostname)) return 'restricted'
  return isClassifiedPlatform(hostname) ? 'public' : 'unknown'
}
