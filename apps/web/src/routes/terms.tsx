import { createFileRoute } from "@tanstack/react-router"
import { useTranslation } from "react-i18next"

import { LegalDocumentPage, type LegalSection } from "@/components/legal/LegalDocumentPage"
import { LEGAL_CONFIG, resolvedLegalDomain } from "@/lib/legal"
import { SITE_URL } from "@/lib/publicSite"

export const Route = createFileRoute("/terms")({
  head: () => ({
    links: [{ rel: "canonical", href: `${SITE_URL}/terms` }],
    meta: [
      { title: `Terms of Service · ${LEGAL_CONFIG.brandName}` },
      { name: "description", content: `Terms of Service for ${LEGAL_CONFIG.brandName}.` },
    ],
  }),
  component: TermsPage,
})

function buildTermsEn(domain: string): LegalSection[] {
  const op = LEGAL_CONFIG.operatorNameEn
  const email = LEGAL_CONFIG.supportEmail
  const law = LEGAL_CONFIG.jurisdictionEn
  return [
    {
      id: "agreement",
      heading: "1. Acceptance of Terms",
      paragraphs: [
        `These Terms of Service ("Terms") govern your access to and use of ${LEGAL_CONFIG.brandName} (${domain}), including our web application, rendering services, APIs, and AI agent integrations (collectively, the "Service"), operated by ${op} ("we", "us", or "our").`,
        "By signing in, creating an account, generating an API key, or using the Service, you agree to be bound by these Terms. If you use the Service on behalf of an organization, you represent that you have authority to bind that organization.",
      ],
    },
    {
      id: "accounts",
      heading: "2. Accounts, Sessions & API Keys",
      paragraphs: [
        "Access to Rookie uses passwordless email verification codes. You are responsible for maintaining the security of your email account, active login sessions, and any personal API keys you generate.",
        "API keys carry the same billing and project permissions as your account. Do not share API keys publicly or embed them in client-side code. You may revoke compromised keys or sessions at any time in Settings.",
      ],
    },
    {
      id: "content",
      heading: "3. Your Content & Rendered Outputs",
      paragraphs: [
        "As between you and us, you retain ownership of all footage, audio, images, scripts, prompts, URLs, and other materials you upload or provide (\"User Content\"), as well as the video compositions and exported MP4 files generated for you (\"Outputs\"), subject to applicable third-party rights.",
        "You grant us a limited, non-exclusive, worldwide license solely to host, process, transcode, analyze, render, and deliver your User Content and Outputs in order to operate and provide the Service to you.",
        "You represent and warrant that you hold all necessary rights, licenses, and permissions to upload, capture, edit, or publish any User Content and third-party websites or media you instruct the Service to process.",
      ],
    },
    {
      id: "credits",
      heading: "4. Credits, Payments & Refunds",
      paragraphs: [
        "Rookie operates on a pay-as-you-go credit model. Conversing about ideas and planning is free; billable operations such as media generation and video rendering consume credits, with upfront estimates shown prior to execution.",
        "Credit packages are one-time purchases processed securely by Stripe (currently denominated in USD) and do not auto-renew as a recurring subscription unless explicitly introduced and accepted by you in the future.",
      ],
      bullets: [
        "Promotional or signup grant credits have no cash value and are non-refundable.",
        "Credits are deducted upon completion of billable operations; failed operations that produce no usable deliverable are not charged (or any held credits are released).",
        `If you believe you were charged in error or wish to request a refund for unused purchased credits, contact ${email} with your order ID. Statutory consumer rights under applicable law remain unaffected.`,
      ],
    },
    {
      id: "acceptable-use",
      heading: "5. Acceptable Use",
      paragraphs: ["You agree not to misuse the Service. In particular, you will not:"],
      bullets: [
        "Generate, edit, or distribute illegal, harmful, defamatory, harassing, sexually explicit, or child-exploitative content.",
        "Create deceptive impersonations, non-consensual likenesses/voice clones, or content violating intellectual property, publicity, or privacy rights.",
        "Attempt to probe, reverse-engineer, bypass credit/rate limits, abuse API keys, or disrupt the rendering infrastructure.",
      ],
    },
    {
      id: "ai-disclaimer",
      heading: "6. AI-Assisted Outputs & Third-Party Services",
      paragraphs: [
        "The Service relies on AI models and third-party infrastructure to analyze media, compose edits, synthesize audio/visuals, and render video. Outputs may occasionally contain inaccuracies or visual artifacts; you are responsible for reviewing Outputs before public or commercial release.",
      ],
    },
    {
      id: "liability",
      heading: "7. Disclaimers & Limitation of Liability",
      paragraphs: [
        "THE SERVICE IS PROVIDED \"AS IS\" AND \"AS AVAILABLE\" WITHOUT WARRANTIES OF ANY KIND, EXPRESS OR IMPLIED, TO THE MAXIMUM EXTENT PERMITTED BY LAW.",
        "TO THE MAXIMUM EXTENT PERMITTED BY LAW, WE SHALL NOT BE LIABLE FOR ANY INDIRECT, INCIDENTAL, SPECIAL, CONSEQUENTIAL, OR PUNITIVE DAMAGES, OR LOSS OF PROFITS, DATA, OR GOODWILL. OUR AGGREGATE LIABILITY ARISING OUT OF THESE TERMS SHALL NOT EXCEED THE GREATER OF THE AMOUNT YOU PAID US IN THE 12 MONTHS PRIOR TO THE CLAIM OR USD 50.",
      ],
    },
    {
      id: "termination",
      heading: "8. Suspension, Changes & Governing Law",
      paragraphs: [
        "We may suspend or terminate access if you materially breach these Terms or create risk to the Service or other users. We may update these Terms from time to time; continued use after the effective date constitutes acceptance.",
        `These Terms are governed by the laws of ${law}, without regard to conflict-of-law principles. For questions regarding these Terms, contact us at ${email}.`,
      ],
    },
  ]
}

function buildTermsZh(domain: string): LegalSection[] {
  const op = LEGAL_CONFIG.operatorNameZh
  const email = LEGAL_CONFIG.supportEmail
  const law = LEGAL_CONFIG.jurisdictionZh
  return [
    {
      id: "agreement",
      heading: "1. 条款接受与适用范围",
      paragraphs: [
        `本《服务条款》（下称“本条款”）适用于你对 ${LEGAL_CONFIG.brandName}（${domain}）的访问与使用，包括网页工作台、云端渲染服务、API 及 AI Agent 接入能力（统称“本服务”），由 ${op}（下称“我们”）提供与运营。`,
        "当你登录、注册账号、创建 API Key 或使用本服务时，即表示你已阅读并同意受本条款约束。如你代表企业或组织使用本服务，你声明已获得该组织的合法授权。",
      ],
    },
    {
      id: "accounts",
      heading: "2. 账号、会话与 API Key 安全",
      paragraphs: [
        "Rookie 采用免密邮箱验证码登录。你有责任妥善保管登录邮箱、活跃会话及你在设置中创建的个人 API Key。",
        "API Key 拥有与你账号同等的工程操作与积分消费权限。请勿公开泄露 API Key 或将其硬编码至前端代码；如怀疑泄露，可随时在「设置」中吊销对应 Key 或退出设备会话。",
      ],
    },
    {
      id: "content",
      heading: "3. 你的素材与成片归属",
      paragraphs: [
        "在你与我们之间，你保留你上传或提供的全部视频、音频、图片、文稿、提示词与链接材料（“用户内容”）以及为你生成的影片工程和导出成片（“成片产物”）的合法权利（受限于第三方素材本身的授权条款）。",
        "为向你提供存储、分析、剪辑、渲染与交付服务，你授予我们一项有限的、非排他性的、仅用于运行和提供本服务的全球许可。",
        "你声明并保证，你对你上传或指令本服务采集、编辑、发布的素材与第三方网站内容拥有充分合法的权利与授权。",
      ],
    },
    {
      id: "credits",
      heading: "4. 积分、支付与退款规则",
      paragraphs: [
        "Rookie 采用按需积分计费模式。讨论想法与规划分镜免费；触发媒体生成或云端渲染等计费操作时会消耗积分，执行前会展示费用预估。",
        "当前积分充值通过 Stripe 托管收银台以一次性付款（美元 USD 计价）完成，不自动续费订阅（如未来推出订阅制将另行明确告知并征得你同意）。",
      ],
      bullets: [
        "注册赠送或活动授予的积分不具有现金价值，不可提现或退款。",
        "计费操作在完成交付时扣除实际积分；因系统失败未产生可用产物的操作不扣费（已预占积分将自动释放）。",
        `如遇重复扣款、异常扣费或就未使用的已购积分申请退款，请携带订单号联系 ${email}。适用法律赋予消费者的法定权利不受本条款影响。`,
      ],
    },
    {
      id: "acceptable-use",
      heading: "5. 合理使用规范",
      paragraphs: ["你同意合规使用本服务，不得利用本服务从事以下行为："],
      bullets: [
        "制作、编辑或传播违法违规、侵权、诽谤、骚扰、色情或侵害未成年人权益的内容。",
        "未经授权仿冒他人肖像或声纹、制作恶意误导内容，或侵犯第三方著作权、商标权、肖像权与隐私权。",
        "绕过计费与频率限制、滥用 API Key、逆向攻击或干扰云端渲染与平台基础设施正常运行。",
      ],
    },
    {
      id: "ai-disclaimer",
      heading: "6. AI 辅助生成与第三方服务说明",
      paragraphs: [
        "本服务结合多模态 AI 模型与第三方基础设施完成素材理解、编排、合成与渲染。成片在极少数情况下可能存在事实偏差或画面瑕疵，你在公开发布或商业使用前应自行审片核对。",
      ],
    },
    {
      id: "liability",
      heading: "7. 免责声明与责任限制",
      paragraphs: [
        "在适用法律允许的最大范围内，本服务按“现状”和“可用”基础提供，不作任何明示或默示担保。",
        "在适用法律允许的最大范围内，我们不对任何间接损失、附带损失、利润损失或数据丢失承担责任；就本服务引发的全部累计赔偿责任上限，不超过你在争议发生前 12 个月内向我们实际支付的费用总额或 50 美元（以较高者为准）。",
      ],
    },
    {
      id: "termination",
      heading: "8. 终止、修订与适用法律",
      paragraphs: [
        "如你严重违反本条款或对系统安全造成风险，我们有权暂停或终止你的访问权限。我们可能不时更新本条款，更新后继续使用即视为接受修订内容。",
        `本条款受 ${law} 法律管辖（不适用其冲突法规则）。如有任何疑问，请联系：${email}。`,
      ],
    },
  ]
}

function TermsPage() {
  const { i18n } = useTranslation()
  const isZh = (i18n.resolvedLanguage ?? i18n.language).startsWith("zh")
  const domain = resolvedLegalDomain()

  return (
    <LegalDocumentPage
      kind="terms"
      title={isZh ? "服务条款" : "Terms of Service"}
      subtitle={
        isZh
          ? "使用 Rookie 网页工作台、渲染服务与 Agent API 接入的规则与权责说明。"
          : "The terms governing your use of Rookie Studio, cloud rendering, credits, and API / AI agent integrations."
      }
      sections={isZh ? buildTermsZh(domain) : buildTermsEn(domain)}
    />
  )
}
