import type { GatewayConfig } from '../config.js'

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!)
}

export async function sendAuthMail(config: GatewayConfig, input: { to: string; subject: string; url: string; action: string }): Promise<void> {
  if (!config.mailFrom || !config.mailApiKey) {
    if (config.deploymentMode === 'shared') throw new Error('Email delivery is not configured')
    console.info(`[gateway:dev-mail] ${input.action} link: ${input.url}`)
    return
  }
  const safeUrl = escapeHtml(input.url)
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${config.mailApiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: config.mailFrom,
      to: [input.to],
      subject: input.subject,
      html: `<p>请点击下面的链接${escapeHtml(input.action)}：</p><p><a href="${safeUrl}">${escapeHtml(input.action)}</a></p>`,
      text: `${input.action}: ${input.url}`,
    }),
  })
  if (!response.ok) throw new Error(`Mail provider returned ${response.status}`)
}
