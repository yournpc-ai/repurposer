// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { createRef } from "react"
import { I18nextProvider } from "react-i18next"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { createI18n } from "@/lib/i18n"
import { DemoCard, DemoGallery } from "./DemoGallery"

const i18n = createI18n("en")
const play = vi.fn().mockResolvedValue(undefined)

const SAMPLE_API_ITEMS = [
  {
    id: "demo-1",
    slug: "product-promo-raycast-launch",
    section: "product-ads",
    category: "product-ads",
    aspect: "16:9",
    video_url: "https://example.com/raycast.mp4",
    poster_url: "https://example.com/raycast.webp",
    style_tag: "Dark keynote launch",
    style_tag_zh: "暗调发布会大片",
    title: "Raycast — Launch Film",
    title_zh: "Raycast · 发布会大片",
    prompt: "Make a similar video for ",
    prompt_zh: "参考这支片子，帮我给这个产品做一支同款：",
    featured: true,
    sort_order: 1,
    template_reference: null,
  },
  {
    id: "demo-2",
    slug: "explainers-entropy-coffee",
    section: "motion-explainers",
    category: "motion-explainers",
    aspect: "16:9",
    video_url: "https://example.com/entropy.mp4",
    poster_url: "https://example.com/entropy.webp",
    style_tag: "Illustrated science",
    style_tag_zh: "手绘科普动画",
    title: "Why Spilled Coffee Never Un-Spills",
    title_zh: "泼出的咖啡为何收不回",
    prompt: "Explain in this style: ",
    prompt_zh: "用这种风格讲清楚：",
    featured: true,
    sort_order: 2,
    template_reference: null,
  },
  {
    id: "demo-3",
    slug: "ads-creator-fortitude-talking-head",
    section: "creators",
    category: "creators",
    aspect: "9:16",
    video_url: "/gallery/showcase/talking-head.mp4",
    poster_url: "/gallery/showcase/talking-head.webp",
    style_tag: "Visual talking-head",
    style_tag_zh: "破框视觉口播",
    title: "Mental Fortitude — Visual Talking-Head",
    title_zh: "心力比能力更重要",
    prompt: "Edit my talking-head clip in this style about ",
    prompt_zh: "按这支片子的风格帮我精剪口播，主题是：",
    featured: true,
    sort_order: 3,
    template_reference: null,
  },
  {
    id: "demo-4",
    slug: "product-promo-non-featured",
    section: "product-ads",
    category: "product-ads",
    aspect: "16:9",
    video_url: "https://example.com/walkthrough.mp4",
    poster_url: null,
    style_tag: "Live UI demo",
    style_tag_zh: "实录界面演示",
    title: "Product Demo Only",
    title_zh: "仅界面演示",
    prompt: "Make a similar video for ",
    prompt_zh: "参考这支片子，帮我给这个产品做一支同款：",
    featured: false,
    sort_order: 4,
    template_reference: null,
  },
]

beforeEach(() => {
  const observer = class { observe() {} disconnect() {} }
  vi.stubGlobal("ResizeObserver", observer)
  vi.stubGlobal("IntersectionObserver", observer)
  vi.stubGlobal("matchMedia", () => ({ matches: false }))
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ items: SAMPLE_API_ITEMS }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    ),
  )
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(play)
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); play.mockClear() })

function gallery(locale: "en" | "zh" = "en") {
  const onSelect = vi.fn()
  const instance = locale === "en" ? i18n : createI18n("zh")
  render(<I18nextProvider i18n={instance}>
    <DemoGallery scrollRef={createRef<HTMLDivElement>()} onSelect={onSelect} />
  </I18nextProvider>)
  return onSelect
}

it("loads featured prompts in API order under the flat 4/5-tab taxonomy and hides the empty Templates tab", async () => {
  const onSelect = gallery()
  const tabs = await screen.findAllByRole("radio")
  expect(tabs.map(tab => tab.textContent)).toEqual([
    "Discover", "Creators", "Product & Ads", "Motion & Explainers",
  ])
  expect(tabs[0].getAttribute("aria-checked")).toBe("true")
  expect(screen.queryByRole("navigation")).toBeNull()

  const cards = within(screen.getByRole("region", { name: "Discover" })).getAllByRole("article")
  expect(cards).toHaveLength(3)
  expect(within(cards[0]).getByText("Dark keynote launch")).toBeTruthy()
  expect(within(cards[0]).getAllByRole("button")).toHaveLength(2)
  expect(cards.map(card => card.closest("[data-demo-row]")?.getAttribute("data-demo-row"))).toEqual(["standard", "standard", "portrait"])
  expect(cards[0].classList.contains("aspect-video")).toBe(true)
  expect(cards[2].classList.contains("aspect-[9/16]")).toBe(true)
  for (const card of cards) {
    expect(card.classList.contains("w-full")).toBe(true)
    expect(card.querySelector("video")?.classList.contains("object-cover")).toBe(true)
    expect(within(card).queryByText("Template")).toBeNull()
  }
  fireEvent.click(within(cards[0]).getByRole("button", { name: /Make a similar video/ }))
  expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({
    slug: SAMPLE_API_ITEMS[0].slug, poster: SAMPLE_API_ITEMS[0].poster_url, src: SAMPLE_API_ITEMS[0].video_url,
    prompt: SAMPLE_API_ITEMS[0].prompt, promptZh: SAMPLE_API_ITEMS[0].prompt_zh,
  }))

  // Moving to Product & Ads shows both featured + non-featured items with zero sub-navigation
  fireEvent.click(screen.getByRole("radio", { name: "Product & Ads" }))
  expect(screen.getAllByRole("article")).toHaveLength(2)
  expect(screen.queryByRole("navigation")).toBeNull()
  expect(screen.queryByRole("radio", { name: "Holiday" })).toBeNull()
  expect(screen.queryByRole("radio", { name: "Vlog" })).toBeNull()
})

it("shows Chinese localized tabs, titles, and prompts when locale is zh", async () => {
  const onSelect = gallery("zh")
  const tabs = await screen.findAllByRole("radio")
  expect(tabs.map(tab => tab.textContent)).toEqual([
    "精选", "创作者", "产品与广告", "动效与图解",
  ])
  const cards = await screen.findAllByRole("article")
  expect(within(cards[0]).getByText("暗调发布会大片")).toBeTruthy()
  expect(within(cards[0]).getByRole("button", { name: "拍同款 · Raycast · 发布会大片" })).toBeTruthy()
  fireEvent.click(within(cards[0]).getByRole("button", { name: "拍同款 · Raycast · 发布会大片" }))
  expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ slug: SAMPLE_API_ITEMS[0].slug, titleZh: "Raycast · 发布会大片" }))

  fireEvent.click(screen.getByRole("radio", { name: "产品与广告" }))
  await waitFor(() => {
    expect(screen.getAllByRole("article")).toHaveLength(2)
  })
})

it("renders Discover swimlanes for all 3 pillars and jumps into flat category views without sub-tabs", async () => {
  gallery()
  await screen.findByRole("radio", { name: "Discover" })
  expect(screen.queryByRole("navigation")).toBeNull()
  expect(screen.getAllByRole("heading").map(el => el.textContent)).toEqual([
    "Creators", "Product & Ads", "Motion & Explainers",
  ])
  const category = within(screen.getByRole("region", { name: "Product & Ads" }))
  expect(category.getAllByRole("article")).toHaveLength(2)
  expect(category.getByRole("button", { name: "Make a similar video · Product Demo Only" })).toBeTruthy()

  fireEvent.click(category.getByRole("button", { name: "Product & Ads" }))
  expect(screen.getByRole("radio", { name: "Product & Ads" }).getAttribute("aria-checked")).toBe("true")
  expect(screen.queryByRole("navigation")).toBeNull()

  fireEvent.click(screen.getByRole("radio", { name: "Discover" }))
  expect(screen.getByRole("region", { name: "Discover" })).toBeTruthy()
})

it("previews with sound on mouse hover, supports the volume button and mutes on leave", async () => {
  gallery()
  const card = (await screen.findAllByRole("article"))[0]
  const video = card.querySelector("video")!
  fireEvent.pointerEnter(card, { pointerType: "mouse" })
  expect(play).toHaveBeenCalledOnce()
  expect(video.muted).toBe(false)
  fireEvent.volumeChange(video)
  fireEvent.click(within(card).getByRole("button", { name: "Mute" }))
  expect(video.muted).toBe(true)
  fireEvent.volumeChange(video)
  fireEvent.click(within(card).getByRole("button", { name: "Play sound" }))
  expect(video.muted).toBe(false)
  fireEvent.pointerLeave(card)
  expect(video.muted).toBe(true)
})

it.each([["1:1", "aspect-square"], ["4:5", "aspect-[4/5]"]] as const)(
  "labels a bound %s card and preserves its exact reference", (aspect, aspectClass) => {
    const demo = {
      slug: "sample", section: "product-ads", title: "Sample", prompt: "Brief", src: "/sample.mp4", aspect,
      styleTag: "Product demo", styleTagZh: "产品演示", promptZh: "帮我做一支产品演示：",
      templateReference: { kind: "external" as const, skill_version_id: "test-only" },
    }
    const onSelect = vi.fn()
    render(<I18nextProvider i18n={i18n}><DemoCard demo={demo} onSelect={onSelect} /></I18nextProvider>)
    expect(screen.getByRole("article").classList.contains(aspectClass)).toBe(true)
    expect(screen.getByText("Template")).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "Use template · Sample" }))
    expect(onSelect).toHaveBeenCalledWith(demo)
  },
)

it("prefills the same editor with the selected template version and editable prompt", () => {
  const onSelect = vi.fn()
  const reference = { kind: "external" as const, skill_version_id: "blueprint" }
  render(<I18nextProvider i18n={i18n}><DemoGallery scrollRef={createRef()} onSelect={onSelect}
    initialDemos={[{
      slug: "sample", title: "Sample", section: "product-ads", src: "/sample.mp4", prompt: "Adapt this film",
      styleTag: "Product demo", styleTagZh: "产品演示", promptZh: "帮我做一支同款：",
      templateReference: reference,
    }]} /></I18nextProvider>)
  const discover = within(screen.getByRole("region", { name: "Discover" }))
  fireEvent.click(discover.getByRole("button", { name: "Use template · Sample" }))
  expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ prompt: "Adapt this film", templateReference: reference }))
  expect(fetch).not.toHaveBeenCalled()
})

it("drops retired holiday demos and maps legacy sections into the 3 flat content families", async () => {
  const items = [
    ...SAMPLE_API_ITEMS,
    { ...SAMPLE_API_ITEMS[1], id: "holiday-card", category: "holiday", section: "holiday-cards", featured: false },
    { ...SAMPLE_API_ITEMS[2], id: "legacy-vlog", category: "vlog", section: "travel", style_tag: "Beat montage", featured: false },
    { ...SAMPLE_API_ITEMS[1], id: "legacy-craft", category: "visual-craft", section: "motion-design", style_tag: "3D type", featured: false },
  ]
  vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify({ items })))
  gallery()
  const tabs = await screen.findAllByRole("radio")
  expect(tabs.map(r => r.textContent)).toEqual([
    "Discover", "Creators", "Product & Ads", "Motion & Explainers",
  ])
  fireEvent.click(screen.getByRole("radio", { name: "Creators" }))
  expect(screen.getByText("Beat montage")).toBeTruthy()
  fireEvent.click(screen.getByRole("radio", { name: "Motion & Explainers" }))
  expect(screen.getByText("3D type")).toBeTruthy()
})

it.each([
  ["en", "Templates", "Use template", "Make a similar video"],
  ["zh", "模板", "套用模板", "拍同款"],
] as const)("surfaces category-free Templates alongside Discover and the 3 pillars in %s", async (locale, label, useTemplate, usePrompt) => {
  const prompts = [
    ["creators", "creators"],
    ["product-ads", "product-ads"],
    ["motion-explainers", "motion-explainers"],
  ].map(([category, section]) => ({ ...SAMPLE_API_ITEMS[0], id: category, category, section }))
  const templates = prompts.map((prompt, index) => ({
    ...prompt, id: `template-${prompt.id}`, title: prompt.category, title_zh: prompt.category,
    featured: index === 0,
    template_reference: { kind: "external", skill_version_id: `version-${prompt.id}` },
  }))
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ items: [...prompts, ...templates] }))
  gallery(locale)

  const tabs = await screen.findAllByRole("radio")
  expect(tabs).toHaveLength(5)
  const templateTab = screen.getByRole("radio", { name: label })
  expect(tabs[1]).toBe(templateTab)

  // Discover shows featured prompts + featured template + all 3 pillar swimlanes
  expect(screen.getAllByRole("button", { name: new RegExp(`^${useTemplate} ·`) }).length).toBeGreaterThanOrEqual(4)

  // Each pillar tab is flat (zero sub-nav) and shows both its prompt demo and its template demo together
  for (const tab of tabs.filter(tab => tab !== tabs[0] && tab !== templateTab)) {
    fireEvent.click(tab)
    expect(screen.queryByRole("navigation")).toBeNull()
    expect(screen.getAllByRole("button", { name: new RegExp(`^${usePrompt} ·`) })).toHaveLength(1)
    expect(screen.getAllByRole("button", { name: new RegExp(`^${useTemplate} ·`) })).toHaveLength(1)
  }

  // Templates tab is strictly category-free (zero sub-nav, flat collection of all templates)
  fireEvent.click(templateTab)
  expect(screen.queryByRole("navigation")).toBeNull()
  expect(screen.getAllByRole("article")).toHaveLength(templates.length)
  for (const template of templates) {
    expect(screen.getByRole("button", { name: `${useTemplate} · ${template.title}` })).toBeTruthy()
  }
})
