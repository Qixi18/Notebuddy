import { createRequire } from 'node:module'

import type { GatewayConfig } from '../config.js'

export type AuthMailMessage = {
  to: string
  subject: string
  action: string
  otp?: string
  url?: string
}

export type AuthMailSender = (message: AuthMailMessage) => Promise<void>

type DirectMailClient = { singleSendMail(request: unknown): Promise<unknown> }
type DirectMailSdk = {
  default: new (config: unknown) => DirectMailClient
  SingleSendMailRequest: new (request: Record<string, unknown>) => unknown
}
type OpenApiSdk = {
  $OpenApiUtil: {
    Config: new (config: Record<string, unknown>) => { endpoint?: string }
  }
}

const sdkRequire = createRequire(import.meta.url)
const directMailSdk = sdkRequire('@alicloud/dm20151123') as DirectMailSdk
const openApiSdk = sdkRequire('@alicloud/openapi-core') as OpenApiSdk

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!)
}

function makeDirectMailClient(config: GatewayConfig): DirectMailClient {
  if (!config.mailAccessKeyId || !config.mailAccessKeySecret) {
    throw new Error('Aliyun DirectMail credentials are not configured')
  }
  const clientConfig = new openApiSdk.$OpenApiUtil.Config({
    accessKeyId: config.mailAccessKeyId,
    accessKeySecret: config.mailAccessKeySecret,
    regionId: config.mailRegionId,
  })
  clientConfig.endpoint = config.mailEndpoint
  return new directMailSdk.default(clientConfig)
}

export function createAliyunDirectMailSender(
  config: GatewayConfig,
  clientFactory: (config: GatewayConfig) => DirectMailClient = makeDirectMailClient,
): AuthMailSender {
  return async (message) => {
    if (!config.mailFrom) throw new Error('Aliyun DirectMail sender address is not configured')
    if (!message.otp && !message.url) throw new Error('Authentication email content is missing')

    const textBody = message.otp
      ? `你的 NoteBuddy ${message.action}验证码是：${message.otp}\n验证码 5 分钟内有效，请勿转发给他人。`
      : `请打开以下链接完成${message.action}：\n${message.url}`
    const htmlBody = message.otp
      ? `<p>你的 NoteBuddy ${escapeHtml(message.action)}验证码是：</p><p style="font-size:28px;font-weight:700;letter-spacing:6px">${escapeHtml(message.otp)}</p><p>验证码 5 分钟内有效，请勿转发给他人。</p>`
      : `<p>请打开以下链接完成${escapeHtml(message.action)}：</p><p><a href="${escapeHtml(message.url!)}">${escapeHtml(message.action)}</a></p>`

    try {
      const request = new directMailSdk.SingleSendMailRequest({
        accountName: config.mailFrom,
        addressType: 1,
        replyToAddress: true,
        fromAlias: config.mailFromAlias || undefined,
        toAddress: message.to,
        subject: message.subject,
        textBody,
        htmlBody,
      })
      await clientFactory(config).singleSendMail(request)
    } catch {
      // SDK errors can include request metadata; never echo provider credentials or payloads.
      console.error('[gateway] provider_call_failed provider=aliyun-directmail operation=email reason=delivery_failed')
      throw new Error('Aliyun DirectMail delivery failed')
    }
  }
}

export function createAuthMailSender(config: GatewayConfig): AuthMailSender {
  if (config.mailProvider !== 'aliyun-directmail') throw new Error('Unsupported authentication email provider')
  if (config.emailRequired && (!config.mailFrom || !config.mailAccessKeyId || !config.mailAccessKeySecret)) {
    throw new Error('Required Aliyun DirectMail configuration is missing')
  }
  return createAliyunDirectMailSender(config)
}
