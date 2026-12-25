import { createFileRoute } from "@tanstack/react-router"
import { useTranslation } from "react-i18next"

import { LegalDocumentPage, type LegalSection } from "@/components/legal/LegalDocumentPage"
import { LEGAL_CONFIG, resolvedLegalDomain } from "@/lib/legal"
import { SITE_URL } from "@/lib/publicSite"

export const Route = createFileRoute("/privacy")({
  head: () => ({
    links: [{ rel: "canonical", href: `${SITE_URL}/privacy` }],
    meta: [
      { title: `Privacy Policy · ${LEGAL_CONFIG.brandName}` },
      { name: "description", content: `Privacy Policy for ${LEGAL_CONFIG.brandName}.` },
    ],
  }),
  component: PrivacyPage,
})

function buildPrivacyEn(domain: string): LegalSection[] {
  const op = LEGAL_CONFIG.operatorNameEn
  const email = LEGAL_CONFIG.supportEmail
  return [
    {
      id: "overview",
      heading: "1. Overview",
      paragraphs: [
        `This Privacy Policy explains how ${op} ("we", "us", or "our") collects, uses, stores, and protects information when you use ${LEGAL_CONFIG.brandName} (${domain}), including our web application, rendering workers, and API / MCP endpoints (the "Service").`,
      ],
    },
    {
      id: "collected",
      heading: "2. Information We Collect",
      paragraphs: ["We collect only the information needed to operate, secure, and improve the Service:"],
      bullets: [
        "Account & Authentication Data: your email address, optional display name, one-time login verification records, active session metadata (device/user-agent, timestamps), and hashed API key records (we never store plaintext API keys after creation).",
        "Project & Media Content: videos, audio, images, scripts, website URLs, chat messages, timeline edits, and rendered outputs you create in your workspace.",
        "Billing & Transaction Metadata: credit wallet balances, ledger entries, and Stripe payment order identifiers/amounts. Card numbers and payment credentials are collected and processed directly by Stripe — we never receive or store your full card details.",
        "Technical & Diagnostic Logs: IP address (for login rate limiting and abuse prevention), request/error diagnostics (with credentials and sensitive fields redacted), and browser preferences (language, theme, sidebar state).",
      ],
    },
    {
      id: "use",
      heading: "3. How We Use Information",
      paragraphs: ["We use your information strictly to:"],
      bullets: [
        "Authenticate your account, send one-time sign-in codes, and protect against abuse or unauthorized access.",
        "Process, analyze, edit, and render your video projects, and return previews and exported MP4 files to you.",
        "Process credit purchases, maintain accurate credit ledgers, and provide customer support.",
        "Monitor reliability, fix bugs, and enforce our Terms of Service.",
      ],
    },
    {
      id: "sharing",
      heading: "4. Third-Party Processors & No Sale of Data",
      paragraphs: [
        "We do not sell your personal information. To deliver the Service, we share necessary data with trusted infrastructure providers strictly under operational need:",
      ],
      bullets: [
        "AI Model Providers: prompts, transcripts, frames, or media references sent for editing planning, visual analysis, voice/media generation, and quality review.",
        "Cloud & Object Storage Providers: encrypted hosting for databases, render workers, uploaded assets, and exported video outputs.",
        "Payment & Email Providers: Stripe for hosted Checkout payments and Resend for transactional verification/alert emails.",
        "Legal Compliance: where required by valid legal process or to protect the rights and safety of users and the Service.",
      ],
    },
    {
      id: "retention",
      heading: "5. Retention, Security & Your Rights",
      paragraphs: [
        "We retain account, project, and billing records for as long as your account remains active or as required by applicable accounting and legal obligations. You can delete projects, revoke login sessions, or revoke API keys directly inside Settings.",
        `Depending on your jurisdiction (including EEA/UK GDPR or CCPA), you may have rights to access, correct, export, or delete your personal data, or object to certain processing. To exercise these rights or request account deletion, email ${email}.`,
      ],
    },
    {
      id: "cookies",
      heading: "6. Cookies & Local Storage",
      paragraphs: [
        "We use essential cookies and browser local storage solely to keep you signed in, remember your interface language, theme preference, and workspace layout. We do not use invasive third-party advertising trackers.",
      ],
    },
    {
      id: "contact",
      heading: "7. Changes & Contact",
      paragraphs: [
        `We may update this Privacy Policy as the Service evolves and will revise the "Last updated" date above. For privacy inquiries or deletion requests, contact ${op} at ${email}.`,
      ],
    },
  ]
}

function buildPrivacyZh(domain: string): LegalSection[] {
  const op = LEGAL_CONFIG.operatorNameZh
  const email = LEGAL_CONFIG.supportEmail
  return [
    {
      id: "overview",
      heading: "1. 概述",
      paragraphs: [
        `本《隐私政策》说明 ${op}（下称“我们”）在你使用 ${LEGAL_CONFIG.brandName}（${domain}）网页应用、云端渲染服务及 API / MCP 接入能力（统称“本服务”）时，如何收集、使用、存储和保护你的信息。`,
      ],
    },
    {
      id: "collected",
      heading: "2. 我们收集的信息",
      paragraphs: ["我们仅收集运行、保障和改进本服务所必需的信息："],
      bullets: [
        "账号与认证信息：你的邮箱地址、可选显示名称、一次性登录验证码记录、活跃会话元数据（设备类型与活跃时间），以及 API Key 的哈希摘要（创建完成后服务端永不保留明文 Key）。",
        "项目与媒体内容：你在工作台中上传的视频、音频、图片、文稿、输入的官网链接、对话指令、时间线编辑记录及导出的成片。",
        "充值与账务元数据：积分余额、积分台账及 Stripe 支付订单编号与金额。银行卡号等敏感支付信息由 Stripe 托管收银台直接采集处理，我们不会接触或存储你的完整卡号。",
        "技术与诊断日志：用于登录频控和防滥用的 IP 地址、已脱敏的接口错误日志，以及语言、主题与侧栏状态等界面偏好。",
      ],
    },
    {
      id: "use",
      heading: "3. 我们如何使用这些信息",
      paragraphs: ["我们仅将收集的信息用于以下目的："],
      bullets: [
        "完成身份验证、发送登录验证码以及防范账号盗用与恶意滥用。",
        "对你提交的素材与指令进行分析、编排、合成、渲染与成片交付。",
        "处理积分充值订单、维护准确可核对的积分账本并提供客服支持。",
        "排查系统故障、提升渲染稳定性及履行《服务条款》。",
      ],
    },
    {
      id: "sharing",
      heading: "4. 第三方服务商与不出售数据承诺",
      paragraphs: [
        "我们绝不出售你的个人信息。为实现本服务的核心功能，我们仅在必要范围内借助以下基础设施服务商处理数据：",
      ],
      bullets: [
        "AI 模型服务商：用于完成剪辑规划、画面理解、旁白/素材生成与交付前审片所需的提示词与媒体输入。",
        "云主机与对象存储服务商：用于安全托管数据库、云端渲染任务、用户上传素材及导出成片。",
        "支付与邮件服务商：Stripe 用于处理托管结账收款，Resend 用于发送验证码与必要事务邮件。",
        "法定披露：仅在法律法规明确要求或为保护用户与平台合法安全权益所必需时。",
      ],
    },
    {
      id: "retention",
      heading: "5. 数据保留、安全与你的权利",
      paragraphs: [
        "我们会在你的账号存续期间或法律法规/财务合规要求的期限内保留相关数据。你可以随时在产品内删除项目、退出设备会话或吊销 API Key。",
        `依据你所在司法辖区的适用法律（如 GDPR、CCPA 或相关个人信息保护法），你可能享有查询、更正、导出、删除个人信息或注销账号的权利。如需行使上述权利，请发送邮件至 ${email}。`,
      ],
    },
    {
      id: "cookies",
      heading: "6. Cookie 与本地存储",
      paragraphs: [
        "我们仅使用必要的 Cookie 与浏览器本地存储来维持登录态、记住你的界面语言、深浅色主题和工作区布局，不接入侵入式第三方广告追踪器。",
      ],
    },
    {
      id: "contact",
      heading: "7. 政策更新与联系方式",
      paragraphs: [
        `随着产品演进，我们可能会更新本《隐私政策》并在页首更新生效日期。如对隐私保护有任何疑问或数据删除请求，请联系 ${op}：${email}。`,
      ],
    },
  ]
}

function PrivacyPage() {
  const { i18n } = useTranslation()
  const isZh = (i18n.resolvedLanguage ?? i18n.language).startsWith("zh")
  const domain = resolvedLegalDomain()

  return (
    <LegalDocumentPage
      kind="privacy"
      title={isZh ? "隐私政策" : "Privacy Policy"}
      subtitle={
        isZh
          ? "说明 Rookie 如何收集、处理与保护你的账号、媒体素材与账务信息。"
          : "How Rookie collects, processes, stores, and protects your account, media assets, and billing information."
      }
      sections={isZh ? buildPrivacyZh(domain) : buildPrivacyEn(domain)}
    />
  )
}
