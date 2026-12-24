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
    slug: "product-promo-kaggle-editorial",
    section: "beat-launch",
    category: "product-promo",
    aspect: "1:1",
    video_url: "https://example.com/kaggle.mp4",
    poster_url: "https://example.com/kaggle.webp",
    style_tag: "Editorial promo",
    style_tag_zh: "社论风宣传片",
    title: "Square Editorial Website Promo",
    title_zh: "方版社论风官网宣传",
    prompt: "Make a similar video for ",
    prompt_zh: "参考这支片子，帮我给这个产品做一支同款：",
    featured: true,
    sort_order: 10,
    template_reference: null,
  },
  {
    id: "demo-2",
    slug: "product-promo-legitevi",
    section: "brand-story",
    category: "product-promo",
    aspect: "16:9",
    video_url: "https://example.com/legitevi.mp4",
    poster_url: "/gallery/showcase/product-promo.webp",
    title: "Product Promo",
    title_zh: "产品宣传",
    prompt: "Make a similar video for ",
    prompt_zh: "参考这支片子，帮我给这个产品做一支同款：",
    featured: true,
    sort_order: 20,
    template_reference: null,
  },
  {
    id: "demo-3",
    slug: "talking-head",
    section: "visual-talks",
    category: "ads-creator",
    aspect: "9:16",
    video_url: "/gallery/showcase/talking-head.mp4",
    poster_url: "/gallery/showcase/talking-head.webp",
    title: "Talking-head Motion",
    title_zh: "口播动效",
    prompt: "Edit my talking-head clip in this style about ",
    prompt_zh: "按这支片子的风格帮我精剪口播，主题是：",
    featured: true,
    sort_order: 30,
    template_reference: null,
  },
  {
    id: "demo-4",
    slug: "product-promo-non-featured",
    section: "walkthrough",
    category: "product-promo",
    aspect: "16:9",
    video_url: "https://example.com/walkthrough.mp4",
    poster_url: null,
    title: "Walkthrough Only",
    title_zh: "仅操作演示",
    prompt: "Make a similar video for ",
    prompt_zh: "参考这支片子，帮我给这个产品做一支同款：",
    featured: false,
    sort_order: 40,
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

it("loads featured prompts in API order and hides the empty Templates tab", async () => {
  const onSelect = gallery()
  const tabs = await screen.findAllByRole("radio")
  expect(tabs.map(tab => tab.textContent)).toEqual([
    "Discover", "Product & Brand", "Ads & Creator",
  ])
  expect(tabs[0].getAttribute("aria-checked")).toBe("true")
  const cards = within(screen.getByRole("region", { name: "Discover" })).getAllByRole("article")
  expect(cards).toHaveLength(3)
  expect(within(cards[0]).getByText("Editorial promo")).toBeTruthy()
  expect(within(cards[0]).getAllByRole("button")).toHaveLength(2)
  expect(cards.map(card => card.closest("[data-demo-row]")?.getAttribute("data-demo-row"))).toEqual(["standard", "standard", "portrait"])
  expect(cards[0].classList.contains("aspect-square")).toBe(true)
  expect(cards[1].classList.contains("aspect-video")).toBe(true)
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

  fireEvent.keyDown(tabs[0], { key: "ArrowRight" })
  expect(tabs[1].getAttribute("aria-checked")).toBe("true")
  expect(screen.getAllByRole("article")).toHaveLength(3)
  expect(screen.queryByRole("radio", { name: "Vlog" })).toBeNull()
})

it("shows Chinese localized title and prompt when locale is zh, and includes non-featured demos in their category shelf", async () => {
  const onSelect = gallery("zh")
  const cards = await screen.findAllByRole("article")
  expect(within(cards[0]).getByText("社论风宣传片")).toBeTruthy()
  expect(within(cards[0]).getByRole("button", { name: "拍同款 · 方版社论风官网宣传" })).toBeTruthy()
  fireEvent.click(within(cards[0]).getByRole("button", { name: "拍同款 · 方版社论风官网宣传" }))
  expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ slug: SAMPLE_API_ITEMS[0].slug, titleZh: "方版社论风官网宣传" }))

  fireEvent.click(screen.getByRole("radio", { name: "产品与品牌" }))
  await waitFor(() => {
    expect(screen.getAllByRole("article")).toHaveLength(3)
  })
})

it("uses category shelves in Discover and shows subsection navigation inside a category", async () => {
  gallery()
  await screen.findByRole("radio", { name: "Discover" })
  expect(screen.queryByRole("navigation")).toBeNull()
  expect(screen.getAllByRole("heading").map(el => el.textContent)).toEqual(["Product & Brand", "Ads & Creator"])
  const category = within(screen.getByRole("region", { name: "Product & Brand" }))
  expect(category.getAllByRole("article")).toHaveLength(3)
  expect(category.getByRole("button", { name: "Make a similar video · Walkthrough Only" })).toBeTruthy()
  fireEvent.click(category.getByRole("button", { name: "Product & Brand" }))
  expect(screen.getByRole("radio", { name: "Product & Brand" }).getAttribute("aria-checked")).toBe("true")
  expect(screen.getByRole("navigation", { name: "Product & Brand" })).toBeTruthy()
  fireEvent.click(screen.getByRole("radio", { name: "Discover" }))
  expect(screen.queryByRole("navigation")).toBeNull()
  expect(screen.getByRole("region", { name: "Discover" })).toBeTruthy()
})

it("shows only populated sections in canonical order", async () => {
  gallery()
  fireEvent.click(await screen.findByRole("radio", { name: "Product & Brand" }))
  const labels = ["Product Launch", "Product Demo", "Brand Film"]
  expect(within(screen.getByRole("navigation")).getAllByRole("button").map(el => el.textContent)).toEqual(labels)
  expect(screen.getAllByRole("heading").map(el => el.textContent)).toEqual(labels)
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
      slug: "sample", section: "website", title: "Sample", prompt: "Brief", src: "/sample.mp4", aspect,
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
  const reference = {kind: "external" as const, skill_version_id: "blueprint"}
  render(<I18nextProvider i18n={i18n}><DemoGallery scrollRef={createRef()} onSelect={onSelect}
    initialDemos={[{slug:"sample", title:"Sample", section:"website", src:"/sample.mp4", prompt:"Adapt this film",
      styleTag: "Product demo", styleTagZh: "产品演示", promptZh: "帮我做一支同款：",
      templateReference:reference}]} /></I18nextProvider>)
  fireEvent.click(screen.getByRole("button", {name:"Use template · Sample"}))
  expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({prompt: "Adapt this film", templateReference: reference}))
  expect(fetch).not.toHaveBeenCalled()
})

it("reveals newly populated Holiday, Visual Craft, and Vlog families in peak-season order", async () => {
  const items = [...SAMPLE_API_ITEMS,
    { ...SAMPLE_API_ITEMS[1], id: "holiday-card", category: "holiday", section: "holiday-cards" },
    { ...SAMPLE_API_ITEMS[1], id: "travel", category: "vlog", section: "travel", style_tag: "Film travel" },
    { ...SAMPLE_API_ITEMS[1], id: "layers", category: "visual-craft", section: "visual-effects" }]
  vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify({ items })))
  gallery()
  await screen.findByRole("radio", { name: "Vlog" })
  expect(screen.getAllByRole("radio").map(r => r.textContent)).toEqual([
    "Discover", "Holiday", "Product & Brand", "Kinetic & Visuals", "Ads & Creator", "Vlog",
  ])
  expect(screen.getAllByRole("heading").map(el => el.textContent)).toEqual(["Product & Brand", "Ads & Creator"])
  fireEvent.click(screen.getByRole("radio", { name: "Vlog" }))
  expect(screen.getByRole("button", { name: "Make a similar video · Product Promo" })).toBeTruthy()
  expect(screen.getByText("Film travel")).toBeTruthy()
  expect(screen.queryByText("Fitness & Sports")).toBeNull()
})

it.each([
  ["en", "Templates", "Use template", "Make a similar video"],
  ["zh", "模板", "套用模板", "拍同款"],
] as const)("surfaces templates in Discover and their category alongside the dedicated Templates tab in %s", async (locale, label, useTemplate, usePrompt) => {
  const prompts = [
    ["holiday", "holiday-cards"], ["product-promo", "beat-launch"],
    ["visual-craft", "visual-effects"], ["ads-creator", "visual-talks"],
  ].map(([category, section]) => ({ ...SAMPLE_API_ITEMS[0], id: category, category, section }))
  const templates = prompts.map((prompt, index) => ({
    ...prompt, id: `template-${prompt.id}`, title: prompt.category, title_zh: prompt.category,
    featured: index === 0,
    template_reference: { kind: "external", skill_version_id: `version-${prompt.id}` },
  }))
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ items: [...prompts, ...templates] }))
  gallery(locale)

  const tabs = await screen.findAllByRole("radio")
  expect(tabs).toHaveLength(6)
  const templateTab = screen.getByRole("radio", { name: label })
  expect(tabs[1]).toBe(templateTab)

  // Discover shows featured prompts + featured template + non-hidden category shelves (product-promo, ads-creator)
  expect(screen.getAllByRole("button", { name: new RegExp(`^${useTemplate} ·`) }).length).toBeGreaterThanOrEqual(3)

  // Each category tab shows both its prompt demo and its template demo together
  for (const tab of tabs.filter(tab => tab !== tabs[0] && tab !== templateTab)) {
    fireEvent.click(tab)
    expect(screen.getAllByRole("button", { name: new RegExp(`^${usePrompt} ·`) })).toHaveLength(1)
    expect(screen.getAllByRole("button", { name: new RegExp(`^${useTemplate} ·`) })).toHaveLength(1)
  }

  fireEvent.click(templateTab)
  expect(screen.queryByRole("navigation")).toBeNull()
  expect(screen.getAllByRole("article")).toHaveLength(templates.length)
  for (const template of templates) {
    expect(screen.getByRole("button", { name: `${useTemplate} · ${template.title}` })).toBeTruthy()
  }
})
